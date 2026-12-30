/*
 * The pane of a chart type's summary table (summary-table.ts): it is there
 * while the table is wanted, and made again with the chart.
 */
import { createEffect, onCleanup } from "solid-js";
import type { IChartApi } from "lightweight-charts";
import { volumeFormat } from "../../../data/volume-format";
import { localNumber } from "../../../i18n/format";
import type { SummaryFormats, SummaryTable } from "../summary-table";
import { type ChartCx } from "./context";

type TableParts = [chart: IChartApi, tokens: ChartCx["currentTokens"], formats: () => SummaryFormats, scaleId: () => string];

/** The table shown, null while it is not. `id`: its id among the controller's pane owners; `made`: a new table is
 *  there and waits for its columns. */
export function createSummaryPane<P extends Pick<SummaryTable<never>, keyof SummaryTable<never>>>(
  cx: ChartCx,
  id: string,
  wanted: () => boolean,
  make: (...parts: TableParts) => P,
  made: () => void,
): () => P | null {
  let table: P | null = null;
  /** The chart the table was made on (a chart made again needs its own). */
  let tableChart: unknown = null;
  createEffect(() => {
    cx.chartReady();
    const want = wanted();
    const { controller, chart } = cx;
    if (!want || !controller || !chart) {
      if (table && controller) controller.releasePane(id);
      table = null;
      return;
    }
    if (table && tableChart === chart) return;
    tableChart = chart;
    table = make(
      chart,
      cx.currentTokens,
      () => ({
        volume: (v) => localNumber(volumeFormat(v, 0)),
        price: (v) => cx.series?.priceFormatter().format(v) ?? String(v),
      }),
      () => ((cx.series?.options() as { priceScaleId?: string } | undefined)?.priceScaleId === "left" ? "left" : "right"),
    );
    table.setPaneIndex(controller.claimPaneFor(id, table));
    made();
  });
  onCleanup(() => {
    if (table) cx.controller?.releasePane(id);
    table = null;
  });
  return () => table;
}
