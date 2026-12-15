/*
 * Imported bar series (#266): "LOCAL:<NAME>" symbols whose bars come from
 * CSV files the user imported, not from the market-data server. The desktop
 * app keeps them in its data folder (`local_series_*` commands); the web
 * version keeps them for the browser session only (src/web/tauri-core.ts).
 *
 * The datafeed routes a local symbol here for its bars, session, reference
 * data and quote, so charts, studies, scripts, the strategy tester and bar
 * replay read it like any symbol, with no connection. A series has no live
 * data. It holds one file of bars per bar size (#431): a few weeks of minute
 * bars and years of daily or monthly bars under one symbol. An interval is
 * built from the files that can build it (a 5-minute file: 5, 10, 15…
 * minutes and every daily interval; a monthly file: months), the coarsest
 * first: where it has no bars, the finer ones fill in. A daily chart shows the
 * daily file's years, then the days the minute bars build after them.
 *
 * A series trades in its trading hours (#450): those the user set, else those
 * its intraday bars show. Its future bars (the empty area after the last bar)
 * follow them, and the intraday bars built from finer ones start at their
 * open. Bars outside them stay on the chart.
 */
import { createSignal } from "solid-js";
import * as kv from "./kv";
import { persisted } from "./persisted";
import { listen, emit } from "@tauri-apps/api/event";
import { commands, type Candle, type LocalSeries, type LocalSource, type SymbolSession, type TickerInfo } from "../bindings";
import type { Snapshot } from "./datafeed-rest";
import { localDay, localToUtc } from "./session/zone";
import { weekdayOf } from "./session/spec";
import { parseBarsCsv, ROW, SERIES_NAME, type ParsedBars } from "./local-series-csv";
import { emitAppEvent } from "./app-events";
import { forgetSymbolSessions } from "./session/symbol-sessions";
import { intervalSeconds, parseInterval } from "./interval";

export type { LocalSeries, LocalSource } from "../bindings";

/** A series: its files (one per bar size) and what they make together. */
export type LocalSeriesInfo = {
  name: string;
  /** The last imported file's that has one. */
  description: string;
  /** Zone of the series' days and sessions: the last imported file's. */
  timezone: string;
  /** Finest bar size. */
  base: string;
  /** Finest price grid of its files. */
  pricescale: number;
  /** A file has volume. */
  hasVolume: boolean;
  /** Bars of every file, and the first / last bar time (UNIX seconds). */
  bars: number;
  first: number;
  last: number;
  /** Its files, finest bar size first. */
  timeframes: LocalSeries[];
};

/** Exchange part of an imported series' symbol. */
export const LOCAL_EXCHANGE = "LOCAL";

/** True for an imported series' symbol ("LOCAL:BTC_DEV"). */
export function isLocalSymbol(symbol: string | null | undefined): boolean {
  return !!symbol && /^LOCAL:/i.test(symbol.trim());
}

/** Symbol of a series name. */
export function localSymbol(name: string): string {
  return `${LOCAL_EXCHANGE}:${name}`;
}

function nameOf(symbol: string): string {
  return symbol.trim().replace(/^LOCAL:/i, "").toUpperCase();
}

/** What a bar size is: seconds or minutes ("intraday", its length in
 *  seconds), a day, a week or a month. */
type Size = { kind: "intraday"; sec: number } | { kind: "day" | "week" | "month" };

function sizeOf(base: string): Size | null {
  const iv = parseInterval(base);
  if (!iv) return null;
  if (iv.unit === "day" || iv.unit === "week" || iv.unit === "month") return iv.count === 1 ? { kind: iv.unit } : null;
  const sec = intervalSeconds(iv);
  return sec ? { kind: "intraday", sec } : null;
}

/** Bar length in seconds, to order bar sizes (a month: 30 days). */
const lengthOf = (base: string) => intervalSeconds(base) ?? Infinity;

