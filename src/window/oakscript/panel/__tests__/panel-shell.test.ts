import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.mock("../../../../data/kv", () => ({
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  onExternalChange: () => () => {},
}));

import { createPanelShell, fillsItsPlace, isDetached, maxPanelHeight, openEditorChoices, panelHeight, savedHeight, savedSwitch } from "../panel-shell";

const HEIGHT_KEY = "ot:oakscript:panelHeight";
const MINIMIZED_KEY = "ot:oakscript:panelMinimized";

beforeEach(() => store.clear());

describe("where the editor is", () => {
  it("is detached in a tab or a window of its own only", () => {
    expect(isDetached("tab")).toBe(true);
    expect(isDetached("window")).toBe(true);
    expect(isDetached("lab")).toBe(false);
    expect(isDetached("in-place")).toBe(false);
    expect(isDetached(undefined)).toBe(false);
  });

  it("fills its place everywhere but under the chart, the default", () => {
    expect(fillsItsPlace(undefined)).toBe(false);
    expect(fillsItsPlace("in-place")).toBe(false);
    expect(fillsItsPlace("lab")).toBe(true);
    expect(fillsItsPlace("tab")).toBe(true);
    expect(fillsItsPlace("window")).toBe(true);
  });
});

describe("savedHeight", () => {
  it("takes a number of pixels of at least the smallest panel", () => {
    expect(savedHeight("275")).toBe(275);
    expect(savedHeight("120")).toBe(120);
    expect(savedHeight("412.6")).toBe(412.6);
  });

  it("refuses a height under the smallest panel and what is not a number", () => {
    expect(savedHeight("119")).toBeUndefined();
    expect(savedHeight("0")).toBeUndefined();
    expect(savedHeight("-300")).toBeUndefined();
    expect(savedHeight("tall")).toBeUndefined();
    expect(savedHeight("")).toBeUndefined();
    expect(savedHeight("Infinity")).toBeUndefined();
  });
});

describe("maxPanelHeight", () => {
  it("leaves the chart 150 px", () => {
    expect(maxPanelHeight(900)).toBe(750);
  });

  it("is never under the smallest panel, in a short column or one not measured", () => {
    expect(maxPanelHeight(200)).toBe(120);
    expect(maxPanelHeight(0)).toBe(120);
  });
});

describe("panelHeight", () => {
  const base = { maximized: false, fills: false, minimized: false, height: 300 };

  it("is its height in pixels under the chart", () => {
    expect(panelHeight(base)).toBe("300px");
  });

  it("is the header alone when minimized", () => {
    expect(panelHeight({ ...base, minimized: true })).toBe("auto");
  });

  it("is the whole column when maximized or when it fills its place, whatever else", () => {
    expect(panelHeight({ ...base, maximized: true })).toBe("100%");
    expect(panelHeight({ ...base, fills: true })).toBe("100%");
    expect(panelHeight({ ...base, maximized: true, minimized: true })).toBe("100%");
  });
});

describe("openEditorChoices", () => {
  it("offers nothing where the editor cannot move", () => {
    expect(openEditorChoices({ canMove: false, detached: false, desktop: true })).toEqual([]);
    expect(openEditorChoices({ canMove: false, detached: true, desktop: true })).toEqual([]);
  });

  it("offers In-place alone out of its chart", () => {
    expect(openEditorChoices({ canMove: true, detached: true, desktop: true })).toEqual(["in-place"]);
    expect(openEditorChoices({ canMove: true, detached: true, desktop: false })).toEqual(["in-place"]);
  });

  it("offers a window then a tab in the desktop app, a tab alone in the web version", () => {
    expect(openEditorChoices({ canMove: true, detached: false, desktop: true })).toEqual(["window", "tab"]);
    expect(openEditorChoices({ canMove: true, detached: false, desktop: false })).toEqual(["tab"]);
  });
});

