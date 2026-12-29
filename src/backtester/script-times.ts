/**
 * The times of a script run: a script reads daily, weekly and monthly bars at the open of their trading day, the chart
 * keeps its own bar times, so the bars go to the script on its times and its output comes back on the chart's.
 */
import type { ChartContext } from 'oakscriptjs/script';
import { isPackedSeries } from 'lightweight-charts-indicators/helpers';
import { SessionSpec } from '../data/session/spec';
import { localDay, localToUtc } from '../data/session/zone';
import type { Bar } from './types';

/**
 * The bars as a Pine script sees them: a daily, weekly or monthly bar is stamped at the open of its trading day's
 * regular session in the symbol's exchange zone (US equities: 09:30 New York, as the reference app's bars), not at
 * local midnight as the datafeed stamps them. Other bars (and bars not at local midnight) are unchanged. Only the
 * times the script reads change; the broker and the report keep the chart's bar times.
 */
export function scriptBars(bars: Bar[], chart: ChartContext | undefined): Bar[] {
  if (!chart?.timeframe || !/^\d*[DWM]$/i.test(chart.timeframe)) return bars;
  const tz = chart.timezone;
  const regular = chart.regularSession ?? chart.session;
  if (!tz || !regular) return bars;
  // With its corrections and holidays, a special session off the weekly calendar opens its own day.
  const spec = typeof regular === 'string'
    ? new SessionSpec(tz, regular)
    : new SessionSpec(tz, regular.session, [regular.holidays ?? ''].flat().join(','), regular.corrections ?? '');
  if (spec.always) return bars;
  return bars.map((b) => {
    const day = localDay(tz, b.time);
    if (localToUtc(tz, day, 0) !== b.time) return b;
    const open = spec.dayBounds(day)?.start;
    return open === undefined || open === b.time ? b : { ...b, time: open };
  });
}

/** The script's output back on the chart's bar times: every `time`, `time1`, `time2`... number in it (plots, candles,
 *  markers, bar / background colors, arrows, labels, lines, boxes, linefills, polylines, and the result fields of a
 *  library indicator such as the pivots of a zigzag). A time after the last bar (a drawing on a future bar) keeps its
 *  distance from the last bar. In place; an object reached twice (the lines of a linefill) moves once. */
export function restoreTimes(result: unknown, seen: Bar[], bars: Bar[]): void {
  const at = chartTimeOf(seen, bars);
  const done = new Set<object>();
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object' || done.has(node)) return;
    done.add(node);
    if (Array.isArray(node)) {
      // A packed list (lightweight-charts-indicators) reads each point as a new object: the point is written back.
      const packed = isPackedSeries(node);
      for (let i = 0; i < node.length; i++) {
        const item = node[i];
        walk(item);
        if (packed && item !== undefined) node[i] = item;
      }
      return;
    }
    const obj = node as Record<string, unknown>;
    for (const k in obj) {
      const v = obj[k];
      if (typeof v === 'number') {
        if (TIME_KEY.test(k)) obj[k] = at(v);
      } else if (v && typeof v === 'object') walk(v);
    }
  };
  walk(result);
}
const TIME_KEY = /^time\d*$/;

/** The chart time of a time the script saw (see restoreTimes). */
function chartTimeOf(seen: Bar[], bars: Bar[]): (t: number) => number {
  const back = new Map<number, number>();
  seen.forEach((b, i) => back.set(b.time, bars[i].time));
  const lastSeen = seen.length ? seen[seen.length - 1].time : NaN;
  const lastBar = bars.length ? bars[bars.length - 1].time : NaN;
  return (t) => back.get(t) ?? (t > lastSeen ? lastBar + (t - lastSeen) : t);
}

/** restoreTimes on a copy: the result of a live run shares its points with the next update's (which compares them
 *  with a full run's), so they keep the script's times. An object reached twice is copied once. `kept`: the copies
 *  of the plots' points made before, taken again for the same points (a live update copies the new points only; a
 *  resumed run gives its unchanged points again as the same objects). */
export function withChartTimes<T>(result: T, seen: Bar[], bars: Bar[], kept?: WeakMap<object, object>): T {
  const at = chartTimeOf(seen, bars);
  const copies = new Map<object, unknown>();
  const point = (p: unknown): unknown => {
    if (!kept || !p || typeof p !== 'object') return copy(p);
    let c = kept.get(p);
    if (!c) kept.set(p, (c = copy(p) as object));
    return c;
  };
  const copy = (node: unknown, plots = false): unknown => {
    if (!node || typeof node !== 'object') return node;
    const done = copies.get(node);
    if (done) return done;
    if (Array.isArray(node)) {
      const out: unknown[] = [];
      copies.set(node, out);
      for (const item of node) out.push(copy(item));
      return out;
    }
    const out: Record<string, unknown> = {};
    copies.set(node, out);
    const obj = node as Record<string, unknown>;
    for (const k in obj) {
      const v = obj[k];
      if (typeof v === 'number' && TIME_KEY.test(k)) out[k] = at(v);
      else if (plots && Array.isArray(v)) out[k] = v.map(point);
      else out[k] = copy(v, !plots && k === 'plots' && node === result);
    }
    return out;
  };
  return copy(result) as T;
}
