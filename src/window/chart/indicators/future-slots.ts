/*
 * Bar slots after the last bar on the symbol's trading calendar, for the times a study drawing gives after the last
 * bar (xloc.bar_time). The reference app's time scale continues after the last bar with the bars the symbol would
 * open: the next bars of the session, then the next sessions (nights, weekends and holidays skipped). A time is drawn
 * on the future bar that holds it: the count of future bars that open after the last bar and at or before the time
 * (its Pivot Points Standard ends the current period there: on a daily chart a month after 01/10/2026 is 21 bars
 * after 01/10, on a 5 minute chart the next day's open is 78 bars after the day's open).
 * The drawings use the same future bars both ways (`sessionFutureAxis`): a point placed after the last bar takes the
 * open time of its future bar, a time is drawn on the future bar that holds it.
 */
import type { FutureSlots } from "lightweight-charts-indicators/render";
import type { FutureAxis } from "lightweight-charts-drawing/runtime/coords";
import { localDay, localToUtc, type SessionInterval, type SessionSpec } from "../../../data/session";
import { intervalSeconds, parseInterval } from "../../../data/interval";
import { periodStartDay } from "../../../data/bars/chart-aggregate";

/** Days scanned at most after the last bar (a decade of pivots on a daily chart). */
const MAX_DAYS = 3700;
/** Days scanned at most before the first loaded bar (40 years of daily bars). */
const MAX_PAST_DAYS = 15000;

/** Bars of `n` seconds within the sessions ("s"), or of `n` trading days, weeks or months. */
type Slots = { unit: "s" | "D" | "W" | "M"; n: number };

/** How the bars of a chart interval ("5", "60", "10S", "1D", "D", "1W", "3M") follow each other; null when not a
 *  time interval. */
function slotsOf(interval: string): Slots | null {
  const iv = parseInterval(interval);
  if (!iv) return null;
  if (iv.unit === "day") return { unit: "D", n: iv.count };
  if (iv.unit === "week") return { unit: "W", n: iv.count };
  if (iv.unit === "month") return { unit: "M", n: iv.count };
  return { unit: "s", n: intervalSeconds(iv)! };
}

/** Start of the bar of `stepSecs` that holds a time, for a source whose bars are on its own clock grid
 *  (SymbolSessions.barGridStart, #340): its sessions' bars start on that grid, not at their opens. */
export type BarGrid = (sec: number, stepSecs: number) => number;

/** Session intervals of a day as the bars of `step` seconds fill them: from the open, or from the grid bar that holds
 *  the open. On the grid, a session that opens inside the last bar of the one before (DE40 at 4 hours: 00:02-02:15
 *  then 02:16) starts at the next bar, so no bar is counted twice. */
function barIntervals(spec: SessionSpec, step: number, grid: BarGrid | undefined): (day: number) => SessionInterval[] {
  if (!grid) return (day) => spec.dayIntervals(day);
  return (day) => {
    const out: SessionInterval[] = [];
    let next = -Infinity;
    for (const s of spec.dayIntervals(day)) {
      const start = Math.max(grid(s.start, step), next);
      if (start < s.end) out.push({ ...s, start });
      next = Math.max(next, grid(s.end - 1, step) + step);
    }
    return out;
  };
}

/** Day (days since 1970-01-01) of a bar time of the daily family. Bars of several days, weeks and months are stamped at
 *  00:00 UTC of their first trading day (chart-aggregate.ts), daily bars at its local midnight: read in the exchange's
 *  zone, a US week's Monday is the Sunday before (as view/helpers.ts barTimeZone). */
const dayOfStamp = (tz: string, sec: number) => (sec % 86400 === 0 ? sec / 86400 : localDay(tz, sec));

/** The bars of `iv` (daily and longer) on the trading days of `spec`: the first day of the bar that holds a trading day,
 *  and the time of the bar starting on a day, as the chart builds and stamps its bars. */
