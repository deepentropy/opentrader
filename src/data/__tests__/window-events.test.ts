import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** The app-wide events: every listener of a name hears every emit, the sender's included. */
const listeners = new Map<string, ((e: { payload: unknown }) => void)[]>();
const emitted: { name: string; payload: unknown }[] = [];
vi.mock("@tauri-apps/api/event", () => ({
  emit: async (name: string, payload: unknown) => {
    emitted.push({ name, payload });
    for (const cb of listeners.get(name) ?? []) cb({ payload });
  },
  listen: async (name: string, cb: (e: { payload: unknown }) => void) => {
    listeners.set(name, [...(listeners.get(name) ?? []), cb]);
    return () => {};
  },
}));

import { isTauri, WINDOW_ID } from "../runtime";
import { followCommand, otherWindows } from "../window-events";

const inApp = () => vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });

beforeEach(() => {
  listeners.clear();
  emitted.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe("isTauri", () => {
  it("is read when asked: false without the shell, true once it is there", () => {
    expect(isTauri()).toBe(false);
    vi.stubGlobal("window", {});
    expect(isTauri()).toBe(false);
    inApp();
    expect(isTauri()).toBe(true);
  });
});

describe("otherWindows", () => {
  it("tells the other windows and does not hear itself", async () => {
    inApp();
    const names = otherWindows<string[]>("test://changed");
    const heard: string[][] = [];
    names.follow((n) => heard.push(n));
    await Promise.resolve();
    names.tell(["A"]);
    expect(emitted).toEqual([{ name: "test://changed", payload: { from: WINDOW_ID, payload: ["A"] } }]);
    expect(heard).toEqual([]);
    // Another window's message.
    for (const cb of listeners.get("test://changed")!) cb({ payload: { from: "another", payload: ["B"] } });
    expect(heard).toEqual([["B"]]);
  });

  it("sends and follows nothing outside the desktop app", async () => {
    const names = otherWindows<string[]>("test://changed");
    names.follow(() => {});
    names.tell(["A"]);
    await Promise.resolve();
    expect(emitted).toEqual([]);
    expect(listeners.size).toBe(0);
  });
});

describe("followCommand", () => {
  it("reads now and again on each event", () => {
    inApp();
    let reads = 0;
    let onEvent = () => {};
    const event = { listen: async (cb: () => void) => void (onEvent = cb) };
    expect(followCommand(() => reads++, () => event)).toBe(true);
    expect(reads).toBe(1);
    onEvent();
    onEvent();
    expect(reads).toBe(3);
  });

  it("reads nothing and asks for no event outside the desktop app", () => {
    let reads = 0;
    const event = vi.fn();
    expect(followCommand(() => reads++, event)).toBe(false);
    expect(reads).toBe(0);
    expect(event).not.toHaveBeenCalled();
  });
});
