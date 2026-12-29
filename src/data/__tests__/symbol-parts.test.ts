import { describe, expect, it, vi } from "vitest";
import type { Candle, PluginInfo } from "../../bindings";

// The parts and the kind of a symbol, as each place of the data layer reads them: a full name, a bare ticker,
// formulas, an imported series, a data plugin's symbol, an economic series and a closed listing.
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock("../../bindings", () => ({
  commands: {
    getSymbolSession: vi.fn(async () => ({ status: "error", error: "none" })),
    getMinuteHistory: vi.fn(async () => ({ status: "ok", data: { bars: [] as Candle[], partial: false } })),
  },
}));
vi.mock("../kv", () => ({
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
  onExternalChange: () => () => undefined,
  onExternalChangePrefix: () => () => undefined,
}));
vi.mock("../providers", () => ({ defaultExchange: () => "NASDAQ" }));

import { footprintIntervals, isClosedSymbol, isEconomicSymbol, isLocalSymbol, symbolServesResolution } from "../datafeed";
import { hasFundamentals } from "../fundamentals";
import { hasLevel1 } from "../level1";
import { ownersOf, servedAsBefore, sourceOf } from "../plugin-exchanges";
import { bareTicker as tableKey } from "../script-screen";
import { isSpreadSymbol } from "../spread-symbol";
import { bareTicker, dailyOnly, exchangeOf, hasLiveData, tickerOf } from "../symbol-name";
import { fullSymbolFor } from "../../window/shell/tabs";

const FULL = "NASDAQ:AAPL";
const BARE = "AAPL";
const FORMULA = "AAPL/MSFT";
const FULL_FORMULA = "NASDAQ:AAPL/NYSE:IBM";
const LOCAL = "LOCAL:BTC_DEV";
const PLUGIN = "MT5:EURUSD";
const ECONOMIC = "ECONOMICS:UNRATE";
const CLOSED = "NASDAQ:DRAM~20170623";
/** A formula of two economic series, and one of two imported series: each is of two kinds at once. */
const ECONOMIC_FORMULA = "ECONOMICS:GDP/ECONOMICS:CPI";
const LOCAL_FORMULA = "LOCAL:A/LOCAL:B";
const ALL = [FULL, BARE, FORMULA, FULL_FORMULA, LOCAL, PLUGIN, ECONOMIC, CLOSED, ECONOMIC_FORMULA, LOCAL_FORMULA];

const table = <T>(read: (symbol: string) => T) => Object.fromEntries(ALL.map((s) => [s, read(s)]));

describe("the parts of a symbol", () => {
  // script-screen, screen-alerts, watchlist-metrics (in capitals), trade-journal.
  it("the text after the last colon, the key of the live table's rows", () => {
    expect(table(bareTicker)).toEqual({
      [FULL]: "AAPL",
      [BARE]: "AAPL",
      [FORMULA]: "AAPL/MSFT",
      [FULL_FORMULA]: "IBM",
      [LOCAL]: "BTC_DEV",
      [PLUGIN]: "EURUSD",
      [ECONOMIC]: "UNRATE",
      [CLOSED]: "DRAM~20170623",
      [ECONOMIC_FORMULA]: "CPI",
      [LOCAL_FORMULA]: "B",
    });
    expect(tableKey).toBe(bareTicker);
    // Not the ticker of a formula, which names every leg.
    expect(tickerOf(FULL_FORMULA)).toBe("AAPL/IBM");
  });

  // plugin-exchanges, diagnostics (in capitals), plugin-broker's chartSymbolFor.
  it("the text before the first colon, none for a bare ticker", () => {
    const exchange = (symbol: string) => exchangeOf(symbol).toUpperCase();
    expect(table(exchange)).toEqual({
      [FULL]: "NASDAQ",
      [BARE]: "",
      [FORMULA]: "",
      [FULL_FORMULA]: "NASDAQ",
      [LOCAL]: "LOCAL",
      [PLUGIN]: "MT5",
      [ECONOMIC]: "ECONOMICS",
      [CLOSED]: "NASDAQ",
      [ECONOMIC_FORMULA]: "ECONOMICS",
      [LOCAL_FORMULA]: "LOCAL",
    });
    expect(exchange("nse:reliance")).toBe("NSE");
    // As written: the capitals are the caller's.
    expect(exchangeOf("nse:reliance")).toBe("nse");
  });

  it("who serves a symbol goes by that exchange", () => {
    const plugin = (id: string, serving: string[]) => ({ enabled: true, connected: true, off: [], serving, manifest: { id, provides: ["datafeed"], exchange: null, exchanges: serving } }) as unknown as PluginInfo;
    // A plugin whose exchange has the name of a ticker serves no bare ticker.
    const owners = ownersOf([plugin("mt5", ["MT5"]), plugin("odd", ["AAPL"])]);
    expect(table((s) => sourceOf(owners, s))).toEqual({
      [FULL]: "",
      [BARE]: "",
      [FORMULA]: "",
      [FULL_FORMULA]: "",
      [LOCAL]: "",
      [PLUGIN]: "mt5",
      [ECONOMIC]: "",
      [CLOSED]: "",
      [ECONOMIC_FORMULA]: "",
      [LOCAL_FORMULA]: "",
    });
    expect(sourceOf(owners, "mt5:eurusd")).toBe("mt5");
    expect(servedAsBefore(owners, PLUGIN, undefined)).toBe(true);
    expect(servedAsBefore(ownersOf([{ ...plugin("mt5", []), manifest: { id: "mt5", provides: ["datafeed"], exchange: "MT5", exchanges: [] } } as unknown as PluginInfo]), PLUGIN, undefined)).toBe(false);
  });

  it("a tab's full name: a name with an exchange as it is, a bare ticker by the catalog", () => {
    expect(table(fullSymbolFor)).toEqual({
      [FULL]: FULL,
      [BARE]: FULL,
      [FORMULA]: FORMULA,
      [FULL_FORMULA]: FULL_FORMULA,
      [LOCAL]: LOCAL,
      [PLUGIN]: PLUGIN,
      [ECONOMIC]: ECONOMIC,
      [CLOSED]: CLOSED,
      [ECONOMIC_FORMULA]: ECONOMIC_FORMULA,
      [LOCAL_FORMULA]: LOCAL_FORMULA,
    });
    expect(fullSymbolFor("AAPL/NYSE:IBM")).toBe("AAPL/NYSE:IBM");
    expect(fullSymbolFor("NOT_LISTED")).toBe("NOT_LISTED");
  });
});

