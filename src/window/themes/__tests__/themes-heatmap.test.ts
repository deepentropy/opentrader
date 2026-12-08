import { describe, expect, it } from "vitest";
import type { ThemesIndex } from "../../../bindings";
import indexFile from "../../../data/__tests__/fixtures/themes-index.json";
import { buildThemes, type ThemeStock } from "../../../data/themes";
import { heatLevel, heatPath, heatTickers, valueOf } from "../themes-heatmap";
import type { ThemeQuote } from "../theme-quotes";

const themes = buildThemes(indexFile as unknown as ThemesIndex);
const group = (id: string) => themes.groups.get(id)!;
const QUANTUM_MICRO = "m0678";
const QUANTUM_TAG = "t269";
const QUANTUM_THEME = "P0980";
const filter = { minPurity: 0.25 };

// Every company worth 1 B, up 2 %; IONQ worth 10 B, down 4 %.
const quotes: Record<string, ThemeQuote> = { IONQ: { last: 30, change: -4, cap: 10e9 } };
const quoteOf = (t: string): ThemeQuote | undefined => quotes[t] ?? { last: 10, change: 2, cap: 1e9 };

describe("the heatmap's levels", () => {
  it("shows the categories and their tags with nothing picked", () => {
    const blocks = heatLevel(themes, "tags", undefined, filter, quoteOf);
    expect(blocks.every((b) => b.group?.kind === "category")).toBe(true);
    const c1 = blocks.find((b) => b.group?.id === "c1")!;
    expect(c1.tiles.every((t) => t.kind === "group" && group(t.id).parent === "c1")).toBe(true);
    expect(c1.weight).toBeCloseTo(c1.tiles.reduce((s, t) => s + t.weight, 0), 0);
  });

  it("weighs a tag by the value its companies put in, and colours it by their change", () => {
    const blocks = heatLevel(themes, "tags", undefined, filter, quoteOf);
    const tile = blocks.flatMap((b) => b.tiles).find((t) => t.id === QUANTUM_TAG)!;
    let weight = 0;
    let moved = 0;
    let count = 0;
    for (const s of themes.stocks) {
      const share = s.tags.find(([id]) => id === QUANTUM_TAG)?.[1] ?? 0;
      if (share < filter.minPurity || share <= 0) continue;
      const w = valueOf(s, quoteOf) * share;
      weight += w;
      moved += w * quoteOf(s.ticker)!.change!;
      count++;
    }
    expect(tile.weight).toBeCloseTo(weight, 0);
    expect(tile.change).toBeCloseTo(moved / weight, 6);
    expect(tile.count).toBe(count);
    // IONQ weighs most and is down: the tag is below the others' +2 %.
    expect(tile.change!).toBeLessThan(2);
  });

  it("goes down a category to its tags and their micro-tags", () => {
    const blocks = heatLevel(themes, "tags", group("c1"), filter, quoteOf);
    expect(blocks.every((b) => b.group?.kind === "tag" && b.group.parent === "c1")).toBe(true);
    const quantum = blocks.find((b) => b.group?.id === QUANTUM_TAG)!;
    expect(quantum.tiles.map((t) => t.id)).toContain(QUANTUM_MICRO);
  });

  it("goes down a tag to its micro-tags and their companies", () => {
    const blocks = heatLevel(themes, "tags", group(QUANTUM_TAG), filter, quoteOf);
    const micro = blocks.find((b) => b.group?.id === QUANTUM_MICRO)!;
    const ionq = micro.tiles.find((t) => t.id === "IONQ")!;
    expect(ionq).toMatchObject({ kind: "stock", change: -4, count: 1 });
    expect(ionq.weight).toBeCloseTo(10e9 * 0.9076, 0);
  });

  it("shows a micro-tag's companies in one untitled block", () => {
    const blocks = heatLevel(themes, "tags", group(QUANTUM_MICRO), filter, quoteOf);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].group).toBeNull();
    expect(blocks[0].tiles.map((t) => t.id)).toContain("RGTI");
  });

  it("shows the price themes, then a theme's companies at their whole value", () => {
    const top = heatLevel(themes, "price", undefined, filter, quoteOf);
    expect(top).toHaveLength(1);
    expect(top[0].tiles.map((t) => t.id)).toContain(QUANTUM_THEME);
    const theme = heatLevel(themes, "price", group(QUANTUM_THEME), filter, quoteOf);
    // In by its price alone: there with its whole value.
    expect(theme[0].tiles.find((t) => t.id === "OKLO")!.weight).toBe(1e9);
  });

  it("falls back on the last close times the float without a quote", () => {
    const s = { ticker: "X", price: 5, float: 20 } as ThemeStock;
    expect(valueOf(s, () => undefined)).toBe(100e6);
    expect(valueOf({ ...s, float: null }, () => undefined)).toBe(0);
  });

  it("asks the quotes of the companies shown, and climbs back up", () => {
    expect(heatTickers(themes, "tags", group(QUANTUM_MICRO), filter)).toContain("IONQ");
    expect(heatTickers(themes, "price", undefined, filter)).toContain("OKLO");
    expect(heatPath(themes, group(QUANTUM_MICRO)).map((g) => g.id)).toEqual(["c1", QUANTUM_TAG, QUANTUM_MICRO]);
    expect(heatPath(themes, undefined)).toEqual([]);
  });
});
