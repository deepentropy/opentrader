import { chartWeekday, durationText } from "../../i18n/format";
/*
 * Chart legend statuses (the status pill next to the symbol title) and what
 * their popup says, as the reference app 3.4.1 (FullTooltipsPopup): one
 * section per status, an icon, a coloured title, a text (description, then
 * the countdown in bold) and, for the market status, the session timeline of
 * the exchange day with the exchange time zone.
 *
 * The popup component (LegendStatusPopup.tsx) renders these; only
 * `pillStatus` reads the session cache.
 */
import type { SymbolSessions } from "../../data/session";
import { cachedSymbolSessions, localDay, localToUtc, weekdayOf, zoneOffsetFinder } from "../../data/session";
import { zoneCity } from "../../data/symbol-info";
import { translateWith } from "../../i18n/translator";
import { serverNow } from "../../data/server-clock";

export type MarketStatusKind = "open" | "pre" | "post" | "closed" | "holiday";

/** Market-status pill items (small icons; colours from the dark theme). */
export const STATUS_ITEMS: Record<MarketStatusKind, { title: string; color: string; overlay: string; path: string }> = {
  open: { title: "Market open", color: "#42bda8", overlay: "#22ab9433", path: "M9 5a4 4 0 1 1 0 8 4 4 0 0 1 0-8" },
  pre: { title: "Pre-market", color: "#ff9100", overlay: "#ff980033", path: "M9 7.2a3.48 3.48 0 0 1 3.22 4.8 7 7 0 0 0-6.44 0A3.47 3.47 0 0 1 9 7.2M4.4 8.59l-.33 1.24L2 9.27l.33-1.24zm11.6.68-2.06.56-.34-1.24 2.07-.56zM7.55 5.94l-1.17.55-.9-1.94L6.64 4zm4.97-1.4-.9 1.94-1.17-.54.9-1.94z" },
  post: { title: "Post-market", color: "#82b1ff", overlay: "#448aff33", path: "M12.57 5.5h-.07a3.5 3.5 0 1 0 .07 7A4.98 4.98 0 0 1 4 9a5 5 0 0 1 8.57-3.5" },
  closed: { title: "Market closed", color: "#b8b8b8", overlay: "#b8b8b833", path: "M12 7a2 2 0 1 1 0 4H6a2 2 0 1 1 0-4z" },
  // Holiday: the closed colours, its own icon (a sun of dots).
  holiday: {
    title: "Holiday",
    color: "#b8b8b8",
    overlay: "#b8b8b833",
    path: "M6.7 9a2.3 2.3 0 1 0 4.6 0a2.3 2.3 0 1 0 -4.6 0M12.65 9a.95.95 0 1 0 1.9 0a.95.95 0 1 0 -1.9 0M11.3 12.25a.95.95 0 1 0 1.9 0a.95.95 0 1 0 -1.9 0M8.05 13.6a.95.95 0 1 0 1.9 0a.95.95 0 1 0 -1.9 0M4.8 12.25a.95.95 0 1 0 1.9 0a.95.95 0 1 0 -1.9 0M3.45 9a.95.95 0 1 0 1.9 0a.95.95 0 1 0 -1.9 0M4.8 5.75a.95.95 0 1 0 1.9 0a.95.95 0 1 0 -1.9 0M8.05 4.4a.95.95 0 1 0 1.9 0a.95.95 0 1 0 -1.9 0M11.3 5.75a.95.95 0 1 0 1.9 0a.95.95 0 1 0 -1.9 0",
  },
};

/** The legend pill's status: a weekday with no session reads "Holiday". */
export function pillStatus(symbol: string | undefined, status: "open" | "pre" | "post" | "closed", sec = serverNow() / 1000): MarketStatusKind {
  if (status !== "closed" || !symbol) return status;
  const s = cachedSymbolSessions(symbol);
  return s ? marketStatusAt(s, sec) : status;
}

/** Popup title, title colour (theme variable) and description per status (reference strings). */
export const MARKET_STATUS_TEXT: Record<MarketStatusKind, { title: string; color: string; description: string }> = {
  open: { title: "Market open", color: "var(--color-content-primary-success-bold)", description: "All's well — market is open." },
  pre: { title: "Pre-market", color: "var(--color-content-primary-warning-extra-bold)", description: "Morning. Market is open for pre-market trading." },
  post: { title: "Post-market", color: "var(--color-content-primary-accent-extra-bold)", description: "Evening. Market is open for post-market trading." },
  closed: { title: "Market closed", color: "var(--color-content-primary-neutral-semi-bold)", description: "Time for a walk — this market is closed." },
  holiday: { title: "Holiday", color: "var(--color-content-primary-neutral-semi-bold)", description: "Market is currently on holiday. Lucky them." },
};

