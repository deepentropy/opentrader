/*
 * The footprint's summary table (#426, "Show summary info" → Table): a pane
 * under the chart with one column per bar and one 20 px row per figure ticked
 * in the settings, the figures' names in the price scale area (reference
 * summary pane view: rows 20 px, text 8-12 px fitted to the columns, delta
 * cells green or red, grid-coloured borders; "Summary info" when the pane is
 * collapsed). It is a pane owner of the IndicatorController, like a compared
 * symbol in its own pane.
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
import type { FootprintItem, FootprintStyle, FootprintTableRow } from "./footprint";
import type { IndicatorLegendPlot } from "./indicators/indicator-layer";
import type { PaneOwner } from "./indicators/indicator-controller";
import { FOOTPRINT_TABLE_ROWS } from "../../data/chart-properties";
import { translate } from "../../i18n/translator";

type MediaScope = { context: CanvasRenderingContext2D; mediaSize: { width: number; height: number } };
type DrawTarget = Parameters<ICustomSeriesPaneRenderer["draw"]>[0];

const CELL_HEIGHT = 20;
const MIN_FONT = 8;
const MAX_FONT = 12;
const CELL_MARGIN = 4;
const CELL_MARGIN_COEFF = 0.1;
const POSITIVE = "#089981";
const NEGATIVE = "#F23645";

/** Pane id of the table among the controller's studies and pane owners. */
export const FOOTPRINT_SUMMARY_ID = "_footprintSummary";

type Item = FootprintItem & { value: number };

/** Formats the table uses: volumes, and prices (percentages and deltas, as the reference). */
export type SummaryFormats = { volume: (v: number) => string; price: (v: number) => string };

function useMedia(target: DrawTarget, fn: (s: MediaScope) => void): void {
  (target as unknown as { useMediaCoordinateSpace: (h: (s: MediaScope) => void) => void }).useMediaCoordinateSpace(fn);
}

function isDark(color: string): boolean {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color.trim());
  if (!m) return true;
  return parseInt(m[1], 16) + parseInt(m[2], 16) + parseInt(m[3], 16) < 384;
}

/** The text and fill of each ticked row of a bar. */
function cellsOf(item: Item, prevVolume: number | undefined, rows: FootprintTableRow[], f: SummaryFormats): { text: string; bg?: string }[] {
  const s = item.stats!;
  const signed = (v: number) => ({ text: f.price(v), bg: v >= 0 ? POSITIVE : NEGATIVE });
  return rows.map((r) => {
    switch (r) {
      case "volume": return { text: f.volume(s.volume) };
      case "volumeChange": return { text: prevVolume ? f.price(((s.volume - prevVolume) / prevVolume) * 100) : "—" };
      case "buy": return { text: f.volume(s.buy) };
      case "buyPct": return { text: f.price((s.buy / s.volume) * 100) };
      case "sell": return { text: f.volume(s.sell) };
      case "sellPct": return { text: f.price((s.sell / s.volume) * 100) };
      case "delta": return signed(s.delta);
      case "deltaPct": return signed((s.delta / s.volume) * 100);
      case "minDelta": return signed(s.minDelta);
      case "maxDelta": return signed(s.maxDelta);
      case "sessionCvd": return { text: f.volume(s.sessionCvd) };
      case "poc": return { text: f.price(s.poc) };
      case "hlRange": return { text: f.price(s.hlRange) };
    }
  });
}

class TableView implements ICustomSeriesPaneView<Time, Item, CustomSeriesOptions> {
  data: PaneRendererCustomData<Time, Item> | null = null;
  constructor(private owner: FootprintSummaryPane) {}
  priceValueBuilder(): CustomSeriesPricePlotValues {
    return [0];
  }
  isWhitespace(d: Item | { time: Time }): d is { time: Time } {
    return !("value" in d);
  }
  update(data: PaneRendererCustomData<Time, Item>): void {
    this.data = data;
  }
  defaultOptions(): CustomSeriesOptions {
    return customSeriesDefaultOptions;
  }
  renderer(): ICustomSeriesPaneRenderer {
    return {
      draw: (target: DrawTarget) => {
        const data = this.data;
        if (data) useMedia(target, (s) => this.owner.drawTable(s, data));
      },
      update: (data: PaneRendererCustomData<Time, Item>) => {
        this.data = data;
      },
    } as ICustomSeriesPaneRenderer & { update: (d: PaneRendererCustomData<Time, Item>) => void };
  }
}

/** Row names in the price scale area. */
class TitlesPrimitive implements ISeriesPrimitive<Time> {
  constructor(private owner: FootprintSummaryPane) {}
  priceAxisPaneViews(): readonly IPrimitivePaneView[] {
    const owner = this.owner;
    const renderer: IPrimitivePaneRenderer = {
      draw: (target) => useMedia(target as unknown as DrawTarget, (s) => owner.drawTitles(s)),
    };
    return [{ renderer: () => renderer, zOrder: () => "normal" }];
  }
}