describe("savedSwitch", () => {
  it("is off until stored as 1, and stores 1 / 0", () => {
    const [on, setOn] = savedSwitch("ot:t:switch");
    expect(on()).toBe(false);
    setOn(true);
    expect(store.get("ot:t:switch")).toBe("1");
    setOn(false);
    expect(store.get("ot:t:switch")).toBe("0");
    store.set("ot:t:switch2", "1");
    expect(savedSwitch("ot:t:switch2")[0]()).toBe(true);
  });
});

describe("createPanelShell", () => {
  it("starts 275 px high, shown, not maximized", () => {
    const shell = createPanelShell(() => false);
    expect(shell.height()).toBe(275);
    expect(shell.minimized()).toBe(false);
    expect(shell.maximized()).toBe(false);
    expect(shell.styleHeight()).toBe("275px");
  });

  it("starts from the stored height and minimized state", () => {
    store.set(HEIGHT_KEY, "400");
    store.set(MINIMIZED_KEY, "1");
    const shell = createPanelShell(() => false);
    expect(shell.height()).toBe(400);
    expect(shell.minimized()).toBe(true);
    expect(shell.styleHeight()).toBe("auto");
  });

  it("stores a dragged height rounded", () => {
    const shell = createPanelShell(() => false);
    shell.setHeight(333.4);
    expect(shell.height()).toBe(333.4);
    expect(store.get(HEIGHT_KEY)).toBe("333");
  });

  it("an editor that fills its place is never minimized, though the drawer's state is kept", () => {
    store.set(MINIMIZED_KEY, "1");
    let fills = true;
    const shell = createPanelShell(() => fills);
    expect(shell.minimized()).toBe(false);
    expect(shell.styleHeight()).toBe("100%");
    fills = false;
    expect(shell.minimized()).toBe(true);
  });

  it("Minimize then Restore, saved each time", () => {
    const shell = createPanelShell(() => false);
    shell.toggleMinimized();
    expect(shell.minimized()).toBe(true);
    expect(store.get(MINIMIZED_KEY)).toBe("1");
    shell.toggleMinimized();
    expect(shell.minimized()).toBe(false);
    expect(store.get(MINIMIZED_KEY)).toBe("0");
  });

  it("Maximize then Restore, not saved", () => {
    const shell = createPanelShell(() => false);
    shell.toggleMaximized();
    expect(shell.maximized()).toBe(true);
    expect(shell.styleHeight()).toBe("100%");
    shell.toggleMaximized();
    expect(shell.maximized()).toBe(false);
    expect(shell.styleHeight()).toBe("275px");
    expect(store.has(HEIGHT_KEY)).toBe(false);
  });

  it("Maximize shows a minimized panel, and Minimize takes a maximized one down", () => {
    const shell = createPanelShell(() => false);
    shell.toggleMinimized();
    shell.toggleMaximized();
    expect(shell.minimized()).toBe(false);
    expect(shell.maximized()).toBe(true);
    shell.toggleMinimized();
    expect(shell.maximized()).toBe(false);
    expect(shell.minimized()).toBe(true);
  });

  it("the top edge drags from the current height, kept between the smallest panel and what leaves the chart 150 px", () => {
    const shell = createPanelShell(() => false);
    const start = shell.resizeStart(() => 900)!;
    expect(start.size).toBe(275);
    expect(start.clamp!(50)).toBe(120);
    expect(start.clamp!(500)).toBe(500);
    expect(start.clamp!(2000)).toBe(750);
  });

  it("no drag while minimized or maximized, and the column is not measured then", () => {
    const shell = createPanelShell(() => false);
    const measure = vi.fn(() => 900);
    shell.toggleMinimized();
    expect(shell.resizeStart(measure)).toBeNull();
    shell.toggleMaximized();
    expect(shell.resizeStart(measure)).toBeNull();
    expect(measure).not.toHaveBeenCalled();
  });
});
