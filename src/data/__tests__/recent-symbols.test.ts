import { describe, expect, it, vi } from "vitest";

// In-memory kv, seeded before the module reads it at import.
const store = vi.hoisted(() => {
  const m = new Map<string, string>();
  const old = Array.from({ length: 12 }, (_, i) => `NASDAQ:S${i}`);
  m.set("ot:recent-symbols", JSON.stringify([...old.slice(0, 3), 42, ...old.slice(3)]));
  m.set("ot:recent-symbols:search", "{not json");
  return m;
});
vi.mock("../kv", () => ({
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  onExternalChange: () => () => undefined,
}));

// Who serves each exchange: null (not read yet) until a test sets it.
const plugins = vi.hoisted(() => ({ owners: null as null | { owner: Map<string, string>; named: Set<string> } }));
vi.mock("../plugin-exchanges", async (real) => ({ ...(await real<object>()), exchangeOwners: () => plugins.owners }));

import { recentSymbols, recordRecentSymbol } from "../recent-symbols";

describe("recent symbols", () => {
  it("loads the saved list: strings only, ten compared symbols at most", () => {
    const list = recentSymbols("compare");
    expect(list).toHaveLength(10);
    expect(list[0]).toBe("NASDAQ:S0");
    expect(list.every((s) => typeof s === "string")).toBe(true);
  });

  it("a malformed save reads as an empty list", () => {
    expect(recentSymbols("search")).toEqual([]);
  });

  it("moves a symbol to the top, upper-cased, once", () => {
    recordRecentSymbol("search", "nasdaq:aapl");
    recordRecentSymbol("search", "NYSE:IBM");
    recordRecentSymbol("search", "NASDAQ:AAPL");
    expect(recentSymbols("search")).toEqual(["NASDAQ:AAPL", "NYSE:IBM"]);
    expect(JSON.parse(store.get("ot:recent-symbols:search")!)).toEqual(["NASDAQ:AAPL", "NYSE:IBM"]);
  });

  it("caps each list (compare 10, search 50) and keeps the lists apart", () => {
    recordRecentSymbol("compare", "NYSE:NEW");
    const compare = recentSymbols("compare");
    expect(compare).toHaveLength(10);
    expect(compare[0]).toBe("NYSE:NEW");
    expect(compare).not.toContain("NASDAQ:S9");
    for (let i = 0; i < 60; i++) recordRecentSymbol("search", `X:T${i}`);
    expect(recentSymbols("search")).toHaveLength(50);
    expect(recentSymbols("search")[0]).toBe("X:T59");
    expect(recentSymbols("compare")).not.toContain("X:T59");
  });

  it("leaves out the symbols their source no longer serves, and brings them back with it (#428)", () => {
    const serve = (owner: [string, string][]) => (plugins.owners = { owner: new Map(owner), named: new Set(["NSE", "BSE"]) });
    serve([["NSE", "old"], ["BSE", "old"]]);
    recordRecentSymbol("search", "NSE:SBIN");
    recordRecentSymbol("search", "NASDAQ:AAPL");
    expect(recentSymbols("search").slice(0, 2)).toEqual(["NASDAQ:AAPL", "NSE:SBIN"]);
    // Another plugin takes NSE: the old plugin's pick is left out, the built-in one stays.
    serve([["NSE", "new"]]);
    expect(recentSymbols("search")).not.toContain("NSE:SBIN");
    expect(recentSymbols("search")[0]).toBe("NASDAQ:AAPL");
    // Saved before sources were kept (X:T…): only left out when a plugin names the exchange and none serves it.
    expect(recentSymbols("search")).toContain("X:T59");
    // Picking a symbol keeps the others' sources.
    recordRecentSymbol("search", "NSE:INFY");
    serve([["NSE", "old"], ["BSE", "old"]]);
    // The old plugin serves NSE again: its pick is back, the new plugin's is left out.
    expect(recentSymbols("search").slice(0, 3)).toEqual(["NASDAQ:AAPL", "NSE:SBIN", "X:T59"]);
    plugins.owners = null;
  });
});