function dayBars(iv: Slots, spec: SessionSpec): { startOf: (day: number) => number; stamp: (day: number) => number } {
  if (iv.unit === "D" && iv.n === 1) return { startOf: (day) => day, stamp: (day) => localToUtc(spec.timeZone, day, 0) };
  const p = { unit: iv.unit === "D" ? "day" : iv.unit === "W" ? "week" : "month", n: iv.n } as const;
  return { startOf: (day) => periodStartDay(day, p, spec), stamp: (day) => day * 86400 };
}

/**
 * Slot counter of a chart: bars of `interval` in the sessions of `spec`, times in UNIX seconds (the chart's bar times:
 * intraday bars at their open, daily bars at the local midnight of their day, longer bars at 00:00 UTC of their first
 * trading day). null when the interval is not a time interval (the renderer then counts calendar time).
 */
export function sessionFutureSlots(interval: string, spec: SessionSpec, grid?: BarGrid): FutureSlots | null {
  const iv = slotsOf(interval);
  if (!iv) return null;
  const tz = spec.timeZone;
  if (iv.unit === "s") {
    const step = iv.n;
    const intervals = barIntervals(spec, step, grid);
    return (time, lastTime) => {
      let k = 0;
      const first = localDay(tz, lastTime) - 2;
      const lastDay = localDay(tz, time) + 2;
      for (let day = first; day <= lastDay && day <= first + MAX_DAYS; day++) {
        for (const s of intervals(day)) {
          if (s.end <= lastTime || s.start > time) continue;
          // bars of the last bar's session follow the last bar; a later session starts its bars at its open
          const from = s.start <= lastTime ? lastTime + step : s.start;
          const to = Math.min(time, s.end - 1);
          const base = s.start <= lastTime ? lastTime : s.start;
          if (to >= from) k += Math.floor((to - base) / step) - Math.ceil((from - base) / step) + 1;
        }
      }
      return k;
    };
  }
  // daily and longer: one bar per n trading days, weeks or months
  const { startOf } = dayBars(iv, spec);
  return (time, lastTime) => {
    const lastDay = dayOfStamp(tz, lastTime);
    const to = Math.min(dayOfStamp(tz, time), lastDay + MAX_DAYS);
    let start = startOf(lastDay);
    let k = 0;
    for (let day = lastDay + 1; day <= to; day++) {
      if (!spec.isTradingDay(day)) continue;
      const s = startOf(day);
      if (s === start) continue;
      start = s;
      k++;
    }
    return k;
  };
}

/**
 * Open time of the k-th future bar (k >= 1) after the bar opening at `lastTime`, the inverse of the slot counter:
 * the next bars of the session, then each later session's bars from its open; daily bars at the local midnight of their
 * day, longer bars at 00:00 UTC of their first trading day. null past the scanned range or when the interval is not a time interval.
 */
export function sessionFutureTime(interval: string, spec: SessionSpec, grid?: BarGrid): ((k: number, lastTime: number) => number | null) | null {
  const iv = slotsOf(interval);
  if (!iv) return null;
  const tz = spec.timeZone;
  if (iv.unit === "s") {
    const step = iv.n;
    const intervals = barIntervals(spec, step, grid);
    return (k, lastTime) => {
      if (!(k >= 1)) return null;
      let left = k;
      const first = localDay(tz, lastTime) - 2;
      for (let day = first; day <= first + MAX_DAYS; day++) {
        for (const s of intervals(day)) {
          if (s.end <= lastTime) continue;
          const from = s.start <= lastTime ? lastTime + step : s.start;
          const base = s.start <= lastTime ? lastTime : s.start;
          if (from > s.end - 1) continue;
          // bars opening in [from, s.end)
          const n = Math.floor((s.end - 1 - base) / step) - Math.ceil((from - base) / step) + 1;
          if (left <= n) return base + (Math.ceil((from - base) / step) + left - 1) * step;
          left -= n;
        }
      }
      return null;
    };
  }
  const { startOf, stamp } = dayBars(iv, spec);
  return (k, lastTime) => {
    if (!(k >= 1)) return null;
    const lastDay = dayOfStamp(tz, lastTime);
    let start = startOf(lastDay);
    let n = 0;
    for (let day = lastDay + 1; day <= lastDay + MAX_DAYS; day++) {
      if (!spec.isTradingDay(day)) continue;
      const s = startOf(day);
      if (s === start) continue;
      start = s;
      if (++n === k) return stamp(s);
    }
    return null;
  };
}

