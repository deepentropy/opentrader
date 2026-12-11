import { describe, expect, it } from "vitest";
import { SyncBehind, SyncEngine, SyncWiped, compareWithCloud, firstSync, readCloud, type SyncState, type SyncStore, type SyncTransport } from "../engine";
import { combine, isSynced } from "../keys";

/** The server's rules (deploy/community/src/sync.ts) in memory: one revision per key written, pages of 3. */
function server() {
  const items = new Map<string, { rev: number; value: string | null }>();
  let rev = 0;
  let epoch = 0;
  let writes = 0;
  const transport: SyncTransport = {
    async read(since) {
      const all = [...items].filter(([, v]) => v.rev > since).sort((a, b) => a[1].rev - b[1].rev);
      const page = all.slice(0, 3);
      const more = all.length > 3;
      return { rev: more ? page[page.length - 1][1].rev : rev, epoch, more, items: page.map(([key, v]) => ({ key, rev: v.rev, value: v.value })) };
    },
    async write(body) {
      if (body.epoch !== epoch) throw new SyncWiped();
      // A key written after the computer's last read is not overwritten.
      if (body.changes.some((c) => (items.get(c.key)?.rev ?? 0) > body.since)) throw new SyncBehind();
      writes++;
      const before = rev;
      for (const c of body.changes) items.set(c.key, { rev: ++rev, value: c.value });
      return { rev, epoch, caught_up: before === body.since };
    },
  };
  return {
    transport,
    items,
    wipe: () => {
      items.clear();
      epoch++;
    },
    writes: () => writes,
  };
}

function computer(initial: Record<string, string> = {}): SyncStore & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    keys: () => [...data.keys()],
    get: (k) => data.get(k) ?? null,
    put: (k, v) => void (v === null ? data.delete(k) : data.set(k, v)),
  };
}

/** A computer's first sync, then its engine (state saved in `saved`). */
async function join(srv: ReturnType<typeof server>, pc: ReturnType<typeof computer>, mode: "combine" | "cloud" | "local" = "combine") {
  const saved: { state?: SyncState } = {};
  const cloud = await readCloud(srv.transport);
  const { engine, applied } = firstSync(pc, srv.transport, "u1", cloud, mode, (s) => (saved.state = structuredClone(s)));
  await engine.push();
  return { engine, applied, saved };
}

/** A local change: saved, and heard by the engine (kv.onWrite). */
function edit(pc: ReturnType<typeof computer>, engine: SyncEngine, key: string, value: string | null) {
  pc.put(key, value);
  engine.markDirty(key);
}

const lists = (...ids: string[]) => JSON.stringify({ lists: ids.map((id) => ({ id, name: id, groups: [] })), activeId: ids[0], alerts: {}, alertMeta: {}, v: 2 });

