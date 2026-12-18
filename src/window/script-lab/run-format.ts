/*
 * How Script Lab's run history (#444) writes a run's figures and dates.
 */
import type { LabRun } from "../../data/lab-runs";
import { numberText } from "../../i18n/format";

export const moneyText = (v: number, currency: string) => `${numberText(v, { maximumFractionDigits: 2 })} ${currency}`;
/** A fraction (the report keeps its percents as fractions: 0.25 is 25 %). */
export const percentText = (v: number | null) => (v == null || !Number.isFinite(v) ? "n/a" : `${numberText(v * 100, { maximumFractionDigits: 2 })}%`);
export const ratioText = (v: number | null) => (v == null || !Number.isFinite(v) ? "n/a" : numberText(v, { maximumFractionDigits: 3 }));

const numericDates = new Map<string, Intl.DateTimeFormat>();
/** A date written in figures: dd/mm/yyyy, then hh:mm when `withTime`. The interface language's locale would put the
 *  month first in English, so the day order is fixed here, as the app writes figure dates everywhere. */
export function numericDateText(ms: number, withTime: boolean, timeZone?: string): string {
  const key = `${withTime}|${timeZone ?? ""}`;
  let f = numericDates.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      ...(withTime ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : {}),
    });
    numericDates.set(key, f);
  }
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, x.value]));
  const day = `${p.day}/${p.month}/${p.year}`;
  return withTime ? `${day} ${p.hour}:${p.minute}` : day;
}
export const keptText = (ms: number) => numericDateText(ms, true);
export const dayText = (ms: number) => numericDateText(ms, false);
export const rangeText = (r: Pick<LabRun, "range">) => `${dayText(r.range.from)} – ${dayText(r.range.to)}`;

