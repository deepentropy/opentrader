/*
 * The numbers of the Scalping Desk's windows as text, in the app's language.
 */
import { dateText, numberText } from "../../i18n/format";
import { volumeFormat } from "../../data/volume-format";

const DASH = "—";

/** A change with its sign. */
export const changeText = (n: number | null | undefined): string =>
  n == null || !Number.isFinite(n) ? DASH : `${n > 0 ? "+" : n < 0 ? "−" : ""}${numberText(Math.abs(n), { minimumFractionDigits: 2, maximumFractionDigits: Math.abs(n) < 1 && n !== 0 ? 4 : 2 })}`;

/** Shares: whole, grouped. */
export const sizeText = (n: number | null | undefined): string => (n == null || !Number.isFinite(n) ? DASH : numberText(n, { maximumFractionDigits: 0 }));

/** A day's volume, shortened (23.4 M). */
export const volumeText = (n: number | null | undefined): string => (n == null || !Number.isFinite(n) ? DASH : volumeFormat(n));

/** The time of a trade, to the second, at the exchange's clock. */
export const clockText = (ms: number, zone: string): string => dateText(ms, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }, zone);