/** Replay sections: the title is "Replay mode" in every state. */
export const REPLAY_STATUS_TEXT = {
  select: { title: "Replay mode", color: "var(--color-content-primary-neutral-normal)", text: "Select your start point." },
  on: { title: "Replay mode", color: "var(--color-content-secondary-accent)", text: "You're in Replay mode. You're in Replay mode. You're in Replay mode." },
} as const;

/** Market status at `sec`, with a holiday (a weekday with no session) told
 *  apart from a plain close. */
export function marketStatusAt(s: SymbolSessions, sec: number): MarketStatusKind {
  const st = s.status(sec);
  if (st !== "closed") return st;
  const day = localDay(s.timeZone, sec);
  const wd = weekdayOf(day);
  if (wd >= 2 && wd <= 6 && !s.extended.isTradingDay(day)) return "holiday";
  return "closed";
}

/** The bold countdown of the market status ("It'll close in 3 hours and 12
 *  minutes."), null when no next change is known. */
export function countdownText(s: SymbolSessions, sec: number): string | null {
  const kind = marketStatusAt(s, sec);
  const left = (to: number | undefined | null) => (to == null ? null : durationText(to - sec));
  if (kind === "open") {
    const end = s.regular.at(sec)?.end;
    if (end == null) return null;
    const toPost = s.postmarket?.contains(end) ?? false;
    return translateWith(toPost ? "It'll go to post-market trading in {0}." : "It'll close in {0}.", left(end) as string);
  }
  if (kind === "pre") {
    const next = s.regular.currentOrNext(sec)?.start;
    return next == null ? null : translateWith("It’ll open fully in {0}.", left(next) as string);
  }
  if (kind === "post") {
    const end = s.postmarket?.at(sec)?.end;
    return end == null ? null : translateWith("It'll close in {0}.", left(end) as string);
  }
  const reg = s.regular.currentOrNext(sec)?.start ?? null;
  const pre = s.premarket?.currentOrNext(sec)?.start ?? null;
  if (pre !== null && (reg === null || pre <= reg)) return translateWith("It'll open for pre-market trading in {0}.", left(pre) as string);
  return reg === null ? null : translateWith("It'll open in {0}.", left(reg) as string);
}


export type TimelineType = "pre" | "open" | "post" | "closed";

/** A coloured part of the day bar, in fractions of the exchange day. */
export type TimelineSegment = {
  type: TimelineType;
  from: number;
  to: number;
  /** Rounded left / right end (a session bound, or the day's first / last closed part). */
  start: boolean;
  end: boolean;
  /** Hover tooltip: the part's title (in its colour) and its whole span,
   *  "09:30 — 16:00"; a closed part runs from the previous session's end to
   *  the next one's start ("Fri 20:00 — Mon 04:00" over a day or more). */
  tip: { title: string; time: string };
};

/** One day row of the session bar. */
export type TimelineDay = {
  /** "Wed" (shown uppercase). */
  weekday: string;
  /** The day of the given time (full colours; the others are dimmed). */
  active: boolean;
  segments: TimelineSegment[];
};

export type Timeline = {
  /** The day of the given time (its weekday and parts, as in `days`). */
  weekday: string;
  segments: TimelineSegment[];
  /** The rows shown: that day alone, or Sunday to Saturday of its week. */
  days: TimelineDay[];
  /** Current time, fraction of the day. */
  now: number;
  /** Time labels under the current part: its bounds, left / width in
   *  fractions; `alignEnds` when the part is wide enough (> 12 %). */
  marks: { left: number; width: number; titles: string[]; alignEnds: boolean } | null;
  /** "Exchange timezone: New York (UTC-4)". */
  zone: string;
};

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** The short name of a weekday (`weekdayOf`: 1 Sunday … 7 Saturday) in the interface language, without its dot:
 *  "Mon", "Di", "mar", "火". */
const weekdayAt = (wd: number) => chartWeekday(WEEKDAYS[wd - 1]).replace(/\.$/, "");
export const TIMELINE_TITLE: Record<TimelineType, string> = { open: "Market open", pre: "Pre-market", post: "Post-market", closed: "Market closed" };

