/*
 * How Script Lab's run history (#444) writes a run's figures and dates.
 */
import type { LabRun } from "../../data/lab-runs";
import { dateText, numberText } from "../../i18n/format";

export const moneyText = (v: number, currency: string) => `${numberText(v, { maximumFractionDigits: 2 })} ${currency}`;
/** A fraction (the report keeps its percents as fractions: 0.25 is 25 %). */
export const percentText = (v: number | null) => (v == null || !Number.isFinite(v) ? "n/a" : `${numberText(v * 100, { maximumFractionDigits: 2 })}%`);
export const ratioText = (v: number | null) => (v == null || !Number.isFinite(v) ? "n/a" : numberText(v, { maximumFractionDigits: 3 }));
export const keptText = (ms: number) =>
  dateText(ms, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
export const dayText = (ms: number) => dateText(ms, { year: "numeric", month: "2-digit", day: "2-digit" });
export const rangeText = (r: Pick<LabRun, "range">) => `${dayText(r.range.from)} – ${dayText(r.range.to)}`;

