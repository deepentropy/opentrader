/*
 * Which studies of a chart keep their runs (user-scripts.ts, strategy-entries.ts): the ones it has, hidden or not.
 */
import { describe, expect, it, vi } from "vitest";
import { createRoot, createSignal } from "solid-js";

// The browser build: effects run.
vi.mock("solid-js", async () => await import(/* @vite-ignore */ "solid-js/dist/solid.js" as string));

const released = vi.hoisted(() => [] as [string, string[]][]);
vi.mock("../../indicators/user-scripts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../indicators/user-scripts")>()),
  releaseUserScriptRuns: (chart: string, studies: string[]) => released.push([chart, [...studies]]),
}));
// No page here: no style is read from it.
vi.mock("../../chart-tokens", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../chart-tokens")>()),
  readChartTokens: () => ({ bg: "#000000" }),
}));

import { createStudySync } from "../study-sync";
import { paneReads, type ChartCx } from "../context";

describe("runs of a chart's studies", () => {
  it("hidden studies keep theirs, removed ones do not", async () => {
    const [hidden, setHidden] = createSignal(false);
    const [ids, setIds] = createSignal(["user:a", "rsi"]);
    const synced: string[][] = [];
    const noop = () => {};
    const controller = new Proxy({}, { get: (_t, name) => (name === "sync" ? (list: string[]) => synced.push([...list]) : noop) });
    const props = { get indicators() { return ids(); }, get indicatorsHidden() { return hidden(); }, symbol: "NASDAQ:AAPL", interval: "5" };
    const cx = {
      paneId: 7,
      props,
      ...paneReads(props as ChartCx["props"]),
      appearance: () => ({}),
      chartReady: () => 1,
      shownSeries: () => null,
      controller,
      appliedSeriesPane: null,
      setPaneEpoch: noop,
      refreshPaneBoxes: noop,
      refreshIndicatorLegend: noop,
      applyStrategyMarkers: noop,
    } as unknown as ChartCx;
    const dispose = createRoot((d) => {
      createStudySync(cx);
      return d;
    });
    const last = () => released[released.length - 1];
    expect(last()).toEqual(["7", ["user:a", "rsi"]]);
    setHidden(true);
    expect(synced[synced.length - 1]).toEqual([]);
    expect(last()).toEqual(["7", ["user:a", "rsi"]]);
    setHidden(false);
    setIds(["rsi"]);
    expect(last()).toEqual(["7", ["rsi"]]);
    dispose();
  });
});