/** "UTC-4", "UTC+5:30", "UTC". */
export function utcOffsetText(offsetSec: number): string {
  if (offsetSec === 0) return "UTC";
  const sign = offsetSec > 0 ? "+" : "-";
  const m = Math.round(Math.abs(offsetSec) / 60);
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `UTC${sign}${h}${mm ? `:${String(mm).padStart(2, "0")}` : ""}`;
}

/** The exchange time zone as the reference app titles it: "New York (UTC-4)",
 *  "Kolkata (UTC+5:30)", and "UTC" alone for UTC. */
export function zoneTitle(timeZone: string, sec: number): string {
  if (/^(Etc\/)?(UTC|GMT)$/i.test(timeZone)) return "UTC";
  return `${zoneCity(timeZone)} (${utcOffsetText(zoneOffsetFinder(timeZone)(sec))})`;
}

/** "09:30"; 1440 minutes is "24:00" (a day's end). */
function hm(minutes: number): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/** A trading part (pre / open / post) or a closed gap, in UNIX seconds. */
type Span = { type: TimelineType; start: number; end: number };

/** Pre / open / post parts of trading day `day`: the extended session split
 *  by the regular one (before the first open = pre-market, after = post). */
function tradingDaySpans(s: SymbolSessions, day: number): Span[] {
  const reg = s.regular.dayIntervals(day);
  const ext = s.extended.dayIntervals(day);
  const open = reg.length ? reg[0].start : Infinity;
  const gap = (start: number, end: number): Span => ({ type: end <= open ? "pre" : "post", start, end });
  const out: Span[] = [];
  for (const e of ext.length ? ext : reg) {
    let at = e.start;
    for (const r of reg) {
      if (r.end <= at || r.start >= e.end) continue;
      if (r.start > at) out.push(gap(at, r.start));
      out.push({ type: "open", start: Math.max(at, r.start), end: Math.min(e.end, r.end) });
      at = Math.min(e.end, r.end);
    }
    if (at < e.end) out.push(gap(at, e.end));
  }
  return out;
}

/** Days searched around the shown day for the closed gaps' ends (a long holiday break). */
const GAP_SEARCH_DAYS = 14;

/** The session bar of the exchange day containing `sec`, as the reference
 *  app draws it: trading parts of the sessions overlapping the day (an
 *  overnight session shows on both days it spans), closed parts between.
 *  `week`: a row per day from Sunday to Saturday of that day's week (the
 *  symbol info dialog's "All sessions"), the time marks still the day's. */
