/*
 * A summary table under the chart ("Show summary info" of the Volume footprint
 * and TPO charts): a pane with one 20 px row per figure ticked in the
 * settings and one column per footprint or profile, the figures' names in the
 * price scale area (reference summary pane view: text 8-12 px fitted to the
 * columns, grid-coloured borders; "Summary info" when the pane is collapsed).
 * It is a pane owner of the IndicatorController, like a compared symbol in its
 * own pane. footprint-summary.ts and tpo-summary.ts say what the columns are.
 */
import type {
  CustomSeriesPricePlotValues,
  IChartApi,
  ICustomSeriesPaneRenderer,
  ICustomSeriesPaneView,
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesApi,
  ISeriesPrimitive,
  PaneRendererCustomData,
  SeriesType,
  Time,
} from "lightweight-charts";
import { customSeriesDefaultOptions, type CustomSeriesOptions } from "lightweight-charts";
import type { ChartTokens } from "./chart-tokens";
import { visibleBars } from "./custom-series";
import type { IndicatorLegendPlot } from "./indicators/indicator-layer";
import type { PaneOwner } from "./indicators/indicator-controller";
import { translate } from "../../i18n/translator";
import { isDarkBySum, withMedia, type DrawTarget, type MediaScope } from "./canvas-util";

const CELL_HEIGHT = 20;
const MIN_FONT = 8;
const MAX_FONT = 12;
const CELL_MARGIN = 4;
const CELL_MARGIN_COEFF = 0.1;

/** Formats the tables use. */
export type SummaryFormats = { volume: (v: number) => string; price: (v: number) => string };

/** The text and fill of a cell. */
export type SummaryCell = { text: string; bg?: string };
/** A column: its x span on the pane and one cell per row. */
export type SummaryColumn = { left: number; right: number; cells: SummaryCell[] };
/** The chart's bars as the pane has them this frame: the ones in view, and the x of any of them. */
export type SummaryView<T> = { itemAt: (i: number) => T; count: number; from: number; to: number; xOf: (i: number) => number; barSpacing: number };

type Placed<T> = T & { time: Time; value: number };

class TableView<T extends { time: Time }> implements ICustomSeriesPaneView<Time, Placed<T>, CustomSeriesOptions> {
  data: PaneRendererCustomData<Time, Placed<T>> | null = null;
  constructor(private owner: SummaryTable<T>) {}
  priceValueBuilder(): CustomSeriesPricePlotValues {
    return [0];
  }
  isWhitespace(d: Placed<T> | { time: Time }): d is { time: Time } {
    return !("value" in d);
  }
  update(data: PaneRendererCustomData<Time, Placed<T>>): void {
    this.data = data;
  }
  defaultOptions(): CustomSeriesOptions {
    return customSeriesDefaultOptions;
  }
  renderer(): ICustomSeriesPaneRenderer {
    return {
      draw: (target: DrawTarget) => {
        const data = this.data;
        if (data) withMedia(target, (s) => this.owner.drawTable(s, data));
      },
    };
  }
}

/** Row names in the price scale area. */
class TitlesPrimitive implements ISeriesPrimitive<Time> {
  constructor(private owner: { drawTitles: (s: MediaScope) => void }) {}
  priceAxisPaneViews(): readonly IPrimitivePaneView[] {
    const owner = this.owner;
    const renderer: IPrimitivePaneRenderer = {
      draw: (target) => withMedia(target as unknown as DrawTarget, (s) => owner.drawTitles(s)),
    };
    return [{ renderer: () => renderer, zOrder: () => "normal" }];
  }
}

/** `T`: what the pane's series holds for each bar. */
export abstract class SummaryTable<T extends { time: Time }> implements PaneOwner {
  private series: ISeriesApi<"Custom", Time, Placed<T>> | null = null;
  private view = new TableView<T>(this);
  private titles = new TitlesPrimitive(this);
  private paneIndex = -1;

  constructor(
    private chart: IChartApi,
    protected tokens: () => ChartTokens,
    protected formats: () => SummaryFormats,
    /** Scale of the main series ("right" or "left"): the names go on its side. */
    private scaleId: () => string,
  ) {}

  /** Names of the rows shown, in order (as written in the settings). */
  protected abstract rowNames(): string[];
  /** The columns in view, from left to right. */
  protected abstract columnsIn(view: SummaryView<T>): SummaryColumn[];

  setPaneIndex(i: number): void {
    this.paneIndex = i;
    if (this.series) return;
    this.series = this.chart.addCustomSeries(this.view as unknown as ICustomSeriesPaneView<Time, Placed<T>, CustomSeriesOptions>, {
      priceScaleId: this.scaleId(),
      lastValueVisible: false,
      priceLineVisible: false,
      priceFormat: { type: "custom", formatter: () => "" },
    }, i) as unknown as ISeriesApi<"Custom", Time, Placed<T>>;
    this.series.attachPrimitive(this.titles);
    this.syncWidth();
  }

  clear(): void {
    if (!this.series) return;
    try {
      this.series.detachPrimitive(this.titles);
      this.chart.removeSeries(this.series);
    } catch {
      /* chart disposed */
    }
    this.series = null;
  }

  firstSeries(): ISeriesApi<SeriesType> | null {
    return this.series as unknown as ISeriesApi<SeriesType> | null;
  }

  legendPlots(): IndicatorLegendPlot[] {
    return [];
  }

  /** What the bars hold now. */
  protected setBars(items: readonly T[]): void {
    this.series?.setData(items.map((it) => ({ ...it, value: 0 })) as Parameters<ISeriesApi<"Custom", Time, Placed<T>>["setData"]>[0]);
    this.syncWidth();
  }

