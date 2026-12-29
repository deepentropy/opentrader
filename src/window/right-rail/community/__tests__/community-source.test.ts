// What the Community panel shows, as plain values: the saved source and order, the community of a source, the names.
import { describe, expect, it } from "vitest";
import { GENERAL } from "../../../../community-shared/contract";
import { communityOf, label, sameSymbol, savedSort, savedSource, sourceLabel, stockTickers } from "../community-source";

describe("the source kept from the last time", () => {
  it("is taken back when it is still one", () => {
    for (const s of ["chart", "following", "all", "private", GENERAL, "t:AAPL"]) expect(savedSource(s)).toBe(s);
  });

  it("falls back on the chart's ticker", () => {
    expect(savedSource(null)).toBe("chart");
    expect(savedSource("")).toBe("chart");
    expect(savedSource("something else")).toBe("chart");
    expect(savedSource("c:other")).toBe("chart");
  });
});

describe("the order kept from the last time", () => {
  it("is the newest first unless the most useful was picked", () => {
    expect(savedSort("useful")).toBe("useful");
    expect(savedSort("new")).toBe("new");
    expect(savedSort(null)).toBe("new");
    expect(savedSort("top")).toBe("new");
  });
});

describe("the community of a source", () => {
  it("is the chart symbol's for the chart, when it has one", () => {
    expect(communityOf("chart", "t:AAPL")).toBe("t:AAPL");
    expect(communityOf("chart", null)).toBeNull();
  });

  it("is none for a feed or the private ideas", () => {
    for (const s of ["following", "all", "private"]) expect(communityOf(s, "t:AAPL")).toBeNull();
  });

  it("is the source itself otherwise", () => {
    expect(communityOf("t:MSFT", "t:AAPL")).toBe("t:MSFT");
    expect(communityOf(GENERAL, null)).toBe(GENERAL);
  });
});

describe("the names", () => {
  it("name a community by its ticker, and the general one by its word", () => {
    expect(label("t:AAPL")).toBe("AAPL");
    expect(label(GENERAL)).toBe("General");
  });

  it("name the chart's source by its ticker, or say it is the chart", () => {
    expect(sourceLabel("chart", "t:AAPL")).toBe("AAPL");
    expect(sourceLabel("chart", null)).toBe("This chart");
  });

  it("name the feeds and the private ideas", () => {
    expect(sourceLabel("following", "t:AAPL")).toBe("My tickers");
    expect(sourceLabel("all", "t:AAPL")).toBe("All posts");
    expect(sourceLabel("private", "t:AAPL")).toBe("My private ideas");
  });

  it("name one community whatever the chart shows", () => {
    expect(sourceLabel("t:MSFT", "t:AAPL")).toBe("MSFT");
    expect(sourceLabel(GENERAL, "t:AAPL")).toBe("General");
  });
});

describe("the same symbol", () => {
  it("ignores the case", () => {
    expect(sameSymbol("NASDAQ:AAPL", "nasdaq:aapl")).toBe(true);
    expect(sameSymbol("NASDAQ:AAPL", "NASDAQ:MSFT")).toBe(false);
  });

  it("is never one without a chart symbol", () => {
    expect(sameSymbol("NASDAQ:AAPL", undefined)).toBe(false);
    expect(sameSymbol("", "")).toBe(false);
  });
});

describe("the stock tickers of a list", () => {
  it("keeps what reads as a ticker, each once, in the list's order", () => {
    expect(stockTickers(["MSFT", "AAPL", "MSFT", "BRK.B", "BF-B", "A1"])).toEqual(["MSFT", "AAPL", "BRK.B", "BF-B", "A1"]);
  });

  it("leaves out pairs, lower case, a leading digit and names too long", () => {
    expect(stockTickers(["EURUSD=X", "aapl", "1INCH", "ES1!", "ABCDEFGHIJK", "", "my series"])).toEqual([]);
    expect(stockTickers(["ABCDEFGHIJ"])).toEqual(["ABCDEFGHIJ"]);
  });
});
