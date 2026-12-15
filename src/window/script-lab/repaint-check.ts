/*
 * Script Lab's repaint and lookahead check (#445): does a script show on history what it showed when each bar closed?
 * The script runs once over the Lab's bars (history: every bar known), then once per checked bar k over the bars up to
 * k alone, k being the newest bar, closed, in real time (barstate.isrealtime, the clock at its close, the other
 * symbols' bars up to its close with a higher-timeframe bar still forming). Its outputs at k (plots, shapes; a
 * strategy's orders placed and filled at k) are compared between the two. A difference is a value the script could
 * not have shown when the bar closed: a repaint, or a look into the future. The updates inside a bar are not replayed:
 * what a script does on them (varip, calculation on every tick) is not checked.
 */
import { createSignal } from "solid-js";
import { translate } from "../../i18n/translator";
import type { ChartContext } from "oakscriptjs/script";
import type { LabRunSetup, LabScript } from "../../data/script-lab";
import type { BacktestReport } from "../../backtester/types";
import { scriptBars, type OtherSymbolData } from "../../backtester/oakscript";
import { intervalSeconds } from "../../data/interval";
import { getIndicatorEntry } from "../chart/indicators/registry";
import { compileOn, getStrategyEntry, runStrategyOnce } from "../chart/indicators/strategy-entries";
import { scriptIdOfStudy } from "../chart/indicators/script-studies";
import { LabPool } from "./lab-pool";
import { BatchSymbols, errorDetail } from "./lab-batch";
import { trackScreenAction } from "../../data/screen-telemetry";

/** How many of the newest bars a check may calculate again. */
export const CHECK_COUNTS = [20, 100, 500] as const;
/** Relative difference two values may have and still be the same (float sums in another order). */
const TOLERANCE = 1e-9;

/** A script's outputs on its bars: by output key ("plot:<id>", "shape:<id>"), the value at each bar index. */
export type Outputs = Map<string, Map<number, number | null>>;

/** The plots and the shape / char / arrow values of a script result, by bar index (`indexOf`: a bar's index from the
 *  time of a point, undefined for a time that is no bar's). */
export function resultOutputs(result: unknown, indexOf: (time: number) => number | undefined): Outputs {
  const out: Outputs = new Map();
  const r = result as { plots?: Record<string, unknown>; outputValues?: Record<string, unknown> } | null;
  const add = (prefix: string, lists: Record<string, unknown> | undefined) => {
    for (const [id, list] of Object.entries(lists ?? {})) {
      if (!Array.isArray(list)) continue;
      const values = new Map<number, number | null>();
      for (const p of list as { time?: unknown; value?: unknown }[]) {
        const i = typeof p?.time === "number" ? indexOf(p.time) : undefined;
        if (i === undefined) continue;
        values.set(i, typeof p.value === "number" && Number.isFinite(p.value) ? p.value : null);
      }
      out.set(`${prefix}:${id}`, values);
    }
  };
  add("plot", r?.plots);
  add("shape", r?.outputValues);
  return out;
}

/** Two output values are the same: both na, or equal up to TOLERANCE. */
export function sameValue(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return a === b;
  return Math.abs(a - b) <= TOLERANCE * Math.max(1, Math.abs(a), Math.abs(b));
}

/** An order a strategy placed (`filled` false: its stop / limit price, null at the market) or filled (its fill price)
 *  on a bar. */
export type OrderMark = { id: string; buy?: boolean; filled: boolean; qty?: number; price: number | null };

