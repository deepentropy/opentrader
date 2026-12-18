import { describe, expect, it } from "vitest";
import { listFileTooBig, listText, listTextItems, parseWatchlistFile } from "../list-file";

const tickers = (r: ReturnType<typeof parseWatchlistFile>) => {
  if ("error" in r) throw new Error(r.error);
  return { extras: r.extras.map((x) => x.ticker), groups: r.groups.map((g) => [g.name, ...g.rows.map((x) => x.ticker)]) };
};

describe("parseWatchlistFile", () => {
  it("splits on commas, tabs and new lines, not spaces", () => {
    expect(tickers(parseWatchlistFile("aapl,NASDAQ:MSFT\tf\r\nAmerican Depositary Shares\n"))).toEqual({
      extras: ["AAPL", "NASDAQ:MSFT", "F", "AMERICAN DEPOSITARY SHARES"],
      groups: [],
    });
  });

  it("reads ### items as sections, on their own line or among the symbols", () => {
    expect(tickers(parseWatchlistFile("SPY,###Tech,AAPL,MSFT\n###Empty\n### Banks\nJPM,AAPL"))).toEqual({
      extras: ["SPY"],
      groups: [["TECH", "AAPL", "MSFT"], ["BANKS", "JPM"]],
    });
  });

  it("reads #### items as subsections of the section above; an empty section holding one is kept", () => {
    const r = parseWatchlistFile("####First,SPY\n###Tech\n####Chips,NVDA,AMD\n####Soft,MSFT\n####Empty\n###Banks,JPM");
    if ("error" in r) throw new Error(r.error);
    expect(r.groups.map((g) => [g.level ?? 1, g.name, ...g.rows.map((x) => x.ticker)])).toEqual([
      [1, "FIRST", "SPY"],
      [1, "TECH"],
      [2, "CHIPS", "NVDA", "AMD"],
      [2, "SOFT", "MSFT"],
      [1, "BANKS", "JPM"],
    ]);
  });

  it("Name=formula shows the formula under its name, the name's case kept", () => {
    const r = parseWatchlistFile("BigCap=NVDA*2+AAPL*3\nAAPL\nMy basket = (msft + amd) / 2");
    if ("error" in r) throw new Error(r.error);
    expect(r.extras.map((x) => [x.ticker, x.short, x.name])).toEqual([
      ["NVDA*2+AAPL*3", "NVDA*2+AAPL*3", "BigCap"],
      ["AAPL", "AAPL", undefined],
      ["(MSFT+AMD)/2", "(MSFT+AMD)/2", "My basket"],
    ]);
  });

  it("writes a list's items as text that reads back the same", () => {
    const row = (ticker: string, name?: string) => ({ ticker, short: ticker, last: "", changePercent: "", prePostChange: "", ...(name ? { name } : {}) });
    const text = listText([row("NASDAQ:AAPL"), { name: "TECH", rows: [] }, row("NVDA*2+AAPL*3", "BigCap"), { name: "CHIPS", rows: [], level: 2 }, row("AMD")]);
    expect(text).toBe("NASDAQ:AAPL\n###TECH\nBigCap=NVDA*2+AAPL*3\n####CHIPS\nAMD");
    expect(listTextItems(text).map((r) => [r.ticker, r.name])).toEqual([
      ["NASDAQ:AAPL", undefined],
      ["###TECH", undefined],
      ["NVDA*2+AAPL*3", "BigCap"],
      ["####CHIPS", undefined],
      ["AMD", undefined],
    ]);
  });

  it("refuses a binary or empty file", () => {
    expect(parseWatchlistFile("PK\u0003\u0004")).toEqual({ error: "format" });
    expect(parseWatchlistFile(",\r\n\t,")).toEqual({ error: "format" });
  });

  it("refuses more than 1000 items", () => {
    const list = (n: number) => Array.from({ length: n }, (_, i) => `T${i}`).join(",");
    expect("error" in parseWatchlistFile(list(1000))).toBe(false);
    expect(parseWatchlistFile(list(1001))).toEqual({ error: "count" });
  });

  it("keeps formulas, without their spaces, named by their legs' tickers", () => {
    const r = parseWatchlistFile("NASDAQ:AAPL/NASDAQ:MSFT\n(aapl + msft) / 2,NYSE:BAC/PB\nAAPL/MSFT");
    if ("error" in r) throw new Error(r.error);
    expect(r.extras.map((x) => [x.ticker, x.short])).toEqual([
      ["NASDAQ:AAPL/NASDAQ:MSFT", "AAPL/MSFT"],
      ["(AAPL+MSFT)/2", "(AAPL+MSFT)/2"],
      ["NYSE:BAC/PB", "BAC/PB"],
      ["AAPL/MSFT", "AAPL/MSFT"],
    ]);
  });

  it("does not read a file over 250 KB", () => {
    expect(listFileTooBig(250 * 1024)).toBe(false);
    expect(listFileTooBig(250 * 1024 + 1)).toBe(true);
  });
});
