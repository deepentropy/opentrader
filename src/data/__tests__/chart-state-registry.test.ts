import { describe, expect, it } from "vitest";
import { chartBars, chartLastPrice, chartResolution, indicatorPlotValue, registerChartState, type ChartStateProvider } from "../chart-state-registry";

const chart = (resolution: string, price: number, study?: number, loading = false): ChartStateProvider => ({
  lastPrice: () => price,
  lastBarTime: () => 0,
  indicatorLegend: () => (study === undefined ? [] : [{ id: "sma", plots: [{ index: 0, value: study }] }]) as unknown as ReturnType<ChartStateProvider["indicatorLegend"]>,
  resolution: () => resolution,
  session: () => "RTH",
  bars: () => [{ time: 1, open: price, high: price, low: price, close: price }],
  loading: () => loading,
});

describe("two charts showing the same symbol", () => {
  it("each interval's bars and study values come from its own chart", () => {
    const drop = [registerChartState("NASDAQ:AAPL", chart("5", 100, 99)), registerChartState("NASDAQ:AAPL", chart("1D", 101, 90))];
    expect(chartBars("NASDAQ:AAPL", "5", "RTH")?.[0].close).toBe(100);
    expect(chartBars("NASDAQ:AAPL", "1D", "RTH")?.[0].close).toBe(101);
    expect(chartBars("NASDAQ:AAPL", "5", "ETH")).toBeNull();
    expect(indicatorPlotValue("NASDAQ:AAPL", "sma", 0, "5", "RTH")).toBe(99);
    expect(indicatorPlotValue("NASDAQ:AAPL", "sma", 0, "1D", "RTH")).toBe(90);
    expect(indicatorPlotValue("NASDAQ:AAPL", "sma", 0, "60", "RTH")).toBeNull();
    drop.forEach((d) => d());
    expect(chartLastPrice("NASDAQ:AAPL")).toBeNull();
  });

  it("the chart left on screen still serves the symbol after the other one closes, whichever it is", () => {
    for (const closed of [0, 1]) {
      const drop = [registerChartState("NASDAQ:MSFT", chart("5", 400)), registerChartState("nasdaq:msft", chart("1D", 401))];
      expect(chartResolution("NASDAQ:MSFT")).toBe("1D");
      drop[closed]();
      expect(chartLastPrice("NASDAQ:MSFT")).toBe(closed ? 400 : 401);
      expect(chartBars("NASDAQ:MSFT", closed ? "5" : "1D", "RTH")).not.toBeNull();
      drop[1 - closed]();
    }
  });

  it("a chart still loading does not hide the bars of another one on the same interval", () => {
    const drop = [registerChartState("NASDAQ:NVDA", chart("5", 10)), registerChartState("NASDAQ:NVDA", chart("5", 11, undefined, true))];
    expect(chartBars("NASDAQ:NVDA", "5")?.[0].close).toBe(10);
    drop.forEach((d) => d());
  });
});