/** The orders a strategy placed and filled on bar `bar`, in a set order. */
export function ordersAt(report: BacktestReport | undefined, bar: number): OrderMark[] {
  if (!report) return [];
  const placed = (report.orderLog ?? [])
    .filter((o) => o.bar === bar && o.kind === "placed")
    .map((o): OrderMark => ({ id: o.id, buy: o.buy, filled: false, price: o.price ?? o.limit ?? o.stop ?? null }));
  const filled = report.filledOrders.filter((f) => f.bar === bar).map((f): OrderMark => ({ id: f.id, buy: f.buy, filled: true, qty: f.qty, price: f.price }));
  return [...placed, ...filled].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

export type CheckValue = number | null | OrderMark[];

/** An output whose values on history and bar by bar differ. */
export type RepaintFinding = {
  /** "plot:<id>", "shape:<id>" or "orders". */
  key: string;
  title: string;
  /** Bars where they differ. */
  bars: number;
  /** The first of them: its time (UNIX seconds, the chart's) and the two values. */
  first: { time: number; history: CheckValue; realtime: CheckValue };
};

/** What one checked bar found: the outputs that differ at it. */
export type BarDiff = { key: string; history: CheckValue; realtime: CheckValue };

/** The outputs of run `history` and run `realtime` that differ at bar `k`. */
export function diffAt(history: Outputs, realtime: Outputs, k: number, historyOrders?: OrderMark[], realtimeOrders?: OrderMark[]): BarDiff[] {
  const out: BarDiff[] = [];
  for (const key of new Set([...history.keys(), ...realtime.keys()])) {
    const a = history.get(key)?.get(k) ?? null;
    const b = realtime.get(key)?.get(k) ?? null;
    if (!sameValue(a, b)) out.push({ key, history: a, realtime: b });
  }
  if (historyOrders && realtimeOrders && JSON.stringify(historyOrders) !== JSON.stringify(realtimeOrders)) {
    out.push({ key: "orders", history: historyOrders, realtime: realtimeOrders });
  }
  return out;
}

/** Add the differences of the bar at `time` to `findings` (by output; the first stays the earliest bar). */
export function addFindings(findings: Map<string, RepaintFinding>, diffs: BarDiff[], time: number, title: (key: string) => string): void {
  for (const d of diffs) {
    const f = findings.get(d.key);
    if (!f) findings.set(d.key, { key: d.key, title: title(d.key), bars: 1, first: { time, history: d.history, realtime: d.realtime } });
    else {
      f.bars++;
      if (time < f.first.time) f.first = { time, history: d.history, realtime: d.realtime };
    }
  }
}

/** What in a script's source can make it repaint, one sentence each. */
const HINTS: [RegExp, () => string][] = [
  [/lookahead_on/, () => translate("It reads request.security with barmerge.lookahead_on: on history it sees a higher timeframe's bar before that bar closes.")],
  [/request\.security(_lower_tf)?\s*\(/, () => translate("It reads other symbols or timeframes (request.security): bar by bar, their bars stop at the close of the bar.")],
  [/\btimenow\b/, () => translate("It reads timenow: bar by bar the clock is the close of the bar, on history the end of the data.")],
  [/\blast_bar_(index|time)\b/, () => translate("It reads last_bar_index or last_bar_time: on history they are the last bar of the data, bar by bar the bar calculated.")],
  [/barstate\.(islast|isrealtime|ishistory|islastconfirmedhistory|isnew)\b/, () => translate("It reads barstate: bar by bar the newest bar is a real-time bar, on history a history bar.")],
  [/\bvarip\b/, () => translate("It uses varip: in real time its values carry over the updates inside the bar.")],
];

/** The causes a script's source may have for the differences found (in the language of the interface). */
export function repaintHints(source: string | null): string[] {
  return source ? HINTS.filter(([re]) => re.test(source)).map(([, text]) => text()) : [];
}

/** The times the other symbols are cut at, bar by bar (UNIX seconds, as the scripts read the bars: the bars opening
 *  after it are left out), and the close of each bar (UNIX ms, its clock): the next bar's open, or one interval after
 *  its own, whichever comes first. `times`: the bars as the chart has them, `seen`: as the scripts read them. */
export function barCloses(times: number[], seen: number[], seconds: number): { cut: number[]; closeMs: number[] } {
  const cut: number[] = [];
  const closeMs: number[] = [];
  for (let k = 0; k < times.length; k++) {
    const next = (list: number[]) => (k + 1 < list.length ? Math.min(list[k + 1], list[k] + seconds) : list[k] + seconds);
    cut.push(next(seen) - 1);
    closeMs.push(next(times) * 1000);
  }
  return { cut, closeMs };
}

export type RepaintCheck = {
  id: string;
  studyId: string;
  name: string;
  interval: string;
  /** Bars to calculate again, and how many are done. */
  total: number;
  done: number;
  running: boolean;
  /** Why the check could not run (the run over history failed). */
  error?: string;
  /** Bars whose run failed, and the first message. */
  failed: number;
  failure?: string;
  findings: RepaintFinding[];
  hints: string[];
  /** The first and the last bar checked (UNIX seconds). */
  from?: number;
  to?: number;
};

const [check, setCheck] = createSignal<RepaintCheck | null>(null);
/** The last repaint check (reactive). */
export const repaintCheck = check;

let stopCurrent: (() => void) | null = null;

/** Stop the check in progress (what it found so far stays). */
export function stopRepaintCheck(): void {
  stopCurrent?.();
}

function patch(id: string, p: Partial<RepaintCheck>): void {
  setCheck((c) => (c && c.id === id ? { ...c, ...p } : c));
}

/** The titles of a script's outputs, by output key. */
function outputTitles(script: LabScript): (key: string) => string {
  const entry = (script.kind === "strategy" ? getStrategyEntry(script.id) : getIndicatorEntry(script.id)) as
    | { plotConfig?: { id: string; title?: string }[]; shapeConfig?: { id: string; title?: string }[]; arrowConfig?: { id: string; title?: string }[] }
    | undefined;
  const titles = new Map<string, string>();
  for (const c of entry?.plotConfig ?? []) if (c.title) titles.set(`plot:${c.id}`, c.title);
  for (const c of [...(entry?.shapeConfig ?? []), ...(entry?.arrowConfig ?? [])]) if (c.title) titles.set(`shape:${c.id}`, c.title);
  return (key) => (key === "orders" ? translate("Orders") : (titles.get(key) ?? key.slice(key.indexOf(":") + 1)));
}

/** Check script `script` of the Lab chart on the `count` newest of its bars (`setup`). */
export async function runRepaintCheck(script: LabScript, setup: LabRunSetup, count: number): Promise<void> {
  stopRepaintCheck();
  trackScreenAction("script_lab", "repaint_check");
  const id = `repaint-${Date.now().toString(36)}`;
  const bars = setup.bars;
  const n = bars.length;
  const ks: number[] = [];
  for (let k = Math.max(1, n - count); k < n; k++) ks.push(k);
  setCheck({ id, studyId: script.id, name: script.name, interval: setup.interval, total: ks.length, done: 0, running: true, failed: 0, findings: [], hints: [] });
  if (!ks.length) {
    patch(id, { running: false, error: translate("No bars in the test range.") });
    return;
  }
  let stopped = false;
  const pool = new LabPool();
  const others = new BatchSymbols(setup.interval, setup.range.from);
  stopCurrent = () => {
    stopped = true;
    pool.dispose();
  };
  const wanted = () => !stopped;

  const times = bars.map((b) => b.time as number);
  // Daily and longer bars at the session open, as scripts read them (a strategy's run restamps its own).
  const seenBars = scriptBars(bars, setup.chart as ChartContext);
  const seen = seenBars.map((b) => b.time as number);
  const byTime = new Map<number, number>();
  times.forEach((t, i) => byTime.set(t, i));
  const bySeen = new Map<number, number>();
  seen.forEach((t, i) => bySeen.set(t, i));
  const indexOf = (t: number) => (script.kind === "indicator" ? (bySeen.get(t) ?? byTime.get(t)) : (byTime.get(t) ?? bySeen.get(t)));
  const { cut, closeMs } = barCloses(times, seen, intervalSeconds(setup.interval) ?? 86_400);

  const scriptId = scriptIdOfStudy(script.id);
  const inputs = Object.fromEntries(Object.entries(script.inputs).filter(([k]) => script.kind === "strategy" || !k.startsWith("__")));
  const indicatorInputs = () => ({ ...(((getIndicatorEntry(script.id) as { defaultInputs?: Record<string, unknown> } | undefined)?.defaultInputs ?? {}) as Record<string, unknown>), ...inputs });
  // One run over bars 0..k: its outputs and, for a strategy, its report.
  const runTo = (k: number, chart: ChartContext, symbols: OtherSymbolData | undefined) =>
    pool.use(async (engines): Promise<{ outputs: Outputs; report?: BacktestReport }> => {
      if (script.kind === "strategy") {
        const out = await runStrategyOnce(script.id, engines, bars.slice(0, k + 1), inputs, { ...chart, orderLog: true } as ChartContext, setup.heikinAshi, symbols);
        return { outputs: resultOutputs(out.visuals, indexOf), report: out.report };
      }
      if (!scriptId) throw new Error(translate("Script no longer exists."));
      await compileOn(engines.oak, scriptId);
      const result = await engines.oak.run(scriptId, seenBars.slice(0, k + 1), indicatorInputs(), chart, symbols);
      return { outputs: resultOutputs(result, indexOf) };
    });

  const title = outputTitles(script);
  const findings = new Map<string, RepaintFinding>();
  const symbolsData: OtherSymbolData = { bars: {}, info: {}, events: {} };
  try {
    // On history: every bar closed, the clock at the end of the data.
    const historyChart = { ...setup.chart, realtime: false, lastBarConfirmed: true, lastBarNew: true } as ChartContext;
    let history: { outputs: Outputs; report?: BacktestReport };
    try {
      history = await others.run(symbolsData, (s) => runTo(n - 1, historyChart, s), wanted);
    } catch (e) {
      if (wanted()) patch(id, { error: errorDetail(e).message });
      return;
    }
    if (!wanted()) return;
    const reads = Object.keys(symbolsData.bars).length > 0;
    if (reads) await others.loadChartInterval(symbolsData, wanted);
    patch(id, { from: times[ks[0]], to: times[ks[ks.length - 1]], hints: repaintHints(script.source) });
    let done = 0;
    let failed = 0;
    let failure: string | undefined;
    await Promise.all(
      ks.map((k) =>
        (async () => {
          // Bar k just closed, in real time: the bars up to it, the clock at its close.
          const chart = { ...setup.chart, realtime: true, lastBarConfirmed: true, lastBarNew: false, now: closeMs[k] } as ChartContext;
          try {
            const live = await runTo(k, chart, reads ? others.cutAt(symbolsData, cut[k]) : undefined);
            if (!wanted()) return;
            const diffs = diffAt(history.outputs, live.outputs, k, history.report && ordersAt(history.report, k), live.report && ordersAt(live.report, k));
            addFindings(findings, diffs, times[k], title);
          } catch (e) {
            if (!wanted()) return;
            failed++;
            failure ??= errorDetail(e).message;
          }
          done++;
          patch(id, { done, failed, failure, findings: [...findings.values()].map((f) => ({ ...f, first: { ...f.first } })) });
        })(),
      ),
    );
  } finally {
    pool.dispose();
    others.dispose();
    if (stopCurrent && !stopped) stopCurrent = null;
    patch(id, { running: false });
  }
}
