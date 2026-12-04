/*
 * The figures of the Themes screen as text, in the app's language.
 */
import { localNumber, numberText } from "../../i18n/format";
import { formatted } from "../../i18n/translator";
import { volumeFormat } from "../../data/volume-format";

const DASH = "—";
const missing = (n: number | null | undefined): n is null | undefined => n == null || !Number.isFinite(n);

/** A share of the business: "91%", "<1%" for a trace. */
export const shareText = (share: number | null | undefined): string => {
  if (missing(share)) return DASH;
  const pct = share * 100;
  return pct > 0 && pct < 0.5 ? "<1%" : `${numberText(Math.round(pct))}%`;
};

/** A correlation, two decimals. */
export const corrText = (c: number | null | undefined): string =>
  missing(c) ? DASH : `${c < 0 ? "−" : ""}${numberText(Math.abs(c), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** A price: 2 decimals, 4 under 1. */
export const priceText = (n: number | null | undefined): string =>
  missing(n) ? DASH : numberText(n, { minimumFractionDigits: 2, maximumFractionDigits: n !== 0 && Math.abs(n) < 1 ? 4 : 2 });

/** A change in percent with its sign. */
export const changeText = (n: number | null | undefined, decimals = 2): string =>
  missing(n) ? DASH : `${n > 0 ? "+" : n < 0 ? "−" : ""}${numberText(Math.abs(n), { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}%`;

/** A range in percent, no sign. */
export const rangeText = (n: number | null | undefined): string => (missing(n) ? DASH : `${numberText(n, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`);

/** An amount shortened ("671.7 M", "1.2 B"). */
export const amountText = (n: number | null | undefined): string => (missing(n) ? DASH : localNumber(volumeFormat(n, 2)));

/** A figure the file gives in millions (float in shares, traded value in dollars). */
export const millionsText = (n: number | null | undefined): string => (missing(n) ? DASH : amountText(n * 1e6));

/** "is-up" / "is-down" / "" for a move. */
export const moveClass = (n: number | null | undefined): string => (missing(n) || n === 0 ? "" : n > 0 ? "is-up" : "is-down");

/** A day of the files (YYYY-MM-DD) as dd/mm/yyyy; the text itself when it is not a day. */
export function dayText(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return m ? formatted(`${m[3]}/${m[2]}/${m[1]}`) : day;
}
