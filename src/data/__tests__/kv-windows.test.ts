// The desktop app's windows follow each other through an app-wide event, which comes back to the window that sent it.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Change = { key: string; value: string | null };
const tauri = vi.hoisted(() => ({
  disk: new Map<string, unknown>(),
  emitted: [] as { key: string; value: string | null }[],
  listener: null as null | ((e: { payload: { key: string; value: string | null } }) => void),
}));
vi.mock("@tauri-apps/plugin-store", () => ({
  load: async () => ({
    entries: async () => [...tauri.disk],
    set: async (k: string, v: string) => void tauri.disk.set(k, v),
    delete: async (k: string) => tauri.disk.delete(k),
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({
  // The event goes through the backend: the test delivers it when it wants to.
  emit: async (_name: string, payload: Change) => void tauri.emitted.push(payload),
  listen: async (_name: string, cb: typeof tauri.listener) => {
    tauri.listener = cb;
    return () => {};
  },
}));
vi.stubGlobal("window", Object.assign(new EventTarget(), { __TAURI_INTERNALS__: {} }));
vi.stubGlobal("localStorage", { length: 0, key: () => null, getItem: () => null, setItem: () => {}, removeItem: () => {} });

const kv = await import("../kv");
const KEY = "ot:test:list";
const deliver = (payload: Change) => tauri.listener!({ payload });
/** A change of another window. */
const other = (value: string | null) => deliver({ key: KEY, value, from: "other", write: 1 } as Change);

describe("a window hearing its own changes back", () => {
  const reread: (string | null)[] = [];
  const account: (string | null)[] = [];
  beforeAll(async () => {
    vi.useFakeTimers();
    await kv.hydrateKv();
    kv.onExternalChange(KEY, (raw) => reread.push(raw));
    kv.onWrite((_k, v) => account.push(v));
    return () => vi.useRealTimers();
  });
  /** Writes `value` and lets it be saved and sent; its event is not delivered yet. */
  const write = async (value: string) => {
    kv.setItem(KEY, value);
    await vi.advanceTimersByTimeAsync(200);
    return tauri.emitted[tauri.emitted.length - 1];
  };
  beforeEach(async () => {
    deliver(await write("start"));
    reread.length = account.length = 0;
  });

  it("does not put an older value of its own back over a newer one", async () => {
    const first = await write("A");
    kv.setItem(KEY, "AB");
    account.length = 0;
    deliver(first);
    expect(kv.getItem(KEY)).toBe("AB");
    expect(reread).toEqual([]);
    expect(account).toEqual([]);
    // The newer one already sent, not heard yet: the same.
    await vi.advanceTimersByTimeAsync(200);
    deliver(first);
    expect(kv.getItem(KEY)).toBe("AB");
    expect(tauri.disk.get(KEY)).toBe("AB");
  });

  it("nor over a removal, nor over a value the account sync put", async () => {
    const first = await write("A");
    kv.removeItem(KEY);
    deliver(first);
    expect(kv.getItem(KEY)).toBeNull();
    const second = await write("B");
    kv.applyFromSync(KEY, "account");
    account.length = 0;
    deliver(second);
    expect(kv.getItem(KEY)).toBe("account");
    // Not sent back to the account as a change.
    expect(account).toEqual([]);
  });

  it("takes every change of another window, even while its own newer one is on its way", async () => {
    other("other");
    expect(kv.getItem(KEY)).toBe("other");
    expect(reread).toEqual(["other"]);
    expect(account).toEqual(["other"]);
    kv.setItem(KEY, "mine");
    other("other again");
    expect(kv.getItem(KEY)).toBe("other again");
    other(null);
    expect(kv.getItem(KEY)).toBeNull();
  });

  it("ends on the last event, as the other windows do, when two windows write at once", async () => {
    const mine = await write("mine");
    // The other window's event was sent first: every window hears it, then this one's.
    other("other");
    expect(kv.getItem(KEY)).toBe("other");
    deliver(mine);
    expect(kv.getItem(KEY)).toBe("mine");
    expect(reread).toEqual(["other", "mine"]);
  });
});
