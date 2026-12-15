import type { IChartApi, PaneSize } from "lightweight-charts";

/** Width of the chart's left or right price axis, 0 while it is not built: the chart throws "Value is null" when the
 *  axis is switched on but its widget comes with the next layout (a scale moved to that side, panes rebuilt). */
export function priceAxisWidth(chart: IChartApi, side: "left" | "right"): number {
  try {
    return chart.priceScale(side).width();
  } catch {
    return 0;
  }
}

/** Size of a chart pane, 0 × 0 while it does not exist: the chart throws "Value is undefined" for an index past its
 *  panes (the main series or a compared symbol moved to a pane the next layout builds, a pane being removed). */
export function paneSizeOf(chart: IChartApi, index: number): PaneSize {
  try {
    return chart.paneSize(index);
  } catch {
    return { width: 0, height: 0 };
  }
}
