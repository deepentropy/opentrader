/*
 * The symbols of the app as the Community sees them: which can hold public posts, and the stock tickers of the
 * active watchlist.
 */
import { isEconomicSymbol } from "../../../data/datafeed";
import { isLocalSymbol } from "../../../data/local-series";
import { exchangeOwners, sourceOf } from "../../../data/plugin-exchanges";
import { isSpreadSymbol } from "../../../data/spread-symbol";
import { tickerOf } from "../../../data/symbol-name";
import { isSectionId, listItems, watchlistStore } from "../../../data/watchlist-store";
import { stockTickers } from "./community-source";

/** A symbol the Community can hold public posts on: not an imported series, a formula, an economic series or a data
 *  plugin's symbol (the server still refuses a ticker it doesn't list). */
export function publicSymbol(symbol: string | undefined): boolean {
  if (!symbol || isLocalSymbol(symbol) || isSpreadSymbol(symbol) || isEconomicSymbol(symbol)) return false;
  const owners = exchangeOwners();
  return !owners || sourceOf(owners, symbol) === "";
}

/** The active watchlist's stock tickers (the server keeps the US stocks and ETFs). */
export function watchlistTickers(): string[] {
  const l = watchlistStore.active();
  if (!l) return [];
  return stockTickers(listItems(l).filter((id) => !isSectionId(id)).map((s) => tickerOf(s)));
}
