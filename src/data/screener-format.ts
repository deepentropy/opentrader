/*
 * Stock screener number formats (the reference desktop app 3.4.1 table):
 *   price 14.82 (4 decimals under 1), volume 9.07 M / 810 K / 6 M,
 *   change +6.47% / −1.36% / 0.00%, percent 5.22%, ratio 1.79.
 * Abbreviated values keep up to 2 decimals with trailing zeros removed and a
 * narrow no-break space before the unit letter. Negative numbers use the
 * minus sign U+2212. A missing value is "—".
 */
import type { Fmt } from "./screener-catalog";
import { volumeFormat } from "./volume-format";
import { localNumber, typedNumber } from "../i18n/format";
import { patternsOf, type CandlePattern } from "./candle-patterns";

export const DASH = "—";
const MINUS = "−";

/** 2 decimals, trailing zeros trimmed ("4.80" → "4.8", "6.00" → "6"). */
function trim2(n: number): string {
  return n.toFixed(2).replace(/\.?0+$/, "");
}

/** Volume / money filter values and inputs: "500 K", "1 M", "2.5" (the
 *  volume rule of volume-format.ts, 2 decimals under 1,000). */
export function abbrev(n: number): string {
  return volumeFormat(n, 2);
}

export function priceText(n: number): string {
  const a = Math.abs(n);
  const s = a !== 0 && a < 1 ? a.toFixed(4) : a.toFixed(2);
  return (n < 0 ? MINUS : "") + s;
}

function signed(n: number, body: string): string {
  if (n > 0) return `+${body}`;
  if (n < 0) return `${MINUS}${body}`;
  return body;
}

/** A technical rating's bucket (the reference screener's rating enum). */
export type Rating = "StrongBuy" | "Buy" | "Neutral" | "Sell" | "StrongSell";

export type Cell = { text: string; unit?: string; tone?: "up" | "down"; rating?: Rating; patterns?: CandlePattern[] };

const RATING_TEXT: Record<Rating, string> = { StrongBuy: "Strong buy", Buy: "Buy", Neutral: "Neutral", Sell: "Sell", StrongSell: "Strong sell" };

/** The bucket of a rating from -1 to 1: strong above 0.5, buy / sell beyond 0.1 (Pine comparisons, 1e-10). */
export function ratingOf(v: number): Rating {
  if (v - 0.5 > 1e-10) return "StrongBuy";
  if (v - 0.1 > 1e-10) return "Buy";
  if (-0.5 - v > 1e-10) return "StrongSell";
  if (-0.1 - v > 1e-10) return "Sell";
  return "Neutral";
}

/** Format one table cell. `currency` is the row currency (unit suffix). */
export function formatCell(fmt: Fmt, v: number | string | null | undefined, currency: string | null): Cell {
  if (v === null || v === undefined || v === "") return { text: DASH };
  if (typeof v === "string") {
    if (fmt !== "patterns") return { text: v };
    const patterns = patternsOf(v);
    return { text: patterns.map((p) => p.title).join(", "), patterns };
  }
  if (!Number.isFinite(v)) return { text: DASH };
  const unit = currency ? currency.toUpperCase() : undefined;
  const tone = v > 0 ? "up" : v < 0 ? "down" : undefined;
  switch (fmt) {
    case "price":
      return { text: priceText(v), unit };
    case "signedPrice":
      return { text: signed(v, priceText(Math.abs(v))), unit, tone };
    case "change":
      return { text: signed(v, `${Math.abs(v).toFixed(2)}%`), tone };
    case "percent":
      return { text: `${v < 0 ? MINUS : ""}${Math.abs(v).toFixed(2)}%` };
    // Cells: the reference volume formatter, whole numbers under 1,000.
    case "volume":
      return { text: volumeFormat(v, 0) };
    case "signedVolume":
      return { text: signed(v, volumeFormat(Math.abs(v), 0)), tone };
    case "money":
      return { text: volumeFormat(v, 0), unit };
    case "signedMoney":
      return { text: signed(v, volumeFormat(Math.abs(v), 0)), unit, tone };
    case "number":
      return { text: `${v < 0 ? MINUS : ""}${Math.abs(v).toFixed(2)}` };
    case "integer":
      return { text: `${v < 0 ? MINUS : ""}${Math.round(Math.abs(v))}` };
    case "rating": {
      const rating = ratingOf(v);
      return { text: RATING_TEXT[rating], rating };
    }
    // A date (UNIX seconds of a UTC day), dd/mm/yyyy.
    case "date": {
      const d = new Date(v * 1000);
      const two = (n: number) => String(n).padStart(2, "0");
      return { text: `${two(d.getUTCDate())}/${two(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}` };
    }
    default:
      return { text: String(v) };
  }
}

/** Filter value text (pill value, preset labels): "5", "500 K", "10 B",
 *  "5%", no currency; in the marks of the interface language. */
export function valueText(fmt: Fmt, n: number): string {
  return localNumber(englishValueText(fmt, n));
}

function englishValueText(fmt: Fmt, n: number): string {
  switch (fmt) {
    case "volume":
    case "signedVolume":
    case "money":
    case "signedMoney":
      return abbrev(n);
    case "change":
    case "percent":
      return `${n < 0 ? MINUS : ""}${trim2(Math.abs(n))}%`;
    default:
      return `${n < 0 ? MINUS : ""}${trim2(Math.abs(n))}`;
  }
}

/** Parse a typed filter value, in the marks of the interface language; accepts K/M/B/T suffixes and the U+2212 minus. */
export function parseValue(s: string): number | null {
  const t = typedNumber(s.trim()).replace(MINUS, "-").replace(/[\s,% ]/g, "");
  if (!t) return null;
  const m = /^(-?\d*\.?\d+)([kmbt])?$/i.exec(t);
  if (!m) return null;
  const mult = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[(m[2] ?? "").toLowerCase() as "k"] ?? 1;
  const n = Number(m[1]) * mult;
  return Number.isFinite(n) ? n : null;
}
