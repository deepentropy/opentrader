/*
 * Datafeed — the app's single normalized entry point for market data,
 * independent of which vendor the backend is wired to.
 *
 * Datafeed contract (resolveSymbol / getBars / subscribeBars), adapted to our
 * stack: lightweight-charts pulls nothing, so these are plain async methods
 * returning data rather than callback-style signatures. The point is
 * normalization — every access path (REST second/minute aggs, daily history,
 * scroll-back pagers, the live aggregate stream) is routed here behind one
 * resolution-keyed contract.
 * Consumers (ChartView, watchlist detail, …) ask for a resolution and a symbol
 * and get bars; they never learn which Rust command served them, and the Rust
 * side in turn hides which vendor served it (see `data/provider` — the
 * DataProvider trait). The little vendor-specific presentation that can't be
 * expressed generically (exchange-code naming) lives in `./providers`.
 *
 * Time is UNIX seconds everywhere (lightweight-charts UTCTimestamp), matching
 * the backend `Candle.time`.
 */
import { commands, type Candle, type EconomicCountry, type SymbolEvent, type SymbolSearchResult } from "../bindings";
import {
  getSecondHistory,
  getSecondHistoryTail,
  getAggregatesBefore,
  getDailyHistoryBefore,
  getTickerInfo,
} from "./datafeed-rest";
import { getItem, onExternalChange, setItem } from "./kv";
import { isTransientError, retryTransient } from "./connection";
import {
  onChartAggregate,
  onChartTrade,
  onPluginTrade,
  onSecondAggregate,
  type ChartAggregate,
  type ChartTrade,
  type PluginTrade,
  type SecondAggregate,
} from "./datafeed-live";
import { exchangeCode, exchangeName } from "./providers";
import { isClosedSymbol, isFullSymbol, splitSymbol } from "./symbol-name";
import { providerCapabilities, providerServes } from "./providers/capabilities";
import { getFundamentals, hasFundamentals, isoDaySec } from "./fundamentals";
import { localDay, localToUtc, symbolSessions, cachedSymbolSessions, type SessionId, type SessionInterval, type SessionSpec, type SymbolSessions } from "./session";
import { aggregateCandles, periodStart, type AggregatePeriod } from "../window/chart/chart-aggregate";
import { isLocalSymbol, localBarsBefore, localDailyBars, localIntradayBars, localPeriodBars, localSeriesMeta, localServesResolution } from "./local-series";
import { builtFromServed, finestServed, intervalSeconds, parseInterval, servedMinuteSizes } from "./interval";
import { tickBarMs, tickBars, tickCount, ticksPerPage, type TickRow } from "./tick-bars";
import { translateWith } from "../i18n/translator";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { serverNow } from "./server-clock";
import { combineSpreadBars, isSpreadSymbol, normalizeSpread, parseSpread, spreadLegs, SpreadLiveBars } from "./spread-symbol";

// Re-export so consumers have one import surface for the daily-aggregation
// helpers as well as the feed itself.
export { aggregateCandles } from "../window/chart/chart-aggregate";
export type { AggregatePeriod } from "../window/chart/chart-aggregate";
// The live-symbol subscription lifecycle is part of the feed contract; expose
// it under the feed's vocabulary while delegating to the existing wrapper.
export { setChartSubscription as setLiveSymbol } from "./datafeed-live";
// Quote feed (the quotes half of the contract): the per-symbol trade-tick
// stream and the shared watchlist subscription slot it rides on. Watchlist rows
// and the alert engine consume these; the subscriptions coordinator drives the
// shared slot. All route through the feed rather than reaching into datafeed-live.
export { onTradeTick, setWatchlistSubscription } from "./datafeed-live";
export type { TradeTick } from "./datafeed-live";
// Reference info, live snapshot and headlines are part of the feed's symbol contract; expose
// them here so consumers (watchlist, detail panel) have one front door rather
// than reaching into datafeed-rest directly.
export { forgetTickerInfo, getLatestNews, getTickerInfo, getTickerSnapshot, tickerInfoEpoch } from "./datafeed-rest";
export type { NewsItem, TickerInfo, Snapshot } from "./datafeed-rest";
export type { SymbolSearchResult } from "../bindings";
export { isLocalSymbol } from "./local-series";
export { isTickResolution, tickCount } from "./tick-bars";

// ── Resolution map ────────────────────────────────────────────────────────
// The canonical routing table: an interval id → which source serves it and
// how much history to pull. This was previously inlined in ChartView; it is
// the heart of the normalization.

/** Second-granularity interval ids → (bucket seconds, lookback days).
 *  Served by the backend's REST second aggregates. Lookback stays
 *  tight: a single RTH session of 1-second bars is ~23,400 points, comfortably
 *  under the API's 50k cap. */
const SECOND_INTERVALS: Record<string, { mult: number; days: number }> = {
  "1S": { mult: 1, days: 1 },
  "5S": { mult: 5, days: 1 },
  "10S": { mult: 10, days: 2 },
  "15S": { mult: 15, days: 2 },
  "30S": { mult: 30, days: 3 },
  "45S": { mult: 45, days: 3 },
};

/** Intraday interval ids → (lookback days, bucket minutes). Served by
 *  the backend's minute aggregates (server-side bucketing). */
const INTRADAY_INTERVALS: Record<string, { days: number; mins: number }> = {
  "1": { days: 5, mins: 1 },
  "5": { days: 10, mins: 5 },
  "15": { days: 30, mins: 15 },
  "30": { days: 60, mins: 30 },
  "60": { days: 90, mins: 60 },
  "120": { days: 180, mins: 120 },
  "240": { days: 252, mins: 240 },
};

/** Daily-or-coarser intervals → (lookback trading days, optional client
 *  aggregation, initial view window). `1W`/`1M` (and every other N-day, N-week
 *  or N-month id, see {@link dailyConfig}) fetch daily bars and aggregate them
 *  client-side (the backend serves only daily + minute).
 *
 *  The whole available daily history is loaded up-front (the backend clamps the
 *  request to the key's probed history floor and puts the archived sessions
 *  older than it in front, see {@link DAILY_ARCHIVE_START}), so the full series
 *  is in memory and scrolling back is instant — never a network round-trip.
 *  30 years of sessions: more than the backend calendar reaches. `view` is how
 *  many of the most-recent *display* bars to frame on load (null → fit all):
 *  `1D` opens on ~1 year with the rest preloaded behind it. */
const DAILY_FULL_DAYS = 7560;
/** First session of the daily archive (ISO date). A daily series that starts
 *  there is cut by the archive, not by the symbol's listing. */
export const DAILY_ARCHIVE_START = "2003-09-10";
type DailyConfig = { days: number; aggregate?: AggregatePeriod; view: number | null };
const DAILY_INTERVALS: Record<string, DailyConfig> = {
  "1D": { days: DAILY_FULL_DAYS, view: 252 },
  "1W": { days: DAILY_FULL_DAYS, aggregate: { unit: "week", n: 1 }, view: null },
  "1M": { days: DAILY_FULL_DAYS, aggregate: { unit: "month", n: 1 }, view: null },
};

/** Largest multiplier of each custom-interval type (the reference app's
 *  "Add custom interval" limits). */
const MAX_MULTIPLIER = { minute: 1440, day: 365, week: 52, month: 12 } as const;

