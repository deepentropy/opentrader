/*
 * Script Lab's in/out-of-sample split (#445): the pinned test data cut at a date into the part a strategy is tuned on
 * (in sample) and the part it is checked on (out of sample). The strategy runs once over the whole range, so the
 * out-of-sample part starts with its indicators warmed up and with the position the in-sample part left. Each part's
 * figures come from that run: the trades entered in it (a trade entered in sample and closed out of sample counts in
 * sample), its equity at the bar closes (drawdown), its percents of the equity it started with.
 */
import { riskRatios, sidePerformance } from "../../backtester/report";
import type { BacktestReport } from "../../backtester/types";
import type { LabRunMetrics } from "../../data/lab-runs";

/** The figures of the bars [from, to] (UNIX ms, both included) of a run; `times`: the run's bar times (UNIX ms), one
 *  per equity value. Null when no bar of the run is in it. */
export function segmentMetrics(report: BacktestReport, times: number[], from: number, to: number): LabRunMetrics | null {
  const n = Math.min(times.length, report.equity.length);
  let first = -1;
  let last = -1;
  for (let i = 0; i < n; i++) {
    if (times[i] < from || times[i] > to) continue;
    if (first < 0) first = i;
    last = i;
  }
  if (first < 0) return null;
  const start = first > 0 ? report.equity[first - 1] : report.properties.initialCapital;
  const inPart = report.trades.filter((t) => t.entry.time >= from && t.entry.time <= to);
  const closed = inPart.filter((t) => !t.open);
  const open = inPart.filter((t) => t.open);
  const all = sidePerformance(closed, open, start, 0);
  // Drawdown: the equity at the part's bar closes against its highest so far (from the equity it started with).
  let peak = start;
  let dd = 0;
  let ddPct = 0;
  for (let i = first; i <= last; i++) {
    const e = report.equity[i];
    if (e > peak) peak = e;
    if (peak - e > dd) {
      dd = peak - e;
      ddPct = peak > 0 ? dd / peak : 0;
    }
  }
  // Open trades' price move without their commission, as the report's openPL.
  const openPL = open.reduce((s, t) => s + t.profit + t.commission, 0);
  const { sharpeRatio } = riskRatios(closed, open, openPL, times[last], start);
  return {
    netProfit: all.netProfit,
    netProfitPercent: all.netProfitPercent,
    trades: all.totalTrades,
    percentProfitable: all.percentProfitable,
    profitFactor: all.profitFactor,
    maxDrawdown: dd,
    maxDrawdownPercent: ddPct,
    sharpe: sharpeRatio,
  };
}

export type SampleSplit = {
  /** First bar of the out-of-sample part, UNIX ms. */
  at: number;
  in: LabRunMetrics;
  out: LabRunMetrics;
};

/** A run's figures before and from `at` (UNIX ms); null when one part has no bar. */
export function splitMetrics(report: BacktestReport, times: number[], at: number): SampleSplit | null {
  const a = segmentMetrics(report, times, -Infinity, at - 1);
  const b = segmentMetrics(report, times, at, Infinity);
  return a && b ? { at, in: a, out: b } : null;
}

/** Where a new split goes: the bar after 70 % of the bars (`times`, UNIX seconds, oldest first); null with fewer than
 *  2 bars. */
export function defaultSplit(times: number[]): number | null {
  if (times.length < 2) return null;
  return times[Math.min(times.length - 1, Math.max(1, Math.floor(times.length * 0.7)))];
}