/** The series of the stored files: each name's files together. */
export function groupSeries(files: LocalSeries[]): LocalSeriesInfo[] {
  const byName = new Map<string, LocalSeries[]>();
  for (const f of files) byName.set(f.name, [...(byName.get(f.name) ?? []), f]);
  return [...byName.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, tf]) => {
      tf.sort((a, b) => lengthOf(a.base) - lengthOf(b.base));
      const recent = [...tf].sort((a, b) => (b.imported ?? 0) - (a.imported ?? 0));
      return {
        name,
        description: recent.find((f) => f.description)?.description ?? "",
        timezone: recent[0].timezone,
        base: tf[0].base,
        pricescale: Math.max(...tf.map((f) => f.pricescale)),
        hasVolume: tf.some((f) => f.hasVolume),
        bars: tf.reduce((n, f) => n + f.bars, 0),
        first: Math.min(...tf.map((f) => f.first ?? Infinity)),
        last: Math.max(...tf.map((f) => f.last ?? -Infinity)),
        timeframes: tf,
      };
    });
}

const [list, setList] = createSignal<LocalSeriesInfo[]>([]);
let loaded: Promise<void> | null = null;
/** Bars of each file ("NAME@BASE"), read once per run. */
const barsCache = new Map<string, Promise<Candle[]>>();
/** Daily bars of each series, from its files. */
const dailyCache = new Map<string, Promise<Candle[]>>();

/** The imported series (reactive; loaded on first use). */
export function localSeriesList(): LocalSeriesInfo[] {
  void ensureLoaded();
  return list();
}

function ensureLoaded(): Promise<void> {
  loaded ??= reload();
  return loaded;
}

async function reload(): Promise<void> {
  const r = await commands.localSeriesList();
  if (r.status === "error") {
    loaded = null;
    throw new Error(r.error);
  }
  setList(groupSeries(r.data));
}

/** The description of a local symbol's series, when known (reactive). */
export function localSeriesMeta(symbol: string | null | undefined): LocalSeriesInfo | undefined {
  if (!isLocalSymbol(symbol)) return undefined;
  const name = nameOf(symbol!);
  return localSeriesList().find((s) => s.name === name);
}

async function metaOf(symbol: string): Promise<LocalSeriesInfo> {
  await ensureLoaded();
  const name = nameOf(symbol);
  const meta = list().find((s) => s.name === name);
  if (!meta) throw new Error(`No imported series named ${name}`);
  return meta;
}

/** Whether a file of bar size `base` builds bars of `resolution`: an intraday
 *  file the intraday sizes it divides and every daily interval, a daily file
 *  the daily intervals, a weekly file weeks, a monthly file months. */
function builds(base: string, resolution: string): boolean {
  const from = sizeOf(base);
  const iv = parseInterval(resolution);
  if (!from || !iv) return false;
  if (iv.unit === "week" || iv.unit === "month") return from.kind === "intraday" || from.kind === "day" || from.kind === iv.unit;
  if (iv.unit === "day") return from.kind === "intraday" || from.kind === "day";
  const sec = intervalSeconds(iv);
  return from.kind === "intraday" && !!sec && sec % from.sec === 0;
}

/** Whether a local symbol has bars on `resolution`: one of its files builds
 *  them. Unknown series (not loaded yet): true, so a restored chart keeps its
 *  interval. */
export function localServesResolution(symbol: string, resolution: string): boolean {
  if (!parseInterval(resolution)) return false;
  const meta = localSeriesMeta(symbol);
  return !meta || meta.timeframes.some((f) => builds(f.base, resolution));
}

function toCandles(rows: ArrayLike<number | null>): Candle[] {
  const out: Candle[] = new Array(Math.floor(rows.length / ROW));
  for (let i = 0, j = 0; j < out.length; i += ROW, j++) {
    out[j] = { time: rows[i], open: rows[i + 1], high: rows[i + 2], low: rows[i + 3], close: rows[i + 4], volume: rows[i + 5] };
  }
  return out;
}

/** The bars of one file of a series. */
function fileBars(name: string, base: string): Promise<Candle[]> {
  const key = `${name}@${base}`;
  let p = barsCache.get(key);
  if (!p) {
    p = commands.localSeriesRead(name, base).then((r) => {
      if (r.status === "error") throw new Error(r.error);
      return toCandles(r.data);
    });
    p.catch(() => barsCache.delete(key));
    barsCache.set(key, p);
  }
  return p;
}

/** Bars of `step` seconds from finer time-ascending bars, each bucket
 *  starting at a multiple of `step` from the open (`open`: seconds after
 *  the local midnight; 09:15 gives 09:15, 10:15… for hours), and none
 *  before its local midnight. */