/** Minute-family interval of any id: the table entry, or a custom N-minute
 *  id (hours are ids in minutes: "180" = 3H) whose lookback is the one of the
 *  largest table size at or under N. Null for other ids. */
function minuteConfig(resolution: string): { days: number; mins: number } | null {
  const known = INTRADAY_INTERVALS[resolution];
  if (known) return known;
  if (!/^[1-9]\d*$/.test(resolution)) return null;
  const mins = Number(resolution);
  if (mins > MAX_MULTIPLIER.minute) return null;
  let days = INTRADAY_INTERVALS["1"].days;
  for (const iv of Object.values(INTRADAY_INTERVALS)) if (iv.mins <= mins) days = iv.days;
  return { days, mins };
}

/** Daily-family interval of any id: the table entry, or a custom "ND" / "NW"
 *  / "NM" id built from daily bars. Null for other ids. */
function dailyFamily(resolution: string): DailyConfig | null {
  const known = DAILY_INTERVALS[resolution];
  if (known) return known;
  const m = /^([1-9]\d*)([DWM])$/.exec(resolution);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] === "D" ? "day" : m[2] === "W" ? "week" : "month";
  if (n > MAX_MULTIPLIER[unit]) return null;
  return { days: DAILY_FULL_DAYS, aggregate: { unit, n }, view: null };
}

function dailyConfig(resolution: string): DailyConfig {
  return dailyFamily(resolution) ?? { days: DAILY_FULL_DAYS, view: 252 };
}

/** Number of most-recent display bars to frame on the initial daily load, or
 *  null to fit the whole loaded series. */
export function initialViewBars(resolution: string): number | null {
  return dailyConfig(resolution).view;
}

/** Trading days of one history page of a resolution (what getBarsBefore loads
 *  without `spanDays`). */
export function historyPageDays(resolution: string): number {
  return SECOND_INTERVALS[resolution]?.days ?? minuteConfig(resolution)?.days ?? dailyConfig(resolution).days;
}

/** True when this resolution is served as second-granularity REST aggregates. */
export function isSecondResolution(resolution: string): boolean {
  return resolution in SECOND_INTERVALS;
}

/** True when this resolution is served as intraday minute aggregates (the only
 *  family that takes live per-minute bar updates — see {@link bucketLiveTick}). */
export function isIntradayResolution(resolution: string): boolean {
  return minuteConfig(resolution) !== null;
}

/** The single source of truth for what the feed can actually serve: a
 *  second-table id, any N-minute id (N ≤ 1440), or any daily-family id
 *  (N ≤ 365 days, 52 weeks, 12 months) AND served by the active provider (its
 *  reported capabilities — see ./providers/capabilities). This is our
 *  `onReady.supported_resolutions` equivalent: the interval picker gates on it
 *  (so unservable intervals aren't selectable) and {@link getBars} validates
 *  against it (so an unknown id errors instead of silently falling back to
 *  daily bars). Ticks and ranges are not served. Reactive: reads the
 *  capabilities signal. */
export function isSupportedResolution(resolution: string): boolean {
  const second = SECOND_INTERVALS[resolution];
  if (second) return providerServes("second", second.mult);
  const intra = minuteConfig(resolution);
  // A size the provider does not serve, or whose buckets straddle the session
  // open, is rebuilt from a finer served base (see sessionBaseMinutes); 1 is
  // the finest.
  if (intra) return servedMinutes().some((m) => intra.mins % m === 0);
  const daily = dailyFamily(resolution);
  if (daily) return providerServes(daily.aggregate ? "weekMonth" : "day");
  return false;
}

/** Minute bar sizes the provider serves. */
function servedMinutes(): number[] {
  return providerCapabilities()?.resolutions.minutes ?? Object.values(INTRADAY_INTERVALS).map((i) => i.mins);
}

/** Largest of the provider's minute bar sizes taken as it comes. Its larger bars are not on the session's grid:
 *  two-hour bars start on even UTC hours (03:00 and 05:00 New York in winter, for a session that opens at 04:00)
 *  and four-hour bars change grid inside one answer, so they are built from its hours (see sessionBaseMinutes). */
const PROVIDER_GRID_MINUTES = 60;

/** Minute bar sizes served for a symbol and taken as they come: its data plugin's, else the provider's up to
 *  the hour. */
function symbolMinutes(sessions: SymbolSessions): number[] {
  return sessions.intervals.length ? servedMinuteSizes(sessions.intervals) : servedMinutes().filter((m) => m <= PROVIDER_GRID_MINUTES);
}

/** Whether a symbol whose sessions are `sessions` has bars on `resolution`
 *  as far as its data plugin goes (always for the provider's symbols). */
function pluginBuilds(sessions: SymbolSessions, resolution: string): boolean {
  return !sessions.intervals.length || builtFromServed(sessions.intervals, resolution);
}

/** Interval ids a symbol's data plugin serves, once its session is known
 *  (reactive); null for the provider's symbols. */
function pluginIntervals(symbol: string | null | undefined): readonly string[] | null {
  const served = symbol ? cachedSymbolSessions(symbol)?.intervals : undefined;
  return served?.length ? served : null;
}

/** Whether a symbol's daily load is its whole history: the app's own data
 *  sends decades at once, a data plugin may send its newest bars only (its
 *  older ones come page by page, #386). */
export function dailyLoadIsWhole(symbol: string | null | undefined): boolean {
  return pluginIntervals(symbol) === null;
}

/** True for an economic series symbol ("ECONOMICS:UNRATE"): one value per
 *  observation date, daily or coarser intervals only, no live data. */
export function isEconomicSymbol(symbol: string | null | undefined): boolean {
  return !!symbol && /^ECONOMICS:/i.test(symbol.trim());
}

/** The economy of an economic series: the international series' ids start with its code ("ECONOMICS:DE_INFL"),
 *  the others are US series. */
export function economicCountry(symbol: string): string {
  return /^ECONOMICS:([A-Z]{2})_[A-Z0-9]+$/i.exec(symbol.trim())?.[1].toUpperCase() ?? "US";
}

/** Whether `resolution` is an interval the app can chart for some symbol: a
 *  served one, or ticks (a data plugin's symbols, #376; the app's own on a
 *  real-time session). */
export function isChartableResolution(resolution: string): boolean {
  return isSupportedResolution(resolution) || tickCount(resolution) !== null;
}

/** Whether market data comes real-time on this device (set by ./paid/plan; false until then, and in workers). */
let realtimeData: () => boolean = () => false;
export function setRealtimeData(read: () => boolean): void {
  realtimeData = read;
}

/** Whether a symbol has ticks: its data plugin lists "1T" among its intervals; the app's own symbols while market
 *  data comes real-time (the gateway serves trades to real-time accounts only). True while its session is not known
 *  yet, so a restored tick chart keeps its interval. Reactive: reads the real-time state. */
function servesTicks(symbol: string | null | undefined): boolean {
  if (!symbol || isLocalSymbol(symbol) || isEconomicSymbol(symbol) || isClosedSymbol(symbol) || isSpreadSymbol(symbol)) return false;
  const sessions = cachedSymbolSessions(symbol);
  if (!sessions) return true;
  if (sessions.intervals.length === 0) return realtimeData();
  return sessions.intervals.some((i) => i.trim().toUpperCase() === "1T");
}

/** Text of an interval `symbol` has no bars on: tick intervals for a symbol
 *  without ticks; else the ones under its finest bars (an imported series'
 *  finest file, a data plugin's finest served interval), under D for an
 *  economic series. */
