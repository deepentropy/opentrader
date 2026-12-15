import { describe, expect, it } from "vitest";
import type { Drawing } from "lightweight-charts-drawing/core/types";
import { EARLIER_GLYPHS, ICON_CATEGORIES, STICKERS } from "../font-icons-catalog";
import { currentGlyph, glyphHash, withCurrentGlyph } from "../font-glyph";
import { isIconGlyph } from "../toolbar-groups";

const STICKER_NAMES = [
  "bag-holder", "bitcoin", "buy-the-dip", "buy", "diamond-hand", "dislike", "doge", "elon", "ethereum", "few", "fud",
  "gm", "hodl", "lambo", "leap", "like", "look", "love", "moon", "ngmi", "og", "paper-hands", "rekt", "rugged",
  "saylor", "sell", "shill", "short", "tendies", "wagmi", "whale", "yolo",
];
const icons = ICON_CATEGORIES.flatMap((c) => c.glyphs);
const fontIcon = (glyph: string) => ({ id: "d1", kind: "font-icon", points: [{ time: 1, price: 1 }], style: { color: "#2962ff" }, glyph }) as unknown as Drawing;
/** The markup without the entry's own name: what the entry looks like. */
const look = (svg: string) => svg.replace(/ data-glyph="[^"]+"/, "");

describe("the icon and sticker catalog", () => {
  it("keeps its categories, its sticker names and their number", () => {
    expect(ICON_CATEGORIES.map((c) => [c.id, c.label, c.glyphs.length])).toEqual([
      ["arrows", "Arrows", 49],
      ["currency", "Currency", 9],
      ["gestures-and-smileys", "Gestures & smileys", 14],
      ["nature", "Nature", 7],
      ["objects", "Objects", 51],
      ["symbols-and-flags", "Symbols & flags", 65],
    ]);
    expect(STICKERS.map((s) => s.name)).toEqual(STICKER_NAMES);
  });

  it("names each entry once, in its markup too", () => {
    const names = [...icons, ...STICKERS].map((g) => g.name);
    expect(new Set(names).size).toBe(names.length);
    for (const g of icons) expect(g.svg.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24" data-glyph="${g.name}">`), g.name).toBe(true);
    for (const s of STICKERS) expect(s.svg.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 72" width="28" height="28" data-glyph="${s.name}">`), s.name).toBe(true);
  });

  it("shows no glyph twice in a category, no sticker twice", () => {
    for (const c of ICON_CATEGORIES) expect(new Set(c.glyphs.map((g) => look(g.svg))).size, c.id).toBe(c.glyphs.length);
    expect(new Set(STICKERS.map((s) => look(s.svg))).size).toBe(STICKERS.length);
  });

  it("has icons that take the drawing's colour and stickers that keep their own", () => {
    for (const g of icons) expect(isIconGlyph(fontIcon(g.svg)), g.name).toBe(true);
    for (const s of STICKERS) expect(isIconGlyph(fontIcon(s.svg)), s.name).toBe(false);
  });

  it("gives each earlier markup an entry of today", () => {
    const names = new Set([...icons, ...STICKERS].map((g) => g.name));
    // 195 icons and 32 stickers, two pairs of which had the very same markup.
    expect(Object.keys(EARLIER_GLYPHS).length).toBe(225);
    for (const name of Object.values(EARLIER_GLYPHS)) expect(names.has(name), name).toBe(true);
  });
});

describe("a saved glyph", () => {
  const star = icons.find((g) => g.name === "f005")!;
  const whale = STICKERS.find((s) => s.name === "whale")!;

  it("is hashed as the catalog's generator does", () => {
    expect(glyphHash("abc")).toBe("1dtlchkfkb1");
    expect(glyphHash('<svg xmlns="http://www.w3.org/2000/svg"/>')).toBe("wx81mqawq5");
  });

  it("takes the artwork its name has today", () => {
    const outdated = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 72" width="28" height="28" data-glyph="whale"><circle r="9"/></svg>';
    expect(currentGlyph(outdated)).toBe(whale.svg);
    expect(currentGlyph(star.svg)).toBe(star.svg);
  });

  it("is recognised by its hash when it is the earlier artwork, which holds no name", () => {
    const earlier = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><path fill="currentColor" d="M0 0h24v24H0z"/></svg>';
    EARLIER_GLYPHS[glyphHash(earlier)] = "f005";
    try {
      expect(currentGlyph(earlier)).toBe(star.svg);
    } finally {
      delete EARLIER_GLYPHS[glyphHash(earlier)];
    }
  });

  it("is left alone when it is an emoji, markup from elsewhere or a name the catalog lacks", () => {
    const elsewhere = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8"/></svg>';
    const unknown = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" data-glyph="no-such-entry"><rect width="8" height="8"/></svg>';
    for (const g of ["🙂", elsewhere, unknown]) expect(currentGlyph(g)).toBe(g);
  });

  it("changes the drawing only when its artwork does", () => {
    const same = fontIcon(star.svg);
    expect(withCurrentGlyph(same)).toBe(same);
    const outdated = fontIcon('<svg xmlns="http://www.w3.org/2000/svg" data-glyph="f005"><path d="M0 0"/></svg>');
    expect(withCurrentGlyph(outdated)).toEqual({ ...outdated, glyph: star.svg });
    const line = { id: "d2", kind: "trend-line", points: [{ time: 1, price: 1 }, { time: 2, price: 2 }], style: {} } as unknown as Drawing;
    expect(withCurrentGlyph(line)).toBe(line);
  });
});
