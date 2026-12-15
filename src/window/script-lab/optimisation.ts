/*
 * Script Lab's optimisation (#445): a strategy of the Lab chart run with each combination of the input values picked
 * (numbers from / to / step, both values of a checkbox, every option of a list), on the Lab chart's symbol, interval,
 * properties and test data, the runs ranked by a metric. With the pinned data split in and out of sample, the runs are
 * ranked on the in-sample part and the out-of-sample part checks the ranking. The best runs are kept in the run
 * history (data/lab-runs.ts) with their batch; the runs take Script Lab's own workers (lab-pool.ts).
 */
import { createSignal } from "solid-js";
import type { InputConfig } from "oakscriptjs";
import type { LabRunSetup, LabStrategy } from "../../data/script-lab";
import type { BacktestReport } from "../../backtester/types";
import type { OtherSymbolData } from "../../backtester/oakscript";
import { recordRun, runMetrics, type LabRunMetrics } from "../../data/lab-runs";
import * as scripts from "../../data/oakscript-store";
import { getStrategyEntry, runStrategyOnce } from "../chart/indicators/strategy-entries";
import { scriptIdOfStudy } from "../chart/indicators/script-studies";
import { splitMetrics, type SampleSplit } from "./sample-split";
import { LabPool } from "./lab-pool";
import { BatchSymbols, errorDetail } from "./lab-batch";
import { trackScreenAction } from "../../data/screen-telemetry";

/** Runs an optimisation may have. */
export const MAX_COMBINATIONS = 1000;
/** Best runs kept in the run history. */
export const KEPT_RUNS = 10;

/** The values an input takes in an optimisation. */
export type ParamRange = {
  id: string;
  title: string;
  /** Varied (else it keeps the chart's value). */
  on: boolean;
} & ({ kind: "number"; int: boolean; from: number; to: number; step: number } | { kind: "list"; values: unknown[] });

/** An input an optimisation can vary (numbers, checkboxes, lists of options), with the chart's value `current` as the
 *  start of its range; null for the others (text, colour, source, time...). */
export function paramRange(cfg: InputConfig, current: unknown): ParamRange | null {
  const title = cfg.title || cfg.id;
  const base = { id: cfg.id, title, on: false };
  if (cfg.options?.length && cfg.type !== "source") return { ...base, kind: "list", values: [...cfg.options] };
  if (cfg.type === "bool") return { ...base, kind: "list", values: [false, true] };
  if (cfg.type !== "int" && cfg.type !== "float") return null;
  const int = cfg.type === "int";
  const value = typeof current === "number" && Number.isFinite(current) ? current : typeof cfg.defval === "number" ? cfg.defval : 0;
  const step = cfg.step && cfg.step > 0 ? cfg.step : int ? 1 : Math.max(Math.abs(value) / 10, 0.1);
  const to = cfg.max !== undefined && cfg.max < value + 4 * step ? cfg.max : value + 4 * step;
  return { ...base, kind: "number", int, from: value, to: Math.max(value, to), step: int ? Math.max(1, Math.round(step)) : step };
}

/** Decimals of a step (0.25: 2). */
function decimals(step: number): number {
  const s = String(step);
  const e = /e-(\d+)$/.exec(s);
  if (e) return Number(e[1]);
  return s.includes(".") ? s.length - s.indexOf(".") - 1 : 0;
}

/** How many values a range has: 0 when it has none (a step of 0, to before from). */
export function rangeCount(r: ParamRange): number {
  if (r.kind === "list") return r.values.length;
  if (!(r.step > 0) || !Number.isFinite(r.from) || !Number.isFinite(r.to) || r.to < r.from) return 0;
  return Math.floor((r.to - r.from) / r.step + 1e-9) + 1;
}

/** The values of a range (at most MAX_COMBINATIONS of them). */
export function rangeValues(r: ParamRange): unknown[] {
  if (r.kind === "list") return r.values;
  const n = Math.min(rangeCount(r), MAX_COMBINATIONS);
  const d = Math.min(10, Math.max(decimals(r.step), decimals(r.from)));
  return Array.from({ length: n }, (_, i) => {
    const v = r.from + i * r.step;
    return r.int ? Math.round(v) : Number(v.toFixed(d));
  });
}

