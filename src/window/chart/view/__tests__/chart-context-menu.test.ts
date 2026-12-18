import { describe, expect, it, vi } from "vitest";

// The menu's icons are DOM nodes: none in this test.
vi.mock("../../ChartContextMenu", () => ({ CtxIcons: {} }));
import { buildChartContextMenu } from "../menus";
import { roundedOnSeries } from "../helpers";
import type { ISeriesApi, SeriesType } from "lightweight-charts";
import type { CtxNode } from "../../ChartContextMenu";

const noop = () => {};
const actions = {
  resetView: noop, copyPrice: noop, paste: noop, addAlert: noop, buy: noop, sell: noop, addOrder: noop,
  toggleCursorLock: noop, moveChart: noop, applyToLayout: noop, tableView: noop, objectTree: noop,
  saveTemplateAs: noop, removeDrawings: noop, removeIndicators: noop, settings: noop,
};
const ctx = {
  symbol: "AAPL", price: "346.49" as string | null, drawingCount: 0, indicatorCount: 0, cursorLockByTime: false,
  canPaste: false, canMoveChart: false, canApplyToLayout: false,
};
const ids = (nodes: CtxNode[]) => nodes.map((n) => (n.kind === "separator" ? "|" : n.id));

describe("chart context menu", () => {
  it("offers the price rows at the price under the pointer", () => {
    const nodes = buildChartContextMenu(ctx, actions);
    expect(ids(nodes).slice(0, 10)).toEqual(["reset", "|", "copy-price", "paste", "|", "alert", "buy", "sell", "order", "|"]);
    const alert = nodes.find((n) => n.kind === "item" && n.id === "alert");
    expect(alert && alert.kind === "item" && alert.label).toBe("Add alert on AAPL at 346.49…");
  });

  // An empty chart (no bars loaded) has no price: no "Copy price", alert or order rows, and no empty section.
  it("leaves the price rows out without a price", () => {
    const nodes = buildChartContextMenu({ ...ctx, price: null }, actions);
    const list = ids(nodes);
    expect(list).not.toContain("copy-price");
    expect(list).not.toContain("alert");
    expect(list).not.toContain("buy");
    expect(list).not.toContain("order");
    expect(list.slice(0, 5)).toEqual(["reset", "|", "paste", "|", "lock-cursor"]);
    expect(list.join("")).not.toContain("||");
  });
});

// The alert and the order take the pointer's price rounded to the symbol's price step (its series' formatter).
describe("menu price", () => {
  const series = (step: number, decimals: number) =>
    ({ priceFormatter: () => ({ format: (v: number) => (Math.round(v / step) * step).toFixed(decimals) }) }) as unknown as ISeriesApi<SeriesType>;
  it("rounds the pointer's price to the price step", () => {
    expect(roundedOnSeries(series(0.01, 2), 346.48838762)).toBe(346.49);
    expect(roundedOnSeries(series(0.25, 2), 5012.38)).toBe(5012.5);
    expect(roundedOnSeries(series(0.01, 2), 1234.5678)).toBe(1234.57);
  });
});
