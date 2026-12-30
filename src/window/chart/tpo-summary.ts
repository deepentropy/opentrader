/*
 * The TPO chart's summary table (#472, "Show summary info"): one column per
 * profile, as wide as the profile (summary-table.ts).
 */
import type { Time } from "lightweight-charts";
import { TPO_SUMMARY_ROWS } from "../../data/chart-properties";
import type { TpoDraw } from "./profiles/tpo-engine";
import { tpoSummary, type TpoSummaryRow } from "./profiles/chart-profile";
import { SummaryTable, type SummaryColumn, type SummaryFormats, type SummaryView } from "./summary-table";

/** Pane id of the table among the controller's studies and pane owners. */
export const TPO_SUMMARY_ID = "_tpoSummary";

function cellText(row: TpoSummaryRow, value: number | null, f: SummaryFormats): string {
  if (value === null) return "—";
  switch (row) {
    case "volume": return f.volume(value);
    case "total":
    case "above":
    case "below":
    case "rotation": return String(value);
    default: return f.price(value);
  }
}

export class TpoSummaryPane extends SummaryTable<{ time: Time }> {
  private rows: TpoSummaryRow[] = [];
  private profiles: { i0: number; i1: number; figures: ReturnType<typeof tpoSummary> }[] = [];

  /** The profiles to show, on the chart's bars. */
  setProfiles(times: readonly number[], profiles: TpoDraw["profiles"], rows: TpoSummaryRow[]): void {
    this.rows = rows;
    this.profiles = profiles.map((p) => ({ i0: p.i0, i1: p.i1, figures: tpoSummary(p) }));
    this.setBars(times.map((time) => ({ time: time as unknown as Time })));
  }

  protected rowNames(): string[] {
    return TPO_SUMMARY_ROWS.filter((r) => this.rows.includes(r.id)).map((r) => r.label);
  }

  protected columnsIn({ from, to, xOf, barSpacing }: SummaryView<{ time: Time }>): SummaryColumn[] {
    const f = this.formats();
    return this.profiles
      .filter((p) => p.i1 >= from && p.i0 < to)
      .map((p) => ({
        left: Math.round(xOf(p.i0) - barSpacing / 2),
        right: Math.round(xOf(p.i1) + barSpacing / 2),
        cells: this.rows.map((r) => ({ text: cellText(r, p.figures[r], f) })),
      }));
  }
}
