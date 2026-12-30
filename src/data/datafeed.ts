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
 * This file is the front door: it holds the contract's entry points and
 * re-exports the feed's other jobs from sibling modules — the interval tables
 * (./datafeed-resolutions), the chart events (./datafeed-events) and the live
 * bar bucketing (./datafeed-live-bars); the session-anchored bars
 * (./datafeed-session-bars) are read by the history and the live bars only.
 *
 * Time is UNIX seconds everywhere (lightweight-charts UTCTimestamp), matching
 * the backend `Candle.time`.
 */
import { commands, type Candle, type EconomicCountry, type SymbolSearchResult } from "../bindings";
import {
  getSecondHistory,
  getSecondHistoryTail,
  getAggregatesBefore,
  getDailyHistoryBefore,
  getTickerInfo,
} from "./datafeed-rest";
import { getItem, onExternalChange, setItem } from "./kv";
import { retryTransient } from "./connection";
import { onChartAggregate, onChartTrade, onPluginTrade, onSecondAggregate } from "./datafeed-live";
import { exchangeCode, exchangeName } from "./providers";
import { dailyOnly, isClosedSymbol, isEconomicSymbol, isFullSymbol, splitSymbol } from "./symbol-name";
import { symbolSessions, type SessionId, type SessionSpec } from "./session";
import { aggregateCandles, periodStart, type AggregatePeriod } from "./bars/chart-aggregate";
import { isLocalSymbol, localBarsBefore, localDailyBars, localIntradayBars, localPeriodBars } from "./local-series";
import { tickBarMs, tickBars, tickCount, ticksPerPage, type TickRow } from "./tick-bars";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { combineSpreadBars, isSpreadSymbol, normalizeSpread, parseSpread, spreadLegs, SpreadLiveBars } from "./spread-symbol";
import { dataOf, unwrap } from "./command-result";
import { serverNow } from "./server-clock";
import { promiseCache } from "./promise-cache";
import { SECOND_INTERVALS, dailyConfig, dataDelaySec, dailyFamily, isSupportedResolution, minuteConfig, pluginBuilds, servesTicks, symbolMinutes } from "./datafeed-resolutions";
import { inSession, sessionBaseMinutes, sessionBars } from "./datafeed-session-bars";
import { bucketLiveTick, bucketPluginTrade, bucketSecondBar, bucketTrade, type LiveBar } from "./datafeed-live-bars";

// Re-export so consumers have one import surface for the daily-aggregation
// helpers as well as the feed itself.
export { aggregateCandles } from "./bars/chart-aggregate";
export type { AggregatePeriod } from "./bars/chart-aggregate";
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

// The feed's jobs kept in sibling modules, part of its surface.
export {
  DAILY_ARCHIVE_START,
  aggregateUnitFor,
  dailyLoadIsWhole,
  footprintIntervals,
  footprintTicksSupported,
  historyPageDays,
  initialViewBars,
  intervalLabel,
  isChartableResolution,
  isIntradayInterval,
  isIntradayResolution,
  isSecondResolution,
  isSupportedResolution,
  setRealtimeData,
  shortPageSecs,
  supportedResolutions,
  symbolServesResolution,
  unsupportedIntervalMessage,
} from "./datafeed-resolutions";
export { getEvents, pluginChartEvents } from "./datafeed-events";
export type { ChartEvent } from "./datafeed-events";
export { bucketLiveTick, bucketPluginTrade, bucketSecondBar, bucketTrade } from "./datafeed-live-bars";
export type { LiveBar } from "./datafeed-live-bars";
export type { SessionId } from "./session";

// ── Symbol helpers ──────────────────────────────────────────────────────────

export { splitSymbol, tickerOf, isFullSymbol, isClosedSymbol, isEconomicSymbol, closedListingOf, closedDateText, shownTicker } from "./symbol-name";

// Exchange-code naming is the one vendor-specific presentation transform; it
// lives in the active provider adapter (./providers) and is re-exported here so
// the datafeed stays the single front door for consumers (e.g. WatchlistDetail).
export { exchangeName };

/** The economy of an economic series: the international series' ids start with its code ("ECONOMICS:DE_INFL"),
 *  the others are US series. */