function bucketBars(bars: Candle[], step: number, timeZone: string, open = 0): Candle[] {
  const offset = open % step;
  const out: Candle[] = [];
  let cur: Candle | null = null;
  let curStart = NaN;
  for (const b of bars) {
    const t = b.time as number;
    const start =
      step >= 86400
        ? localToUtc(timeZone, localDay(timeZone, t), 0)
        : (() => {
            const midnight = localToUtc(timeZone, localDay(timeZone, t), 0);
            return Math.max(midnight, midnight + offset + Math.floor((t - midnight - offset) / step) * step);
          })();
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

/**
 * One series of bars from several, the coarsest file's first: each takes the
 * periods outside the spans of the ones before it (`periodOf`: a bar's period;
 * its time when none is given), so that a period holds one file's bars. Each
 * input is time-ascending; so is the result.
 */
export function mergeCoverage(parts: Candle[][], periodOf: (sec: number) => number = (t) => t): Candle[] {
  const spans: [number, number][] = [];
  const out: Candle[] = [];
  for (const bars of parts) {
    if (bars.length === 0) continue;
    for (const b of bars) {
      const k = periodOf(b.time as number);
      if (!spans.some(([lo, hi]) => k >= lo && k <= hi)) out.push(b);
    }
    spans.push([periodOf(bars[0].time as number), periodOf(bars[bars.length - 1].time as number)]);
  }
  return spans.length > 1 ? out.sort((a, b) => (a.time as number) - (b.time as number)) : out;
}

/** Daily bars of a local symbol: its daily file's, and the days its intraday
 *  files build (one per day in the series' time zone, stamped at its local
 *  midnight) where the coarser files have none. Empty for a series of weekly
 *  or monthly files only. */
export function localDailyBars(symbol: string): Promise<Candle[]> {
  const name = nameOf(symbol);
  let p = dailyCache.get(name);
  if (!p) {
    p = metaOf(symbol).then(async (meta) => {
      const files = meta.timeframes.filter((f) => builds(f.base, "1D")).reverse();
      const parts = await Promise.all(
        files.map(async (f) => {
          const bars = await fileBars(name, f.base);
          return sizeOf(f.base)?.kind === "day" ? bars : bucketBars(bars, 86400, meta.timezone);
        }),
      );
      return mergeCoverage(parts);
    });
    p.catch(() => dailyCache.delete(name));
    dailyCache.set(name, p);
  }
  return p;
}

/** The bars weeks or months are built from: the weekly or monthly file's own
 *  bars, then the daily bars (localDailyBars) of the periods it has none of.
 *  `periodOf` gives the start of the week or month of a bar. */
export async function localPeriodBars(symbol: string, unit: "week" | "month", periodOf: (sec: number) => number): Promise<Candle[]> {
  const meta = await metaOf(symbol);
  const own = meta.timeframes.find((f) => sizeOf(f.base)?.kind === unit);
  const daily = await localDailyBars(symbol);
  if (!own) return daily;
  return mergeCoverage([await fileBars(meta.name, own.base), daily], periodOf);
}

/** Intraday bars of a local symbol on `resolution` (seconds or minutes), from
 *  the files that build them, the coarsest first; empty when none does. */
export async function localIntradayBars(symbol: string, resolution: string): Promise<Candle[]> {
  const meta = await metaOf(symbol);
  const step = intervalSeconds(resolution);
  if (!step) return [];
  const open = openSeconds(await hoursOf(meta));
  const files = meta.timeframes.filter((f) => sizeOf(f.base)?.kind === "intraday" && builds(f.base, resolution)).reverse();
  const parts = await Promise.all(
    files.map(async (f) => {
      const bars = await fileBars(meta.name, f.base);
      return lengthOf(f.base) === step ? bars : bucketBars(bars, step, meta.timezone, open);
    }),
  );
  return mergeCoverage(parts);
}

/** First index of time-ascending `bars` at or after `sec`. */
function lowerBound(bars: Candle[], sec: number): number {
  let lo = 0;
  let hi = bars.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((bars[mid].time as number) < sec) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Of a local symbol's bars on an interval (the daily ones for the daily
 *  family), those before `beforeSec` over about `spanDays` trading days, for
 *  bar replay's windows; the chart itself loads the whole series at once. */
export function localBarsBefore(bars: Candle[], beforeSec: number, spanDays: number): Candle[] {
  // Trading days to calendar days, with room for holidays.
  const from = beforeSec - Math.ceil((spanDays * 7) / 5 + 3) * 86400;
  return bars.slice(lowerBound(bars, from), lowerBound(bars, beforeSec));
}

/** "YYYYMMDD" of a local day number. */
function dateText(day: number): string {
  return new Date(day * 86400000).toISOString().slice(0, 10).replace(/-/g, "");
}

/** Trading days of a series from its daily bars: in its trading hours (all
 *  day by default) in its time zone, on the weekdays that have bars ("24x7"
 *  when every weekday has, all day), and none on
 *  such a weekday without a bar between its first and last bar. A period of a
 *  higher timeframe (request.security, time_close) then ends on its last bar,
 *  as for a symbol with an exchange calendar, and not on a weekend the series
 *  never trades (#303). */
export function localTradingDays(dailyTimes: number[], timeZone: string, hours = ALL_DAY): { session: string; holidays: string } {
  const days = dailyTimes.map((t) => localDay(timeZone, t));
  const weekdays = [...new Set(days.map(weekdayOf))].sort();
  if (days.length === 0) return { session: hours === ALL_DAY ? "24x7" : `${hours}:1234567`, holidays: "" };
  const session = weekdays.length === 7 && hours === ALL_DAY ? "24x7" : `${hours}:${weekdays.join("")}`;
  const traded = new Set(days);
  const open = new Set(weekdays);
  const holidays: string[] = [];
  for (let d = days[0] + 1; d < days[days.length - 1]; d++) {
    if (!traded.has(d) && open.has(weekdayOf(d))) holidays.push(dateText(d));
  }
  return { session, holidays: holidays.join(",") };
}

/** A local series trades in its trading hours in its time zone, on the days
 *  of its bars (localTradingDays); its price grid is its files' finest. */
export async function localSession(symbol: string): Promise<SymbolSession> {
  const [meta, daily] = await Promise.all([metaOf(symbol), localDailyBars(symbol)]);
  const { session, holidays } = localTradingDays(
    daily.map((b) => b.time as number),
    meta.timezone,
    await hoursOf(meta),
  );
  return {
    timezone: meta.timezone,
    session,
    subsessions: [{ id: "regular", description: "Regular Trading Hours", session, corrections: "" }],
    holidays,
    corrections: "",
    pricescale: meta.pricescale,
    minmov: 1,
    variableTickSize: "",
    intervals: [],
  };
}

export async function localTickerInfo(symbol: string): Promise<TickerInfo> {
  const meta = await metaOf(symbol);
  return {
    ticker: meta.name,
    name: meta.description || meta.name,
    exchange: LOCAL_EXCHANGE,
    industry: null,
    sector: null,
    currency: null,
    description: meta.description || null,
    homepageUrl: null,
    totalEmployees: null,
    marketCap: null,
    figi: null,
    symbolType: null,
    securityType: null,
    iconUrl: null,
    sharesOutstanding: null,
    root: null,
    isin: null,
    baseCurrency: null,
    country: null,
    currentContract: null,
    expiration: null,
    volumeType: null,
    closed: null,
  };
}

/** Last daily bar of a local symbol (its weekly or monthly file's for a
 *  series without daily bars) and its change from the bar before. */
export async function localSnapshot(symbol: string): Promise<Snapshot> {
  const meta = await metaOf(symbol);
  let daily = await localDailyBars(symbol);
  if (daily.length === 0 && meta.timeframes.length > 0) daily = await fileBars(meta.name, meta.timeframes[0].base);
  const last = daily[daily.length - 1];
  if (!last) throw new Error("no bar");
  const prev = daily.length > 1 ? daily[daily.length - 2] : last;
  const change = (last.close as number) - (prev.close as number);
  return {
    ticker: meta.name,
    last: last.close as number,
    change,
    changePercent: prev.close ? (change / Math.abs(prev.close)) * 100 : 0,
    dayHigh: last.high as number,
    dayLow: last.low as number,
    dayVolume: last.volume as number,
    extChangePercent: null,
    source: "prev",
    updatedMs: (last.time as number) * 1000,
  };
}

export type ImportResult = { series: LocalSeries; skipped: number };

/** Read a CSV file into the series `name`: its bars of the file's bar size,
 *  replacing the series' bars of that size (its other bar sizes stay).
 *  Throws with a message for the user. */
export async function importLocalSeries(opts: {
  name: string;
  /** The file's text, or its bars already read (in `timeZone`). */
  csv: string | ParsedBars;
  timeZone: string;
  description?: string;
  /** Price grid to use instead of the file's decimals (a Pine Seeds symbol_info). */
  pricescale?: number;
  /** The synced folder's file it comes from (#267); none: imported by hand. */
  source?: LocalSource | null;
  /** A batch of files: the caller tells the app once, after the last one
   *  (localSeriesChanged), instead of after each. */
  deferRefresh?: boolean;
}): Promise<ImportResult> {
  const name = opts.name.trim().toUpperCase();
  if (!SERIES_NAME.test(name)) throw new Error("A name is 1 to 42 characters: A-Z, 0-9, '.', '_' or '-'.");
  const parsed = typeof opts.csv === "string" ? parseBarsCsv(opts.csv, opts.timeZone) : opts.csv;
  const n = parsed.rows.length / ROW;
  const series: LocalSeries = {
    name,
    description: opts.description?.trim() ?? "",
    timezone: opts.timeZone,
    base: parsed.base,
    pricescale: opts.pricescale ?? parsed.pricescale,
    hasVolume: parsed.hasVolume,
    bars: n,
    first: parsed.rows[0],
    last: parsed.rows[(n - 1) * ROW],
    imported: Date.now(),
    source: opts.source ?? null,
  };
  const r = await commands.localSeriesSave(series, parsed.rows);
  if (r.status === "error") throw new Error(r.error);
  if (!opts.deferRefresh) await localSeriesChanged([name]);
  return { series, skipped: parsed.skipped };
}

/** Remove a series, or one bar size of it (`base`). `deferRefresh`: see
 *  importLocalSeries. */
export async function deleteLocalSeries(name: string, opts: { base?: string; deferRefresh?: boolean } = {}): Promise<void> {
  const r = await commands.localSeriesDelete(name, opts.base ?? null);
  if (r.status === "error") throw new Error(r.error);
  if (!opts.base) keepHours(name.toUpperCase(), null);
  if (!opts.deferRefresh) await localSeriesChanged([name]);
}

export async function renameLocalSeries(from: string, to: string): Promise<void> {
  const target = to.trim().toUpperCase();
  if (!SERIES_NAME.test(target)) throw new Error("A name is 1 to 42 characters: A-Z, 0-9, '.', '_' or '-'.");
  const r = await commands.localSeriesRename(from, target);
  if (r.status === "error") throw new Error(r.error);
  const hours = setHours()[from.toUpperCase()];
  if (hours) keepHours(from.toUpperCase(), null, { [target]: hours });
  await localSeriesChanged([from, target]);
}

/** App-wide event of series that changed, so the other windows read them again. */
const CHANGED_EVENT = "local-series://changed";
const HAS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
/** This window, to skip its own events. */
const SELF = Math.random().toString(36).slice(2);

/** The series `names` were stored, replaced or removed: this window and the
 *  others read the list and those bars again, and their charts reload. */
export async function localSeriesChanged(names: string[]): Promise<void> {
  if (names.length === 0) return;
  await refresh(names);
  if (HAS_TAURI) void emit(CHANGED_EVENT, { window: SELF, names }).catch(() => {});
}

async function refresh(names: string[]): Promise<void> {
  for (const name of names) forget(name);
  await reload();
  emitAppEvent("local-series-changed", { names: names.map((n) => n.toUpperCase()) });
  emitAppEvent("chart-reload-data");
}

if (HAS_TAURI) {
  void listen<{ window: string; names: string[] }>(CHANGED_EVENT, (e) => {
    // Nothing read yet in this window: it reads the list when it first needs it.
    if (e.payload.window !== SELF && loaded) void refresh(e.payload.names).catch(() => {});
  }).catch(() => {});
}

/** Drop what was read of a series: its charts read it again on the
 *  "chart-reload-data" that follows (as the ADJ toggle). */
function forget(name: string): void {
  for (const key of [...barsCache.keys()]) if (key.startsWith(`${name}@`)) barsCache.delete(key);
  dailyCache.delete(name);
  foundHours.delete(name);
  forgetSymbolSessions(localSymbol(name));
}

/** Trading hours of a day: "HHMM-HHMM" in the series' time zone; a close at
 *  or before the open is the next day's (overnight). */
export const HOURS = /^([01]\d|2[0-3])[0-5]\d-([01]\d|2[0-3])[0-5]\d$/;
/** All day: the hours of a series whose bars do not show any. */
export const ALL_DAY = "0000-0000";

/** The hours set by the user, by series name. */
const [setHours, saveSetHours] = persisted<Record<string, string>>("ot:local-series-hours", {
  parse: (raw) => {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string" && HOURS.test(e[1])));
  },
  default: {},
  sync: true,
});
/** The hours the bars of each series show (null: all day). */
const foundHours = new Map<string, Promise<string | null>>();

/** The hours this window last saw set, to tell which series another window changed. */
let seenHours = setHours();
// Hours set in another window (the setting follows them before this runs): those series read again here.
kv.onExternalChange("ot:local-series-hours", () => {
  const before = seenHours;
  const next = (seenHours = setHours());
  const names = [...new Set([...Object.keys(before), ...Object.keys(next)])].filter((n) => before[n] !== next[n]);
  if (loaded && names.length) void refresh(names).catch(() => {});
});

function keepHours(name: string, hours: string | null, add: Record<string, string> = {}): void {
  const next = { ...setHours(), ...add };
  if (hours) next[name] = hours;
  else delete next[name];
  saveSetHours(next);
  seenHours = next;
}

/**
 * The trading hours that intraday bars show (#450), as "HHMM-HHMM" in `timeZone`: from the open of the first bar of a
 * day to the close of its last, over most days (a tenth of the days may open earlier or close later: a special
 * session does not widen the hours). Null when the bars fill whole days, or there are none.
 */
export function inferTradingHours(times: ArrayLike<number>, step: number, timeZone: string): string | null {
  const starts: number[] = [];
  const ends: number[] = [];
  let day = NaN;
  let midnight = 0;
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    const d = localDay(timeZone, t);
    if (d !== day) {
      day = d;
      midnight = localToUtc(timeZone, d, 0);
      starts.push(t - midnight);
      ends.push(0);
    }
    ends[ends.length - 1] = Math.min(86400, t - midnight + step);
  }
  const n = starts.length;
  if (n === 0) return null;
  const skip = Math.floor(n / 10);
  const open = Math.floor(starts.sort((a, b) => a - b)[skip] / 60);
  const close = Math.ceil(ends.sort((a, b) => a - b)[n - 1 - skip] / 60);
  if (open <= 0 && close >= 1440) return null;
  const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}${String(m % 60).padStart(2, "0")}`;
  return `${hhmm(open)}-${hhmm(close)}`;
}

/** Seconds after midnight of the open of "HHMM-HHMM". */
function openSeconds(hours: string): number {
  return (Number(hours.slice(0, 2)) * 60 + Number(hours.slice(2, 4))) * 60;
}

function barsHours(meta: LocalSeriesInfo): Promise<string | null> {
  let p = foundHours.get(meta.name);
  if (!p) {
    // The finest intraday file: its bars tell the hours closest.
    const file = meta.timeframes.find((f) => sizeOf(f.base)?.kind === "intraday");
    p = file ? fileBars(meta.name, file.base).then((bars) => inferTradingHours(bars.map((b) => b.time as number), lengthOf(file.base), meta.timezone)) : Promise.resolve(null);
    p.catch(() => foundHours.delete(meta.name));
    foundHours.set(meta.name, p);
  }
  return p;
}

/** The hours a series trades in: those set, else those its bars show, else all day. */
async function hoursOf(meta: LocalSeriesInfo): Promise<string> {
  return setHours()[meta.name] ?? (await barsHours(meta)) ?? ALL_DAY;
}

/** A series' trading hours: those the user set (null: none) and those its bars show (null: all day). */
export async function localSeriesHours(name: string): Promise<{ set: string | null; found: string | null }> {
  const meta = await metaOf(localSymbol(name));
  return { set: setHours()[meta.name] ?? null, found: await barsHours(meta) };
}

/** Set a series' trading hours ("HHMM-HHMM"), or follow its bars again (null); its charts read it again.
 *  `deferRefresh`: see importLocalSeries. */
export async function setLocalSeriesHours(name: string, hours: string | null, opts: { deferRefresh?: boolean } = {}): Promise<void> {
  const key = name.trim().replace(/^LOCAL:/i, "").toUpperCase();
  if (hours !== null && !HOURS.test(hours)) throw new Error("Trading hours are HHMM-HHMM, from 0000 to 2359.");
  if ((setHours()[key] ?? null) === hours) return;
  keepHours(key, hours);
  if (!opts.deferRefresh) await refresh([key]);
}