export function unsupportedIntervalMessage(symbol: string | null | undefined, resolution?: string): string {
  if (resolution && tickCount(resolution) !== null) return translateWith("Tick-based intervals are not available for {0}.", splitSymbol(symbol ?? "").ticker);
  const finest = isLocalSymbol(symbol) ? (localSeriesMeta(symbol)?.base ?? "1D") : (finestServed(pluginIntervals(symbol) ?? []) ?? "D");
  return translateWith("Intervals less than {0} are not supported for this symbol. Please change the interval to any available one.", finest);
}

/** Whether `symbol` has bars on `resolution`: a served interval, daily or
 *  coarser for an economic series, what a data plugin serves or builds from it. */
export function symbolServesResolution(symbol: string | null | undefined, resolution: string): boolean {
  // An imported series: the intervals its files build (../local-series).
  if (isLocalSymbol(symbol)) return localServesResolution(symbol!, resolution);
  if (tickCount(resolution) !== null) return servesTicks(symbol);
  if (!isSupportedResolution(resolution)) return false;
  // An economic series, a closed listing (daily bars only).
  if (isEconomicSymbol(symbol) || isClosedSymbol(symbol)) return dailyFamily(resolution) !== null;
  // A data plugin's symbol (served until its session is known, so a restored chart keeps its interval).
  const served = pluginIntervals(symbol);
  return !served || builtFromServed(served, resolution);
}

/** Whether the footprints of `symbol` on `resolution` can be calculated from ticks: the symbol has ticks and the
 *  interval is 1D or lower (reference). */
export function footprintTicksSupported(symbol: string | null | undefined, resolution: string): boolean {
  const iv = parseInterval(resolution);
  if (!iv || tickCount(resolution) !== null) return false;
  if (iv.unit === "week" || iv.unit === "month" || (iv.unit === "day" && iv.count !== 1)) return false;
  return servesTicks(symbol);
}

/** Intervals that may feed a footprint, finest first: seconds, then minutes, then hours (reference: "1 second →
 *  1 minute → 60 minutes" under intraday charts, "1 minute → 60 minutes" under 1D, "60 minutes" above). */
const FOOTPRINT_SECONDS = ["1S", "5S", "10S", "15S", "30S", "45S"];

/** Whether the symbol's own source serves `resolution` as it is (a data plugin lists it; the provider serves it),
 *  so a footprint layer does not rebuild hours from a plugin's minutes. */
function servedAsIs(symbol: string, resolution: string): boolean {
  if (!symbolServesResolution(symbol, resolution)) return false;
  const served = pluginIntervals(symbol);
  if (!served) return true;
  const secs = intervalSeconds(resolution);
  return served.some((s) => tickCount(s) === null && intervalSeconds(s) === secs);
}

/** The intrabar data of a footprint chart, finest first: ticks (tick-based calculation), else the finest seconds
 *  the symbol serves, 1 minute and 60 minutes, each finer than the chart interval and dividing it. Empty: nothing
 *  finer than the chart (the bars draw as candles). */
export function footprintIntervals(symbol: string | null | undefined, resolution: string, tickCalc: boolean): string[] {
  if (!symbol || isLocalSymbol(symbol) || isEconomicSymbol(symbol) || isClosedSymbol(symbol) || isSpreadSymbol(symbol)) return [];
  if (tickCalc && footprintTicksSupported(symbol, resolution)) return ["1T"];
  const iv = parseInterval(resolution);
  if (!iv || tickCount(resolution) !== null) return [];
  const chartSecs = intervalSeconds(iv);
  if (chartSecs === null) return [];
  const daily = iv.unit === "day" || iv.unit === "week" || iv.unit === "month";
  const finer = (id: string) => {
    const s = intervalSeconds(id)!;
    // Days, weeks and months are not whole multiples of a fixed number of seconds on every exchange: any finer one.
    return s < chartSecs && (daily || chartSecs % s === 0) && servedAsIs(symbol, id);
  };
  const out: string[] = [];
  if (!daily) {
    const sec = FOOTPRINT_SECONDS.find(finer);
    if (sec) out.push(sec);
  }
  if (iv.unit !== "week" && iv.unit !== "month" && finer("1")) out.push("1");
  if (finer("60")) out.push("60");
  return out;
}

/** All served interval ids (second → intraday → daily order). */
export function supportedResolutions(): string[] {
  return [
    ...Object.keys(SECOND_INTERVALS),
    ...Object.keys(INTRADAY_INTERVALS),
    ...Object.keys(DAILY_INTERVALS),
  ].filter(isSupportedResolution);
}

/** Client-side aggregation period applied to the daily series for this
 *  resolution (N days with N > 1, N weeks, N months), or null when the raw
 *  daily bars are shown. */
export function aggregateUnitFor(resolution: string): AggregatePeriod | null {
  return dailyConfig(resolution).aggregate ?? null;
}

// ── Symbol helpers ──────────────────────────────────────────────────────────

export { splitSymbol, tickerOf, isFullSymbol, isClosedSymbol, closedListingOf, closedDateText, shownTicker } from "./symbol-name";

// Exchange-code naming is the one vendor-specific presentation transform; it
// lives in the active provider adapter (./providers) and is re-exported here so
// the datafeed stays the single front door for consumers (e.g. WatchlistDetail).
export { exchangeName };

/** Tab-title-style interval label for the legend, mirroring the mock's
 *  `tabSuffix`: minutes keep their number, hours show "1H"/"2H"/"4H", and
 *  seconds/day/week/month keep their existing suffix form. */
export function intervalLabel(resolution: string): string {
  if (/^\d+[SsHhTt]$/.test(resolution) || /^1[DWM]$/.test(resolution) || /^\d+[DWM]$/.test(resolution))
    return resolution.toUpperCase();
  const n = Number(resolution);
  if (!Number.isNaN(n)) {
    if (n >= 60 && n % 60 === 0) return `${n / 60}H`;
    return resolution; // raw minute count, e.g. "5", "15"
  }
  return resolution;
}

/** True when the resolution carries intraday precision (no D/W/M suffix) — used
 *  to decide whether the time axis shows a clock component. Distinct from
 *  {@link isIntradayResolution}, which tests minute-aggregate table membership. */
export function isIntradayInterval(resolution: string): boolean {
  return !/[DWM]$/.test(resolution.toUpperCase());
}

// ── Symbol resolution ────────────────────────────────────────────────────────

export type SymbolInfo = {
  exchange: string;
  ticker: string;
  /** "EXCHANGE:TICKER". */
  fullName: string;
  description: string;
  currency: string | null;
};

/** Resolve a symbol (bare ticker or "EXCHANGE:TICKER") to its display metadata
 *  via the backend reference lookup. The normalized place to turn a user's
 *  symbol into exchange/description/currency. A full name keeps its exchange;
 *  a bare ticker gets its primary listing. */
export async function resolveSymbol(symbol: string): Promise<SymbolInfo> {
  if (isSpreadSymbol(symbol)) {
    const fullName = await toFullSymbol(symbol);
    const info = await getTickerInfo(fullName);
    return { exchange: exchangeName(info.exchange) || exchangeCode(info.exchange), ticker: info.ticker, fullName, description: info.name ?? "", currency: info.currency };
  }
  const { ticker } = splitSymbol(symbol);
  const info = await getTickerInfo(symbol);
  const code = isFullSymbol(symbol) ? splitSymbol(symbol).exchange.toUpperCase() : exchangeCode(info.exchange);
  return {
    exchange: exchangeName(info.exchange) || code,
    ticker,
    fullName: `${code}:${ticker.toUpperCase()}`,
    description: info.name ?? "",
    currency: info.currency,
  };
}

