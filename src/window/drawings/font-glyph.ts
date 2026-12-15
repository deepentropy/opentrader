/*
 * A placed icon or sticker is saved with its SVG markup: the drawing core
 * draws `glyph` as it is and knows no catalog. So a drawing keeps the artwork
 * it was placed with, unless this gives it the catalog's artwork of today,
 * each time the drawings are read:
 *   - markup of the present catalog names its entry (data-glyph);
 *   - markup of the earlier artwork holds no name: it is recognised by its
 *     hash (EARLIER_GLYPHS).
 * Anything else (an emoji, markup from elsewhere) is left alone.
 */
import type { Drawing } from "lightweight-charts-drawing/core/types";
import { EARLIER_GLYPHS, ICON_CATEGORIES, STICKERS } from "./font-icons-catalog";

let byName: Map<string, string> | undefined;
function catalog(): Map<string, string> {
  if (!byName) {
    byName = new Map();
    for (const c of ICON_CATEGORIES) for (const g of c.glyphs) byName.set(g.name, g.svg);
    for (const s of STICKERS) byName.set(s.name, s.svg);
  }
  return byName;
}

/** 53-bit string hash in base 36 (the catalog's generator uses the same). */
export function glyphHash(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The catalog's present markup for a saved glyph, or the glyph itself. */
export function currentGlyph(glyph: string): string {
  if (!glyph.startsWith("<svg")) return glyph;
  const named = /^<svg[^>]*\sdata-glyph="([^"]+)"/.exec(glyph);
  const name = named ? named[1] : EARLIER_GLYPHS[glyphHash(glyph)];
  return (name !== undefined && catalog().get(name)) || glyph;
}

/** A read drawing with its glyph in the artwork of today (the same object
 *  when nothing changes). */
export function withCurrentGlyph(d: Drawing): Drawing {
  if (d.kind !== "font-icon" || !d.glyph) return d;
  const glyph = currentGlyph(d.glyph);
  return glyph === d.glyph ? d : { ...d, glyph };
}
