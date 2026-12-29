import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.mock("../../../../data/kv", () => ({
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  onExternalChange: () => () => {},
}));

import { createScriptConsole } from "../script-console";

const CONSOLE_KEY = "ot:oakscript:consoleOpen";

beforeEach(() => {
  store.clear();
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 29, 9, 5, 7));
});
afterEach(() => vi.useRealTimers());

describe("createScriptConsole", () => {
  it("starts empty and closed", () => {
    const c = createScriptConsole();
    expect(c.logs()).toEqual([]);
    expect(c.consoleOpen()).toBe(false);
  });

  it("is open when it was left open, and saves the switch", () => {
    store.set(CONSOLE_KEY, "1");
    const c = createScriptConsole();
    expect(c.consoleOpen()).toBe(true);
    c.setConsoleOpen(false);
    expect(store.get(CONSOLE_KEY)).toBe("0");
  });

  it("an entry has the time it was logged at, on 24 hours", () => {
    const c = createScriptConsole();
    c.log("info", "Compiling...");
    expect(c.logs()).toEqual([{ time: "09:05:07", kind: "info", text: "Compiling...", loc: undefined }]);
    vi.setSystemTime(new Date(2026, 11, 29, 21, 30, 0));
    c.log("info", "Compiled.");
    expect(c.logs()[1].time).toBe("21:30:00");
  });

  it("an error keeps where it is", () => {
    const c = createScriptConsole();
    c.log("error", "Unexpected token", { line: 12, col: 3 });
    expect(c.logs()[0]).toMatchObject({ kind: "error", text: "Unexpected token", loc: { line: 12, col: 3 } });
  });

  it("entries are kept in order, newest last, in a new list each time", () => {
    const c = createScriptConsole();
    c.log("info", "one");
    const first = c.logs();
    c.log("info", "two");
    expect(c.logs().map((e) => e.text)).toEqual(["one", "two"]);
    expect(c.logs()).not.toBe(first);
    expect(first).toHaveLength(1);
  });

  it("keeps the 200 newest entries", () => {
    const c = createScriptConsole();
    for (let i = 1; i <= 200; i++) c.log("info", `entry ${i}`);
    expect(c.logs()).toHaveLength(200);
    expect(c.logs()[0].text).toBe("entry 1");
    c.log("info", "entry 201");
    c.log("info", "entry 202");
    expect(c.logs()).toHaveLength(200);
    expect(c.logs()[0].text).toBe("entry 3");
    expect(c.logs()[199].text).toBe("entry 202");
  });
});