describe("the kind of a symbol", () => {
  const kinds = (symbol: string) =>
    [isLocalSymbol(symbol) && "local", isEconomicSymbol(symbol) && "economic", isClosedSymbol(symbol) && "closed", isSpreadSymbol(symbol) && "formula"].filter(Boolean).join("+");

  it("each test alone", () => {
    expect(table(kinds)).toEqual({
      [FULL]: "",
      [BARE]: "",
      [FORMULA]: "formula",
      [FULL_FORMULA]: "formula",
      [LOCAL]: "local",
      [PLUGIN]: "",
      [ECONOMIC]: "economic",
      [CLOSED]: "closed",
      [ECONOMIC_FORMULA]: "economic+formula",
      [LOCAL_FORMULA]: "local+formula",
    });
    expect(kinds(" local:abc ")).toBe("local");
    expect(kinds(" economics:unrate")).toBe("economic");
    for (const none of [null, undefined, ""]) expect([isLocalSymbol(none), isEconomicSymbol(none), isClosedSymbol(none)]).toEqual([false, false, false]);
  });

  // Level 1, ticks, a footprint's finer data, a data plugin's own intervals.
  it("live data of its own: one listing, not an imported or economic series, a closed listing or a formula", () => {
    const live = { [FULL]: true, [BARE]: true, [PLUGIN]: true };
    const expected = Object.fromEntries(ALL.map((s) => [s, s in live]));
    expect(table(hasLevel1)).toEqual(expected);
    expect(table(hasLiveData)).toEqual(expected);
    for (const none of [null, undefined, ""]) expect([hasLevel1(none), hasLiveData(none)]).toEqual([false, false]);
    for (const s of ALL) {
      if (s in live) continue;
      expect(footprintIntervals(s, "5", false), s).toEqual([]);
      // Ticks; an imported series answers by its own files.
      if (!isLocalSymbol(s)) expect(symbolServesResolution(s, "100T"), s).toBe(false);
    }
    expect(footprintIntervals(null, "5", false)).toEqual([]);
  });

  it("daily bars only: an economic series and a closed listing", () => {
    expect(ALL.filter(dailyOnly)).toEqual([ECONOMIC, CLOSED, ECONOMIC_FORMULA]);
    expect(dailyOnly(null)).toBe(false);
    for (const s of [ECONOMIC, CLOSED, ECONOMIC_FORMULA]) {
      expect(symbolServesResolution(s, "5"), s).toBe(false);
      expect(symbolServesResolution(s, "1D"), s).toBe(true);
      expect(symbolServesResolution(s, "1W"), s).toBe(true);
    }
    for (const s of [FULL, BARE, PLUGIN, FORMULA, FULL_FORMULA]) expect(symbolServesResolution(s, "5"), s).toBe(true);
  });

  it("company fundamentals: not an economic or imported series, nor a formula", () => {
    expect(table(hasFundamentals)).toEqual({
      [FULL]: true,
      [BARE]: true,
      [FORMULA]: false,
      [FULL_FORMULA]: false,
      [LOCAL]: false,
      [PLUGIN]: true,
      [ECONOMIC]: false,
      [CLOSED]: true,
      [ECONOMIC_FORMULA]: false,
      [LOCAL_FORMULA]: false,
    });
    expect(hasFundamentals(" local:abc")).toBe(false);
    expect(hasFundamentals("")).toBe(true);
  });
});