const fullNames = new Map<string, Promise<string>>();

/** Full name ("NASDAQ:AAPL") of a symbol: as is when it has an exchange,
 *  else its primary listing from the provider's reference data (one lookup
 *  per ticker per run). Rejects when the lookup fails. */
export function toFullSymbol(symbol: string): Promise<string> {
  const s = symbol.trim().toUpperCase();
  const spread = isSpreadSymbol(s);
  if (!spread && isFullSymbol(s)) return Promise.resolve(s);
  let p = fullNames.get(s);
  if (!p) {
    // A formula: each leg's full name (see ./spread-symbol).
    p = spread
      ? normalizeSpread(s, toFullSymbol).then((r) => r ?? Promise.reject(new Error(`unknown symbol: ${symbol}`)))
      : resolveSymbol(s).then((r) => r.fullName);
    p.catch(() => fullNames.delete(s));
    fullNames.set(s, p);
  }
  return p;
}

/** Symbol typeahead via the backend symbol search. `type` is an optional
 *  security-type filter (e.g. "stock", "etf"; null = all types).
 *  Returns raw reference results; presentation/ranking into dialog rows stays in
 *  symbol-search.ts (liveResultsToRows). Throws on backend error so the caller
 *  can fall back to its static catalogue. */
export async function searchSymbols(
  query: string,
  type: string | null,
): Promise<SymbolSearchResult[]> {
  const res = await commands.searchTickers(query, type);
  if (res.status === "error") throw new Error(res.error);
  return res.data;
}

/** Economy tab of the symbol search: series matching `query` (the most popular for an empty query) within a source
 *  agency, a category and / or an economy (null = all). */
export async function searchEconomic(query: string, source: string | null, category: string | null, country: string | null = null): Promise<SymbolSearchResult[]> {
  const res = await commands.searchEconomic(query, source, category, country);
  if (res.status === "error") throw new Error(res.error);
  return res.data;
}

/** The economies of the economic series (the country panel), the US first. */
export async function economicCountries(): Promise<EconomicCountry[]> {
  const res = await commands.economicCountries();
  return res.status === "ok" ? res.data : [];
}

/** Source agencies of the economic series, most series first (the Sources filter). */
export async function economicSources(): Promise<string[]> {
  const res = await commands.economicSources();
  return res.status === "ok" ? res.data : [];
}

/** Categories of the Economy tab's filter (reference order). */
export const ECONOMIC_CATEGORIES = ["GDP", "Labor", "Prices", "Health", "Money", "Trade", "Government", "Business", "Consumer", "Housing", "Taxes"];

// ── Chart events (Events tab: Dividends / Splits / Earnings) ─────────────────

/** One chart event marker. `time` is UNIX seconds (the ex-div / execution /
 *  release date at the exchange's local midnight, a daily bar's stamp);
 *  `label` is the short caption ("0.27", "4:1", "Q2 '25"). Each kind carries
 *  the values of its card. */
export type ChartEvent = {
  time: number;
  kind: "dividend" | "split" | "earnings";
  label: string;
  /** Dividend: cash amount per share; payment date (UNIX s). */
  amount?: number;
  payDate?: number | null;
  /** Split: shares before → after ("4:1" = from 1, to 4). */
  from?: number | null;
  to?: number | null;
  /** Earnings: fiscal period end (UNIX s, 00:00 UTC), release before the
   *  regular session ("bmo") or after it ("amc"), diluted EPS, revenue and
   *  the reporting currency. */
  periodEnd?: number;
  session?: "bmo" | "amc" | null;
  eps?: number | null;
  revenue?: number | null;
  currency?: string;
};

/** "Q2 '25" of an earnings release's fiscal period and year ("" without them). */
function fiscalLabel(period: string | null | undefined, year: number | null | undefined): string {
  return period && year ? `${period} '${String(year).slice(-2)}` : "";
}

/** The events of a data plugin's symbol, as its plugin sends them (#382). */
export function pluginChartEvents(list: SymbolEvent[], onDay: (utcMidnight: number) => number): ChartEvent[] {
  const out: ChartEvent[] = [];
  for (const e of list) {
    if (e.date == null) continue;
    const time = onDay(e.date);
    if (e.kind === "dividend") {
      out.push({ time, kind: "dividend", label: (e.amount ?? 0).toFixed(2), amount: e.amount ?? 0, payDate: e.payDate == null ? null : onDay(e.payDate) });
    } else if (e.kind === "split") {
      out.push({ time, kind: "split", label: `${e.to ?? 1}:${e.from ?? 1}`, from: e.from, to: e.to });
    } else if (e.kind === "earnings") {
      out.push({
        time,
        kind: "earnings",
        label: fiscalLabel(e.fiscalPeriod, e.fiscalYear),
        periodEnd: e.periodEnd ?? undefined,
        session: e.session === "bmo" || e.session === "amc" ? e.session : null,
        eps: e.eps ?? null,
        revenue: e.revenue ?? null,
        currency: e.currency ?? undefined,
      });
    }
  }
  return out.sort((a, b) => a.time - b.time);
}

/** Dividend + split + earnings markers for `symbol`, time-ascending.
 *  Best-effort: a failing endpoint contributes nothing rather than throwing
 *  (events are decorative), except a server that cannot be reached, which is
 *  tried again until it answers. A data plugin's symbol has its plugin's
 *  events. */
