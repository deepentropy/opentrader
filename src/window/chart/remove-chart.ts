import type { IChartApi } from "lightweight-charts";

/**
 * Removes a chart once the code running now has returned. The chart library calls our code while it draws (price
 * formatters, primitives, size callbacks); a removal started from inside such a call tears the chart down under the
 * draw still in progress, which then fails ("Object is disposed", "Value is null").
 */
export function removeChart(chart: IChartApi | null | undefined): void {
  if (!chart) return;
  queueMicrotask(() => chart.remove());
}
