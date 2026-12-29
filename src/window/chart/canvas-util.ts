/*
 * What the chart's own canvas drawing shares: reading a colour as it is written, changing its transparency, telling
 * a dark colour from a light one, the media coordinate space of a draw target, dash patterns.
 *
 * The colour helpers of the drawing library (`lightweight-charts-drawing/core/color`) are the base: its hex reader
 * and its black-or-white rule. Its `parseColor` gives a hex and a whole percent, which rounds a written alpha (0.125
 * becomes 13 %): `rgbaOf` keeps the alpha as written, for the places that multiply or mix it.
 */
import type { ICustomSeriesPaneRenderer } from "lightweight-charts";
import { hexToRgb, textOnColor } from "lightweight-charts-drawing/core/color";

/** Red, green, blue (0..255) and alpha (0..1). */
export type Rgba = [r: number, g: number, b: number, a: number];

const BLACK: Rgba = [0, 0, 0, 1];

/** The channels of a colour written as a hex (#rgb, #rgba, #rrggbb, #rrggbbaa) or as rgb() / rgba(); null for
 *  anything else (a named colour, "transparent", an empty text). */
export function rgbaOf(color: string): Rgba | null {
  const c = color.trim();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c);
  if (hex) {
    const h = hex[1].length < 6 ? hex[1].split("").map((x) => x + x).join("") : hex[1];
    return [...hexToRgb(h.slice(0, 6)), h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
  }
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/i.exec(c);
  return m ? [+m[1], +m[2], +m[3], m[4] !== undefined ? +m[4] : 1] : null;
}

/** The rgba() text of channels, the colour ones rounded. */
export function rgbaText(c: readonly number[]): string {
  return `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${c[3]})`;
}

/** `color` with the alpha `alpha` in place of its own; black when it is not read. */
export function withAlpha(color: string, alpha: number): string {
  const c = rgbaOf(color) ?? BLACK;
  return rgbaText([c[0], c[1], c[2], alpha]);
}

/** `color` with its alpha multiplied by `k`; a colour that is not read stays as it is written. */
export function scaleAlpha(color: string, k: number): string {
  const c = rgbaOf(color);
  return c ? `rgba(${c[0]}, ${c[1]}, ${c[2]}, ${c[3] * k})` : color.trim();
}

/** `color` without its transparency, in the form it was written in (#rrggbbaa → #rrggbb, rgba() → rgb()). */
export function opaqueColor(color: string): string {
  const c = color.trim();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(c);
  if (hex) {
    const h = hex[1];
    if (h.length === 8) return `#${h.slice(0, 6)}`;
    if (h.length === 4) return `#${h.slice(0, 3)}`;
    return c;
  }
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(c);
  return m ? `rgb(${m[1]}, ${m[2]}, ${m[3]})` : c;
}

/** Colour at fraction `t` (0..1) between two colours, without transparency. */
export function mixColor(a: string, b: string, t: number): string {
  const x = rgbaOf(a) ?? BLACK;
  const y = rgbaOf(b) ?? BLACK;
  const v = [0, 1, 2].map((i) => Math.round(x[i] + (y[i] - x[i]) * t));
  return `rgb(${v[0]}, ${v[1]}, ${v[2]})`;
}

// ── Dark or light ───────────────────────────────────────────────────────────
// Four rules are in use. They do not agree on mid greys, so each keeps its name. A colour that is not read counts
// as black, so as dark.

/** Black or white text on `color`, by the drawing library's rule (grey value 0.199·R + 0.687·G + 0.114·B, black
 *  text from 150): scale labels, price labels, the letters on a profile's point of control. */
export function textOnGrey(color: string): "#000000" | "#ffffff" {
  const c = rgbaOf(color) ?? BLACK;
  const hex = "#" + [c[0], c[1], c[2]].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
  return textOnColor(hex) === "#000000" ? "#000000" : "#ffffff";
}

/** Dark by the grey value: white text reads on it. */
export function isDarkGrey(color: string): boolean {
  return textOnGrey(color) === "#ffffff";
}

/** Dark by relative luminance (0.2126·R + 0.7152·G + 0.0722·B under half): the chart background, for the icons
 *  and plates drawn over it. */
export function isDarkColor(color: string): boolean {
  const c = rgbaOf(color);
  if (!c) return true;
  return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255 < 0.5;
}

/** Dark by the sum of the channels (under 384, half of 3 × 255): the footprint's theme. */
export function isDarkBySum(color: string): boolean {
  const c = rgbaOf(color) ?? BLACK;
  return c[0] + c[1] + c[2] < 384;
}

/** The footprint table's reading of the sum rule: only a colour written as six hex digits is read, so a background
 *  written rgb() or rgba() counts as dark. */
export function isDarkHexBySum(color: string): boolean {
  const m = /^#?([0-9a-f]{6})/i.exec(color.trim());
  if (!m) return true;
  const [r, g, b] = hexToRgb(m[1]);
  return r + g + b < 384;
}

/** Black or white text on `color` by perceived brightness ((299·R + 587·G + 114·B) / 1000, black text from 128):
 *  the footprint's cells. */
export function textOnYiq(color: string): "#000000" | "#FFFFFF" {
  const c = rgbaOf(color) ?? BLACK;
  return (c[0] * 299 + c[1] * 587 + c[2] * 114) / 1000 >= 128 ? "#000000" : "#FFFFFF";
}

// ── Draw target ─────────────────────────────────────────────────────────────

export type DrawTarget = Parameters<ICustomSeriesPaneRenderer["draw"]>[0];
export type MediaScope = { context: CanvasRenderingContext2D; mediaSize: { width: number; height: number } };

/** Draw in media (CSS pixel) coordinates on a renderer's target. */
export function withMedia(target: DrawTarget, fn: (scope: MediaScope) => void): void {
  (target as unknown as { useMediaCoordinateSpace: (h: (s: MediaScope) => void) => void }).useMediaCoordinateSpace(fn);
}

// ── Dash patterns of the settings' line style (0 solid, 1 dashed, 2 dotted) ─

/** The pattern that grows with the line's width: the lines of the chart types. */
export function dashFor(style: number, width: number): number[] {
  const w = Math.max(1, width);
  return style === 1 ? [4 * w, 4 * w] : style === 2 ? [w, 2 * w] : [];
}

/** The fixed pattern of the profiles' lines, in media pixels. */
export function dashOf(style: number): number[] {
  return style === 1 ? [6, 6] : style === 2 ? [2, 2] : [];
}
