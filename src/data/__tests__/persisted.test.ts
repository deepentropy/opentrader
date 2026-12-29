import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
const subs = new Map<string, (raw: string | null) => void>();
vi.mock("../kv", () => ({
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  onExternalChange: (k: string, cb: (raw: string | null) => void) => {
    subs.set(k, cb);
    return () => subs.delete(k);
  },
}));

import { oneOf, persisted, persistedFlag, persistedJson, persistedNumber, readJson } from "../persisted";

/** Another window writes `key` (kv applies it, then tells the owner). */
function remote(key: string, raw: string | null) {
  if (raw === null) store.delete(key);
  else store.set(key, raw);
  subs.get(key)?.(raw);
}

beforeEach(() => {
  store.clear();
  subs.clear();
});

describe("persisted", () => {
  it("starts from the default when nothing is stored", () => {
    const [get] = persisted("ot:t:a", { parse: oneOf("x", "y"), format: String, default: "x" });
    expect(get()).toBe("x");
  });

  it("reads a stored value and saves each set in its own format", () => {
    store.set("ot:t:b", "y");
    const [get, set] = persisted("ot:t:b", { parse: oneOf("x", "y"), format: String, default: "x" });
    expect(get()).toBe("y");
    set("x");
    expect(get()).toBe("x");
    expect(store.get("ot:t:b")).toBe("x");
  });

  it("stores JSON by default and falls back to the default on bad or invalid data", () => {
    const parse = (raw: string) => {
      const v = JSON.parse(raw) as { n?: unknown };
      return typeof v.n === "number" ? { n: v.n } : undefined;
    };
    store.set("ot:t:c", "{not json");
    const [get, set] = persisted("ot:t:c", { parse, default: { n: 0 } });
    expect(get()).toEqual({ n: 0 });
    set({ n: 3 });
    expect(store.get("ot:t:c")).toBe('{"n":3}');
    store.set("ot:t:d", '{"n":"3"}');
    expect(persisted("ot:t:d", { parse, default: { n: 0 } })[0]()).toEqual({ n: 0 });
  });

  it("follows the other windows only when asked", () => {
    const [synced] = persisted("ot:t:e", { parse: oneOf("x", "y"), format: String, default: "x", sync: true });
    const [local] = persisted("ot:t:f", { parse: oneOf("x", "y"), format: String, default: "x" });
    remote("ot:t:e", "y");
    remote("ot:t:f", "y");
    expect(synced()).toBe("y");
    expect(local()).toBe("x");
    remote("ot:t:e", "z");
    expect(synced()).toBe("x");
    remote("ot:t:e", "y");
    remote("ot:t:e", null);
    expect(synced()).toBe("x");
  });

  it("removes the key when the format gives nothing to store", () => {
    store.set("ot:t:g", '{"top":["a"]}');
    const [get, set] = persisted<{ top: string[] } | null>("ot:t:g", {
      parse: (raw) => JSON.parse(raw),
      format: (v) => v && JSON.stringify(v),
      default: null,
    });
    expect(get()).toEqual({ top: ["a"] });
    set(null);
    expect(get()).toBeNull();
    expect(store.has("ot:t:g")).toBe(false);
    set({ top: ["b"] });
    expect(store.get("ot:t:g")).toBe('{"top":["b"]}');
  });

  it("holds a value that is still changing without storing it", () => {
    const [get, set] = persistedNumber("ot:t:h", 100, 300);
    set(150, false);
    expect(get()).toBe(150);
    expect(store.has("ot:t:h")).toBe(false);
    set(160, true);
    expect(store.get("ot:t:h")).toBe("160");
  });
});

describe("persistedJson", () => {
  const list = (v: unknown) => (Array.isArray(v) ? (v as string[]) : undefined);

  it("checks what is stored and saves JSON", () => {
    store.set("ot:t:j1", '["a","b"]');
    const [get, set] = persistedJson("ot:t:j1", list, []);
    expect(get()).toEqual(["a", "b"]);
    set(["c"]);
    expect(store.get("ot:t:j1")).toBe('["c"]');
  });

  it("uses the default for another shape, bad JSON or a check that throws", () => {
    store.set("ot:t:j2", '{"a":1}');
    store.set("ot:t:j3", "[1,");
    store.set("ot:t:j4", "null");
    expect(persistedJson("ot:t:j2", list, ["d"])[0]()).toEqual(["d"]);
    expect(persistedJson("ot:t:j3", list, ["d"])[0]()).toEqual(["d"]);
    expect(persistedJson("ot:t:j4", (v) => (v as string[]).map(String), ["d"])[0]()).toEqual(["d"]);
  });

  it("follows the other windows only when asked", () => {
    const [synced] = persistedJson("ot:t:j5", list, [], { sync: true });
    const [local] = persistedJson("ot:t:j6", list, []);
    remote("ot:t:j5", '["x"]');
    remote("ot:t:j6", '["x"]');
    expect(synced()).toEqual(["x"]);
    expect(local()).toEqual([]);
    remote("ot:t:j5", null);
    expect(synced()).toEqual([]);
  });
});

describe("persistedNumber", () => {
  it("reads a number at or over the minimum, else the default", () => {
    store.set("ot:t:n1", "420");
    store.set("ot:t:n2", "99");
    store.set("ot:t:n3", "wide");
    store.set("ot:t:n4", "");
    expect(persistedNumber("ot:t:n1", 100, 300)[0]()).toBe(420);
    expect(persistedNumber("ot:t:n2", 100, 300)[0]()).toBe(300);
    expect(persistedNumber("ot:t:n3", 100, 300)[0]()).toBe(300);
    expect(persistedNumber("ot:t:n4", 100, 300)[0]()).toBe(300);
    expect(persistedNumber("ot:t:n5", 100, null)[0]()).toBeNull();
  });

  it("stores the number in plain text", () => {
    const [, set] = persistedNumber("ot:t:n6", 100, null);
    set(512);
    expect(store.get("ot:t:n6")).toBe("512");
  });
});

describe("persistedFlag", () => {
  it("is on only for a stored 1 and takes the default when nothing is stored", () => {
    store.set("ot:t:f1", "1");
    store.set("ot:t:f2", "0");
    store.set("ot:t:f3", "yes");
    expect(persistedFlag("ot:t:f1", false)[0]()).toBe(true);
    expect(persistedFlag("ot:t:f2", true)[0]()).toBe(false);
    expect(persistedFlag("ot:t:f3", true)[0]()).toBe(false);
    expect(persistedFlag("ot:t:f4", true)[0]()).toBe(true);
    expect(persistedFlag("ot:t:f5", false)[0]()).toBe(false);
  });

  it("stores 1 or 0 and follows the other windows when asked", () => {
    const [get, set] = persistedFlag("ot:t:f6", true, { sync: true });
    set(false);
    expect(store.get("ot:t:f6")).toBe("0");
    remote("ot:t:f6", "1");
    expect(get()).toBe(true);
    remote("ot:t:f6", null);
    expect(get()).toBe(true);
  });
});

describe("readJson", () => {
  it("gives the stored JSON, or the fallback when there is none or it is broken", () => {
    store.set("ot:t:r1", '{"a":[1]}');
    store.set("ot:t:r2", "{a");
    store.set("ot:t:r3", "");
    expect(readJson("ot:t:r1", null)).toEqual({ a: [1] });
    expect(readJson("ot:t:r2", "fallback")).toBe("fallback");
    expect(readJson("ot:t:r3", 0)).toBe(0);
    expect(readJson<string[]>("ot:t:r4", [])).toEqual([]);
  });
});