/**
 * Open times of the next `count` future bars after the bar opening at `lastTime` (fewer past the scanned range), in one
 * pass over the calendar: what `sessionFutureTime` gives for k = 1..count. The time scale's bars after the last bar.
 */
export function sessionFutureTimes(interval: string, spec: SessionSpec, lastTime: number, count: number, grid?: BarGrid): number[] {
  const iv = slotsOf(interval);
  if (!iv || !(count > 0)) return [];
  const tz = spec.timeZone;
  const out: number[] = [];
  if (iv.unit === "s") {
    const step = iv.n;
    const intervals = barIntervals(spec, step, grid);
    const first = localDay(tz, lastTime) - 2;
    for (let day = first; day <= first + MAX_DAYS; day++) {
      for (const s of intervals(day)) {
        if (s.end <= lastTime) continue;
        const base = s.start <= lastTime ? lastTime : s.start;
        const from = s.start <= lastTime ? lastTime + step : s.start;
        for (let t = base + Math.ceil((from - base) / step) * step; t < s.end; t += step) {
          out.push(t);
          if (out.length === count) return out;
        }
      }
    }
    return out;
  }
  const { startOf, stamp } = dayBars(iv, spec);
  const lastDay = dayOfStamp(tz, lastTime);
  let start = startOf(lastDay);
  for (let day = lastDay + 1; day <= lastDay + MAX_PAST_DAYS; day++) {
    if (!spec.isTradingDay(day)) continue;
    const s = startOf(day);
    if (s === start) continue;
    start = s;
    out.push(stamp(s));
    if (out.length === count) break;
  }
  return out;
}

/** Remembers a two-argument count (the drawings ask for the same points on every frame). */
function memo(f: (a: number, b: number) => number): (a: number, b: number) => number {
  const cache = new Map<string, number>();
  return (a, b) => {
    const key = `${a}|${b}`;
    let v = cache.get(key);
    if (v === undefined) {
      if (cache.size > 2000) cache.clear();
      v = f(a, b);
      cache.set(key, v);
    }
    return v;
  };
}

/**
 * Where a time sits when the drawings look for the bar that holds it (`FutureAxis.timeKey`). The reference opens a
 * daily bar at the regular session open (a point drawn on a daily chart is stored at 09:30 New York for a US stock), so
 * the local midnight of a trading day (the chart's daily bar time) stands for that open; any other time for itself.
 * Measured on the reference: a 14/10 05:00 pre-market point is drawn on the 13/10 daily bar, a point drawn on the
 * 12/10 daily bar on the 12/10 09:30 bar of an intraday chart (regular or extended hours).
 */
export function dayOpenKey(regular: SessionSpec): (time: number) => number {
  const tz = regular.timeZone;
  return (time) => {
    const day = localDay(tz, time);
    if (localToUtc(tz, day, 0) !== time) return time;
    return regular.dayBounds(day)?.start ?? time;
  };
}

/**
 * Bars of a chart around its loaded bars for the drawings: after the last bar both ways (time -> bar, bar -> open
 * time), before the first bar the same on the bars the symbol had, and the time key of the bar that holds a time (the
 * last bar opening at or before it, a gap between sessions included: measured on the reference, a 05:00 or 18:00 point
 * of an extended-hours chart is drawn on the 15:55 bar of a regular-hours 5 minute chart). null when the interval is
 * not a time interval (the drawings then count calendar time). `regular` = the symbol's regular session (daily bars
 * open at its open), `spec` = the chart's session.
 */
