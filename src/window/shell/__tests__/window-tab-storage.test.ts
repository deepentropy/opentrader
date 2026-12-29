import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WindowState } from "../../../bindings";
import type { TabChart } from "../tabs";

// What the windows keep on the page storage they share: each window's tabs and active tab under its label, a
// detached tab's handoff, and what the shell does with them when a window closes, reopens or stands for another.
const stored = new Map<string, string>();
vi.stubGlobal("window", Object.assign(new EventTarget(), { __TAURI_INTERNALS__: {} }));
vi.stubGlobal("localStorage", {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
  key: (i: number) => [...stored.keys()][i] ?? null,
  get length() {
    return stored.size;
  },
});

const shell = vi.hoisted(() => ({
  label: "main",
  open: ["main"] as string[],
  onClose: null as null | (() => Promise<void>),
  created: [] as string[],
  bounds: null as null | WindowState,
  opened: [] as unknown[],
  openFails: false,
  adopted: null as string | null,
  closed: [] as unknown[],
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getAllWebviewWindows: async () => shell.open.map((label) => ({ label })),
  getCurrentWebviewWindow: () => ({
    label: shell.label,
    onCloseRequested: async (cb: () => Promise<void>) => {
      shell.onClose = cb;
      return () => {};
    },
  }),
  WebviewWindow: class {
    constructor(label: string) {
      shell.created.push(label);
    }
    once() {}
  },
}));
vi.mock("../../../bindings", () => ({
  commands: {
    takeClosedWindowBounds: async () => shell.bounds,
    openWindow: async (w: unknown) => {
      shell.opened.push(w);
      return shell.openFails ? { status: "error", error: "no window" } : { status: "ok", data: null };
    },
    takeAdoptedWindow: async () => shell.adopted,
  },
}));
vi.mock("../closed-stack", () => ({ pushClosed: (e: unknown) => void shell.closed.push(e) }));

const { chartsShowingScript, clearTabs, linkedTabCountInOtherWindows, loadTabs, makeTab, saveTabs } = await import("../tabs");
const { adoptSavedWindowTabs, initWindowStorageCleanup, markClosingAfterMove, reopenClosedWindow } = await import("../window-bridge");
const { eachWindowTabs, moveWindowTabs, readWindowTabs, removeClosedWindowKeys, removeWindowTabs, writeWindowTabs } = await import("../tab-storage");

const tab = (over: Partial<TabChart> = {}): TabChart => ({ ...makeTab({ symbol: "NASDAQ:AAPL" }), ...over });
const keys = () => [...stored.keys()].sort();
/** A window's saved place. */
const place = (label: string): WindowState => ({ label, x: 5, y: 6, width: 700, height: 500, maximized: false });

beforeEach(() => {
  stored.clear();
  Object.assign(shell, { label: "main", open: ["main"], onClose: null, created: [], bounds: null, opened: [], openFails: false, adopted: null, closed: [] });
});

describe("a window's tabs", () => {
  it("are stored under the window's label with its active tab, and read back", () => {
    const a = tab();
    const b = tab();
    saveTabs("chart-1", [a, b], b.id);
    expect(keys()).toEqual(["ot:active-tab:chart-1", "ot:tabs:chart-1"]);
    expect(JSON.parse(stored.get("ot:tabs:chart-1")!)).toEqual(JSON.parse(JSON.stringify([a, b])));
    expect(stored.get("ot:active-tab:chart-1")).toBe(b.id);
    const back = loadTabs("chart-1");
    expect(back.tabs.map((t) => t.id)).toEqual([a.id, b.id]);
    expect(back.activeId).toBe(b.id);
    // Another window has none: one new chart.
    expect(loadTabs("main").tabs).toHaveLength(1);
  });

  it("the first tab is active when the stored one is not among them, or none is stored", () => {
    const a = tab();
    saveTabs("main", [a, tab()], "gone");
    expect(loadTabs("main").activeId).toBe(a.id);
    stored.delete("ot:active-tab:main");
    expect(loadTabs("main").activeId).toBe(a.id);
  });

  it("start again from one new chart when what is stored cannot be read", () => {
    for (const raw of ["{broken", "[]", '{"not":"a list"}', ""]) {
      stored.set("ot:tabs:main", raw);
      const back = loadTabs("main");
      expect(back.tabs, raw).toHaveLength(1);
      expect(back.activeId).toBe(back.tabs[0].id);
    }
  });

  it("a detached tab handed to the window wins over what is stored", () => {
    saveTabs("chart-1", [tab(), tab()], "x");
    const seed = tab();
    expect(loadTabs("chart-1", seed)).toMatchObject({ tabs: [{ id: seed.id }], activeId: seed.id });
  });

  it("are removed for that window only", () => {
    saveTabs("main", [tab()], "a");
    saveTabs("chart-1", [tab()], "b");
    clearTabs("chart-1");
    expect(keys()).toEqual(["ot:active-tab:main", "ot:tabs:main"]);
  });

  it("the tabs of a link colour are counted in the other windows", () => {
    const red = { color: "Red" } as TabChart["link"];
    saveTabs("main", [tab({ link: red }), tab()], "a");
    saveTabs("chart-1", [tab({ link: red }), tab({ link: red }), tab({ link: { color: "Blue" } as TabChart["link"] })], "b");
    stored.set("ot:tabs:chart-2", '{"not":"a list"}');
    saveTabs("chart-3", [tab({ link: red })], "c");
    expect(linkedTabCountInOtherWindows("Red", "main")).toBe(3);
    expect(linkedTabCountInOtherWindows("Red", "chart-1")).toBe(2);
    expect(linkedTabCountInOtherWindows("Green", "main")).toBe(0);
    // An entry that cannot be read ends the count there.
    stored.set("ot:tabs:chart-2", "{broken");
    expect(linkedTabCountInOtherWindows("Red", "main")).toBe(2);
  });

  it("the charts showing a script are counted in every window", () => {
    const withScript = (ids: string[]) => {
      const t = tab();
      return { ...t, panes: t.panes.map((p) => ({ ...p, indicators: ids })) };
    };
    saveTabs("main", [withScript(["user:s1"]), withScript(["sma"])], "a");
    saveTabs("chart-1", [withScript(["strategy:user:s1", "user:s2"])], "b");
    expect(chartsShowingScript("s1")).toBe(2);
    expect(chartsShowingScript("s2")).toBe(1);
    expect(chartsShowingScript("s3")).toBe(0);
  });
});

