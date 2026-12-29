/*
 * Datafeed chart events — the dividend, split and earnings markers of a
 * symbol (the chart's Events), from the app's own data or from the symbol's
 * data plugin. Re-exported by ./datafeed, the front door.
 */
import { commands, type SymbolEvent } from "../bindings";
import { isTransientError, retryTransient } from "./connection";
import { getFundamentals, hasFundamentals, isoDaySec } from "./fundamentals";
import { localToUtc, symbolSessions } from "./session";
import { isSpreadSymbol } from "./spread-symbol";

/** One chart event marker. `time` is UNIX seconds (the ex-div / execution /
 *  release date at the exchange's local midnight, a daily bar's stamp);
 *  `label` is the short caption ("0.27", "4:1", "Q2 '25"). Each kind carries
 *  the values of its card. */
export type ChartEvent = {
  time: number;
  kind: "dividend" | "split" | "earnings";
  label: string;
  /** Dividend: cash amount per share; payment date (UNIX s). */
  amount?: number;
  payDate?: number | null;
  /** Split: shares before → after ("4:1" = from 1, to 4). */
  from?: number | null;
  to?: number | null;
  /** Earnings: fiscal period end (UNIX s, 00:00 UTC), release before the
   *  regular session ("bmo") or after it ("amc"), diluted EPS, revenue and
   *  the reporting currency. */
  periodEnd?: number;
  session?: "bmo" | "amc" | null;
  eps?: number | null;
  revenue?: number | null;
  currency?: string;
};

/** "Q2 '25" of an earnings release's fiscal period and year ("" without them). */
function fiscalLabel(period: string | null | undefined, year: number | null | undefined): string {
  return period && year ? `${period} '${String(year).slice(-2)}` : "";
}

/** The events of a data plugin's symbol, as its plugin sends them (#382). */
export function pluginChartEvents(list: SymbolEvent[], onDay: (utcMidnight: number) => number): ChartEvent[] {
  const out: ChartEvent[] = [];
  for (const e of list) {
    if (e.date == null) continue;
    const time = onDay(e.date);
    if (e.kind === "dividend") {
      out.push({ time, kind: "dividend", label: (e.amount ?? 0).toFixed(2), amount: e.amount ?? 0, payDate: e.payDate == null ? null : onDay(e.payDate) });
    } else if (e.kind === "split") {
      out.push({ time, kind: "split", label: `${e.to ?? 1}:${e.from ?? 1}`, from: e.from, to: e.to });
    } else if (e.kind === "earnings") {
      out.push({
        time,
        kind: "earnings",
        label: fiscalLabel(e.fiscalPeriod, e.fiscalYear),
        periodEnd: e.periodEnd ?? undefined,
        session: e.session === "bmo" || e.session === "amc" ? e.session : null,
        eps: e.eps ?? null,
        revenue: e.revenue ?? null,
        currency: e.currency ?? undefined,
      });
    }
  }
  return out.sort((a, b) => a.time - b.time);
}

/** Dividend + split + earnings markers for `symbol`, time-ascending.
 *  Best-effort: a failing endpoint contributes nothing rather than throwing
 *  (events are decorative), except a server that cannot be reached, which is
 *  tried again until it answers. A data plugin's symbol has its plugin's
 *  events. */
export async function getEvents(symbol: string): Promise<ChartEvent[]> {
  // A formula has no dividends, splits or earnings of its own.
  if (isSpreadSymbol(symbol)) return [];
  const settled = <T>(call: () => Promise<{ status: "ok"; data: T } | { status: "error"; error: string }>) =>
    retryTransient(async () => {
      const r = await call();
      if (r.status === "error" && isTransientError(r.error)) throw new Error(r.error);
      return r;
    });
  const sessions = await retryTransient(() => symbolSessions(symbol));
  // Event dates arrive as 00:00 UTC of the calendar date; place them on that
  // date's daily-bar stamp (local midnight in the exchange zone).
  const onDay = (utcMidnight: number) => localToUtc(sessions.timeZone, Math.floor(utcMidnight / 86400), 0);
  // A data plugin's symbol (it lists the intervals it serves).
  if (sessions.intervals.length) {
    const r = await settled(() => commands.pluginEvents(symbol));
    return r.status === "ok" ? pluginChartEvents(r.data, onDay) : [];
  }
  const company = hasFundamentals(symbol);
  const [divs, splits, fundamentals] = await Promise.all([
    company ? settled(() => commands.getDividends(symbol)) : null,
    company ? settled(() => commands.getSplits(symbol)) : null,
    company ? getFundamentals(symbol) : null,
  ]);
  const out: ChartEvent[] = [];
  if (divs?.status === "ok") {
    for (const d of divs.data) {
      if (d.date != null) {
        out.push({ time: onDay(d.date), kind: "dividend", label: (d.amount ?? 0).toFixed(2), amount: d.amount ?? 0, payDate: d.payDate == null ? null : onDay(d.payDate) });
      }
    }
  }
  if (splits?.status === "ok") {
    for (const s of splits.data) {
      if (s.date != null) out.push({ time: onDay(s.date), kind: "split", label: `${s.to ?? 1}:${s.from ?? 1}`, from: s.from, to: s.to });
    }
  }
  for (const e of fundamentals?.earnings ?? []) {
    const day = isoDaySec(e.date);
    const end = isoDaySec(e.end);
    if (!Number.isFinite(day) || !Number.isFinite(end)) continue;
    out.push({
      time: onDay(day),
      kind: "earnings",
      label: fiscalLabel(e.fp, e.fy),
      periodEnd: end,
      session: e.time === "bmo" || e.time === "amc" ? e.time : null,
      eps: e.eps ?? null,
      revenue: e.revenue ?? null,
      currency: fundamentals?.currency ?? "USD",
    });
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}
