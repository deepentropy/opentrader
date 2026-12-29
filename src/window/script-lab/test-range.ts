/*
 * Script Lab test data (#444): the bars a Lab chart's scripts run on, pinned to a date range so every run of the same
 * code and inputs gives the same result: no new bar enters it, and the script's clock (`timenow`) is the end of its
 * last bar instead of the computer's.
 */
import type { TestRange } from "../shell/tabs";
import { intervalSeconds } from "../../data/interval";
import { lowerBound, upperBound } from "../../data/bars/time-search";

/** The bars of `bars` (in time order) inside `range`; the same list when every bar is in it, or with no range. */
export function barsInRange<T extends { time: unknown }>(bars: T[], range: TestRange | undefined): T[] {
  if (!range || bars.length === 0) return bars;
  const a = lowerBound(bars, range.from);
  const b = upperBound(bars, range.to);
  return a === 0 && b === bars.length ? bars : bars.slice(a, b);
}

/** barsInRange that gives back the same array while its input and range are the same: the study controller tells new
 *  bars from the list's identity, so a fresh copy at each call would rerun every script again and again. A list grown
 *  or changed in place (a new or updated last bar) is cut again. */
export function rangeCut<T extends { time: unknown }>(): (bars: T[], range: TestRange | undefined) => T[] {
  let last: { bars: T[]; length: number; lastTime: unknown; from?: number; to?: number; out: T[] } | null = null;
  return (bars, range) => {
    const lastTime = bars.length ? bars[bars.length - 1].time : undefined;
    if (last && last.bars === bars && last.length === bars.length && last.lastTime === lastTime && last.from === range?.from && last.to === range?.to)
      return last.out;
    const out = barsInRange(bars, range);
    last = { bars, length: bars.length, lastTime, from: range?.from, to: range?.to, out };
    return out;
  };
}

/** The script's clock on pinned data (ms): the end of the range's last bar. */
export function pinnedNow(range: TestRange, interval: string): number {
  return (range.to + (intervalSeconds(interval) ?? 0)) * 1000;
}

/** The range of the bars a chart has loaded, up to its last closed bar: what "Pin loaded bars" pins. Null with no
 *  closed bar. */
export function loadedRange(bars: { time: unknown }[], lastForming: boolean): TestRange | null {
  const last = bars.length - (lastForming ? 2 : 1);
  if (last < 0) return null;
  return { from: bars[0].time as number, to: bars[last].time as number };
}
