import { describe, expect, it, vi } from "vitest";

vi.mock("../providers", () => ({ defaultExchange: () => "NASDAQ" }));

import { closedDateText, closedListingOf, closedSymbol, isClosedSymbol, isFullSymbol, shownTicker, splitSymbol, tickerOf } from "../symbol-name";

describe("splitSymbol", () => {
  it("splits a full name", () => {
    expect(splitSymbol("NYSE:IBM")).toEqual({ exchange: "NYSE", ticker: "IBM" });
    expect(splitSymbol("NYSE:BRK.B")).toEqual({ exchange: "NYSE", ticker: "BRK.B" });
  });

  it("gives a bare ticker the default exchange, trimmed", () => {
    expect(splitSymbol("AAPL")).toEqual({ exchange: "NASDAQ", ticker: "AAPL" });
    expect(splitSymbol("  AAPL ")).toEqual({ exchange: "NASDAQ", ticker: "AAPL" });
  });

  it("reads only the part before a comma", () => {
    expect(splitSymbol("NYSE:IBM, NASDAQ:AAPL")).toEqual({ exchange: "NYSE", ticker: "IBM" });
    expect(splitSymbol(" MSFT ,x")).toEqual({ exchange: "NASDAQ", ticker: "MSFT" });
  });
});

describe("isFullSymbol / tickerOf", () => {
  it("a full name has an exchange prefix", () => {
    expect(isFullSymbol("NASDAQ:AAPL")).toBe(true);
    expect(isFullSymbol("AAPL")).toBe(false);
    expect(isFullSymbol("")).toBe(false);
  });

  it("tickerOf", () => {
    expect(tickerOf("NASDAQ:AAPL")).toBe("AAPL");
    expect(tickerOf("AAPL")).toBe("AAPL");
    expect(tickerOf("")).toBe("");
  });
});

describe("closed listings", () => {
  it("reads the ticker and the last session from a closed listing's name", () => {
    expect(closedListingOf("NASDAQ:DRAM~20170623")).toEqual({ ticker: "DRAM", last: "2017-06-23" });
    expect(closedListingOf("DRAM~20170623")).toEqual({ ticker: "DRAM", last: "2017-06-23" });
    expect(closedListingOf("NASDAQ:DRAM")).toBeNull();
    expect(isClosedSymbol("NASDAQ:DRAM~20170623")).toBe(true);
    expect(isClosedSymbol("NASDAQ:DRAM")).toBe(false);
  });

  it("shows the plain ticker and the closing date as dd/mm/yyyy", () => {
    expect(shownTicker("NASDAQ:DRAM~20170623")).toBe("DRAM");
    expect(shownTicker("NASDAQ:DRAM")).toBe("DRAM");
    expect(closedDateText("2017-06-23")).toBe("23/06/2017");
    expect(closedSymbol("NASDAQ", "DRAM", "2017-06-23")).toBe("NASDAQ:DRAM~20170623");
  });
});