  private names(): string[] {
    return this.rowNames().map((n) => translate(n));
  }

  /** The scale is wide enough for the names (the reference's optimal width). */
  private syncWidth(): void {
    if (!this.series || this.paneIndex < 0) return;
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return;
    ctx.font = `${MAX_FONT}px ${this.tokens().fontFamily}`;
    const w = Math.max(0, ...this.names().map((n) => ctx.measureText(n).width)) + 2 * CELL_MARGIN;
    try {
      this.chart.priceScale(this.scaleId(), this.paneIndex).applyOptions({ minimumWidth: Math.ceil(w) });
    } catch {
      /* pane not laid out yet */
    }
  }

  drawTitles({ context: ctx, mediaSize }: MediaScope): void {
    if (mediaSize.height < CELL_HEIGHT) return;
    const t = this.tokens();
    const names = this.names();
    ctx.save();
    ctx.strokeStyle = t.gridHorzColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    names.forEach((_, k) => {
      const y = (k + 1) * CELL_HEIGHT - 0.5;
      ctx.moveTo(0, y);
      ctx.lineTo(mediaSize.width, y);
    });
    ctx.stroke();
    ctx.fillStyle = isDarkBySum(t.bg) ? "#DBDBDB" : "#0F0F0F";
    ctx.font = `${MAX_FONT}px ${t.fontFamily}`;
    ctx.textBaseline = "middle";
    const right = this.scaleId() === "right";
    ctx.textAlign = right ? "left" : "right";
    names.forEach((n, k) => ctx.fillText(n, right ? CELL_MARGIN : mediaSize.width - CELL_MARGIN, k * CELL_HEIGHT + CELL_HEIGHT / 2));
    ctx.restore();
  }

  drawTable({ context: ctx, mediaSize }: MediaScope, data: PaneRendererCustomData<Time, Placed<T>>): void {
    const t = this.tokens();
    const textColor = isDarkBySum(t.bg) ? "#DBDBDB" : "#0F0F0F";
    ctx.save();
    if (mediaSize.height < CELL_HEIGHT) {
      // A collapsed pane: its name only.
      ctx.fillStyle = textColor;
      ctx.font = `13px ${t.fontFamily}`;
      ctx.textBaseline = "middle";
      ctx.fillText(translate("Summary info"), 9, mediaSize.height / 2);
      ctx.restore();
      return;
    }
    const vis = visibleBars(data);
    const rows = this.rowNames().length;
    if (!vis || !rows) {
      ctx.restore();
      return;
    }
    const columns = this.columnsIn({ itemAt: (i) => data.bars[i].originalData, count: data.bars.length, from: vis.from, to: vis.to, xOf: vis.xOf, barSpacing: data.barSpacing });
    const size = this.fitFont(ctx, columns, t.fontFamily);
    ctx.font = `${size}px ${t.fontFamily}`;
    ctx.textBaseline = "middle";
    for (const col of columns) {
      const w = col.right - col.left;
      col.cells.forEach((c, k) => {
        const y0 = k * CELL_HEIGHT;
        if (c.bg) {
          ctx.fillStyle = c.bg;
          ctx.fillRect(col.left, y0, w, CELL_HEIGHT);
        }
        ctx.fillStyle = textColor;
        if (ctx.measureText(c.text).width > w - 2 * CELL_MARGIN) {
          // Too wide: cut at the cell.
          ctx.save();
          ctx.beginPath();
          ctx.rect(col.left + CELL_MARGIN, y0, w - 2 * CELL_MARGIN, CELL_HEIGHT);
          ctx.clip();
          ctx.textAlign = "left";
          ctx.fillText(c.text, col.left + CELL_MARGIN, y0 + CELL_HEIGHT / 2);
          ctx.restore();
        } else {
          ctx.textAlign = "center";
          ctx.fillText(c.text, (col.left + col.right) / 2, y0 + CELL_HEIGHT / 2);
        }
      });
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = t.gridVertColor;
    ctx.beginPath();
    for (const col of columns) {
      ctx.moveTo(col.left + 0.5, 0);
      ctx.lineTo(col.left + 0.5, mediaSize.height);
    }
    const last = columns[columns.length - 1];
    if (last) {
      ctx.moveTo(last.right + 0.5, 0);
      ctx.lineTo(last.right + 0.5, mediaSize.height);
    }
    ctx.stroke();
    ctx.strokeStyle = t.gridHorzColor;
    ctx.beginPath();
    for (let k = 1; k <= rows; k++) {
      ctx.moveTo(0, k * CELL_HEIGHT - 0.5);
      ctx.lineTo(mediaSize.width, k * CELL_HEIGHT - 0.5);
    }
    ctx.stroke();
    ctx.restore();
  }

  /** Largest font (8-12 px) every text fits its column at, else 8 (texts are cut). */
  private fitFont(ctx: CanvasRenderingContext2D, columns: SummaryColumn[], family: string): number {
    for (let size = MAX_FONT; size > MIN_FONT; size--) {
      ctx.font = `${size}px ${family}`;
      const margin = Math.max(CELL_MARGIN, 2 * CELL_MARGIN_COEFF * size);
      // The last column may be cut by the pane edge: not counted (reference).
      const fits = columns.slice(0, -1).every((c) => c.cells.every((cell) => ctx.measureText(cell.text).width < c.right - c.left - margin));
      if (fits) return size;
    }
    return MIN_FONT;
  }
}
