import { describe, expect, it, vi } from "vitest";

vi.mock("../../../data/kv", () => ({ getItem: () => null, setItem: () => {}, removeItem: () => {}, onExternalChange: () => () => {} }));
vi.mock("../../../data/datafeed", () => ({}));
vi.mock("../../../data/local-series", () => ({}));
vi.mock("../../../data/recent-symbols", () => ({}));
vi.mock("../../../data/providers", () => ({}));

import { tokenAt } from "../symbol-search/search-model";

describe("comma list tokens", () => {
  it("the token under the caret runs from its first character to the next comma", () => {
    expect(tokenAt("AAPL, MSFT ,KO", 7)).toEqual({ value: "MSFT ", offset: 6 });
    expect(tokenAt("AAPL,", 5)).toBeNull();
  });

  it("a section header's ### is left out of its token (#434)", () => {
    expect(tokenAt("###Tech,NSE:NIFTY", 5)).toEqual({ value: "Tech", offset: 3 });
    expect(tokenAt("A, ### Banks", 12)).toEqual({ value: "Banks", offset: 7 });
  });
});
