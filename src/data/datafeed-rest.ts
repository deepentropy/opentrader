/*
 * Datafeed REST calls — the backend history and reference commands
 * (aggregates, scroll-back pagers, ticker info/snapshot, headlines) behind the
 * datafeed facade. Vendor-neutral: which provider serves a call is the
 * backend's concern (see `data/provider`). What lives here is only what the
 * generated commands don't do: routing imported series to ./local-series,
 * retrying a lost connection and sharing one request between callers.
 */
import { createSignal } from "solid-js";
import * as gen from "../bindings";
import { commands, type Candle, type History, type TickerInfo } from "../bindings";
import { isTransientError, retryTransient } from "./connection";
import { isNotFoundError, noteSymbolError } from "./unknown-symbols";
import { isLocalSymbol, localSnapshot, localTickerInfo } from "./local-series";
import { evaluateSpread, isSpreadSymbol, parseSpread, spreadKeepsCurrency, spreadLegs, spreadQuote, spreadShortName } from "./spread-symbol";

export type { TickerInfo } from "../bindings";

/** `T` with the fields `K` never null. The generated types read every Rust
 *  `f64` as `number | null` (serde would write a NaN as null); the backend only
 *  sends finite numbers in the fields named here, so the feed promises numbers.
 *  `Option` fields stay nullable. */
export type Finite<T, K extends keyof T> = Omit<T, K> & { [P in K]: NonNullable<T[P]> };

/** Latest quote of a symbol; `source` is "live" when today's session traded, else "prev". */
export type Snapshot = Omit<
  Finite<gen.Snapshot, "last" | "change" | "changePercent" | "dayHigh" | "dayLow" | "dayVolume" | "updatedMs">,
  "source"
> & { source: "live" | "prev" };
/** One headline for the chart's "Latest news" lollipop (newest first); `published` is UNIX ms. */
export type NewsItem = Finite<gen.NewsItem, "published">;

type CommandResult<T> = { status: "ok"; data: T } | { status: "error"; error: string };

/** A command's value, or its error thrown as the backend sent it: callers and
 *  ./connection read that text to tell a lost connection from a final failure. */
export async function unwrap<T>(result: Promise<CommandResult<T>>): Promise<T> {
  const r = await result;
  if (r.status === "error") throw r.error;
  return r.data;
}

/** Fetch `mult`-second OHLC bars for `symbol` over the trailing `days`.
 *  Throws on backend error (the caller wraps in try/catch). */
export async function getSecondHistory(
  symbol: string,
  mult: number,
  days: number,
  adjusted = true,
): Promise<History> {
  return unwrap(commands.getSecondHistory(symbol, mult, days, adjusted));
}

/** Live-tail refresh for the seconds frames: `mult`-second bars strictly newer
 *  than `sinceSec`. The 30s refresh loop merges these instead of refetching the
 *  whole 1-3 day window. Throws on backend error. */
export async function getSecondHistoryTail(
  symbol: string,
  mult: number,
  sinceSec: number,
  adjusted = true,
): Promise<Candle[]> {
  return unwrap(commands.getSecondHistoryTail(symbol, mult, sinceSec, adjusted));
}

/** Scroll-back pager for the REST frames (seconds + minutes): one older window
 *  of `mult`-`timespan` bars strictly before `beforeSec` (the time, in seconds,
 *  of the chart's oldest loaded bar). `spanDays` sizes the window. Returns `[]`
 *  when no older bars exist (history exhausted). Throws on backend error. */
export async function getAggregatesBefore(
  symbol: string,
  timespan: "second" | "minute",
  mult: number,
  beforeSec: number,
  spanDays: number,
  adjusted = true,
): Promise<Candle[]> {
  return unwrap(commands.getAggregatesBefore(symbol, timespan, mult, beforeSec, spanDays, adjusted));
}

/** Scroll-back pager for the daily family (1D/1W/1M): older daily candles
 *  strictly before `beforeSec`, from the same S3 source as the initial daily
 *  load. The caller keeps the underlying daily bars and re-aggregates 1W/1M.
 *  Returns `[]` when exhausted. Throws on backend error. */
export async function getDailyHistoryBefore(
  symbol: string,
  beforeSec: number,
  spanDays: number,
  adjusted = true,
): Promise<Candle[]> {
  return unwrap(commands.getDailyHistoryBefore(symbol, beforeSec, spanDays, adjusted));
}

/** Reference data changes at most once a day: an answer is reused for an hour.
 *  A data plugin's comes from the app's memory, kept until the plugin says it
 *  changed (#400): asking again costs the plugin nothing. */
const INFO_TTL_MS = 60 * 60_000;

/** A request the server kept failing (see retryTransient) is not sent again
 *  for this long: a look at the symbol would start its retries over. */
const FAILED_TTL_MS = 5 * 60_000;

/** Ticker info requests, one per symbol: every caller waiting out a lost
 *  connection shares one retry loop, and the answer serves every caller for
 *  INFO_TTL_MS. So does "unknown symbol" (a watchlist of uploaded junk would
 *  ask at every look, #355); a server error, FAILED_TTL_MS; another failure
 *  is not kept. */
const infoCache = new Map<string, { at: number; ttl: number; done: boolean; p: Promise<TickerInfo> }>();

/** Bumped when the kept answers are forgotten (see forgetTickerInfo). */
const [infoEpoch, setInfoEpoch] = createSignal(0);
export const tickerInfoEpoch = infoEpoch;

/** Reference data of `symbol`; a server that cannot be reached is tried again
 *  until it answers (see ./connection). An effect that asks runs again when the
 *  answers are forgotten. */
