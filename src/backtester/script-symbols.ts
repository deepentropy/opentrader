/**
 * The symbols of a script run besides the charted one: the bars, properties and events of the other symbols a script
 * asks for (`request.security` of another ticker, `request.dividends`...), and the stand-in symbol of a declaration
 * run.
 */
import type { ChartContext, SymbolInfo as ScriptSymbolInfo, SymbolEvents } from 'oakscriptjs/script';
import { seedSymbol } from '../data/symbol-name';
import { DEFAULT_SYMBOL, type Bar } from './types';

/** Bars of other symbols for `request.security` (keyed `symbol|timeframe` as the script asks), the calendar and
 *  properties of each symbol, and the events of the symbols `request.dividends` / `splits` / `earnings` read: plain
 *  data, sent to the workers. */
export type OtherSymbolData = {
  bars: Record<string, Bar[]>;
  info: Record<string, ScriptSymbolInfo>;
  events?: Record<string, SymbolEvents>;
};

/** The chart context with the accessors of the other symbols' bars (a request not in `symbols` is missing: the run
 *  ends with a MissingSymbolDataError listing it). */
export function chartWithSymbols(chart: ChartContext | undefined, symbols: OtherSymbolData | undefined): ChartContext {
  // request.seed reads the imported series of its symbol name (asked for like any other symbol).
  if (!symbols) return { ...chart, seedSymbol };
  return {
    ...chart,
    bars: (symbol, timeframe) => symbols.bars[`${symbol}|${timeframe}`],
    symbolInfo: (symbol) => symbols.info[symbol],
    events: (symbol) => symbols.events?.[symbol],
    seedSymbol,
  };
}

/** The bar of another symbol in a declaration run (no bars at all would be an invalid symbol). */
const DECLARATION_BAR: Bar = { time: 0, open: 0, high: 0, low: 0, close: 0, volume: 0 };

/**
 * Chart context of a declaration run (zero bars): what a script declares (title, inputs, plots, strategy()
 * properties) does not depend on the symbol, but the session functions (timeframe.change, time(tf, session)...)
 * need a session and a time zone to be called at all, and the symbol values (syminfo.mintick...) must be known to be
 * read. No bar is read, so the always-open session in UTC and the default symbol stand in for any symbol. Its ticker
 * stands in too: a script that asks a series of its own symbol (`request.security(syminfo.tickerid + "_OI", …)`,
 * #383) reads it at its top level.
 */
/** The symbol fields (syminfo.*) of a declaration run: none, so that a script that reads them at its top level, or inside
 *  request.security, declares itself. */
const DECLARATION_FIELDS: ScriptSymbolInfo = {
  timezone: 'Etc/UTC',
  session: '24x7',
  mintick: DEFAULT_SYMBOL.mintick,
  pointvalue: DEFAULT_SYMBOL.pointValue,
  mincontract: DEFAULT_SYMBOL.qtyStep,
  symbolType: 'stock',
  currency: 'USD',
  description: null,
  basecurrency: null,
  country: null,
  currentContract: null,
  expirationDate: null,
  sector: null,
  industry: null,
  isin: null,
  volumetype: null,
  employees: null,
  shareholders: null,
  sharesOutstandingTotal: null,
  sharesOutstandingFloat: null,
  recommendations: null,
  targetPrice: null,
};

export const DECLARATION_CHART: ChartContext = {
  tickerid: 'DECLARATION:SYMBOL',
  timeframe: '1D',
  sessionType: 'regular',
  ...DECLARATION_FIELDS,
  // Another symbol of request.security runs on one empty bar with the same fields, request.dividends... on no event.
  bars: () => [DECLARATION_BAR],
  symbolInfo: () => DECLARATION_FIELDS,
  events: () => ({}),
};