export function sessionFutureAxis(interval: string, spec: SessionSpec, regular: SessionSpec = spec, grid?: BarGrid): FutureAxis | null {
  const iv = slotsOf(interval);
  const slots = sessionFutureSlots(interval, spec, grid);
  const time = sessionFutureTime(interval, spec, grid);
  if (!iv || !slots || !time) return null;
  const tz = spec.timeZone;
  const timeKey = dayOpenKey(regular);
  if (iv.unit === "s") {
    const step = iv.n;
    const intervals = barIntervals(spec, step, grid);
    /** Bars opening strictly after `lo` and before `hi`. */
    const opensBetween = (lo: number, hi: number) => {
      let n = 0;
      const last = localDay(tz, hi) + 1;
      for (let day = Math.max(localDay(tz, lo) - 1, last - MAX_PAST_DAYS); day <= last; day++) {
        for (const s of intervals(day)) {
          const top = Math.min(s.end, hi);
          if (top <= s.start || s.end <= lo) continue;
          const jMin = lo < s.start ? 0 : Math.floor((lo - s.start) / step) + 1;
          const jMax = Math.ceil((top - s.start) / step) - 1;
          if (jMax >= jMin) n += jMax - jMin + 1;
        }
      }
      return n;
    };
    /** A point placed on a weekly or monthly chart after its last bar is at 00:00 UTC of a day, the evening before in
     *  a zone west of UTC: it stands for that day. A time a bar can open at is that bar's. */
    const dayStart = (t: number) => (t % 86400 === 0 && !spec.at(t) ? localToUtc(tz, t / 86400, 0) : t);
    return {
      slots: (t, last) => slots(timeKey(dayStart(t)), last),
      time,
      // the bar that holds the time, then every bar opening after it and before the first bar
      pastSlots: memo((t, first) => 1 + opensBetween(timeKey(t), first)),
      pastTime: (k, first) => {
        if (!(k >= 1)) return null;
        let left = k;
        const d0 = localDay(tz, first) + 1;
        for (let day = d0; day >= d0 - MAX_PAST_DAYS; day--) {
          const ivs = intervals(day);
          for (let i = ivs.length - 1; i >= 0; i--) {
            const s = ivs[i];
            const top = Math.min(s.end, first);
            if (top <= s.start) continue;
            const n = Math.ceil((top - s.start) / step); // bars opening in [s.start, top)
            if (left <= n) return s.start + (n - left) * step;
            left -= n;
          }
        }
        return null;
      },
      timeKey,
    };
  }
  const daily = iv.unit === "D" && iv.n === 1;
  // daily and longer: a time is on the daily bar whose regular open is at or before it
  const open = (day: number) => regular.dayBounds(day)?.start ?? localToUtc(tz, day, 0);
  /** Trading day of the daily bar that holds a time. */
  const holderDay = (t: number) => {
    // a bar of several days, weeks or months before the first one, by its own stamp
    if (!daily && t % 86400 === 0) return t / 86400;
    const k = timeKey(t);
    const d0 = localDay(tz, k);
    for (let day = d0; day >= d0 - 30; day--) if (spec.isTradingDay(day) && open(day) <= k) return day;
    return d0;
  };
  const { startOf, stamp } = dayBars(iv, spec);
  return {
    // after the last bar: the calendar day of the time (measured on the reference for #60: a time before the
    // regular open of a future day counts that day); the holding-bar rule applies to the loaded bars and before them
    slots: memo(slots),
    time,
    pastSlots: memo((t, first) => {
      const from = holderDay(t);
      const firstDay = dayOfStamp(tz, first);
      let start = startOf(from);
      let k = 0;
      for (let day = Math.max(from + 1, firstDay - MAX_PAST_DAYS); day <= firstDay; day++) {
        if (!spec.isTradingDay(day)) continue;
        const s = startOf(day);
        if (s === start) continue;
        start = s;
        k++;
      }
      return Math.max(1, k);
    }),
    pastTime: (k, first) => {
      if (!(k >= 1)) return null;
      const firstDay = dayOfStamp(tz, first);
      let start = startOf(firstDay);
      let n = 0;
      for (let day = firstDay - 1; day >= firstDay - MAX_PAST_DAYS; day--) {
        if (!spec.isTradingDay(day)) continue;
        const s = startOf(day);
        if (s === start) continue;
        start = s;
        if (++n === k) return stamp(s);
      }
      return null;
    },
    timeKey,
  };
}
