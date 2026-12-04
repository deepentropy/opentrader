/*
 * Script Lab's run history (#444): each strategy run of a Lab chart, kept with what made it (the script's code, its
 * inputs and properties, the symbol, interval and test data) and its results (the key figures and the equity curve),
 * to compare two runs and take back the code and inputs of one.
 *
 * A run on live data (no pinned range) replaces the last one of the same code, inputs and chart (once a minute at
 * most): its bars change with every new price. A run on pinned data is kept as it is; the same run again only moves to the top. The code is stored
 * once per version. At most MAX_RUNS runs, starred ones kept first.
 */
import { createSignal } from "solid-js";
import * as kv from "./kv";
import type { BacktestReport } from "../backtester/types";
import { splitMetrics, type SampleSplit } from "../window/script-lab/sample-split";

export type LabRunMetrics = {
  netProfit: number;
  netProfitPercent: number;
  trades: number;
  percentProfitable: number | null;
  profitFactor: number | null;
  maxDrawdown: number;
  maxDrawdownPercent: number;
  sharpe: number | null;
};

export type LabRun = {
  id: string;
  /** When it was kept, UNIX ms. */
  at: number;
  /** The study it ran as ("strategy:user:<id>", a built-in's id). */
  studyId: string;
  /** The editor's script (null: a built-in strategy). */
  scriptId: string | null;
  name: string;
  /** Hash of its code in `sources` (null: a built-in). */
  sourceHash: string | null;
  inputs: Record<string, unknown>;
  symbol: string;
  interval: string;
  /** The bars it ran on, UNIX ms of the first and last bar; pinned: a Lab range. */
  range: { from: number; to: number };
  pinned: boolean;
  currency: string;
  metrics: LabRunMetrics;
  /** Equity at evenly spaced bars (at most EQUITY_POINTS), with their times (UNIX ms). */
  equity: { time: number; value: number }[];
  /** The pinned data was split in and out of sample (#445): the figures of each part. */
  split?: SampleSplit;
  /** A run of a batch (#445): a symbol list or an optimisation. */
  batch?: RunBatch;
  starred?: boolean;
};

/** The batch a run was part of: its kind and id (the runs of one batch share it). */
export type RunBatch = { kind: "symbols" | "optimisation"; id: string };

type Stored = { runs: LabRun[]; sources: Record<string, string> };

const KEY = "ot:lab:runs";
export const MAX_RUNS = 200;
const EQUITY_POINTS = 200;
/** A batch has many runs: fewer equity points each. */
const BATCH_EQUITY_POINTS = 60;
const LIVE_REFRESH_MS = 60_000;

function load(): Stored {
  try {
    const s = JSON.parse(kv.getItem(KEY) ?? "null") as Stored | null;
    if (s && Array.isArray(s.runs) && s.sources && typeof s.sources === "object") return s;
  } catch {
    // A broken store starts again.
  }
  return { runs: [], sources: {} };
}

const [store, setStore] = createSignal<Stored>(load());
kv.onExternalChange(KEY, () => setStore(load()));

function save(next: Stored): void {
  // Only the code of the runs kept.
  const used = new Set(next.runs.map((r) => r.sourceHash).filter((h): h is string => h !== null));
  const sources = Object.fromEntries(Object.entries(next.sources).filter(([h]) => used.has(h)));
  const s = { runs: next.runs, sources };
  setStore(s);
  kv.setItem(KEY, JSON.stringify(s));
}

/** The runs kept, newest first. */
export function labRuns(): LabRun[] {
  return store().runs;
}

/** The code a run ran (null: a built-in, or not kept). */
export function runSource(run: LabRun): string | null {
  return run.sourceHash ? (store().sources[run.sourceHash] ?? null) : null;
}

/** FNV-1a, 32 bits, hex: the key of a code version or of a run's setup. */
export function textHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Equity at most `points` evenly spaced bars, the last bar always among them. */
export function sampleEquity(equity: number[], times: number[], points = EQUITY_POINTS): { time: number; value: number }[] {
  const n = Math.min(equity.length, times.length);
  if (n === 0) return [];
  const step = Math.max(1, (n - 1) / Math.max(1, points - 1));
  const out: { time: number; value: number }[] = [];
  for (let k = 0; ; k++) {
    const i = Math.min(n - 1, Math.round(k * step));
    if (!out.length || out[out.length - 1].time !== times[i]) out.push({ time: times[i], value: equity[i] });
    if (i === n - 1) break;
  }
  return out;
}