export function getTickerInfo(symbol: string): Promise<TickerInfo> {
  infoEpoch();
  if (isLocalSymbol(symbol)) return localTickerInfo(symbol);
  if (isSpreadSymbol(symbol)) return spreadTickerInfo(symbol);
  const hit = infoCache.get(symbol);
  if (hit && Date.now() - hit.at < hit.ttl) return hit.p;
  const p = retryTransient(() => unwrap(commands.getTickerInfo(symbol)));
  const entry = { at: Date.now(), ttl: INFO_TTL_MS, done: false, p };
  infoCache.set(symbol, entry);
  p.then(
    () => { entry.at = Date.now(); entry.done = true; },
    (e) => {
      entry.done = true;
      if (isNotFoundError(e)) entry.at = Date.now();
      else if (isTransientError(e)) Object.assign(entry, { at: Date.now(), ttl: FAILED_TTL_MS });
      else if (infoCache.get(symbol) === entry) infoCache.delete(symbol);
      noteSymbolError(symbol, e);
    },
  );
  return p;
}

/** Forget the answers kept (the data plugins changed, #371): a plugin that was
 *  starting or waiting for its settings answered "unknown symbol" or a bare
 *  row, which the plugin now serves in full. With `which`, only those of the
 *  symbols it names (a plugin reloaded its reference data, #400). A request
 *  still waiting is kept: it gets the new answer. */
export function forgetTickerInfo(which?: (symbol: string) => boolean): void {
  for (const [symbol, entry] of infoCache) if (entry.done && (!which || which(symbol))) infoCache.delete(symbol);
  setInfoEpoch((n) => n + 1);
}

/** Latest quote of `symbol`; a server that cannot be reached is tried again
 *  while `wanted()` holds (see ./connection). */
export function getTickerSnapshot(symbol: string, wanted?: () => boolean): Promise<Snapshot> {
  if (isLocalSymbol(symbol)) return localSnapshot(symbol);
  if (isSpreadSymbol(symbol)) return spreadSnapshot(symbol, wanted);
  return retryTransient(() => unwrap(commands.getTickerSnapshot(symbol)) as Promise<Snapshot>, wanted);
}

/** A formula's reference data: its name with its legs' tickers, the exchange of its first leg (the reference's), a
 *  currency only for a price in its legs' currency. */
async function spreadTickerInfo(symbol: string): Promise<TickerInfo> {
  const tree = parseSpread(symbol);
  if (!tree) throw new Error(`unknown symbol: ${symbol}`);
  const first = await getTickerInfo(spreadLegs(symbol)[0]);
  const name = spreadShortName(symbol);
  return {
    ticker: name,
    name,
    exchange: first.exchange,
    industry: null,
    sector: null,
    currency: spreadKeepsCurrency(tree) ? first.currency : null,
    description: null,
    homepageUrl: null,
    totalEmployees: null,
    marketCap: null,
    figi: null,
    symbolType: "spread",
    securityType: null,
    iconUrl: null,
    sharesOutstanding: null,
    root: null,
    isin: null,
    baseCurrency: null,
    country: first.country,
    currentContract: null,
    expiration: null,
    volumeType: null,
    closed: null,
  };
}

/** A formula's quote from its legs' (see spreadQuote); its volume is theirs summed. */
async function spreadSnapshot(symbol: string, wanted?: () => boolean): Promise<Snapshot> {
  const tree = parseSpread(symbol);
  if (!tree) throw new Error(`unknown symbol: ${symbol}`);
  const legs = spreadLegs(symbol);
  const snaps = await Promise.all(legs.map((l) => getTickerSnapshot(l, wanted)));
  const byLeg = new Map(legs.map((l, k) => [l, snaps[k]]));
  const q = spreadQuote(tree, (l) => byLeg.get(l));
  if (!q) throw new Error(`no quote: ${symbol}`);
  // The day's range as a bar's: the formula of the highs, of the lows and the last price, the extremes of them.
  const day = [q.last, evaluateSpread(tree, (l) => byLeg.get(l)?.dayHigh), evaluateSpread(tree, (l) => byLeg.get(l)?.dayLow)].filter((v) => !Number.isNaN(v));
  return {
    ticker: spreadShortName(symbol),
    last: q.last,
    change: q.change,
    changePercent: q.changePercent,
    dayHigh: Math.max(...day),
    dayLow: Math.min(...day),
    dayVolume: snaps.reduce((sum, s) => sum + (s.dayVolume ?? 0), 0),
    extChangePercent: null,
    source: snaps.some((s) => s.source === "live") ? "live" : "prev",
    updatedMs: Math.max(0, ...snaps.map((s) => s.updatedMs ?? 0)),
  };
}

/** Charts of the same symbol refresh their headline on the same period: one
 *  request serves them all for NEWS_SHARE_MS. */
const NEWS_SHARE_MS = 60_000;
const newsCache = new Map<string, { at: number; p: Promise<NewsItem[]> }>();

/** Newest `limit` headlines tagged with `symbol`. Rejects on backend failure;
 *  a failure is not kept. */
export function getLatestNews(symbol: string, limit = 1): Promise<NewsItem[]> {
  if (isLocalSymbol(symbol) || isSpreadSymbol(symbol)) return Promise.resolve([]);
  const key = `${symbol}|${limit}`;
  const hit = newsCache.get(key);
  if (hit && Date.now() - hit.at < NEWS_SHARE_MS) return hit.p;
  const p = unwrap(commands.getLatestNews(symbol, limit)) as Promise<NewsItem[]>;
  const entry = { at: Date.now(), p };
  newsCache.set(key, entry);
  p.catch(() => { if (newsCache.get(key) === entry) newsCache.delete(key); });
  return p;
}
