/*
 * Datafeed session bars — keeps the bars of the chosen session and builds the
 * minute sizes that need it from a finer served size, anchored at each session
 * open or on the source's own grid. The history and the live bars both read
 * the buckets from here, so they agree.
 */
import type { Candle } from "../bindings";
import { localDay, localToUtc, type SessionInterval, type SessionSpec, type SymbolSessions } from "./session";
import { serverNow } from "./server-clock";

// ── Session (regular vs extended hours) ──────────────────────────────────────
// The bottom-bar RTH/ETH toggle. Provider aggregates carry NO session flag and
// are aligned on the clock, so the session comes from the symbol's own
// schedule (./session, reported by the provider per symbol):
//   • bars outside the chosen session (regular, or the extended day) are
//     dropped;
//   • when the bar size divides every session open (minutes after local
//     midnight), the provider's clock-aligned buckets already break there and
//     the filter is exact;
//   • otherwise (US 1H/2H/4H RTH: 09:30 open) the buckets straddle the open,
//     so a finer base that divides it is fetched, filtered, and re-aggregated
//     ANCHORED AT EACH SESSION INTERVAL's start (09:30, 10:30, …);
//   • a data plugin may serve no size that divides the open (hours only, 09:30
//     open, #332): its bars keep their clock grid (09:00, 10:00, …), the one
//     the open falls in kept and stamped at the open, and larger sizes are
//     built on that grid;
//   • a data plugin whose bars ignore the session opens (`barOrigin`, a broker
//     terminal: 5-minute bars at 01:00 when trading opens at 01:01, #340):
//     its bars are shown as served and the other sizes are built on its clock
//     grid, so they match the terminal's.

/** Minutes after local midnight of the open of `iv`, a session interval of `spec`. */
function openMinutes(spec: SessionSpec, iv: SessionInterval): number {
  const m = Math.round((iv.start - localToUtc(spec.timeZone, iv.day, 0)) / 60);
  return ((m % 1440) + 1440) % 1440;
}

/** Minutes after local midnight of every session open in `spec` over the
 *  week before `sec` (so day-of-week variants are seen). */
function sessionOpenMinutes(spec: SessionSpec, sec: number): number[] {
  const out = new Set<number>();
  const d = localDay(spec.timeZone, sec);
  for (let day = d - 7; day <= d; day++) for (const iv of spec.dayIntervals(day)) out.add(openMinutes(spec, iv));
  return [...out];
}

/** Base bar size (minutes) to rebuild `mins` bars anchored at the session
 *  open, or null when `served` (the symbol's served sizes) has `mins` and its
 *  buckets already break at every open. The base is the largest served size
 *  that divides `mins` and every open, else the largest served size that
 *  divides `mins` (built on its own grid, see sessionBucketStart). Every
 *  caller has checked that one divides it (isSupportedResolution, pluginBuilds). */
export function sessionBaseMinutes(spec: SessionSpec, mins: number, served: number[], onGrid = false): number | null {
  // Bars on the source's clock grid: the served size as it is, else the largest that builds it.
  if (onGrid && served.includes(mins)) return null;
  const opens = spec.always || onGrid ? [0] : sessionOpenMinutes(spec, serverNow() / 1000);
  if (served.includes(mins) && (spec.always || opens.every((m) => m % mins === 0))) return null;
  const sizes = served.filter((m) => m <= mins && mins % m === 0);
  if (sizes.length === 0) throw new Error(`no served bar size builds ${mins}-minute bars`);
  const fits = sizes.filter((m) => opens.every((o) => o % m === 0));
  return Math.max(...(fits.length ? fits : sizes));
}

/** Drop bars that start outside `spec`'s sessions; with `barSecs` (bars on
 *  the source's clock grid), keep a bar that holds an open (01:00 for 01:01). */
export function inSession(rows: Candle[], spec: SessionSpec, barSecs?: number): Candle[] {
  if (spec.always) return rows;
  return rows.filter((c) => c.time != null && holdsSession(spec, c.time as number, barSecs ?? 1));
}

/** Whether a bar of `barSecs` starting at `t` starts in, or holds the open of, one of `spec`'s sessions. */
function holdsSession(spec: SessionSpec, t: number, barSecs: number): boolean {
  if (spec.contains(t)) return true;
  const next = barSecs > 1 ? spec.currentOrNext(t, 1) : null;
  return !!next && next.start < t + barSecs;
}

/** The bars of `mins` minutes of a symbol from rows of `base` minutes (null:
 *  the rows are those bars): session-anchored, or on the source's clock grid. */
export function sessionBars(rows: Candle[], sessions: SymbolSessions, spec: SessionSpec, mins: number, base: number | null): Candle[] {
  if (sessions.barOrigin !== null) {
    if (base === null) return inSession(rows, spec, mins * 60);
    return aggregateSessionMinutes(rows, spec, mins, base, (t, step) => sessions.barGridStart(t, step));
  }
  return base === null ? inSession(rows, spec) : aggregateSessionMinutes(rows, spec, mins, base);
}

/** Start of the bucket of `stepSecs` holding time `t` of session interval `iv`
 *  of `spec`, for bars built from `baseMins` bars. Buckets run from the start
 *  of the base bar the open falls in, on the local clock: the open itself when
 *  the base divides it (09:30, 10:30), else the base bar before it (served
 *  hours, 09:30 open: 09:00, 10:00), whose bucket is stamped at the open. */
export function sessionBucketStart(spec: SessionSpec, iv: SessionInterval, t: number, stepSecs: number, baseMins: number): number {
  const anchor = iv.start - (openMinutes(spec, iv) % baseMins) * 60;
  return Math.max(iv.start, anchor + Math.floor((t - anchor) / stepSecs) * stepSecs);
}

/** Aggregate base bars of `baseMins` (time-ascending) into `targetMins`
 *  buckets ANCHORED AT THEIR SESSION INTERVAL's start (see
 *  sessionBucketStart), dropping those outside `spec`'s sessions; a base bar
 *  that starts before an open it holds belongs to that session. The last
 *  bucket of an interval may be short (15:30–16:00). Each bucket is stamped
 *  with its start, even when its first base bar is missing. `grid` gives the
 *  bucket instead, for bars on the source's clock grid. */
function aggregateSessionMinutes(
  rows: Candle[],
  spec: SessionSpec,
  targetMins: number,
  baseMins: number,
  grid?: (t: number, stepSecs: number) => number,
): Candle[] {
  const out: Candle[] = [];
  const step = targetMins * 60;
  const baseSecs = baseMins * 60;
  let curStart = NaN;
  let cur: Candle | null = null;
  for (const b of rows) {
    if (b.time == null || b.open == null || b.high == null || b.low == null || b.close == null) continue;
    const t = b.time as number;
    let iv = spec.at(t);
    if (!iv) {
      const next = spec.currentOrNext(t, 1);
      if (!next || next.start >= t + baseSecs) continue;
      iv = next;
    }
    const start = grid ? grid(t, step) : sessionBucketStart(spec, iv, t, step, baseMins);
    if (start !== curStart) {
      if (cur) out.push(cur);
      cur = { ...b, time: start };
      curStart = start;
    } else if (cur) {
      cur.high = Math.max(cur.high as number, b.high as number);
      cur.low = Math.min(cur.low as number, b.low as number);
      cur.close = b.close;
      cur.volume = (cur.volume ?? 0) + (b.volume ?? 0);
    }
  }
  if (cur) out.push(cur);
  return out;
}