/** How many runs the varied ranges make (1 when none is varied: no run is worth it then, see the view). */
export function combinationCount(ranges: ParamRange[]): number {
  return ranges.filter((r) => r.on).reduce((n, r) => n * rangeCount(r), 1);
}

/** Each combination of the varied ranges' values, by input id (call it with at most MAX_COMBINATIONS of them). */
export function combinations(ranges: ParamRange[]): Record<string, unknown>[] {
  let out: Record<string, unknown>[] = [{}];
  for (const r of ranges.filter((x) => x.on)) {
    const values = rangeValues(r);
    out = out.flatMap((c) => values.map((v) => ({ ...c, [r.id]: v })));
  }
  return out;
}

export type OptimisationMetric = "netProfit" | "profitFactor" | "sharpe" | "percentProfitable" | "maxDrawdownPercent";
export const METRICS: { id: OptimisationMetric; title: string }[] = [
  { id: "netProfit", title: "Net profit" },
  { id: "profitFactor", title: "Profit factor" },
  { id: "sharpe", title: "Sharpe ratio" },
  { id: "percentProfitable", title: "Percent profitable" },
  { id: "maxDrawdownPercent", title: "Max drawdown" },
];

/** A run's score on `metric`, higher is better (a drawdown counts negative); null when the run has none (no trade,
 *  no loss for a profit factor). */
export function score(m: LabRunMetrics | undefined, metric: OptimisationMetric): number | null {
  if (!m) return null;
  const v = m[metric];
  if (v === null || !Number.isFinite(v)) return null;
  return metric === "maxDrawdownPercent" ? -v : v;
}

export type OptimisationRow = {
  /** The varied inputs' values. */
  values: Record<string, unknown>;
  state: "waiting" | "running" | "done" | "error";
  error?: string;
  metrics?: LabRunMetrics;
  currency?: string;
  split?: SampleSplit | null;
};

/** The metrics a row is ranked on: the in-sample part's when the data is split. */
export const rankedMetrics = (r: OptimisationRow, split: boolean) => (split ? r.split?.in : r.metrics);

/** The rows best first on `metric` (the runs without a score last, in their order). */
export function rankRows(rows: OptimisationRow[], metric: OptimisationMetric, split: boolean): OptimisationRow[] {
  const scored = rows.map((r, i) => ({ r, i, s: r.state === "done" ? score(rankedMetrics(r, split), metric) : null }));
  scored.sort((a, b) => (a.s === null ? (b.s === null ? a.i - b.i : 1) : b.s === null ? -1 : b.s - a.s || a.i - b.i));
  return scored.map((x) => x.r);
}

export type Optimisation = {
  id: string;
  studyId: string;
  name: string;
  interval: string;
  metric: OptimisationMetric;
  /** The pinned data is split: ranked on the in-sample part. */
  split: boolean;
  /** The varied inputs, in order: id and title. */
  params: { id: string; title: string }[];
  rows: OptimisationRow[];
  running: boolean;
};

const [state, setState] = createSignal<Optimisation | null>(null);
/** The last optimisation (reactive). */
export const optimisation = state;

let stopCurrent: (() => void) | null = null;

/** Stop the runs in progress (the finished ones stay, and the best of them are kept). */
export function stopOptimisation(): void {
  stopCurrent?.();
}

/** Rank the finished runs again on another metric. */
export function setOptimisationMetric(metric: OptimisationMetric): void {
  setState((o) => (o ? { ...o, metric } : o));
}

/** The varied inputs a strategy can take, from its declarations and the chart's values. */
export function strategyRanges(strategy: LabStrategy): ParamRange[] {
  const cfg = ((getStrategyEntry(strategy.id) as { inputConfig?: InputConfig[] } | undefined)?.inputConfig ?? []) as InputConfig[];
  return cfg.flatMap((c) => paramRange(c, strategy.inputs[c.id]) ?? []);
}

