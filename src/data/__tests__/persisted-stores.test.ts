import { beforeAll, describe, expect, it, vi } from "vitest";

// What the stores built on `persisted` read from and write to storage: their keys and stored texts are part of the
// saved state of every install.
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

/** Another window writes `key`. */
function remote(key: string, raw: string | null) {
  if (raw === null) store.delete(key);
  else store.set(key, raw);
  subs.get(key)?.(raw);
}

describe("stored settings", () => {
  beforeAll(() => {
    store.set("ot:drawing-panel-visible", "0");
    store.set("ot:plugin-toasts:position", "top-right");
    store.set("ot:link-groups", '{"Red":{"channels":{"symbol":true,"interval":true,"time":false,"dateRange":false,"replay":false},"symbol":"NASDAQ:AAPL"}}');
    store.set("ot:right-rail:layout", '{"top":["alerts","base"],"bottom":[]}');
    store.set("ot:assistant:mode", "split");
    store.set("ot:assistant:width", "500");
    store.set("ot:screener:open", "1");
    store.set("ot:screener:width", "100");
    store.set("ot:screener:placement", "bottom");
    store.set("ot:screener:height", "400");
    store.set("ot:screener:mode", "overlay");
    store.set("ot:lab:runs", '{"runs":"none"}');
  });

  it("drawing panel: 1 or 0, shown by default, followed across windows", async () => {
    const m = await import("../drawing-panel");
    expect(m.drawingPanelVisible()).toBe(false);
    m.toggleDrawingPanel();
    expect(store.get("ot:drawing-panel-visible")).toBe("1");
    remote("ot:drawing-panel-visible", "0");
    expect(m.drawingPanelVisible()).toBe(false);
    remote("ot:drawing-panel-visible", null);
    expect(m.drawingPanelVisible()).toBe(true);
  });

  it("plugin toasts: the place in plain text, the plugins' own by default", async () => {
    const m = await import("../plugin-toast-piles");
    expect(m.toastChoice()).toBe("top-right");
    m.setToastChoice("off");
    expect(store.get("ot:plugin-toasts:position")).toBe("off");
    remote("ot:plugin-toasts:position", "somewhere");
    expect(m.toastChoice()).toBe("plugin");
    remote("ot:plugin-toasts:position", "bottom-center");
    expect(m.toastChoice()).toBe("bottom-center");
  });

  it("link groups: one JSON object, empty when it is not one", async () => {
    const m = await import("../link-groups");
    expect(m.linkGroup("Red")?.symbol).toBe("NASDAQ:AAPL");
    expect(m.groupChannels("Red").interval).toBe(true);
    m.toggleGroupChannel("Red", "interval");
    expect(JSON.parse(store.get("ot:link-groups")!).Red.channels.interval).toBe(false);
    remote("ot:link-groups", "3");
    expect(m.linkGroup("Red")).toBeUndefined();
    remote("ot:link-groups", '{"Blue":{"channels":{"symbol":true}}}');
    expect(m.linkGroup("Blue")).toEqual({ channels: { symbol: true } });
  });

  it("right toolbar: the layout as JSON, the key removed by a reset", async () => {
    const m = await import("../right-rail-layout");
    const ids = ["base", "alerts"];
    expect(m.railLayout(ids)).toEqual({ top: ["alerts", "base"], bottom: [] });
    m.resetRailLayout();
    expect(store.has("ot:right-rail:layout")).toBe(false);
    expect(m.railLayout(ids)).toEqual(m.defaultLayout(ids));
    m.setRailLayout({ top: ["base"], bottom: ["alerts"] });
    expect(store.get("ot:right-rail:layout")).toBe('{"top":["base"],"bottom":["alerts"]}');
    remote("ot:right-rail:layout", '{"top":["alerts","base"],"bottom":[]}');
    expect(m.railLayout(ids).top).toEqual(["alerts", "base"]);
    remote("ot:right-rail:layout", "{broken");
    expect(m.railLayout(ids)).toEqual(m.defaultLayout(ids));
  });

  it("assistant panel: the mode in plain text, the width stored when the drag ends", async () => {
    const { assistantPanel, ASSISTANT_MIN_WIDTH } = await import("../assistant/panel");
    expect(assistantPanel.mode()).toBe("split");
    expect(assistantPanel.width()).toBe(500);
    assistantPanel.setMode("overlay");
    expect(store.get("ot:assistant:mode")).toBe("overlay");
    assistantPanel.setWidth(620.4);
    expect(assistantPanel.width()).toBe(620);
    expect(store.get("ot:assistant:width")).toBe("500");
    assistantPanel.setWidth(10, true);
    expect(store.get("ot:assistant:width")).toBe(String(ASSISTANT_MIN_WIDTH));
    // Another window's panel does not move this one.
    remote("ot:assistant:mode", "split");
    expect(assistantPanel.mode()).toBe("overlay");
  });

  it("screener panel: its six keys in plain text, only the placement followed across windows", async () => {
    const { screenerPanel } = await import("../screener-store");
    expect(screenerPanel.open()).toBe(true);
    expect(screenerPanel.placement()).toBe("bottom");
    expect(screenerPanel.height()).toBe(400);
    expect(screenerPanel.mode()).toBe("overlay");
    expect(screenerPanel.overlayWidth()).toBeNull();
    // A stored width under the minimum is not kept.
    const defaultWidth = screenerPanel.width();
    expect(defaultWidth).toBeGreaterThan(100);

    screenerPanel.setOpen(false);
    expect(store.get("ot:screener:open")).toBe("0");
    screenerPanel.setMode("split");
    expect(store.get("ot:screener:mode")).toBe("split");
    screenerPanel.setPlacement("window");
    expect(store.get("ot:screener:placement")).toBe("window");
    screenerPanel.setWidth(defaultWidth + 40.6);
    expect(screenerPanel.width()).toBe(Math.round(defaultWidth + 40.6));
    expect(store.get("ot:screener:width")).toBe("100");
    screenerPanel.setWidth(defaultWidth + 50, true);
    expect(store.get("ot:screener:width")).toBe(String(defaultWidth + 50));
    screenerPanel.setHeight(450, true);
    expect(store.get("ot:screener:height")).toBe("450");
    screenerPanel.setOverlayWidth(900, true);
    expect(store.get("ot:screener:overlay-width")).toBe("900");

    remote("ot:screener:placement", "right");
    expect(screenerPanel.placement()).toBe("right");
    remote("ot:screener:placement", null);
    expect(screenerPanel.placement()).toBe("right");
    remote("ot:screener:open", "1");
    remote("ot:screener:mode", "overlay");
    expect(screenerPanel.open()).toBe(false);
    expect(screenerPanel.mode()).toBe("split");
  });

  it("lab runs: a store of another shape starts again", async () => {
    const m = await import("../lab-runs");
    expect(m.labRuns()).toEqual([]);
    m.resetLabRuns();
    expect(store.get("ot:lab:runs")).toBe('{"runs":[],"sources":{}}');
    remote("ot:lab:runs", '{"runs":[{"id":"a","sourceHash":null}],"sources":{}}');
    expect(m.labRuns().map((r) => r.id)).toEqual(["a"]);
  });
});