describe("the stored keys", () => {
  it("are read as stored: no tabs is an empty list, something else than JSON throws", () => {
    expect(readWindowTabs("main")).toEqual({ tabs: [], activeId: null });
    const a = tab();
    writeWindowTabs("main", [a], a.id);
    expect(readWindowTabs("main")).toEqual({ tabs: JSON.parse(JSON.stringify([a])), activeId: a.id });
    stored.set("ot:tabs:main", '{"not":"a list"}');
    expect(readWindowTabs("main").tabs).toEqual([]);
    stored.set("ot:tabs:main", "{broken");
    expect(() => readWindowTabs("main")).toThrow();
    removeWindowTabs("main");
    expect(keys()).toEqual([]);
  });

  it("each window's tabs are visited by label; the window left out is not read", () => {
    writeWindowTabs("main", [tab()], "a");
    writeWindowTabs("chart-1", [tab(), tab()], "b");
    stored.set("ot:tabs:chart-2", "3");
    const seen: [string, number][] = [];
    eachWindowTabs((label, tabs) => seen.push([label, tabs.length]));
    expect(seen).toEqual([["main", 1], ["chart-1", 2]]);
    stored.set("ot:tabs:chart-1", "{broken");
    expect(() => eachWindowTabs(() => {})).toThrow();
    expect(() => eachWindowTabs(() => {}, "chart-1")).not.toThrow();
  });

  it("move from one window to another, and leave with the windows that are gone", () => {
    writeWindowTabs("chart-1", [tab()], "b");
    stored.set("ot:detach:chart-1", "{}");
    moveWindowTabs("chart-1", "chart-2");
    expect(keys()).toEqual(["ot:active-tab:chart-2", "ot:detach:chart-1", "ot:tabs:chart-2"]);
    removeClosedWindowKeys(new Set(["chart-2"]));
    expect(keys()).toEqual(["ot:active-tab:chart-2", "ot:tabs:chart-2"]);
  });
});

describe("a window that closes", () => {
  it("goes on the closed stack with its tabs, and its storage is removed", async () => {
    const a = tab();
    const b = tab();
    shell.label = "chart-1";
    shell.open = ["main", "chart-1", "screener"];
    shell.bounds = place("chart-1");
    saveTabs("chart-1", [a, b], b.id);
    saveTabs("main", [tab()], "m");
    stored.set("ot:detach:chart-1", "{}");
    await initWindowStorageCleanup("chart-1");
    await shell.onClose!();
    expect(shell.closed).toEqual([{ kind: "window", win: "chart-1", tabs: JSON.parse(JSON.stringify([a, b])), activeId: b.id, bounds: shell.bounds }]);
    expect(keys()).toEqual(["ot:active-tab:main", "ot:tabs:main"]);
  });

  it("without a stored active tab, its first tab is the active one; without tabs, nothing goes on the stack", async () => {
    const a = tab();
    shell.label = "chart-1";
    shell.open = ["main", "chart-1"];
    stored.set("ot:tabs:chart-1", JSON.stringify([a]));
    await initWindowStorageCleanup("chart-1");
    await shell.onClose!();
    expect(shell.closed).toMatchObject([{ win: "chart-1", activeId: a.id, bounds: undefined }]);
    expect(keys()).toEqual([]);
    shell.closed = [];
    for (const raw of ["[]", '{"not":"a list"}']) {
      stored.set("ot:tabs:chart-1", raw);
      await shell.onClose!();
      expect(shell.closed).toEqual([]);
      expect(keys()).toEqual([]);
    }
  });

  it("the last chart window keeps its tabs for the next start", async () => {
    shell.open = ["main", "screener", "oakscript-1"];
    saveTabs("main", [tab()], "m");
    await initWindowStorageCleanup("main");
    await shell.onClose!();
    expect(shell.closed).toEqual([]);
    expect(keys()).toEqual(["ot:active-tab:main", "ot:tabs:main"]);
  });

  it("the main window, at start, removes what the windows no longer open left", async () => {
    shell.open = ["main", "chart-open"];
    for (const k of ["ot:tabs:main", "ot:tabs:chart-open", "ot:active-tab:chart-open", "ot:detach:chart-open", "ot:tabs:chart-gone", "ot:active-tab:chart-gone", "ot:detach:chart-gone", "ot:tabs:other", "ot:closed-stack", "ot:tabs:chart-"]) stored.set(k, "[]");
    await initWindowStorageCleanup("main");
    expect(keys()).toEqual(["ot:active-tab:chart-open", "ot:closed-stack", "ot:detach:chart-open", "ot:tabs:chart-", "ot:tabs:chart-open", "ot:tabs:main", "ot:tabs:other"]);
    // Another window does not sweep.
    stored.set("ot:tabs:chart-gone", "[]");
    shell.label = "chart-open";
    await initWindowStorageCleanup("chart-open");
    expect(stored.has("ot:tabs:chart-gone")).toBe(true);
  });
});