export function sessionTimeline(s: SymbolSessions, sec: number, week = false): Timeline {
  const tz = s.timeZone;
  const offset = zoneOffsetFinder(tz);
  const day = localDay(tz, sec);
  const firstDay = week ? day - (weekdayOf(day) - 1) : day;
  const lastDay = week ? firstDay + 6 : day;
  // Wall-clock minutes of `t` from local midnight of `d` (24:00 = 1440).
  const wall = (t: number, d: number) => Math.round((t + offset(t)) / 60) - d * 1440;
  // "09:30 — 16:00"; with weekdays once the span reaches a day.
  const spanText = (a: number, b: number) => {
    const da = localDay(tz, a);
    const db = localDay(tz, b - 60);
    const ma = wall(a, da);
    const mb = wall(b - 60, db) + 1;
    const len = (db - da) * 1440 + mb - ma;
    if (len < 1440 || (len === 1440 && ma === 0)) return `${hm(ma)} — ${hm(mb)}`;
    return `${weekdayAt(weekdayOf(da))} ${hm(ma)} — ${weekdayAt(weekdayOf(db))} ${hm(mb)}`;
  };

  // Trading parts around the day, closed gaps between them.
  const trading: Span[] = [];
  for (let d = firstDay - GAP_SEARCH_DAYS; d <= lastDay + GAP_SEARCH_DAYS; d++) trading.push(...tradingDaySpans(s, d));
  trading.sort((a, b) => a.start - b.start);
  const spans: Span[] = [];
  let prevEnd = -Infinity;
  for (const t of trading) {
    if (t.start > prevEnd) spans.push({ type: "closed", start: prevEnd, end: t.start });
    spans.push(t);
    prevEnd = Math.max(prevEnd, t.end);
  }
  spans.push({ type: "closed", start: prevEnd, end: Infinity });

  // The parts of local day `d`, in fractions of it.
  const dayView = (d: number) => {
    const midnight = localToUtc(tz, d, 0);
    const nextMidnight = localToUtc(tz, d + 1, 0);
    const daySec = Math.max(60, nextMidnight - midnight);
    const shown = spans.filter((p) => p.end > midnight && p.start < nextMidnight);
    const frac = (t: number) => (Math.min(nextMidnight, Math.max(midnight, t)) - midnight) / daySec;
    const last = shown.length - 1;
    const segments: TimelineSegment[] = shown.map((p, i) => {
      const closed = p.type === "closed";
      const a = Number.isFinite(p.start) ? p.start : midnight;
      const b = Number.isFinite(p.end) ? p.end : nextMidnight;
      return {
        type: p.type,
        from: frac(p.start),
        to: frac(p.end),
        start: p.start >= midnight || (i === 0 && closed),
        end: p.end <= nextMidnight || (i === last && closed),
        tip: { title: TIMELINE_TITLE[p.type], time: spanText(a, b) },
      };
    });
    return { midnight, nextMidnight, daySec, shown, frac, segments };
  };

  const days: TimelineDay[] = [];
  for (let d = firstDay; d <= lastDay; d++) {
    days.push({ weekday: weekdayAt(weekdayOf(d)), active: d === day, segments: d === day ? [] : dayView(d).segments });
  }
  const { midnight, nextMidnight, daySec, shown, frac, segments } = dayView(day);
  days[day - firstDay].segments = segments;

  const now = Math.max(0, Math.min(1, (sec - midnight) / daySec));
  // The labels of the current part: its session bounds (both ends of a closed part).
  const cur = shown.find((p) => frac(p.start) <= now && frac(p.end) >= now);
  let marks: Timeline["marks"] = null;
  if (cur) {
    const pts: number[] = [];
    if (cur.start >= midnight || cur.type === "closed") pts.push(Math.max(midnight, cur.start));
    if (cur.end <= nextMidnight || cur.type === "closed") pts.push(Math.min(nextMidnight, cur.end));
    if (pts.length) {
      const width = pts.length === 2 ? frac(pts[1]) - frac(pts[0]) : 0;
      marks = { left: frac(pts[0]), width, titles: pts.map((t) => hm(wall(t, day))), alignEnds: width * 100 > 12 };
    }
  }
  return {
    weekday: weekdayAt(weekdayOf(day)),
    segments,
    days,
    now,
    marks,
    zone: `Exchange timezone: ${zoneTitle(tz, sec)}`,
  };
}

/** What the legend's footprint status shows (a Volume footprint chart). */
export type LegendFootprint = {
  /** Intervals of the data feeding the footprints, finest first ("1T": ticks); empty: none finer than the chart's. */
  intervals: string[];
  ticks: boolean;
  incomplete: boolean;
  /** Tick-based calculation: on, and whether it can be switched on here. */
  tickData: boolean;
  ticksSupported: boolean;
  symbol: string;
};

/** Footprint status icon: a candle with volume cells on its sides. */
export const FOOTPRINT_ICON = "M8.5 3h1v12h-1zM4 5h3.5v2H4zM10.5 6H14v2h-3.5zM5 9h2.5v2H5zM10.5 10H13v2h-2.5z";
/** Warning status icon (incomplete data): a triangle with an exclamation mark. */
export const WARNING_ICON = "M9 2.5 1.5 15.5h15zm-.75 5h1.5v4h-1.5zm0 5h1.5V14h-1.5z";

/** Footprint status popup texts (reference strings): the side of the volume from bar or tick price moves. */
export const FOOTPRINT_STATUS_TEXT = {
  title: "Up/down price volume",
  bars: "Volume direction is based on price movement. Bars closing above the open count as buys, below — as sells. If the close equals the open, the bar is compared to the previous close. If those are equal too, it keeps the previous bar's direction. The first bar counts as a buy.",
  ticks: "Volume direction is based on price movement between ticks. Trades above the previous price count as buys, below — as sells. Trades at an unchanged price keep the previous direction. The first tick counts as a buy.",
  tickCalculation: "Tick-based calculation",
  tickTooltip: "Recalculates the latest footprints using tick data. This improves the classification of volume as buys and sells. Available on intervals of 1D and lower.",
  incompleteTitle: "Incomplete tick data",
} as const;
