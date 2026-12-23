/*
 * A chart's saved view: its visible range in bar indexes. They only mean something on the bars they were saved on:
 * another symbol or interval (a page link, a chart changed before its bars came), or another number of loaded bars,
 * has other dates there. A view saved at the newest bar is a distance to that bar.
 */
import { MIN_VISIBLE_BARS } from "./view/helpers";

export type SavedView = {
  from: number;
  to: number;
  /** Index of the last bar (price-based types: of the last item) when it was saved. */
  last?: number;
  barSpacing?: number;
  rightOffset?: number;
  /** The series it was saved on (viewSeries); absent: saved by an earlier version. */
  series?: string;
};

/** The series a view is saved on. */
export const viewSeries = (symbol: string | undefined, interval: string | undefined, session: string | undefined): string =>
  `${symbol ?? ""} ${interval ?? "1D"} ${session ?? "RTH"}`;

/** The range to show of a saved view on the bars of `series`, from index `first` to `last` (`bricks`: a price-based
 *  type, whose item count moves with the data); null: the default view. */
export function restoredView(saved: SavedView | undefined, series: string, first: number | null, last: number | null, bricks: boolean): { from: number; to: number } | null {
  // Narrower than MIN_VISIBLE_BARS: the 1-bar collapse the old sync path could persist, not a user choice.
  if (!saved || first === null || last === null || saved.to - saved.from < MIN_VISIBLE_BARS) return null;
  // An earlier version kept the distance to the last bar only.
  const was = saved.last ?? (saved.rightOffset !== undefined ? saved.to - saved.rightOffset : null);
  const atNewest = was !== null && saved.to >= was - 0.5;
  if (!atNewest && saved.series !== undefined && saved.series !== series) return null;
  const shift = was !== null && (atNewest || (bricks && saved.last !== undefined)) ? last - was : 0;
  const from = saved.from + shift;
  const to = saved.to + shift;
  // Fewer than MIN_VISIBLE_BARS of the bars in it (a shorter history, a view past the last bar).
  return Math.min(to, last) - Math.max(from, first) + 1 >= MIN_VISIBLE_BARS ? { from, to } : null;
}
