/*
 * The footprint's summary table (#426, "Show summary info" → Table): one
 * column per bar, the delta cells green or red (summary-table.ts).
 */
import type { IChartApi } from "lightweight-charts";
import type { ChartTokens } from "./chart-tokens";
import type { FootprintItem, FootprintStyle, FootprintTableRow } from "./footprint";
import { FOOTPRINT_TABLE_ROWS } from "../../data/chart-properties";
import { SummaryTable, type SummaryCell, type SummaryColumn, type SummaryFormats, type SummaryView } from "./summary-table";

const POSITIVE = "#089981";
const NEGATIVE = "#F23645";

/** Pane id of the table among the controller's studies and pane owners. */
export const FOOTPRINT_SUMMARY_ID = "_footprintSummary";

/** The text and fill of each ticked row of a bar. */
function cellsOf(item: FootprintItem, prevVolume: number | undefined, rows: FootprintTableRow[], f: SummaryFormats): SummaryCell[] {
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

export class FootprintSummaryPane extends SummaryTable<FootprintItem> {
  private style: FootprintStyle;

  constructor(chart: IChartApi, tokens: () => ChartTokens, formats: () => SummaryFormats, scaleId: () => string) {
    super(chart, tokens, formats, scaleId);
    this.style = tokens().styles.volFootprint;
  }

  /** The footprints to show (the main series' items). */
  setItems(items: FootprintItem[], style: FootprintStyle): void {
    this.style = style;
    this.setBars(items);
  }

  protected rowNames(): string[] {
    return this.style.tableRows.map((r) => FOOTPRINT_TABLE_ROWS.find((t) => t.id === r)?.label ?? r);
  }

  protected columnsIn({ itemAt, count, from, to, xOf, barSpacing }: SummaryView<FootprintItem>): SummaryColumn[] {
    const sided = this.style.type === "Buy and sell" || this.style.type === "Ladder";
    const f = this.formats();
    const columns: SummaryColumn[] = [];
    for (let i = Math.max(0, from - 5); i < Math.min(count, to + 5); i++) {
      const item = itemAt(i);
      if (!item.stats) continue;
      const x = xOf(i);
      // Two-sided footprints: the bar's width; one column: from the bar to the next.
      const [left, right] = sided ? [x - barSpacing / 2, x + barSpacing / 2] : [x, x + barSpacing];
      const prev = i > 0 ? itemAt(i - 1).stats?.volume : undefined;
      columns.push({ left: Math.round(left), right: Math.round(right), cells: cellsOf(item, prev, this.style.tableRows, f) });
    }
    return columns;
  }
}