describe("account sync engine", () => {
  it("carries settings and work from one computer to another, both ways", async () => {
    const srv = server();
    const a = computer({ "ot:theme": '"dark"', "ot:drawings:NASDAQ:AAPL": '[{"id":"d1"}]', "ot:favorite-tools-pos": "{\"x\":300}" });
    const A = await join(srv, a);
    expect([...srv.items.keys()].sort()).toEqual(["ot:drawings:NASDAQ:AAPL", "ot:theme"]);

    const b = computer();
    const B = await join(srv, b);
    expect(B.applied).toBe(2);
    expect(b.get("ot:theme")).toBe('"dark"');
    expect(b.get("ot:favorite-tools-pos")).toBeNull();

    edit(b, B.engine, "ot:theme", '"light"');
    await B.engine.sync();
    await A.engine.sync();
    expect(a.get("ot:theme")).toBe('"light"');

    // A removal goes too.
    edit(a, A.engine, "ot:drawings:NASDAQ:AAPL", null);
    await A.engine.sync();
    await B.engine.sync();
    expect(b.get("ot:drawings:NASDAQ:AAPL")).toBeNull();
  });

  it("never sends what belongs to the computer", async () => {
    const srv = server();
    const a = computer({ "ot:community:token": "secret", "ot:alert-webhooks:v1": "[]", "ot:watchlist:col-widths": "{}", "ot:theme": '"dark"' });
    await join(srv, a);
    expect([...srv.items.keys()]).toEqual(["ot:theme"]);
    expect(isSynced("ot:oakscript:script:abc")).toBe(true);
    expect(isSynced("ot:oakscript:currentScript")).toBe(false);
  });

  it("combines a change made on both computers before they synced", async () => {
    const srv = server();
    const a = computer({ "ot:watchlist:lists:v1": lists("w1") });
    const A = await join(srv, a);
    const b = computer();
    const B = await join(srv, b);
    // Both add a list, offline from each other.
    edit(a, A.engine, "ot:watchlist:lists:v1", lists("w1", "fromA"));
    edit(b, B.engine, "ot:watchlist:lists:v1", lists("w1", "fromB"));
    await A.engine.sync();
    await B.engine.sync(); // reads A's, combines with its own, sends the result
    await A.engine.sync();
    const ids = (pc: ReturnType<typeof computer>) => JSON.parse(pc.get("ot:watchlist:lists:v1")!).lists.map((l: { id: string }) => l.id);
    expect(ids(b)).toEqual(["w1", "fromA", "fromB"]);
    expect(ids(a)).toEqual(["w1", "fromA", "fromB"]);
  });

  it("keeps a plugin's lists, the shown list and list alerts on their computer", async () => {
    const srv = server();
    const withPlugin = JSON.stringify({
      lists: [{ id: "w1", groups: [] }, { id: "p1", source: { plugin: "ibkr", list: "x" }, groups: [] }],
      activeId: "p1",
      alerts: { w1: 5 },
      alertMeta: {},
      v: 2,
    });
    const a = computer({ "ot:watchlist:lists:v1": withPlugin, "ot:app-settings": '{"crosshairSync":false,"downloadFolder":"C:/x","downloadAsk":true,"_v":2}' });
    await join(srv, a);
    const sent = JSON.parse(srv.items.get("ot:watchlist:lists:v1")!.value!);
    expect(sent.lists.map((l: { id: string }) => l.id)).toEqual(["w1"]);
    expect(sent.activeId).toBeUndefined();
    expect(sent.alerts).toBeUndefined();
    expect(JSON.parse(srv.items.get("ot:app-settings")!.value!).downloadFolder).toBeUndefined();

    const b = computer({ "ot:watchlist:lists:v1": lists("w1", "own"), "ot:app-settings": '{"crosshairSync":true,"downloadFolder":"/home/me","downloadAsk":false,"_v":2}' });
    await join(srv, b, "cloud");
    const got = JSON.parse(b.get("ot:watchlist:lists:v1")!);
    expect(got.lists.map((l: { id: string }) => l.id)).toEqual(["w1"]);
    expect(got.activeId).toBe("w1");
    expect(JSON.parse(b.get("ot:app-settings")!)).toEqual({ crosshairSync: false, downloadAsk: true, _v: 2, downloadFolder: "/home/me" });
  });

  it("offers the three ways of a first sync", async () => {
    const srv = server();
    await join(srv, computer({ "ot:theme": '"dark"', "ot:layouts": '[{"id":"L1"}]' }));

    const local = computer({ "ot:theme": '"light"', "ot:layouts": '[{"id":"L2"}]', "ot:timezone": '"UTC"' });
    expect(compareWithCloud(local, await readCloud(srv.transport))).toEqual({ cloudKeys: 2, differing: 2 }); // the layout and the time zone: the theme that differs is the account's to keep

    const combined = computer({ "ot:theme": '"light"', "ot:layouts": '[{"id":"L2"}]' });
    await join(srv, combined, "combine");
    expect(combined.get("ot:theme")).toBe('"dark"');
    expect(combined.get("ot:layouts")).toBe('[{"id":"L1"},{"id":"L2"}]');

    const replaced = computer({ "ot:theme": '"light"', "ot:timezone": '"UTC"' });
    await join(srv, replaced, "cloud");
    expect(replaced.get("ot:timezone")).toBeNull();
    expect(replaced.get("ot:layouts")).toBe('[{"id":"L1"},{"id":"L2"}]');

    const kept = computer({ "ot:theme": '"light"' });
    await join(srv, kept, "local");
    expect(srv.items.get("ot:theme")!.value).toBe('"light"');
    expect(srv.items.get("ot:layouts")!.value).toBeNull();
  });

  it("sends what changed while the app was closed, and reads what the others changed meanwhile", async () => {
    const srv = server();
    const a = computer({ "ot:theme": '"dark"' });
    const A = await join(srv, a);
    const b = computer();
    const B = await join(srv, b);
    // A closes; B changes the time zone; A's theme changes while it is closed (no engine heard it).
    edit(b, B.engine, "ot:timezone", '"Europe/Paris"');
    await B.engine.sync();
    a.put("ot:theme", '"light"');
    const again = new SyncEngine(a, srv.transport, structuredClone(A.saved.state!), () => {});
    await again.sync();
    expect(a.get("ot:timezone")).toBe('"Europe/Paris"');
    expect(srv.items.get("ot:theme")!.value).toBe('"light"');
  });

  it("does not skip a key another computer wrote between a read and a write", async () => {
    const srv = server();
    const a = computer({ "ot:theme": '"dark"' });
    const A = await join(srv, a);
    const b = computer();
    const B = await join(srv, b);
    edit(a, A.engine, "ot:timezone", '"UTC"');
    await A.engine.push();
    // B writes before reading A's change: its revision is not moved past A's key.
    edit(b, B.engine, "ot:language", '"fr"');
    await B.engine.push();
    await B.engine.pull();
    expect(b.get("ot:timezone")).toBe('"UTC"');
  });

  it("keeps a change made after its own write was read back", async () => {
    const srv = server();
    const a = computer({ "ot:theme": '"dark"' });
    const A = await join(srv, a);
    const b = computer();
    const B = await join(srv, b);
    // B writes, then A writes without having read B's: A's revision stays behind, so its next read has its own write.
    edit(b, B.engine, "ot:language", '"fr"');
    await B.engine.push();
    edit(a, A.engine, "ot:drawings:X", '[{"id":"d1"},{"id":"d2"}]');
    edit(a, A.engine, "ot:timezone", '"UTC"');
    await A.engine.push();
    // A then removes a drawing and the setting: its own earlier write, read back, does not bring them back.
    edit(a, A.engine, "ot:drawings:X", '[{"id":"d1"}]');
    edit(a, A.engine, "ot:timezone", null);
    await A.engine.sync();
    expect(a.get("ot:drawings:X")).toBe('[{"id":"d1"}]');
    expect(a.get("ot:timezone")).toBeNull();
    expect(srv.items.get("ot:drawings:X")!.value).toBe('[{"id":"d1"}]');
    expect(srv.items.get("ot:timezone")!.value).toBeNull();
    expect(a.get("ot:language")).toBe('"fr"');
  });

  it("does not overwrite what another computer wrote between its read and its write", async () => {
    const srv = server();
    const a = computer({ "ot:drawings:X": '[{"id":"d1"}]' });
    const A = await join(srv, a);
    const b = computer();
    const B = await join(srv, b);
    // B sends its drawing just after A read the account, before A sends its own.
    const read = srv.transport.read;
    let once = true;
    srv.transport.read = async (since) => {
      const page = await read(since);
      if (once) {
        once = false;
        edit(b, B.engine, "ot:drawings:X", '[{"id":"d1"},{"id":"dB"}]');
        await B.engine.push();
      }
      return page;
    };
    edit(a, A.engine, "ot:drawings:X", '[{"id":"d1"},{"id":"dA"}]');
    await A.engine.sync();
    expect(JSON.parse(srv.items.get("ot:drawings:X")!.value!).map((d: { id: string }) => d.id)).toEqual(["d1", "dB", "dA"]);
    await B.engine.sync();
    expect(b.get("ot:drawings:X")).toBe(srv.items.get("ot:drawings:X")!.value);
  });

  it("is refused a write of a key it has not read the latest of, and keeps the change for the next sync", async () => {
    const srv = server();
    const a = computer({ "ot:theme": '"dark"' });
    const A = await join(srv, a);
    const b = computer();
    const B = await join(srv, b);
    edit(b, B.engine, "ot:theme", '"light"');
    await B.engine.push();
    edit(a, A.engine, "ot:theme", '"blue"');
    await expect(A.engine.push()).rejects.toBeInstanceOf(SyncBehind);
    expect(A.engine.hasChanges()).toBe(true);
  });

  it("counts a value's size in bytes, as the server does", async () => {
    const srv = server();
    const a = computer({ "ot:theme": '"dark"' });
    const A = await join(srv, a);
    // Under the limit in characters, over it in bytes.
    const big = JSON.stringify("€".repeat(700_000));
    edit(a, A.engine, "ot:oakscript:script:s1", big);
    edit(a, A.engine, "ot:timezone", '"UTC"');
    await A.engine.sync();
    expect([...A.engine.tooLarge]).toEqual(["ot:oakscript:script:s1"]);
    expect(srv.items.has("ot:oakscript:script:s1")).toBe(false);
    expect(srv.items.get("ot:timezone")!.value).toBe('"UTC"');
  });

  it("sends many keys in batches and reads them in pages", async () => {
    const srv = server();
    const many = Object.fromEntries(Array.from({ length: 450 }, (_, i) => [`ot:drawings:S${i}`, `[{"id":"d${i}"}]`]));
    await join(srv, computer(many));
    expect(srv.writes()).toBe(3);
    const b = computer();
    const B = await join(srv, b);
    expect(B.applied).toBe(450);
  });

  it("stops when the account's copy was deleted", async () => {
    const srv = server();
    const a = computer({ "ot:theme": '"dark"' });
    const A = await join(srv, a);
    srv.wipe();
    await expect(A.engine.pull()).rejects.toBeInstanceOf(SyncWiped);
  });

  it("keeps what was not sent for the next time", async () => {
    const srv = server();
    const a = computer({ "ot:theme": '"dark"' });
    const A = await join(srv, a);
    edit(a, A.engine, "ot:timezone", '"UTC"');
    const write = srv.transport.write;
    srv.transport.write = async () => {
      throw new Error("offline");
    };
    await expect(A.engine.push()).rejects.toThrow("offline");
    srv.transport.write = write;
    await A.engine.push();
    expect(srv.items.get("ot:timezone")!.value).toBe('"UTC"');
  });
});

describe("combine", () => {
  it("adds this computer's items and fields to the account's", () => {
    expect(combine([{ id: "a", n: 1 }, { id: "b" }], [{ id: "a", n: 2 }, { id: "c" }])).toEqual([{ id: "a", n: 2 }, { id: "c" }, { id: "b" }]);
    expect(combine(["1", "5"], ["5", "15"])).toEqual(["5", "15", "1"]);
    expect(combine({ a: 1, list: [{ id: "x" }] }, { b: 2, list: [{ id: "y" }] })).toEqual({ a: 1, b: 2, list: [{ id: "y" }, { id: "x" }] });
    expect(combine("light", "dark")).toBe("dark");
  });
});