/** Optimise strategy `strategy` of the Lab chart (`setup`) over the varied `ranges`, ranked on `metric`. */
export async function runOptimisation(strategy: LabStrategy, setup: LabRunSetup, ranges: ParamRange[], metric: OptimisationMetric): Promise<void> {
  stopOptimisation();
  trackScreenAction("script_lab", "optimisation");
  const id = `optimisation-${Date.now().toString(36)}`;
  if (combinationCount(ranges) > MAX_COMBINATIONS) return;
  const combos = combinations(ranges);
  const split = setup.pinned && setup.split != null;
  setState({
    id,
    studyId: strategy.id,
    name: strategy.name,
    interval: setup.interval,
    metric,
    split,
    params: ranges.filter((r) => r.on).map((r) => ({ id: r.id, title: r.title })),
    rows: combos.map((values) => ({ values, state: "waiting" })),
    running: true,
  });
  let stopped = false;
  const pool = new LabPool();
  const others = new BatchSymbols(setup.interval, setup.range.from);
  stopCurrent = () => {
    stopped = true;
    pool.dispose();
  };
  const wanted = () => !stopped;
  const scriptId = scriptIdOfStudy(strategy.id);
  const source = scriptId ? (scripts.loadScript(scriptId)?.source ?? null) : null;
  const symbolsData: OtherSymbolData = { bars: {}, info: {}, events: {} };
  const times = setup.bars.map((b) => b.time as number);
  const chart = { ...setup.chart, realtime: false, lastBarConfirmed: true, lastBarNew: true };
  // The reports of the best runs so far, to keep them at the end.
  const best: { index: number; report: BacktestReport }[] = [];
  const patchRow = (i: number, p: Partial<OptimisationRow>) =>
    setState((o) => (o && o.id === id ? { ...o, rows: o.rows.map((r, k) => (k === i ? { ...r, ...p } : r)) } : o));
  const rowScore = (i: number) => {
    const r = state()?.id === id ? state()!.rows[i] : undefined;
    return r ? score(rankedMetrics(r, split), state()!.metric) : null;
  };

  const runOne = async (i: number) => {
    patchRow(i, { state: "running" });
    const inputs = { ...strategy.inputs, ...combos[i] };
    try {
      const out = await others.run(symbolsData, (s) => pool.use((engines) => runStrategyOnce(strategy.id, engines, setup.bars, inputs, chart, setup.heikinAshi, s)), wanted);
      if (!wanted()) return;
      const report = out.report;
      patchRow(i, {
        state: "done",
        metrics: runMetrics(report),
        currency: report.currency,
        split: split ? splitMetrics(report, times.map((t) => t * 1000), setup.split! * 1000) : undefined,
      });
      best.push({ index: i, report });
      best.sort((a, b) => (rowScore(b.index) ?? -Infinity) - (rowScore(a.index) ?? -Infinity));
      best.length = Math.min(best.length, KEPT_RUNS);
    } catch (e) {
      if (wanted()) patchRow(i, { state: "error", error: errorDetail(e).message });
    }
  };

  // The first run finds the other symbols the script reads; the next ones run side by side.
  const queue = combos.map((_, i) => i);
  const worker = async () => {
    for (let i = queue.shift(); i !== undefined && wanted(); i = queue.shift()) await runOne(i);
  };
  try {
    const first = queue.shift();
    if (first !== undefined) await runOne(first);
    await Promise.all(Array.from({ length: Math.max(1, pool.size) }, worker));
  } finally {
    pool.dispose();
    others.dispose();
    if (stopCurrent && !stopped) stopCurrent = null;
    setState((o) => (o && o.id === id ? { ...o, running: false, rows: o.rows.map((r) => (r.state === "running" ? { ...r, state: "waiting" } : r)) } : o));
    // The best runs join the run history, the best one on top.
    for (const b of [...best].reverse()) {
      recordRun(
        {
          studyId: strategy.id,
          scriptId,
          name: strategy.name,
          source,
          inputs: { ...strategy.inputs, ...combos[b.index] },
          symbol: setup.symbol,
          interval: setup.interval,
          pinned: setup.pinned,
          split: setup.split,
          barTimes: times,
          batch: { kind: "optimisation", id },
        },
        b.report,
      );
    }
  }
}