export function runMetrics(report: BacktestReport): LabRunMetrics {
  const p = report.performance;
  return {
    netProfit: p.all.netProfit,
    netProfitPercent: p.all.netProfitPercent,
    trades: p.all.totalTrades,
    percentProfitable: p.all.percentProfitable,
    profitFactor: p.all.profitFactor,
    maxDrawdown: p.maxStrategyDrawDown,
    maxDrawdownPercent: p.maxStrategyDrawDownPercent,
    sharpe: p.sharpeRatio,
  };
}

export type RunSetup = {
  studyId: string;
  scriptId: string | null;
  name: string;
  source: string | null;
  inputs: Record<string, unknown>;
  symbol: string;
  interval: string;
  pinned: boolean;
  /** Times of the bars it ran on (UNIX seconds): the equity's. */
  barTimes: number[];
  /** First bar of the out-of-sample part (UNIX seconds), when the pinned data is split. */
  split?: number;
  batch?: RunBatch;
};

/** What identifies a run: the same setup on the same bars is the same run (on live data: whatever the bars). */
function setupKey(s: RunSetup, sourceHash: string | null, report: BacktestReport): string {
  const range = s.pinned ? `${report.range.from}-${report.range.to}${s.split != null ? `@${s.split}` : ""}` : "live";
  return textHash(JSON.stringify([s.studyId, sourceHash, s.inputs, report.properties, s.symbol, s.interval, range]));
}

/** Keep a finished run of a Lab chart. */
export function recordRun(setup: RunSetup, report: BacktestReport, now = Date.now()): LabRun {
  const cur = store();
  const sourceHash = setup.source !== null ? textHash(setup.source) : null;
  const key = setupKey(setup, sourceHash, report);
  const times = setup.barTimes.map((t) => t * 1000);
  const old = cur.runs.find((r) => r.id === key);
  // A live chart runs its strategies again on each new price: its run is kept again once a minute at most.
  if (old && !setup.pinned && now - old.at < LIVE_REFRESH_MS) return old;
  const run: LabRun = {
    id: key,
    at: now,
    studyId: setup.studyId,
    scriptId: setup.scriptId,
    name: setup.name,
    sourceHash,
    inputs: setup.inputs,
    symbol: setup.symbol,
    interval: setup.interval,
    range: report.range,
    pinned: setup.pinned,
    currency: report.currency,
    metrics: runMetrics(report),
    equity: sampleEquity(report.equity, times, setup.batch ? BATCH_EQUITY_POINTS : EQUITY_POINTS),
    ...split(setup, report, times),
    ...(setup.batch ? { batch: setup.batch } : {}),
    ...(old?.starred ? { starred: true } : {}),
  };
  let runs = [run, ...cur.runs.filter((r) => r.id !== key)];
  // Over the limit: the oldest runs not starred go first.
  while (runs.length > MAX_RUNS) {
    let drop = -1;
    for (let i = runs.length - 1; i > 0; i--) if (!runs[i].starred) { drop = i; break; }
    if (drop < 0) drop = runs.length - 1;
    runs = runs.filter((_, i) => i !== drop);
  }
  const sources = sourceHash !== null && setup.source !== null ? { ...cur.sources, [sourceHash]: setup.source } : cur.sources;
  save({ runs, sources });
  return run;
}

/** The split figures of a run on split pinned data. */
function split(setup: RunSetup, report: BacktestReport, times: number[]): { split?: SampleSplit } {
  const s = setup.pinned && setup.split != null ? splitMetrics(report, times, setup.split * 1000) : null;
  return s ? { split: s } : {};
}

export function starRun(id: string, starred: boolean): void {
  const cur = store();
  save({ ...cur, runs: cur.runs.map((r) => (r.id === id ? { ...r, starred: starred || undefined } : r)) });
}

export function deleteRun(id: string): void {
  const cur = store();
  save({ ...cur, runs: cur.runs.filter((r) => r.id !== id) });
}

/** Tests: start with no run. */
export function resetLabRuns(): void {
  save({ runs: [], sources: {} });
}