export class FootprintSummaryPane implements PaneOwner {
  private series: ISeriesApi<"Custom", Time, Item> | null = null;
  private view = new TableView(this);
  private titles = new TitlesPrimitive(this);
  private style: FootprintStyle;
  private paneIndex = -1;

  constructor(
    private chart: IChartApi,
    private tokens: () => ChartTokens,
    private formats: () => SummaryFormats,
    /** Scale of the main series ("right" or "left"): the names go on its side. */
    private scaleId: () => string,
  ) {
    this.style = tokens().styles.volFootprint;
  }

  setPaneIndex(i: number): void {
    this.paneIndex = i;
    if (this.series) return;
    this.series = this.chart.addCustomSeries(this.view, {
      priceScaleId: this.scaleId(),
      lastValueVisible: false,
      priceLineVisible: false,
      priceFormat: { type: "custom", formatter: () => "" },
    }, i) as ISeriesApi<"Custom", Time, Item>;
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
    return this.series as ISeriesApi<SeriesType> | null;
  }

  legendPlots(): IndicatorLegendPlot[] {
    return [];
  }

  /** The footprints to show (the main series' items). */
  setItems(items: FootprintItem[], style: FootprintStyle): void {
    this.style = style;
    this.series?.setData(items.map((it) => ({ ...it, value: 0 })));
    this.syncWidth();
  }

  /** Names shown, in order. */
  private rowNames(): string[] {
    return this.style.tableRows.map((r) => translate(FOOTPRINT_TABLE_ROWS.find((t) => t.id === r)?.label ?? r));
  }

  /** The scale is wide enough for the names (the reference's optimal width). */
  private syncWidth(): void {
    if (!this.series || this.paneIndex < 0) return;
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return;
    ctx.font = `${MAX_FONT}px ${this.tokens().fontFamily}`;
    const w = Math.max(0, ...this.rowNames().map((n) => ctx.measureText(n).width)) + 2 * CELL_MARGIN;
    try {
      this.chart.priceScale(this.scaleId(), this.paneIndex).applyOptions({ minimumWidth: Math.ceil(w) });
    } catch {
      /* pane not laid out yet */
    }
  }

  drawTitles({ context: ctx, mediaSize }: MediaScope): void {
    if (mediaSize.height < CELL_HEIGHT) return;
    const t = this.tokens();
    const names = this.rowNames();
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
    ctx.fillStyle = isDark(t.bg) ? "#DBDBDB" : "#0F0F0F";
    ctx.font = `${MAX_FONT}px ${t.fontFamily}`;
    ctx.textBaseline = "middle";
    const right = this.scaleId() === "right";
    ctx.textAlign = right ? "left" : "right";
    names.forEach((n, k) => ctx.fillText(n, right ? CELL_MARGIN : mediaSize.width - CELL_MARGIN, k * CELL_HEIGHT + CELL_HEIGHT / 2));
    ctx.restore();
  }

  drawTable({ context: ctx, mediaSize }: MediaScope, data: PaneRendererCustomData<Time, Item>): void {
    const t = this.tokens();
    const textColor = isDark(t.bg) ? "#DBDBDB" : "#0F0F0F";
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
    const r = data.visibleRange;
    const rows = this.style.tableRows;
    if (!r || r.to <= r.from || !rows.length) {
      ctx.restore();
      return;
    }
    const a = data.bars[r.from];
    const xOf = (i: number) => a.x + (data.bars[i].time - a.time) * data.barSpacing;
    const sided = this.style.type === "Buy and sell" || this.style.type === "Ladder";
    const f = this.formats();
    const from = Math.max(0, r.from - 5);
    const to = Math.min(data.bars.length, r.to + 5);
    const columns: { left: number; right: number; cells: { text: string; bg?: string }[] }[] = [];
    for (let i = from; i < to; i++) {
      const item = data.bars[i].originalData;
      if (!item.stats) continue;
      const x = xOf(i);
      // Two-sided footprints: the bar's width; one column: from the bar to the next.
      const [left, right] = sided ? [x - data.barSpacing / 2, x + data.barSpacing / 2] : [x, x + data.barSpacing];
      const prev = i > 0 ? data.bars[i - 1].originalData.stats?.volume : undefined;
      columns.push({ left: Math.round(left), right: Math.round(right), cells: cellsOf(item, prev, rows, f) });
    }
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
    for (let k = 1; k <= rows.length; k++) {
      ctx.moveTo(0, k * CELL_HEIGHT - 0.5);
      ctx.lineTo(mediaSize.width, k * CELL_HEIGHT - 0.5);
    }
    ctx.stroke();
    ctx.restore();
  }

  /** Largest font (8-12 px) every text fits its column at, else 8 (texts are cut). */
  private fitFont(ctx: CanvasRenderingContext2D, columns: { left: number; right: number; cells: { text: string }[] }[], family: string): number {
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
