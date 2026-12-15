/*
 * Script Lab's runs over a symbol list (#445): one strategy, with the inputs and properties it has on the Lab chart,
 * run on the Lab's interval, session and test range for each symbol of a list, the results side by side. Each run is
 * kept in the run history (data/lab-runs.ts) with its batch. The runs take Script Lab's own workers (lab-pool.ts);
 * the bars of a few symbols load at once.
 */
import { createSignal } from "solid-js";
import { translate } from "../../i18n/translator";
import type { Bar } from "oakscriptjs";
import type { LabRunSetup } from "../../data/script-lab";
import { recordRun, runMetrics, type LabRunMetrics } from "../../data/lab-runs";
import * as scripts from "../../data/oakscript-store";
import { isIntradayInterval } from "../../data/datafeed";
import { tickerOf } from "../../data/symbol-name";
import { scriptChartContext, symbolDetailsLoaded } from "../chart/indicators/script-chart";
import { runStrategyOnce } from "../chart/indicators/strategy-entries";
import { scriptIdOfStudy } from "../chart/indicators/script-studies";
import type { OtherSymbolData } from "../../backtester/oakscript";
import { splitMetrics, type SampleSplit } from "./sample-split";
import { LabPool } from "./lab-pool";
import { BatchSymbols, errorDetail, rangeBars } from "./lab-batch";
import { trackScreenAction } from "../../data/screen-telemetry";

/** Symbols of one list run at most (an intraday interval reads several pages of bars per symbol). */
export const MAX_SYMBOLS = 100;
export const MAX_INTRADAY_SYMBOLS = 30;
/** Bar loads at once. */
const LOADS = 4;

export type SymbolRow = {
  symbol: string;
  state: "waiting" | "running" | "done" | "error";
  error?: string;
  metrics?: LabRunMetrics;
  currency?: string;
  split?: SampleSplit | null;
  bars?: number;
};

export type SymbolBatch = {
  id: string;
  studyId: string;
  name: string;
  interval: string;
  range: { from: number; to: number };
  pinned: boolean;
  split?: number;
  rows: SymbolRow[];
  running: boolean;
};

/** The symbols of a typed list: commas, spaces or new lines between them, upper case, each once. */
export function parseSymbols(text: string): string[] {
  const out: string[] = [];
  for (const s of text.split(/[\s,;]+/)) {
    const sym = s.trim().toUpperCase();
    if (sym && !out.includes(sym)) out.push(sym);
  }
  return out;
}

/** The most symbols a list may have on `interval`. */
export function symbolLimit(interval: string): number {
  return isIntradayInterval(interval) ? MAX_INTRADAY_SYMBOLS : MAX_SYMBOLS;
}

export type BatchSummary = { done: number; profitable: number; avgNetPercent: number | null; trades: number };

/** The figures of the finished runs of a batch: how many made a profit, their mean net profit percent, their trades. */
export function batchSummary(rows: SymbolRow[]): BatchSummary {
  const done = rows.filter((r) => r.state === "done" && r.metrics);
  const pcts = done.map((r) => r.metrics!.netProfitPercent).filter(Number.isFinite);
  return {
    done: done.length,
    profitable: done.filter((r) => r.metrics!.netProfit > 0).length,
    avgNetPercent: pcts.length ? pcts.reduce((a, b) => a + b, 0) / pcts.length : null,
    trades: done.reduce((s, r) => s + r.metrics!.trades, 0),
  };
}

const [batch, setBatch] = createSignal<SymbolBatch | null>(null);
/** The last symbol list run (reactive). */
export const symbolBatch = batch;

let stopCurrent: (() => void) | null = null;

/** Stop the runs in progress (the finished ones stay). */
export function stopSymbolRuns(): void {
  stopCurrent?.();
}

function patchRow(id: string, symbol: string, patch: Partial<SymbolRow>): void {
  setBatch((b) => (b && b.id === id ? { ...b, rows: b.rows.map((r) => (r.symbol === symbol ? { ...r, ...patch } : r)) } : b));
}

/** Run strategy `studyId` (inputs `inputs`, as on the chart) over `symbols` on the Lab chart's setup. */
export async function runSymbolList(studyId: string, name: string, inputs: Record<string, unknown>, setup: LabRunSetup, symbols: string[]): Promise<void> {
  stopSymbolRuns();
  trackScreenAction("script_lab", "symbol_list");
  const id = `symbols-${Date.now().toString(36)}`;
  setBatch({
    id,
    studyId,
    name,
    interval: setup.interval,
    range: setup.range,
    pinned: setup.pinned,
    split: setup.split,
    rows: symbols.map((symbol) => ({ symbol, state: "waiting" })),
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
  const scriptId = scriptIdOfStudy(studyId);
  const source = scriptId ? (scripts.loadScript(scriptId)?.source ?? null) : null;
  const symbolsData: OtherSymbolData = { bars: {}, info: {}, events: {} };

  const runOne = async (symbol: string) => {
    patchRow(id, symbol, { state: "running" });
    try {
      // The Lab chart's own symbol runs on its bars.
      const same = tickerOf(symbol).toUpperCase() === tickerOf(setup.symbol).toUpperCase() && symbol.includes(":") === setup.symbol.includes(":");
      const bars: Bar[] = same
        ? setup.bars
        : await rangeBars(symbol, setup.interval, setup.session, setup.range, wanted).catch(() => {
            throw new Error(translate("No data"));
          });
      if (!wanted()) return;
      if (!bars.length) throw new Error(translate("No bars in the test range."));
      await symbolDetailsLoaded(symbol);
      const chart = {
        ...scriptChartContext(symbol, setup.interval, setup.session),
        chartType: setup.chart.chartType,
        realtime: false,
        lastBarConfirmed: true,
        lastBarNew: true,
        now: setup.chart.now,
        foregroundColor: setup.chart.foregroundColor,
        backgroundColor: setup.chart.backgroundColor,
      };
      const out = await others.run(symbolsData, (s) => pool.use((engines) => runStrategyOnce(studyId, engines, bars, inputs, chart, setup.heikinAshi, s)), wanted);
      if (!wanted()) return;
      const report = out.report;
      const times = bars.map((b) => b.time as number);
      recordRun(
        { studyId, scriptId, name, source, inputs, symbol, interval: setup.interval, pinned: setup.pinned, split: setup.split, barTimes: times, batch: { kind: "symbols", id } },
        report,
      );
      patchRow(id, symbol, {
        state: "done",
        metrics: runMetrics(report),
        currency: report.currency,
        split: setup.pinned && setup.split != null ? splitMetrics(report, times.map((t) => t * 1000), setup.split * 1000) : undefined,
        bars: bars.length,
      });
    } catch (e) {
      if (wanted()) patchRow(id, symbol, { state: "error", error: errorDetail(e).message });
    }
  };

  const queue = [...symbols];
  const worker = async () => {
    for (let s = queue.shift(); s !== undefined && wanted(); s = queue.shift()) await runOne(s);
  };
  try {
    await Promise.all(Array.from({ length: Math.min(LOADS, queue.length) }, worker));
  } finally {
    pool.dispose();
    others.dispose();
    if (stopCurrent && !stopped) stopCurrent = null;
    // Stopped: the runs not finished go back to waiting.
    setBatch((b) => (b && b.id === id ? { ...b, running: false, rows: b.rows.map((r) => (r.state === "running" ? { ...r, state: "waiting" } : r)) } : b));
  }
}