export function economicCountry(symbol: string): string {
  return /^ECONOMICS:([A-Z]{2})_[A-Z0-9]+$/i.exec(symbol.trim())?.[1].toUpperCase() ?? "US";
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

const fullNames = promiseCache<string>();

/** Full name ("NASDAQ:AAPL") of a symbol: as is when it has an exchange,
 *  else its primary listing from the provider's reference data (one lookup
 *  per ticker per run). Rejects when the lookup fails. */
export function toFullSymbol(symbol: string): Promise<string> {
  const s = symbol.trim().toUpperCase();
  const spread = isSpreadSymbol(s);
  if (!spread && isFullSymbol(s)) return Promise.resolve(s);
  // A formula: each leg's full name (see ./spread-symbol).
  return fullNames.get(s, () =>
    spread
      ? normalizeSpread(s, toFullSymbol).then((r) => r ?? Promise.reject(new Error(`unknown symbol: ${symbol}`)))
      : resolveSymbol(s).then((r) => r.fullName),
  );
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
  return unwrap(commands.searchTickers(query, type));
}

/** Economy tab of the symbol search: series matching `query` (the most popular for an empty query) within a source
 *  agency, a category and / or an economy (null = all). */
export async function searchEconomic(query: string, source: string | null, category: string | null, country: string | null = null): Promise<SymbolSearchResult[]> {
  return unwrap(commands.searchEconomic(query, source, category, country));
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
  if (dailyOnly(symbol) && !dailyFamily(resolution)) return { bars: [], daily: null, aggregate: null };
  const adjusted = isAdjusted();
  const second = SECOND_INTERVALS[resolution];
  if (second) {
    const [history, sessions] = await Promise.all([
      getSecondHistory(symbol, second.mult, second.days, adjusted),
      symbolSessions(symbol),
    ]);
    // Second buckets divide every minute open, so an exact filter suffices.
    const spec = sessions.spec(session);
    const bars = inSession(history.bars, spec);
    const older = bars.length === 0 ? lastCloseBefore(history.bars, spec) : null;
    return {
      bars: older === null ? bars : await secondsBefore(symbol, second.mult, older, second.days, adjusted, spec),
      daily: null,
      aggregate: null,
      partial: history.partial,
    };
  }
  const intra = minuteConfig(resolution);
  if (intra) {
    const sessions = await symbolSessions(symbol);
    // A size its data plugin can't build: no bars (the chart shows the interval is not supported).
    if (!pluginBuilds(sessions, resolution)) return { bars: [], daily: null, aggregate: null };
    const spec = sessions.spec(session);
    const base = sessionBaseMinutes(spec, intra.mins, symbolMinutes(sessions), sessions.barOrigin !== null);
    const history = await unwrap(commands.getMinuteHistory(symbol, intra.days, base ?? intra.mins, adjusted));
    const bars = sessionBars(history.bars, sessions, spec, intra.mins, base);
    return { bars, daily: null, aggregate: null, partial: history.partial };
  }
  const cfg = dailyConfig(resolution);
  // The session is not needed to fetch daily bars, but resolving it with them
  // (in parallel) means every loaded chart knows its symbol's session (status,
  // countdown, profile periods).
  const [res, sessions] = await Promise.all([commands.getDailyHistory(symbol, cfg.days, adjusted), symbolSessions(symbol)]);
  const history = dataOf(res);
  const daily = history.bars;
  const bars = cfg.aggregate ? aggregateCandles(daily, cfg.aggregate, sessions.regular) : daily;
  return { bars, daily, aggregate: cfg.aggregate ?? null, partial: history.partial };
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
    return retryTransient(async () => (await unwrap(commands.getDailyHistory(symbol, YEAR_DAYS, isAdjusted()))).bars, wanted);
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
  if (dailyOnly(symbol)) return [];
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
    const spec = (await symbolSessions(symbol)).spec(session);
    return secondsBefore(symbol, second.mult, beforeSec, spanDays ?? second.days, adjusted, spec);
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

/** The end of the last session before `rows`; null without rows or sessions before them. */
function lastCloseBefore(rows: { time: number | null }[], spec: SessionSpec): number | null {
  const first = rows[0]?.time;
  return first == null ? null : (spec.previous(first)?.end ?? null);
}

/** Pages of seconds bars read at most to find some in the session. */
const SECOND_SESSION_PAGES = 4;

/** One page of seconds bars in `spec`'s sessions before `beforeSec`. A page that holds none (a source of short pages
 *  gives the evening's bars to a regular-hours chart, #473) is followed by the one that ends at the last close. */
async function secondsBefore(symbol: string, mult: number, beforeSec: number, days: number, adjusted: boolean, spec: SessionSpec): Promise<Candle[]> {
  let before = beforeSec;
  for (let page = 0; page < SECOND_SESSION_PAGES; page++) {
    const rows = await getAggregatesBefore(symbol, "second", mult, before, days, adjusted);
    const bars = inSession(rows, spec);
    const close = bars.length === 0 ? lastCloseBefore(rows, spec) : null;
    if (close === null) return bars;
    before = close;
  }
  return [];
}

/** The end of the last session before a time out of the sessions; null in one, or without any before. */
function lastCloseMs(spec: SessionSpec, ms: number): number | null {
  const sec = Math.floor(ms / 1000);
  const close = spec.contains(sec) ? undefined : spec.previous(sec)?.end;
  return close === undefined ? null : close * 1000;
}

/** Pages of ticks read at most for one page of tick bars in a session. */
const TICK_SESSION_PAGES = 6;

/** Bars of `n` ticks of a symbol: one page of whole bars before
 *  `beforeMs` (none: up to now), in the chosen session. None for a symbol
 *  without ticks. A source slow to give its ticks answers fewer than asked
 *  while it has older ones (#473): the page is then what it gave, once that
 *  makes a bar. */
async function tickHistory(symbol: string, n: number, beforeMs: number | null, session: SessionId): Promise<Candle[]> {
  if (!servesTicks(symbol)) return [];
  const spec = (await symbolSessions(symbol)).spec(session);
  const want = ticksPerPage(n);
  // Ticks out of the session are passed over, from one close to read before to the next: a regular-session chart
  // before the open, or after a holiday, finds only extended-hours trades in the newest ones, a night of them can be
  // more than the pages read here.
  let kept: TickRow[] = [];
  let before = beforeMs ?? lastCloseMs(spec, serverNow());
  for (let page = 0; page < TICK_SESSION_PAGES && kept.length < want; page++) {
    const ticks = (await unwrap(commands.getTicks(symbol, before, null, want))) as TickRow[];
    kept = [...ticks.filter((t) => spec.contains(Math.floor(t.timeMs / 1000))), ...kept];
    if (ticks.length === 0 || (ticks.length < want && kept.length >= n)) break;
    before = lastCloseMs(spec, ticks[0].timeMs) ?? ticks[0].timeMs;
  }
  // Whole bars, counted from the newest tick: the ticks left over are the next page's newest.
  const whole = Math.min(want, kept.length - (kept.length % n)) || kept.length;
  const bars = tickBars(kept.slice(kept.length - whole), n);
  // A page before a loaded bar stays before it.
  return beforeMs === null ? bars : bars.filter((b) => tickBarMs(b.time as number) < beforeMs);
}

/** Ticks a footprint reads at most (the reference reads up to 3 million): pages of 100,000. */
const FOOTPRINT_MAX_TICKS = 500_000;
const FOOTPRINT_TICK_PAGE = 100_000;

/** The newest ticks of a symbol back to `sinceMs` (in the chosen session, oldest first), for footprints from tick
 *  data, and whether they reach it (not when the source gave no older ones, or the read stopped at
 *  FOOTPRINT_MAX_TICKS). */
export async function getTicksSince(symbol: string, sinceMs: number, session: SessionId = "ETH"): Promise<{ ticks: TickRow[]; complete: boolean }> {
  if (!servesTicks(symbol)) return { ticks: [], complete: false };
  const spec = (await symbolSessions(symbol)).spec(session);
  const pages: TickRow[][] = [];
  let read = 0;
  let before = lastCloseMs(spec, serverNow());
  let complete = false;
  while (read < FOOTPRINT_MAX_TICKS) {
    const ticks = (await unwrap(commands.getTicks(symbol, before, null, FOOTPRINT_TICK_PAGE))) as TickRow[];
    pages.unshift(ticks);
    read += ticks.length;
    if (ticks.length > 0 && ticks[0].timeMs <= sinceMs) {
      complete = true;
      break;
    }
    // The source has no older ticks, or takes long to give them (#473): the footprints of the newest bars.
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
 *  ended there), for Bar Replay on a tick chart (#377). Out of the session,
 *  they are read from its next open. */
export async function getTicksFrom(symbol: string, fromMs: number, count: number, session: SessionId = "ETH", skip = 0): Promise<TickPage> {
  if (!servesTicks(symbol)) return { ticks: [], more: false, lastMs: null, atLast: 0 };
  const spec = (await symbolSessions(symbol)).spec(session);
  const open = (spec.currentOrNext(Math.floor(fromMs / 1000))?.start ?? 0) * 1000;
  // The session has not opened yet: no ticks to come.
  if (open > serverNow()) return { ticks: [], more: false, lastMs: null, atLast: 0 };
  const from = Math.max(fromMs, open);
  const all = (await unwrap(commands.getTicks(symbol, null, from, count))) as TickRow[];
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
  const spread = new SpreadLiveBars((leg) => legCloses.get(leg), () => serverNow() / 1000 - dataDelaySec(spreadLegs(getSymbol() ?? "")[0]));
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
    if (!spread.hasLeg(sym, s, `${getResolution()}|${getSession()}`)) return;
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