export async function getEvents(symbol: string): Promise<ChartEvent[]> {
  // A formula has no dividends, splits or earnings of its own.
  if (isSpreadSymbol(symbol)) return [];
  const settled = <T>(call: () => Promise<{ status: "ok"; data: T } | { status: "error"; error: string }>) =>
    retryTransient(async () => {
      const r = await call();
      if (r.status === "error" && isTransientError(r.error)) throw new Error(r.error);
      return r;
    });
  const sessions = await retryTransient(() => symbolSessions(symbol));
  // Event dates arrive as 00:00 UTC of the calendar date; place them on that
  // date's daily-bar stamp (local midnight in the exchange zone).
  const onDay = (utcMidnight: number) => localToUtc(sessions.timeZone, Math.floor(utcMidnight / 86400), 0);
  // A data plugin's symbol (it lists the intervals it serves).
  if (sessions.intervals.length) {
    const r = await settled(() => commands.pluginEvents(symbol));
    return r.status === "ok" ? pluginChartEvents(r.data, onDay) : [];
  }
  const company = hasFundamentals(symbol);
  const [divs, splits, fundamentals] = await Promise.all([
    company ? settled(() => commands.getDividends(symbol)) : null,
    company ? settled(() => commands.getSplits(symbol)) : null,
    company ? getFundamentals(symbol) : null,
  ]);
  const out: ChartEvent[] = [];
  if (divs?.status === "ok") {
    for (const d of divs.data) {
      if (d.date != null) {
        out.push({ time: onDay(d.date), kind: "dividend", label: (d.amount ?? 0).toFixed(2), amount: d.amount ?? 0, payDate: d.payDate == null ? null : onDay(d.payDate) });
      }
    }
  }
  if (splits?.status === "ok") {
    for (const s of splits.data) {
      if (s.date != null) out.push({ time: onDay(s.date), kind: "split", label: `${s.to ?? 1}:${s.from ?? 1}`, from: s.from, to: s.to });
    }
  }
  for (const e of fundamentals?.earnings ?? []) {
    const day = isoDaySec(e.date);
    const end = isoDaySec(e.end);
    if (!Number.isFinite(day) || !Number.isFinite(end)) continue;
    out.push({
      time: onDay(day),
      kind: "earnings",
      label: fiscalLabel(e.fp, e.fy),
      periodEnd: end,
      session: e.time === "bmo" || e.time === "amc" ? e.time : null,
      eps: e.eps ?? null,
      revenue: e.revenue ?? null,
      currency: fundamentals?.currency ?? "USD",
    });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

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

export type { SessionId } from "./session";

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
function sessionBaseMinutes(spec: SessionSpec, mins: number, served: number[], onGrid = false): number | null {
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
function inSession(rows: Candle[], spec: SessionSpec, barSecs?: number): Candle[] {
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
function sessionBars(rows: Candle[], sessions: SymbolSessions, spec: SessionSpec, mins: number, base: number | null): Candle[] {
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
function sessionBucketStart(spec: SessionSpec, iv: SessionInterval, t: number, stepSecs: number, baseMins: number): number {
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

// ── Dividend adjustment (bottom-bar ADJ toggle) ──────────────────────────────
// Prices are always split-adjusted; the toggle adjusts them for dividends too.
// It persists in kv; the feed reads it per fetch so no wiring from the bar to
// each chart is needed — BottomBar flips the flag and dispatches
// "chart-reload-data", and every subsequent fetch uses the new basis.

const ADJUSTED_KEY = "ot:adjust-dividends";

/** Current dividend-adjustment preference (default OFF). */
export function isAdjusted(): boolean {
  return getItem(ADJUSTED_KEY) === "true";
}

/** The preference was changed outside this window (another window, the account's sync). Returns what stops listening. */
export const onAdjustedChangedOutside = (cb: () => void): (() => void) => onExternalChange(ADJUSTED_KEY, cb);

/** Store the dividend-adjustment preference (the caller reloads the charts). */
export function setAdjusted(on: boolean): void {
  setItem(ADJUSTED_KEY, String(on));
}

// ── Historical bars ──────────────────────────────────────────────────────────

export type BarsResult = {
  /** Display bars: aggregated for N days (N > 1) / weeks / months, raw
   *  otherwise. Time-ascending. */
  bars: Candle[];
  /** Underlying daily bars for the daily family; null for second/minute.
   *  Kept so scroll-back can re-aggregate the *full* set (a boundary
   *  period never mis-buckets). */
  daily: Candle[] | null;
  /** Aggregation period applied to produce `bars` from `daily`; null otherwise. */
  aggregate: AggregatePeriod | null;
  /** A part of the company's history (daily archive, an earlier symbol, a
   *  symbol used in between) could not be read because the server could not
   *  be reached: read the series again to complete it. */
  partial?: boolean;
};

/** Fetch the initial window of bars for a resolution. Routes:
 *   • second (1S…45S)          → REST second aggregates
 *   • intraday (1…1440 min)    → REST minute aggregates (S3 fallback in Rust),
 *                                rebuilt from a served base when needed
 *   • daily family (ND/NW/NM)  → S3 daily flat files, aggregated client-side
 *  Throws on backend error (the caller decides how to degrade). */
export function getBars(
  symbol: string,
  resolution: string,
  session: SessionId = "ETH",
  /** False once the caller no longer needs the bars: stops the retries. */
  wanted?: () => boolean,
): Promise<BarsResult> {
  // A server that cannot be reached is tried again until it answers (see ./connection).
  return retryTransient(() => getBarsOnce(symbol, resolution, session), wanted);
}

async function getBarsOnce(symbol: string, resolution: string, session: SessionId): Promise<BarsResult> {
  if (isLocalSymbol(symbol)) return localBars(symbol, resolution);
  if (isSpreadSymbol(symbol)) return spreadBars(symbol, resolution, session);
  const ticks = tickCount(resolution);
  if (ticks !== null) return { bars: await tickHistory(symbol, ticks, null, session), daily: null, aggregate: null };
  // Guard the catch-all daily branch below: an unservable resolution (tick,
  // range, too large a multiplier) must error here rather than silently
  // resolve to daily bars. The picker gates on the same set, so this is a
  // defense-in-depth backstop (e.g. a persisted/typed interval).
  if (!isSupportedResolution(resolution)) {
    throw new Error(`unsupported resolution: ${resolution}`);
  }
  // An economic series or a closed listing below D: no bars (the chart shows the interval is not supported).
  if ((isEconomicSymbol(symbol) || isClosedSymbol(symbol)) && !dailyFamily(resolution)) return { bars: [], daily: null, aggregate: null };
  const adjusted = isAdjusted();
  const second = SECOND_INTERVALS[resolution];
  if (second) {
    const [history, sessions] = await Promise.all([
      getSecondHistory(symbol, second.mult, second.days, adjusted),
      symbolSessions(symbol),
    ]);
    // Second buckets divide every minute open, so an exact filter suffices.
    return { bars: inSession(history.bars, sessions.spec(session)), daily: null, aggregate: null, partial: history.partial };
  }
  const intra = minuteConfig(resolution);
  if (intra) {
    const sessions = await symbolSessions(symbol);
    // A size its data plugin can't build: no bars (the chart shows the interval is not supported).
    if (!pluginBuilds(sessions, resolution)) return { bars: [], daily: null, aggregate: null };
    const spec = sessions.spec(session);
    const base = sessionBaseMinutes(spec, intra.mins, symbolMinutes(sessions), sessions.barOrigin !== null);
    const res = await commands.getMinuteHistory(symbol, intra.days, base ?? intra.mins, adjusted);
    if (res.status === "error") throw new Error(res.error);
    const bars = sessionBars(res.data.bars, sessions, spec, intra.mins, base);
    return { bars, daily: null, aggregate: null, partial: res.data.partial };
  }
  const cfg = dailyConfig(resolution);
  // The session is not needed to fetch daily bars, but resolving it with them
  // (in parallel) means every loaded chart knows its symbol's session (status,
  // countdown, profile periods).
  const [res, sessions] = await Promise.all([commands.getDailyHistory(symbol, cfg.days, adjusted), symbolSessions(symbol)]);
  if (res.status === "error") throw new Error(res.error);
  const daily = res.data.bars;
  const bars = cfg.aggregate ? aggregateCandles(daily, cfg.aggregate, sessions.regular) : daily;
  return { bars, daily, aggregate: cfg.aggregate ?? null, partial: res.data.partial };
}

/** Daily sessions a figure of the last year reads (52-week range, performance, YTD): a year of a market open every
 *  day, with margin. */
const YEAR_DAYS = 400;

/** Daily bars of at least the last year, for figures of the last year (the Details panel's 52-week range and
 *  performance). A data plugin's symbol asks just that window: its source owns its history, and the daily chart's
 *  30 years can cost it a request per year (#347). The others read the series the daily chart reads, kept once
 *  read. */
export async function getLastYearDailyBars(symbol: string, wanted?: () => boolean): Promise<Candle[]> {
  if (!isLocalSymbol(symbol) && !isSpreadSymbol(symbol) && !isEconomicSymbol(symbol) && !isClosedSymbol(symbol) && (await symbolSessions(symbol)).intervals.length) {
    return retryTransient(async () => {
      const res = await commands.getDailyHistory(symbol, YEAR_DAYS, isAdjusted());
      if (res.status === "error") throw new Error(res.error);
      return res.data.bars;
    }, wanted);
  }
  return (await getBars(symbol, "1D", "ETH", wanted)).bars;
}

/** Last close of each leg in the newest bars read, for the formulas' live bars (a leg without a live bar yet counts
 *  it). */
const legCloses = new Map<string, number>();

/** A formula's bars, from its legs' bars of the same interval (see ./spread-symbol). The daily family combines the
 *  daily bars and aggregates them: the reference's weekly formula bar is its daily ones' week. No tick bars: a
 *  formula has no trades. */
async function spreadBars(symbol: string, resolution: string, session: SessionId): Promise<BarsResult> {
  const tree = parseSpread(symbol);
  if (!tree) throw new Error(`unknown symbol: ${symbol}`);
  if (tickCount(resolution) !== null) return { bars: [], daily: null, aggregate: null };
  const legs = spreadLegs(symbol);
  const parts = await Promise.all(legs.map((leg) => getBarsOnce(leg, resolution, session)));
  legs.forEach((leg, k) => {
    const last = parts[k].bars[parts[k].bars.length - 1]?.close;
    if (last != null) legCloses.set(leg, last);
  });
  const partial = parts.some((p) => p.partial);
  const aggregate = parts[0]?.aggregate ?? null;
  if (parts.every((p) => p.daily)) {
    const daily = combineSpreadBars(tree, legs, parts.map((p) => p.daily ?? []));
    const bars = aggregate ? aggregateCandles(daily, aggregate, (await symbolSessions(symbol)).regular) : daily;
    return { bars, daily, aggregate, partial };
  }
  return { bars: combineSpreadBars(tree, legs, parts.map((p) => p.bars)), daily: null, aggregate: null, partial };
}

/** Bars of an imported series: the whole series at once. */
async function localBars(symbol: string, resolution: string): Promise<BarsResult> {
  const cfg = dailyFamily(resolution);
  if (!cfg) return { bars: await localIntradayBars(symbol, resolution), daily: null, aggregate: null };
  const sessions = await symbolSessions(symbol);
  const daily = await localDailySource(symbol, cfg.aggregate, sessions.regular);
  const bars = cfg.aggregate ? aggregateCandles(daily, cfg.aggregate, sessions.regular) : daily;
  return { bars, daily, aggregate: cfg.aggregate ?? null };
}

/** The bars an imported series' daily-family interval is built from: its
 *  daily bars, with a weekly or monthly file's own bars for weeks or months
 *  (#431). */
function localDailySource(symbol: string, aggregate: AggregatePeriod | undefined, spec: SessionSpec): Promise<Candle[]> {
  const unit = aggregate?.unit;
  if (unit === "week" || unit === "month") return localPeriodBars(symbol, unit, (t) => periodStart(t, { unit, n: 1 }, spec));
  return localDailyBars(symbol);
}

/** Scroll-back pager: one older window of source rows ending strictly before
 *  `beforeSec` (the time, in seconds, of the chart's oldest loaded bar). For
 *  the daily family these are raw daily candles (the caller prepends to its
 *  daily series and re-aggregates with {@link aggregateUnitFor}); for
 *  second/minute they are the displayed bars. Returns `[]` when exhausted. */
export async function getBarsBefore(
  symbol: string,
  resolution: string,
  beforeSec: number,
  session: SessionId = "ETH",
  /** Window size in trading days, overriding the interval's page size. Used by
   *  date-range / time sync to reach a target date in ONE request (the backend
   *  splits a long minute window into uncut 50-day requests fetched in
   *  parallel). */
  spanDays?: number,
): Promise<Candle[]> {
  // An economic series and a closed listing are loaded whole.
  if (isEconomicSymbol(symbol) || isClosedSymbol(symbol)) return [];
  if (isSpreadSymbol(symbol)) {
    const tree = parseSpread(symbol);
    if (!tree || tickCount(resolution) !== null) return [];
    const legs = spreadLegs(symbol);
    const parts = await Promise.all(legs.map((leg) => getBarsBefore(leg, resolution, beforeSec, session, spanDays)));
    return combineSpreadBars(tree, legs, parts);
  }
  const ticks = tickCount(resolution);
  if (ticks !== null) return tickHistory(symbol, ticks, tickBarMs(beforeSec), session);
  if (isLocalSymbol(symbol)) {
    const cfg = dailyFamily(resolution);
    const bars = cfg ? await localDailySource(symbol, cfg.aggregate, (await symbolSessions(symbol)).regular) : await localIntradayBars(symbol, resolution);
    return localBarsBefore(bars, beforeSec, spanDays ?? dailyConfig(resolution).days);
  }
  const adjusted = isAdjusted();
  const second = SECOND_INTERVALS[resolution];
  if (second) {
    const [rows, sessions] = await Promise.all([
      getAggregatesBefore(symbol, "second", second.mult, beforeSec, spanDays ?? second.days, adjusted),
      symbolSessions(symbol),
    ]);
    return inSession(rows, sessions.spec(session));
  }
  const intra = minuteConfig(resolution);
  if (intra) {
    const days = spanDays ?? intra.days;
    // Mirror getBars' session handling so older pages stay session-consistent.
    const sessions = await symbolSessions(symbol);
    if (!pluginBuilds(sessions, resolution)) return [];
    const spec = sessions.spec(session);
    const base = sessionBaseMinutes(spec, intra.mins, symbolMinutes(sessions), sessions.barOrigin !== null);
    const rows = await getAggregatesBefore(symbol, "minute", base ?? intra.mins, beforeSec, days, adjusted);
    return sessionBars(rows, sessions, spec, intra.mins, base);
  }
  return getDailyHistoryBefore(symbol, beforeSec, spanDays ?? dailyConfig(resolution).days, adjusted);
}

/** Pages of ticks read at most for one page of tick bars in a session. */
const TICK_SESSION_PAGES = 6;

/** Bars of `n` ticks of a symbol: one page of whole bars before
 *  `beforeMs` (none: up to now), in the chosen session. None for a symbol
 *  without ticks. */
async function tickHistory(symbol: string, n: number, beforeMs: number | null, session: SessionId): Promise<Candle[]> {
  if (!servesTicks(symbol)) return [];
  const spec = (await symbolSessions(symbol)).spec(session);
  const want = ticksPerPage(n);
  // Ticks out of the session are read past: a regular-session chart before the open, or after a holiday, finds
  // only extended-hours trades in the newest pages.
  let kept: TickRow[] = [];
  let before = beforeMs;
  for (let page = 0; page < TICK_SESSION_PAGES && kept.length < want; page++) {
    const res = await commands.getTicks(symbol, before, null, want);
    if (res.status === "error") throw new Error(res.error);
    const ticks = res.data as TickRow[];
    kept = [...ticks.filter((t) => spec.contains(Math.floor(t.timeMs / 1000))), ...kept];
    if (ticks.length < want) break;
    before = ticks[0].timeMs;
  }
  const bars = tickBars(kept.slice(Math.max(0, kept.length - want)), n);
  // A page before a loaded bar stays before it.
  return beforeMs === null ? bars : bars.filter((b) => tickBarMs(b.time as number) < beforeMs);
}

/** Ticks a footprint reads at most (the reference reads up to 3 million): pages of 100,000. */
const FOOTPRINT_MAX_TICKS = 500_000;
const FOOTPRINT_TICK_PAGE = 100_000;

/** The newest ticks of a symbol back to `sinceMs` (in the chosen session, oldest first), for footprints from tick
 *  data, and whether they reach it (not when the source has no older ones, or the read stopped at
 *  FOOTPRINT_MAX_TICKS). */
export async function getTicksSince(symbol: string, sinceMs: number, session: SessionId = "ETH"): Promise<{ ticks: TickRow[]; complete: boolean }> {
  if (!servesTicks(symbol)) return { ticks: [], complete: false };
  const spec = (await symbolSessions(symbol)).spec(session);
  const pages: TickRow[][] = [];
  let read = 0;
  let before: number | null = null;
  let complete = false;
  while (read < FOOTPRINT_MAX_TICKS) {
    const res = await commands.getTicks(symbol, before, null, FOOTPRINT_TICK_PAGE);
    if (res.status === "error") throw new Error(res.error);
    const ticks = res.data as TickRow[];
    pages.unshift(ticks);
    read += ticks.length;
    if (ticks.length > 0 && ticks[0].timeMs <= sinceMs) {
      complete = true;
      break;
    }
    // The source has no older ticks.
    if (ticks.length < FOOTPRINT_TICK_PAGE) break;
    before = ticks[0].timeMs;
  }
  const ticks = pages.flat().filter((t) => t.timeMs >= sinceMs && spec.contains(Math.floor(t.timeMs / 1000)));
  return { ticks, complete };
}

/** A page of ticks read forward: those in the chosen session, whether the
 *  source may have newer ones (it answered a full page), and the time of its
 *  last tick with how many ticks it had then (the next page starts there and
 *  skips them). */
export type TickPage = { ticks: TickRow[]; more: boolean; lastMs: number | null; atLast: number };

/** The first `count` ticks of a symbol from `fromMs` on, the
 *  first `skip` of that millisecond left out (read already: the last page
 *  ended there), for Bar Replay on a tick chart (#377). */
export async function getTicksFrom(symbol: string, fromMs: number, count: number, session: SessionId = "ETH", skip = 0): Promise<TickPage> {
  if (!servesTicks(symbol)) return { ticks: [], more: false, lastMs: null, atLast: 0 };
  const [res, sessions] = await Promise.all([commands.getTicks(symbol, null, fromMs, count), symbolSessions(symbol)]);
  if (res.status === "error") throw new Error(res.error);
  const spec = sessions.spec(session);
  const all = res.data as TickRow[];
  let k = 0;
  while (k < skip && k < all.length && all[k].timeMs === fromMs) k++;
  const lastMs = all.length ? all[all.length - 1].timeMs : null;
  let atLast = 0;
  for (let i = all.length - 1; i >= 0 && all[i].timeMs === lastMs; i--) atLast++;
  const ticks = all.slice(k).filter((t) => spec.contains(Math.floor(t.timeMs / 1000)));
  return { ticks, more: all.length >= count, lastMs, atLast };
}

/** Seconds live tail: bars strictly newer than `sinceSec` for a second-family
 *  resolution (null for any other family). Session-filtered like
 *  {@link getBars} so the merged tail stays consistent with the displayed
 *  series; the caller (ChartView's 30s refresh loop) merges through its
 *  live-bar path. */
export function getSecondBarsTail(
  symbol: string,
  resolution: string,
  sinceSec: number,
  session: SessionId = "ETH",
): Promise<Candle[]> | null {
  const second = SECOND_INTERVALS[resolution];
  if (!second) return null;
  if (isLocalSymbol(symbol)) return Promise.resolve([]);
  if (isSpreadSymbol(symbol)) {
    const tree = parseSpread(symbol);
    if (!tree) return Promise.resolve([]);
    const legs = spreadLegs(symbol);
    return Promise.all(legs.map((leg) => getSecondBarsTail(leg, resolution, sinceSec, session) ?? Promise.resolve([]))).then((parts) =>
      combineSpreadBars(tree, legs, parts),
    );
  }
  return Promise.all([getSecondHistoryTail(symbol, second.mult, sinceSec, isAdjusted()), symbolSessions(symbol)]).then(
    ([rows, sessions]) => inSession(rows, sessions.spec(session)),
  );
}

// ── Live bars ────────────────────────────────────────────────────────────────

export type LiveBar = {
  /** Bucket start (UNIX seconds) for the resolution. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Daily-bar stamp of the tick's trading day (daily family only). For
   *  1W/1M the tick's `volume` covers TODAY only, not the forming bucket's
   *  cumulative — this lets the consumer reset its per-day volume baseline
   *  when the day advances (see ChartView's applyLiveBar). */
  dayTime?: number;
  /** `volume` covers only part of the bucket (a 1-second stream bar inside a
   *  5S…45S bucket): the consumer ADDS it to the bucket instead of replacing. */
  volumeIsIncrement?: boolean;
};

/** Daily-bar stamp of the trading day `timeSec` belongs to: local midnight
 *  of that day in the symbol's exchange time zone, the timestamp convention
 *  of the provider's daily bars (verified on the current provider: US daily
 *  bars stamp 04:00/05:00 UTC = 00:00 New York). The day is the one of the extended
 *  session in progress at `timeSec`, else of the last one that closed. */
function dailyBarStamp(spec: SessionSpec, timeSec: number): number {
  const day = spec.currentOrPrevious(timeSec)?.day ?? localDay(spec.timeZone, timeSec);
  return localToUtc(spec.timeZone, day, 0);
}

/** Bucket a raw per-minute aggregate tick into a bar for `resolution`. Returns
 *  null when the resolution does not take live bar updates (the second family:
 *  a minute aggregate cannot honestly form sub-minute bars — seconds take the
 *  1-second stream, see {@link bucketSecondBar}, plus the REST tail refetch in
 *  ChartView), so the caller skips it. The returned
 *  bar carries the *tick's* OHLC at the bucket boundary; the caller merges it
 *  into / appends it onto the loaded series. */
export function bucketLiveTick(
  resolution: string,
  tick: ChartAggregate,
  session: SessionId = "ETH",
): LiveBar | null {
  // Daily family (1D/1W/1M): the poller rides today's full-session day bar
  // along on the tick, so the update is exact (open/high/low cover the whole
  // session even when the app attached mid-day — a warm daily history load
  // deliberately skips today's forming bar and this fills it). Bucketed to
  // the daily-bar stamp, then to the week/month key for 1W/1M.
  // Session-independent, like the historical daily path (no RTH variant).
  // Sessions resolve before the first bars of a symbol: none yet means no
  // loaded series to update.
  const sessions = cachedSymbolSessions(tick.symbol);
  if (!sessions) return null;
  // An interval its data plugin can't build has no bars to update.
  if (!pluginBuilds(sessions, resolution)) return null;
  const dailyCfg = dailyFamily(resolution);
  if (dailyCfg) {
    // Day-bar only: pre-market snapshots carry no day bar yet (today's daily
    // candle shows only once the regular session trades), and the minute bar
    // would fabricate one from pre-market prices.
    const src = tick.day;
    if (!src) return null;
    // A day-only tick (no minute bar in the snapshot) stamps time=0; fall back
    // to the day bar's own update stamp for the trading-day derivation.
    const dayTime = dailyBarStamp(sessions.extended, tick.time > 0 ? tick.time : src.time);
    return {
      time: dailyCfg.aggregate ? periodStart(dayTime, dailyCfg.aggregate, sessions.regular) : dayTime,
      open: src.open,
      high: src.high,
      low: src.low,
      close: src.close,
      volume: src.volume,
      dayTime,
    };
  }
  // Day-only fallback ticks (time=0) carry day OHLC, not a minute bar — they
  // must never form an intraday bucket.
  if (tick.time <= 0) return null;
  const time = minuteBucket(sessions, resolution, tick.time, session);
  if (time === null) return null;
  return {
    time,
    open: tick.open,
    high: tick.high,
    low: tick.low,
    close: tick.close,
    volume: tick.volume,
  };
}

/** Start of the minute-family bar of `resolution` that takes `timeSec`; null for another family, or a time outside
 *  the chosen session (RTH: pre/post), which has no bar to extend. */
function minuteBucket(sessions: SymbolSessions, resolution: string, timeSec: number, session: SessionId): number | null {
  const intra = minuteConfig(resolution);
  if (!intra) return null;
  const spec = sessions.spec(session);
  const iv = spec.at(timeSec);
  if (!iv) return null;
  const bucketSecs = intra.mins * 60;
  // Re-aggregated sizes (1H regular hours, 2H and 4H) take the history's
  // buckets (sessionBucketStart); the others keep the provider's clock grid,
  // which already breaks at the open; a source's own grid (barOrigin) is kept too.
  const base = sessionBaseMinutes(spec, intra.mins, symbolMinutes(sessions), sessions.barOrigin !== null);
  return sessions.barOrigin !== null
    ? sessions.barGridStart(timeSec, bucketSecs)
    : base !== null
      ? sessionBucketStart(spec, iv, timeSec, bucketSecs, base)
      : Math.floor(timeSec / bucketSecs) * bucketSecs;
}

/** Bucket a subscriber's streamed trades into a bar for `resolution`: minute bars take their price and add their
 *  volume; daily, weekly and monthly bars take the price of the regular session's (their volume is the polled day
 *  bar's). Null for the second family (the 1-second stream) and outside the chosen session. */
export function bucketTrade(resolution: string, trade: ChartTrade, session: SessionId = "ETH"): LiveBar | null {
  const sessions = cachedSymbolSessions(trade.symbol);
  if (!sessions || !pluginBuilds(sessions, resolution)) return null;
  const prices = { open: trade.price, high: trade.high, low: trade.low, close: trade.price, volumeIsIncrement: true };
  const dailyCfg = dailyFamily(resolution);
  if (dailyCfg) {
    if (!trade.regular) return null;
    const dayTime = dailyBarStamp(sessions.extended, trade.time);
    return { time: dailyCfg.aggregate ? periodStart(dayTime, dailyCfg.aggregate, sessions.regular) : dayTime, ...prices, volume: 0, dayTime };
  }
  const time = minuteBucket(sessions, resolution, trade.time, session);
  return time === null ? null : { time, ...prices, volume: trade.volume };
}

/** Bucket a 1-second stream bar into a bar for a second-family `resolution`
 *  (1S…45S). Null for any other family (minute / daily charts stay on the
 *  per-minute aggregates) and outside the chosen session. For buckets
 *  wider than one second the bar carries `volumeIsIncrement`. */
export function bucketSecondBar(
  resolution: string,
  bar: SecondAggregate,
  session: SessionId = "ETH",
): LiveBar | null {
  const second = SECOND_INTERVALS[resolution];
  if (!second) return null;
  const sessions = cachedSymbolSessions(bar.symbol);
  if (!sessions || !sessions.spec(session).contains(bar.time)) return null;
  return {
    time: Math.floor(bar.time / second.mult) * second.mult,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
    volumeIsIncrement: second.mult > 1,
  };
}

/** Bucket a data plugin's quote, taken as a trade, into a bar for a second-family `resolution` (#421): the plugin's
 *  minute bars cannot form these. The bar takes its price and adds its volume. Null for any other family (the
 *  plugin's minute and daily bars update those), an interval the plugin can't build, and outside the chosen session. */
export function bucketPluginTrade(resolution: string, trade: PluginTrade, session: SessionId = "ETH"): LiveBar | null {
  const second = SECOND_INTERVALS[resolution];
  if (!second) return null;
  const sessions = cachedSymbolSessions(trade.symbol);
  if (!sessions || !pluginBuilds(sessions, resolution) || !sessions.spec(session).contains(trade.time)) return null;
  return {
    time: Math.floor(trade.time / second.mult) * second.mult,
    // The quotes of one second sent together: the first, highest, lowest and last of them.
    open: trade.open,
    high: trade.high,
    low: trade.low,
    close: trade.price,
    volume: trade.volume,
    volumeIsIncrement: true,
  };
}

/** Subscribe to live bars for the symbol/resolution given by the accessors,
 *  reading them per-tick so the same listener follows symbol/interval changes.
 *  Four sources: the per-minute aggregates (minute + daily families), the
 *  1-second stream (second family; only flows when the key is entitled — see
 *  ./providers/capabilities), a subscriber's trades (minute + daily
 *  families) and a data plugin's quotes as trades (second family). Ticks for other symbols and non-bucketable
 *  resolutions are filtered out; `onBar` fires only with a resolution-bucketed
 *  {@link LiveBar}. Returns one unlisten handle for all. Declaring the symbol
 *  subscription on the backend is a separate concern — call
 *  {@link setLiveSymbol} for that. */
export async function subscribeBars(
  getSymbol: () => string | undefined,
  getResolution: () => string,
  onBar: (bar: LiveBar) => void,
  getSession: () => SessionId = () => "ETH",
): Promise<UnlistenFn> {
  // A charted formula takes its legs' bars (see ./spread-symbol).
  const spread = new SpreadLiveBars((leg) => legCloses.get(leg));
  /** Pass on the bar of a tick for the charted symbol, or for a leg of the charted formula. */
  const deliver = (symbol: string, make: () => LiveBar | null) => {
    const sym = getSymbol()?.toUpperCase();
    if (!sym) return;
    const s = symbol.toUpperCase();
    if (s === sym) {
      const bar = make();
      if (bar) onBar(bar);
      return;
    }
    if (!spread.hasLeg(sym, s)) return;
    const bar = make();
    if (!bar) return;
    legCloses.set(s, bar.close);
    const combined = spread.update(sym, s, bar);
    if (combined) onBar(combined);
  };
  const [offMinute, offSecond, offTrade, offPluginTrade] = await Promise.all([
    onChartAggregate((tick) => deliver(tick.symbol, () => bucketLiveTick(getResolution(), tick, getSession()))),
    onSecondAggregate((tick) => deliver(tick.symbol, () => bucketSecondBar(getResolution(), tick, getSession()))),
    onChartTrade((tick) => deliver(tick.symbol, () => bucketTrade(getResolution(), tick, getSession()))),
    onPluginTrade((trade) => deliver(trade.symbol, () => bucketPluginTrade(getResolution(), trade, getSession()))),
  ]);
  return () => {
    offMinute();
    offSecond();
    offTrade();
    offPluginTrade();
  };
}
