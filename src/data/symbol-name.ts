/*
 * Symbol name helpers. A symbol's identity is its full name
 * "EXCHANGE:TICKER" (charts, watchlists, drawings, alerts, live events), so a
 * provider listing one ticker on two exchanges can serve both.
 */
import { defaultExchange } from "./providers";
import { isSpreadSymbol, spreadLegs, spreadShortName } from "./spread-symbol";

/** "EXCHANGE:TICKER" → its parts; bare tickers default to the active
 *  provider's default exchange. */
/** Symbol of a script's `request.seed(source, symbol, …)`: the imported series of that name (`LOCAL:<SYMBOL>`,
 *  data/local-series); the source (a data repository) has no place in the app. */
export function seedSymbol(_source: string, symbol: string): string {
  return `LOCAL:${symbol.trim().toUpperCase()}`;
}

export function splitSymbol(symbol: string): { exchange: string; ticker: string } {
  // A formula: its first leg's exchange, its legs' tickers ("NASDAQ:AAPL/NASDAQ:MSFT" → NASDAQ, "AAPL/MSFT").
  if (isSpreadSymbol(symbol)) {
    const first = spreadLegs(symbol)[0] ?? "";
    return { exchange: first.includes(":") ? first.slice(0, first.indexOf(":")) : defaultExchange(), ticker: spreadShortName(symbol) };
  }
  const head = symbol.split(",")[0].trim();
  if (head.includes(":")) {
    const [exchange, ticker] = head.split(":");
    return { exchange, ticker };
  }
  return { exchange: defaultExchange(), ticker: head };
}

/** The exchange a name starts with ("NASDAQ:AAPL" → "NASDAQ"), as written; "" for a bare ticker. The text before
 *  the first colon: of a formula, its first leg's when that leg names one. Unlike {@link splitSymbol}, no default
 *  exchange is given: who serves a symbol (a data plugin, the app's own source) goes by what its name says. */
export function exchangeOf(symbol: string): string {
  const colon = symbol.indexOf(":");
  return colon >= 0 ? symbol.slice(0, colon) : "";
}

/** The text after the last colon ("NASDAQ:AAPL" → "AAPL"; a bare ticker as is), as the screener's live table and
 *  the watchlist's values key their rows. Not {@link tickerOf}: of a formula it gives the last leg's ticker, where
 *  tickerOf names every leg; those tables hold no formula. */
export function bareTicker(symbol: string): string {
  return symbol.split(":").pop() ?? symbol;
}

/** True for an imported series' symbol ("LOCAL:BTC_DEV", data/local-series). */
export function isLocalSymbol(symbol: string | null | undefined): boolean {
  return !!symbol && /^LOCAL:/i.test(symbol.trim());
}

/** True for an economic series symbol ("ECONOMICS:UNRATE"): one value per
 *  observation date, daily or coarser intervals only, no live data. */
export function isEconomicSymbol(symbol: string | null | undefined): boolean {
  return !!symbol && /^ECONOMICS:/i.test(symbol.trim());
}

/** True for a symbol with live data of its own (trades and ticks, level 1): one listing of an exchange or of a data
 *  plugin, not an imported series, an economic series, a closed listing or a formula (made from its legs' data). */
export function hasLiveData(symbol: string | null | undefined): symbol is string {
  return !!symbol && !isLocalSymbol(symbol) && !isEconomicSymbol(symbol) && !isClosedSymbol(symbol) && !isSpreadSymbol(symbol);
}

/** True for a symbol with daily bars only, loaded whole: an economic series, a closed listing. */
export function dailyOnly(symbol: string | null | undefined): boolean {
  return isEconomicSymbol(symbol) || isClosedSymbol(symbol);
}

/** True for a full name ("NASDAQ:AAPL"; a formula naming every leg in full). */
export function isFullSymbol(symbol: string): boolean {
  if (isSpreadSymbol(symbol)) return spreadLegs(symbol).every((leg) => leg.includes(":"));
  return symbol.includes(":");
}

/** A closed listing of a symbol: the security that used the ticker until its last session, written
 *  "NASDAQ:DRAM~20170623" (Dataram Corp, DRAM until 23/06/2017; the backend's data/listings.rs). No lookup by ticker
 *  finds it: it has its own daily bars only, no live data. */
const CLOSED = /^(?:[^:,]+:)?([^:,~]+)~(\d{4})(\d{2})(\d{2})$/;

/** The ticker and last session (`YYYY-MM-DD`) of a closed listing; null for any other symbol. */
export function closedListingOf(symbol: string | null | undefined): { ticker: string; last: string } | null {
  const m = CLOSED.exec((symbol ?? "").trim());
  return m ? { ticker: m[1], last: `${m[2]}-${m[3]}-${m[4]}` } : null;
}

/** True for a closed listing ("NASDAQ:DRAM~20170623"). */
export function isClosedSymbol(symbol: string | null | undefined): boolean {
  return closedListingOf(symbol) !== null;
}

/** The symbol of the closed listing of `ticker` that ended on `last` (`YYYY-MM-DD`). */
export function closedSymbol(exchange: string, ticker: string, last: string): string {
  const name = `${ticker}~${last.replace(/-/g, "")}`;
  return exchange ? `${exchange}:${name}` : name;
}

/** A last session (`YYYY-MM-DD`) as shown: dd/mm/yyyy. */
export function closedDateText(last: string): string {
  const [y, m, d] = last.split("-");
  return `${d}/${m}/${y}`;
}

/** The ticker as shown: a closed listing's without its last session ("DRAM"); the ticker part otherwise. */
export function shownTicker(symbol: string): string {
  return closedListingOf(symbol)?.ticker ?? tickerOf(symbol);
}

/** Ticker part of a symbol ("NASDAQ:AAPL" → "AAPL"; a bare ticker as is). */
export function tickerOf(symbol: string): string {
  return splitSymbol(symbol).ticker;
}
