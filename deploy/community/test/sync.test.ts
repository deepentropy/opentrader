import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SYNC_LIMITS, deleteAll, read, readChanges, state, wipe, write } from "../src/sync";
import type { Env } from "../src/env";
import type { User } from "../src/auth";
import { HttpError } from "../src/util";

/** The D1 calls sync.ts makes, on a real SQLite database with the migration: a batch is one transaction. */
function database() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE users (id TEXT PRIMARY KEY)");
  db.exec(readFileSync(fileURLToPath(new URL("../migrations/0015_sync.sql", import.meta.url).href), "utf8"));
  db.exec("INSERT INTO users (id) VALUES ('u1'), ('u2')");
  const isRead = (sql: string) => /^\s*SELECT/i.test(sql);
  const stmt = (sql: string, args: unknown[] = []) => ({
    sql,
    args,
    bind: (...a: unknown[]) => stmt(sql, a),
    first: async () => (db.prepare(sql).get(...(args as never[])) as unknown) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...(args as never[])) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...(args as never[])).changes) } }),
  });
  const batch = async (stmts: { sql: string; args: unknown[] }[]) => {
    db.exec("BEGIN");
    try {
      const out = stmts.map((s) => {
        const st = db.prepare(s.sql);
        if (isRead(s.sql)) return { results: st.all(...(s.args as never[])) };
        st.run(...(s.args as never[]));
        return { results: [] };
      });
      db.exec("COMMIT");
      return out;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  return { db, DB: { prepare: (sql: string) => stmt(sql), batch } };
}

function bucket() {
  const files = new Map<string, string>();
  return {
    files,
    put: async (k: string, v: string) => void files.set(k, v),
    get: async (k: string) => (files.has(k) ? { text: async () => files.get(k)! } : null),
    delete: async (k: string | string[]) => void (Array.isArray(k) ? k : [k]).forEach((x) => files.delete(x)),
  };
}

function server() {
  const { db, DB } = database();
  const IMAGES = bucket();
  const env = { DB, IMAGES } as unknown as Env;
  const user = (id: string) => ({ id }) as User;
  const get = async (id: string, since: number) => (await (await read(env, user(id), new URL(`https://x/sync?since=${since}`))).json()) as any;
  const put = async (id: string, body: object) => {
    const res = await write(env, user(id), body);
    return (await res.json()) as any;
  };
  return { db, env, IMAGES, user, get, put };
}

const status = async (p: Promise<unknown>) => {
  try {
    await p;
    return 200;
  } catch (e) {
    return e instanceof HttpError ? e.status : 500;
  }
};

const failure = async (p: Promise<unknown>): Promise<HttpError | null> => {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof HttpError) return e;
    throw e;
  }
};

/** Runs `fn` just before the next write's transaction (after its checks). */
function beforeTransaction(s: ReturnType<typeof server>, fn: () => unknown) {
  const DB = (s.env as unknown as { DB: { batch: (stmts: { sql: string }[]) => Promise<unknown> } }).DB;
  const batch = DB.batch;
  DB.batch = async (stmts) => {
    if (stmts.some((x) => /INSERT INTO sync_items/.test(x.sql))) {
      DB.batch = batch;
      await fn();
    }
    return batch(stmts);
  };
}

