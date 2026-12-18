import { describe, expect, it, vi } from "vitest";
import type { ThemeCompany, ThemesIndex } from "../../bindings";
import indexFile from "./fixtures/themes-index.json";
import { evaluateSpread, parseSpread, spreadLegs } from "../spread-symbol";
import ionqFile from "./fixtures/themes-ionq.json";

const getThemesIndex = vi.fn();
const getThemeCompany = vi.fn();
vi.mock("../../bindings", () => ({ commands: { getThemesIndex: () => getThemesIndex(), getThemeCompany: (t: string) => getThemeCompany(t) } }));

import { BASKET_SIZE, basketFormula, buildThemes, groupCounts, groupsOf, listedMicros, loadThemeDetail, loadThemes, members, purity, readDetail, relation, searchThemes, shares, sortedBy } from "../themes";

// A cut of the built index: the quantum price theme and a few large companies of other categories.
const themes = buildThemes(indexFile as unknown as ThemesIndex);
const stock = (ticker: string) => themes.byTicker.get(ticker)!;
const group = (id: string) => themes.groups.get(id)!;
const QUANTUM_MICRO = "m0678";
const QUANTUM_TAG = "t269";
const QUANTUM_THEME = "P0980";

describe("the tree", () => {
  it("links micro-tags to tags and tags to categories", () => {
    expect(group(QUANTUM_MICRO)).toMatchObject({ kind: "micro", name: "quantum computing", parent: QUANTUM_TAG });
    expect(group(QUANTUM_TAG)).toMatchObject({ kind: "tag", name: "Quantum computing", parent: "c1" });
    expect(group("c1")).toMatchObject({ kind: "category", name: "Tech runners" });
    expect(themes.children.get(QUANTUM_TAG)!.map((m) => m.id)).toContain(QUANTUM_MICRO);
    expect(themes.children.get("c1")!.map((t) => t.id)).toContain(QUANTUM_TAG);
    expect(group(QUANTUM_THEME)).toMatchObject({ kind: "price", micros: [QUANTUM_MICRO], ret63: -17.3 });
  });

  it("lists the children of a group by name", () => {
    const names = themes.children.get("c1")!.map((t) => t.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" })));
  });
});

describe("weights", () => {
  it("orders shares largest first and drops what is not a positive number", () => {
    expect(shares({ a: 0.2, b: 0.7, c: null, d: 0, e: 0.1 })).toEqual([["b", 0.7], ["a", 0.2], ["e", 0.1]]);
    expect(shares(undefined)).toEqual([]);
  });

  it("sums a company's micro-tags into its tags and categories", () => {
    const nvda = stock("NVDA");
    expect(nvda.micros[0]).toEqual(["m0005", 0.5958]);
    const total = (list: readonly (readonly [string, number])[]) => list.reduce((s, [, w]) => s + w, 0);
    expect(total(nvda.tags)).toBeCloseTo(total(nvda.micros), 6);
    expect(total(nvda.categories)).toBeCloseTo(1, 3);
    // Largest first at every level.
    for (const list of [nvda.micros, nvda.tags, nvda.categories]) {
      expect(list.map(([, w]) => w)).toEqual([...list.map(([, w]) => w)].sort((a, b) => b - a));
    }
  });

  it("gives the purity of a company in the group looked at", () => {
    const ionq = stock("IONQ");
    expect(purity(ionq, undefined)).toBe(0.9076);
    expect(purity(ionq, group(QUANTUM_MICRO))).toBe(0.9076);
    expect(purity(ionq, group(QUANTUM_TAG))).toBeCloseTo(0.9076, 6);
    // Its maintenance services (9 %) are a micro-tag of another category.
    expect(purity(ionq, group("c1"))).toBeCloseTo(0.9076, 6);
    expect(ionq.categories.reduce((s, [, w]) => s + w, 0)).toBeCloseTo(1, 6);
    expect(purity(ionq, group(QUANTUM_THEME))).toBe(0.9076);
    expect(purity(stock("XOM"), group(QUANTUM_TAG))).toBe(0);
    // In the theme by its price only: none of its business is in the theme's micro-tags.
    expect(stock("OKLO")).toMatchObject({ priceTheme: QUANTUM_THEME, attached: true });
    expect(purity(stock("OKLO"), group(QUANTUM_THEME))).toBe(0);
  });
});

describe("the companies of a group", () => {
  const tickers = (list: { stock: { ticker: string } }[]) => list.map((m) => m.stock.ticker).sort();

  it("keeps those with the least weight asked", () => {
    const all = tickers(members(themes, group(QUANTUM_MICRO), { minPurity: 0 }));
    const pure = tickers(members(themes, group(QUANTUM_MICRO), { minPurity: 0.95 }));
    expect(all).toEqual(expect.arrayContaining(["IONQ", "RGTI", "QBTS", "QUBT", "INFQ"]));
    expect(all).not.toContain("OKLO");
    expect(pure).toContain("RGTI");
    expect(pure).not.toContain("IONQ");
  });

  it("takes a price theme's stocks whatever their weight", () => {
    const list = members(themes, group(QUANTUM_THEME), { minPurity: 0.9 });
    expect(tickers(list)).toEqual(["AMPX", "INFQ", "IONQ", "JOBY", "NNE", "OKLO", "QBTS", "QS", "QUBT", "RGTI", "SMR"]);
    expect(list.find((m) => m.stock.ticker === "OKLO")!.purity).toBe(0);
  });

  it("is every company with no group, by the weight of the main micro-tag", () => {
    expect(members(themes, undefined, { minPurity: 0 })).toHaveLength(themes.stocks.length);
    expect(tickers(members(themes, undefined, { minPurity: 0.95 }))).toEqual(expect.arrayContaining(["RGTI", "QBTS"]));
    expect(tickers(members(themes, undefined, { minPurity: 0.95 }))).not.toContain("NVDA");
  });

  it("applies the float and traded-value limits", () => {
    const small = tickers(members(themes, group(QUANTUM_THEME), { minPurity: 0, maxFloat: 200 }));
    expect(small).toContain("QUBT");
    expect(small).not.toContain("IONQ");
    const traded = tickers(members(themes, group(QUANTUM_THEME), { minPurity: 0, minAdv: 500 }));
    expect(traded).toEqual(["IONQ"]);
  });

  it("counts what each group holds", () => {
    const filter = { minPurity: 0.25 };
    const counts = groupCounts(themes, filter);
    for (const id of [QUANTUM_MICRO, QUANTUM_TAG, "c1", QUANTUM_THEME]) {
      expect(counts.get(id)).toBe(members(themes, group(id), filter).length);
    }
  });

  it("lists the subthemes holding a company under the filter, and the one picked", () => {
    const micros = themes.children.get("t243")!;
    expect(micros.length).toBe(4);
    const counts = new Map(micros.map((m, i) => [m.id, i === 0 ? 0 : 3]));
    const empty = micros[0].id;
    expect(listedMicros(micros, counts).map((m) => m.id)).toEqual(micros.slice(1).map((m) => m.id));
    expect(listedMicros(micros, counts, empty).map((m) => m.id)).toEqual(micros.map((m) => m.id));
    expect(listedMicros(micros, new Map())).toEqual([]);
  });
});

describe("a group's basket", () => {
  it("is an equal-weight index of its purest companies, 100 at the themes' closes", () => {
    const filter = { minPurity: 0 };
    const formula = basketFormula(themes, group("c1"), filter)!;
    const legs = spreadLegs(formula);
    const priced = members(themes, group("c1"), filter).filter((m) => m.stock.price);
    expect(legs.length).toBe(Math.min(BASKET_SIZE, priced.length));
    // The purest first.
    const top = Math.max(...priced.map((m) => m.purity));
    expect(purity(stock(legs[0]), group("c1"))).toBe(top);
    const value = evaluateSpread(parseSpread(formula)!, (leg) => themes.byTicker.get(leg)?.price ?? undefined);
    expect(value).toBeCloseTo(100, 3);
    // Every leg doubled: the index doubles.
    expect(evaluateSpread(parseSpread(formula)!, (leg) => 2 * themes.byTicker.get(leg)!.price!)).toBeCloseTo(200, 3);
  });

  it("follows the filters, and is none without a company", () => {
    const pure = spreadLegs(basketFormula(themes, group(QUANTUM_MICRO), { minPurity: 0.95 }) ?? "");
    const kept = members(themes, group(QUANTUM_MICRO), { minPurity: 0.95 }).flatMap((m) => (m.stock.price ? [m.stock.ticker] : []));
    expect(pure.length).toBeGreaterThan(0);
    expect([...pure].sort()).toEqual(kept.sort());
    expect(basketFormula(themes, group(QUANTUM_MICRO), { minPurity: 2 })).toBeNull();
  });
});

describe("the search", () => {
  it("finds nothing for an empty text", () => {
    expect(searchThemes(themes, "  ")).toBeNull();
  });

  it("finds groups by name, companies by ticker, name and new product", () => {
    const quantum = searchThemes(themes, "Quantum")!;
    expect([...quantum.groups]).toEqual(expect.arrayContaining([QUANTUM_MICRO, QUANTUM_TAG, QUANTUM_THEME]));
    // By name (Quantum Computing Inc.) and by product (IonQ's "Quantum sensing products").
    expect([...quantum.stocks]).toEqual(expect.arrayContaining(["QUBT", "IONQ"]));
    expect(quantum.exact).toBeNull();
    expect([...searchThemes(themes, "blackwell")!.stocks]).toEqual(["NVDA"]);
    expect([...searchThemes(themes, "q")!.stocks]).toEqual(expect.arrayContaining(["QBTS", "QS", "QUBT"]));
  });

  it("knows a ticker typed in full, and its groups", () => {
    const found = searchThemes(themes, "ionq")!;
    expect(found.exact?.ticker).toBe("IONQ");
    const own = groupsOf(found.exact!, 0.25);
    expect([...own].sort()).toEqual([QUANTUM_THEME, "c1", QUANTUM_MICRO, QUANTUM_TAG].sort());
    // Its side line (9 % in another micro-tag) counts once the least weight allows it.
    expect(groupsOf(found.exact!, 0.05).has("m0575")).toBe(true);
  });
});

describe("how close two businesses are", () => {
  it("is the same micro-tag, the same tag or neither", () => {
    expect(relation(stock("IONQ"), stock("RGTI"))).toBe("micro");
    expect(relation(stock("IONQ"), stock("OKLO"))).toBe("other");
    const tagOnly = { ...stock("RGTI"), micros: [["m9999", 1]] as const };
    expect(relation(stock("IONQ"), { ...tagOnly, micros: [...tagOnly.micros] })).toBe("tag");
  });
});

describe("the order of a list", () => {
  const rows = [{ t: "B", v: 2 }, { t: "a", v: null }, { t: "C", v: 10 }, { t: "d", v: 2 }];

  it("orders numbers by size and keeps a missing value last both ways", () => {
    expect(sortedBy(rows, (r) => r.v, "desc").map((r) => r.t)).toEqual(["C", "B", "d", "a"]);
    expect(sortedBy(rows, (r) => r.v, "asc").map((r) => r.t)).toEqual(["B", "d", "C", "a"]);
  });

  it("orders texts by alphabet, whatever the case", () => {
    expect(sortedBy(rows, (r) => r.t, "asc").map((r) => r.t)).toEqual(["a", "B", "C", "d"]);
  });
});

describe("a company's file", () => {
  const detail = readDetail(ionqFile as unknown as ThemeCompany);

  it("reads the lines, markets, products and neighbours", () => {
    expect(detail.lines[0]).toEqual({ label: "quantum computing hardware systems", share: 0.538, micro: QUANTUM_MICRO, placedBecause: "" });
    expect(detail.markets[0]).toEqual(["unspecified", 0.9076]);
    expect(detail.products[0]).toMatchObject({ name: "Quantum networking products and services", stage: "commercial_early" });
    expect(detail.history[detail.history.length - 1].micros[0]).toEqual([QUANTUM_MICRO, 0.908]);
    expect(detail.priceTheme).toEqual({ id: QUANTUM_THEME, attached: false, corrOwn: 0.83, bestOther: "P0978", corrBestOther: 0.51 });
    expect(detail.moves["126"][0]).toEqual({ ticker: "RGTI", corr: 0.84 });
    expect(detail.moves["504"]).toHaveLength(12);
  });

  it("takes a file without price theme or neighbours", () => {
    const bare = readDetail({ ...(ionqFile as unknown as ThemeCompany), priceTheme: null, moves: {} });
    expect(bare.priceTheme).toBeNull();
    expect(bare.moves).toEqual({ "126": [], "504": [] });
  });
});

describe("loading", () => {
  it("asks the index once and keeps a company's file", async () => {
    getThemesIndex.mockResolvedValue({ status: "ok", data: indexFile });
    getThemeCompany.mockResolvedValue({ status: "ok", data: ionqFile });
    const [a, b] = await Promise.all([loadThemes(), loadThemes()]);
    expect(a).toBe(b);
    expect(getThemesIndex).toHaveBeenCalledTimes(1);
    expect((await loadThemeDetail("IONQ")).ticker).toBe("IONQ");
    await loadThemeDetail("IONQ");
    expect(getThemeCompany).toHaveBeenCalledTimes(1);
  });

  it("does not keep a failed answer", async () => {
    getThemeCompany.mockReset();
    getThemeCompany.mockResolvedValueOnce({ status: "error", error: "no themes for this ticker" });
    await expect(loadThemeDetail("NOPE")).rejects.toThrow("no themes for this ticker");
    getThemeCompany.mockResolvedValueOnce({ status: "ok", data: { ...ionqFile, ticker: "NOPE" } });
    expect((await loadThemeDetail("NOPE")).ticker).toBe("NOPE");
  });
});
