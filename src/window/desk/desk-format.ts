/*
 * The numbers of the Scalping Desk's windows as text, in the app's language.
 */
import { dateText, numberText } from "../../i18n/format";
import { volumeFormat } from "../../data/volume-format";

const DASH = "—";

/** A price: 2 decimals, 4 under 1. */
export const priceText = (n: number | null | undefined): string =>
  n == null || !Number.isFinite(n) ? DASH : numberText(n, { minimumFractionDigits: 2, maximumFractionDigits: n !== 0 && Math.abs(n) < 1 ? 4 : 2 });

/** A change with its sign. */
export const changeText = (n: number | null | undefined): string =>
  n == null || !Number.isFinite(n) ? DASH : `${n > 0 ? "+" : n < 0 ? "−" : ""}${numberText(Math.abs(n), { minimumFractionDigits: 2, maximumFractionDigits: Math.abs(n) < 1 && n !== 0 ? 4 : 2 })}`;

export const percentText = (n: number | null | undefined): string =>
  n == null || !Number.isFinite(n) ? DASH : `${n > 0 ? "+" : n < 0 ? "−" : ""}${numberText(Math.abs(n), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`;

/** Shares: whole, grouped. */
export const sizeText = (n: number | null | undefined): string => (n == null || !Number.isFinite(n) ? DASH : numberText(n, { maximumFractionDigits: 0 }));

/** A day's volume, shortened (23.4 M). */
export const volumeText = (n: number | null | undefined): string => (n == null || !Number.isFinite(n) ? DASH : volumeFormat(n));

/** The time of a trade, to the second, at the exchange's clock. */
export const clockText = (ms: number, zone: string): string => dateText(ms, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }, zone);

/** "is-up" / "is-down" / "" for a move. */
export const moveClass = (n: number | null | undefined): string => (n == null || n === 0 || !Number.isFinite(n) ? "" : n > 0 ? "is-up" : "is-down");