describe("account sync", () => {
  it("gives each key written the account's next revision, read back in order", async () => {
    const s = server();
    const w = await s.put("u1", { since: 0, changes: [{ key: "ot:theme", value: '"dark"' }, { key: "ot:timezone", value: '"UTC"' }] });
    expect(w).toEqual({ rev: 2, epoch: 0, caught_up: true });
    const r = await s.get("u1", 0);
    expect(r.items).toEqual([{ key: "ot:theme", rev: 1, value: '"dark"' }, { key: "ot:timezone", rev: 2, value: '"UTC"' }]);
    expect(r.rev).toBe(2);
    expect(r.more).toBe(false);
    // Another account sees none of them.
    expect((await s.get("u2", 0)).items).toEqual([]);
  });

  it("says when another computer wrote in between", async () => {
    const s = server();
    await s.put("u1", { since: 0, changes: [{ key: "ot:theme", value: '"dark"' }] });
    // Computer B read up to 1; A writes; B's write is not caught up, and B's next read has A's key.
    await s.put("u1", { since: 1, changes: [{ key: "ot:timezone", value: '"UTC"' }] });
    const b = await s.put("u1", { since: 1, changes: [{ key: "ot:language", value: '"fr"' }] });
    expect(b.caught_up).toBe(false);
    expect((await s.get("u1", 1)).items.map((i: any) => i.key)).toEqual(["ot:timezone", "ot:language"]);
  });

  it("keeps a removed key as a row without value, and the latest write of a key wins", async () => {
    const s = server();
    await s.put("u1", { changes: [{ key: "ot:theme", value: '"dark"' }] });
    await s.put("u1", { changes: [{ key: "ot:theme", value: '"light"' }] });
    expect((await s.get("u1", 0)).items).toEqual([{ key: "ot:theme", rev: 2, value: '"light"' }]);
    await s.put("u1", { changes: [{ key: "ot:theme", value: null }] });
    expect((await s.get("u1", 2)).items).toEqual([{ key: "ot:theme", rev: 3, value: null }]);
    expect(s.db.prepare("SELECT bytes FROM sync_accounts").get()).toEqual({ bytes: 0 });
  });

  it("puts large values in the bucket and removes the file they replace", async () => {
    const s = server();
    const big = JSON.stringify("x".repeat(SYNC_LIMITS.inline + 10));
    await s.put("u1", { changes: [{ key: "ot:drawings:NASDAQ:AAPL", value: big }] });
    expect(s.IMAGES.files.size).toBe(1);
    expect((await s.get("u1", 0)).items[0].value).toBe(big);
    const bigger = JSON.stringify("y".repeat(SYNC_LIMITS.inline + 20));
    await s.put("u1", { changes: [{ key: "ot:drawings:NASDAQ:AAPL", value: bigger }] });
    expect([...s.IMAGES.files.values()]).toEqual([bigger]);
    await s.put("u1", { changes: [{ key: "ot:drawings:NASDAQ:AAPL", value: "[]" }] });
    expect(s.IMAGES.files.size).toBe(0);
    expect((await s.get("u1", 0)).items[0].value).toBe("[]");
  });

  it("answers in pages", async () => {
    const s = server();
    const changes = Array.from({ length: 150 }, (_, i) => ({ key: `ot:k${i}`, value: "1" }));
    for (let i = 0; i < 4; i++) await s.put("u1", { changes: changes.map((c) => ({ ...c, key: `${c.key}:${i}` })) });
    const first = await s.get("u1", 0);
    expect(first.items.length).toBe(SYNC_LIMITS.pageItems);
    expect(first.more).toBe(true);
    expect(first.rev).toBe(SYNC_LIMITS.pageItems);
    const rest = await s.get("u1", first.rev);
    expect(rest.items.length).toBe(600 - SYNC_LIMITS.pageItems);
    expect(rest.more).toBe(false);
    expect(rest.rev).toBe(600);
  });

  it("refuses bad requests and keeps the quotas", async () => {
    const s = server();
    const u = s.user("u1");
    expect(() => readChanges({ changes: [] })).toThrow();
    expect(() => readChanges({ changes: [{ key: "theme", value: "1" }] })).toThrow();
    expect(() => readChanges({ changes: [{ key: "ot:a\nb", value: "1" }] })).toThrow();
    expect(() => readChanges({ changes: [{ key: "ot:a", value: 1 }] })).toThrow();
    expect(() => readChanges({ changes: [{ key: "ot:a", value: "1" }, { key: "ot:a", value: "2" }] })).toThrow();
    expect(await status(write(s.env, u, { changes: [{ key: "ot:a", value: "x".repeat(SYNC_LIMITS.value + 1) }] }))).toBe(413);
    expect(await status(write(s.env, u, { changes: Array.from({ length: SYNC_LIMITS.batch + 1 }, (_, i) => ({ key: `ot:${i}`, value: "1" })) }))).toBe(413);
    expect(await status(write(s.env, null, { changes: [{ key: "ot:a", value: "1" }] }))).toBe(401);
    // The day's writes.
    await s.put("u1", { changes: [{ key: "ot:a", value: "1" }] });
    s.db.prepare("UPDATE sync_accounts SET day_writes = ?").run(SYNC_LIMITS.daily);
    expect(await status(write(s.env, u, { changes: [{ key: "ot:a", value: "2" }] }))).toBe(429);
    s.db.prepare("UPDATE sync_accounts SET day = day - 1").run();
    expect(await status(write(s.env, u, { changes: [{ key: "ot:a", value: "2" }] }))).toBe(200);
    // The account's size.
    s.db.prepare("UPDATE sync_accounts SET bytes = ?").run(SYNC_LIMITS.account);
    expect(await status(write(s.env, u, { changes: [{ key: "ot:b", value: "2" }] }))).toBe(413);
  });

  it("deletes the account's copy: a new epoch, and writes of the old one refused", async () => {
    const s = server();
    const big = JSON.stringify("x".repeat(SYNC_LIMITS.inline + 10));
    await s.put("u1", { changes: [{ key: "ot:theme", value: '"dark"' }, { key: "ot:drawings:X", value: big }] });
    const res = (await (await wipe(s.env, s.user("u1"))).json()) as any;
    expect(res.epoch).toBe(1);
    expect(await state(s.env, "u1")).toEqual({ rev: 2, epoch: 1 });
    expect((await s.get("u1", 0)).items).toEqual([]);
    expect(s.IMAGES.files.size).toBe(0);
    expect(await status(write(s.env, s.user("u1"), { epoch: 0, changes: [{ key: "ot:theme", value: '"light"' }] }))).toBe(409);
    expect((await s.put("u1", { epoch: 1, changes: [{ key: "ot:theme", value: '"light"' }] })).rev).toBe(3);
  });

  it("refuses a write of a key another computer wrote after the writer's last read", async () => {
    const s = server();
    const u = s.user("u1");
    await s.put("u1", { since: 0, epoch: 0, changes: [{ key: "ot:theme", value: '"dark"' }] });
    // B read up to 0: its write of the same key is refused, of another key accepted.
    const e = await failure(write(s.env, u, { since: 0, epoch: 0, changes: [{ key: "ot:theme", value: '"light"' }] }));
    expect([e?.status, e?.extra]).toEqual([409, { behind: true }]);
    expect((await s.put("u1", { since: 0, epoch: 0, changes: [{ key: "ot:language", value: '"fr"' }] })).caught_up).toBe(false);
    // Once it read up to 1, it may.
    expect(await status(write(s.env, u, { since: 1, epoch: 0, changes: [{ key: "ot:theme", value: '"light"' }] }))).toBe(200);
  });

  it("checks inside the write's transaction for a write or a deletion racing it", async () => {
    const s = server();
    const u = s.user("u1");
    const big = JSON.stringify("x".repeat(SYNC_LIMITS.inline + 10));
    await s.put("u1", { since: 0, epoch: 0, changes: [{ key: "ot:theme", value: '"dark"' }] });
    // Another computer writes the key between this write's checks and its transaction.
    beforeTransaction(s, () => void s.db.prepare("UPDATE sync_items SET rev = 5 WHERE key = 'ot:theme'").run());
    const e = await failure(write(s.env, u, { since: 1, epoch: 0, changes: [{ key: "ot:theme", value: '"light"' }, { key: "ot:drawings:X", value: big }] }));
    expect([e?.status, e?.extra]).toEqual([409, { behind: true }]);
    expect(s.IMAGES.files.size).toBe(0);
    // The account's copy is deleted there: nothing of the write is left after it.
    beforeTransaction(s, () => deleteAll(s.env, "u1"));
    const w = await failure(write(s.env, u, { since: 5, epoch: 0, changes: [{ key: "ot:language", value: '"fr"' }] }));
    expect([w?.status, w?.extra]).toEqual([409, { epoch: 1 }]);
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM sync_items").get()).toEqual({ n: 0 });
  });

  it("lets a full account rewrite a key that does not grow it", async () => {
    const s = server();
    const u = s.user("u1");
    await s.put("u1", { changes: [{ key: "ot:a", value: "12345" }] });
    s.db.prepare("UPDATE sync_accounts SET bytes = ?").run(SYNC_LIMITS.account);
    expect(await status(write(s.env, u, { changes: [{ key: "ot:a", value: "54321" }] }))).toBe(200);
    expect(await status(write(s.env, u, { changes: [{ key: "ot:a", value: "1" }] }))).toBe(200);
    expect(await status(write(s.env, u, { changes: [{ key: "ot:a", value: "123456" }] }))).toBe(413);
  });

  it("deletes everything of a deleted account", async () => {
    const s = server();
    await s.put("u1", { changes: [{ key: "ot:drawings:X", value: JSON.stringify("x".repeat(SYNC_LIMITS.inline + 10)) }] });
    await deleteAll(s.env, "u1");
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM sync_items").get()).toEqual({ n: 0 });
    expect(s.IMAGES.files.size).toBe(0);
  });
});
