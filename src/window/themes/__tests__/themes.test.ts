import { describe, expect, it, vi } from "vitest";

vi.mock("../../../data/kv", () => ({ getItem: () => null, setItem: vi.fn(), onExternalChange: () => () => {} }));

import * as kv from "../../../data/kv";
import { DEFAULT_PREFS, revivePrefs, setThemesPrefs, themesPrefs } from "../themes-prefs";
import { reviveThemes } from "../themes-state";
import { moveClass, priceText, signedPercentText } from "../../../i18n/format";
import { amountText, corrText, dayText, millionsText, rangeText, shareText } from "../themes-format";

describe("what a Themes tab keeps", () => {
  it("revives the list, the group and the company", () => {
    expect(reviveThemes({ view: "price", group: "P0980", ticker: "IONQ" })).toEqual({ view: "price", group: "P0980", ticker: "IONQ" });
    expect(reviveThemes({ view: "other", group: 4 })).toEqual({ view: undefined, group: undefined, ticker: undefined });
    expect(reviveThemes(null)).toEqual({});
    expect(reviveThemes({ display: "heatmap", collapsed: ["c1", 3, "c2"] })).toMatchObject({ display: "heatmap", collapsed: ["c1", "c2"] });
    expect(reviveThemes({ display: "grid", collapsed: [] })).toMatchObject({ display: undefined, collapsed: undefined });
  });
});

describe("the settings of the lists", () => {
  it("start at a quarter of the business, by weight", () => {
    expect(themesPrefs()).toEqual(DEFAULT_PREFS);
    expect(DEFAULT_PREFS).toMatchObject({ minPurity: 0.25, sort: { key: "purity", dir: "desc" }, window: "126" });
  });

  it("are checked when read back", () => {
    expect(revivePrefs({ minPurity: 3, maxFloat: -1, minAdv: "5", sort: { key: "nope", dir: "asc" }, window: "9" })).toEqual(DEFAULT_PREFS);
    expect(revivePrefs({ minPurity: 0.5, maxFloat: 50, minAdv: 2, sort: { key: "adv", dir: "asc" }, window: "504" })).toEqual({
      minPurity: 0.5,
      maxFloat: 50,
      minAdv: 2,
      sort: { key: "adv", dir: "asc" },
      window: "504",
      widths: DEFAULT_PREFS.widths,
    });
    expect(revivePrefs("x")).toEqual(DEFAULT_PREFS);
    // A width under the narrowest goes back to its default.
    expect(revivePrefs({ widths: { groups: 300.4, micros: 20, detail: "x" } }).widths).toEqual({ groups: 300, micros: 232, detail: 380 });
  });

  it("are saved when changed", () => {
    setThemesPrefs({ minPurity: 0.4, window: "504" });
    expect(themesPrefs()).toMatchObject({ minPurity: 0.4, window: "504", sort: DEFAULT_PREFS.sort });
    expect(kv.setItem).toHaveBeenCalledWith("ot:themes-prefs", JSON.stringify(themesPrefs()));
    setThemesPrefs(DEFAULT_PREFS);
  });
});

describe("the figures as text", () => {
  it("writes shares, correlations and changes", () => {
    expect(shareText(0.9076)).toBe("91%");
    expect(shareText(0.004)).toBe("<1%");
    expect(shareText(0)).toBe("0%");
    expect(shareText(null)).toBe("—");
    expect(corrText(0.836)).toBe("0.84");
    expect(corrText(-0.2)).toBe("−0.20");
    expect(signedPercentText(1.234)).toBe("+1.23%");
    expect(signedPercentText(-17.3, 1)).toBe("−17.3%");
    expect(signedPercentText(undefined)).toBe("—");
    expect(rangeText(9.36)).toBe("9.4%");
    expect(priceText(28.79)).toBe("28.79");
    expect(priceText(0.1234)).toBe("0.1234");
  });

  it("shortens amounts, the file's millions too", () => {
    expect(amountText(1_250_000_000).replace(/\s/g, " ")).toBe("1.25 B");
    expect(millionsText(429.31).replace(/\s/g, " ")).toBe("429.31 M");
    expect(millionsText(23150.46).replace(/\s/g, " ")).toBe("23.15 B");
    expect(millionsText(null)).toBe("—");
  });

  it("writes a day as dd/mm/yyyy", () => {
    expect(dayText("2026-12-02")).toBe("02/12/2026");
    expect(dayText("soon")).toBe("soon");
  });

  it("names the side of a move", () => {
    expect([moveClass(1), moveClass(-1), moveClass(0), moveClass(null)]).toEqual(["is-up", "is-down", "", ""]);
  });
});
