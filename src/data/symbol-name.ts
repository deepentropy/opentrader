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