describe("a closed window that reopens", () => {
  const entry = (win: string, bounds?: WindowState) => {
    const a = tab();
    return { kind: "window" as const, win, tabs: [a], activeId: a.id, bounds };
  };

  it("gets its tabs back under its label, at its saved place", async () => {
    const e = entry("chart-9", place("chart-old"));
    await reopenClosedWindow(e);
    expect(JSON.parse(stored.get("ot:tabs:chart-9")!)).toEqual(JSON.parse(JSON.stringify(e.tabs)));
    expect(stored.get("ot:active-tab:chart-9")).toBe(e.activeId);
    expect(shell.opened).toEqual([{ ...place("chart-old"), label: "chart-9" }]);
    expect(shell.created).toEqual([]);
  });

  it("without a saved place, or when it cannot be opened there, a default window opens", async () => {
    await reopenClosedWindow(entry("chart-8"));
    expect(shell.opened).toEqual([]);
    expect(shell.created).toEqual(["chart-8"]);
    shell.openFails = true;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await reopenClosedWindow(entry("chart-7", place("chart-7")));
    expect(shell.created).toEqual(["chart-8", "chart-7"]);
    error.mockRestore();
  });

  it("takes a new label when its own is open again", async () => {
    shell.open = ["main", "chart-9"];
    saveTabs("chart-9", [tab()], "kept");
    const e = entry("chart-9");
    await reopenClosedWindow(e);
    expect(stored.get("ot:active-tab:chart-9")).toBe("kept");
    const label = shell.created[0];
    expect(label).toMatch(/^chart-[a-z0-9]+-\d+$/);
    expect(label).not.toBe("chart-9");
    expect(stored.get(`ot:active-tab:${label}`)).toBe(e.activeId);
    expect(JSON.parse(stored.get(`ot:tabs:${label}`)!)).toHaveLength(1);
  });
});

describe("the main window standing for another saved window", () => {
  it("takes that window's tabs and active tab, which leave their keys", async () => {
    shell.adopted = "chart-4";
    saveTabs("main", [tab()], "old");
    const a = tab();
    saveTabs("chart-4", [a], a.id);
    await adoptSavedWindowTabs();
    expect(keys()).toEqual(["ot:active-tab:main", "ot:tabs:main"]);
    expect(loadTabs("main")).toMatchObject({ tabs: [{ id: a.id }], activeId: a.id });
  });

  it("keeps its own value of what that window did not store", async () => {
    shell.adopted = "chart-4";
    saveTabs("main", [tab()], "old");
    stored.set("ot:tabs:chart-4", "[]");
    await adoptSavedWindowTabs();
    expect(stored.get("ot:tabs:main")).toBe("[]");
    expect(stored.get("ot:active-tab:main")).toBe("old");
    expect(keys()).toEqual(["ot:active-tab:main", "ot:tabs:main"]);
  });

  it("changes nothing without one, or in another window", async () => {
    saveTabs("main", [tab()], "old");
    saveTabs("chart-4", [tab()], "x");
    const before = new Map(stored);
    await adoptSavedWindowTabs();
    shell.adopted = "chart-4";
    shell.label = "chart-5";
    await adoptSavedWindowTabs();
    expect(new Map(stored)).toEqual(before);
  });
});

describe("a window closing because its last tab moved out", () => {
  it("does not go on the closed stack; its storage is removed", async () => {
    shell.label = "chart-1";
    shell.open = ["main", "chart-1"];
    saveTabs("chart-1", [tab()], "a");
    await initWindowStorageCleanup("chart-1");
    markClosingAfterMove();
    await shell.onClose!();
    expect(shell.closed).toEqual([]);
    expect(keys()).toEqual([]);
  });
});
