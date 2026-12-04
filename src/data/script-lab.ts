/*
 * Script Lab (#444): what a Lab tab's chart tells the Lab's panels. The chart of a Lab tab registers a probe under its
 * chart id (its values at a bar, its loaded bars, moves); it says when its studies or bars changed and where the
 * crosshair is; a click on it holds a bar for the bar inspector until another click or "Follow the crosshair".
 */
import { createSignal } from "solid-js";
import type { TestRange } from "../window/shell/tabs";
import type { BacktestReport } from "../backtester/types";
import type { Bar } from "oakscriptjs";
import type { StudyChart } from "../window/chart/indicators/script-chart";
import type { SessionId } from "./session/symbol-sessions";

export type LabPlot = { title: string; value: number; color: string; shown: boolean };
export type LabStudy = { id: string; title: string; error: string | null; plots: LabPlot[] };
export type LabBar = { time: number; open: number; high: number; low: number; close: number; volume: number | null };
/** What a Lab chart's scripts run on, for the runs off the chart (#445): its symbol, interval and session, the chart
 *  context on closed bars, the bars of the test range (or the loaded ones up to the last closed bar). */
export type LabRunSetup = {
  symbol: string;
  interval: string;
  session: SessionId;
  chart: StudyChart;
  heikinAshi: boolean;
  /** The chart shows bars made from the candles (Renko, Kagi, Line break...): other symbols run on candles. */
  transformed: boolean;
  bars: Bar[];
  range: TestRange;
  pinned: boolean;
  /** First bar of the out-of-sample part (UNIX seconds), when the pinned range is split. */
  split?: number;
};
/** A strategy on a Lab chart: its study id, name, inputs (strategy properties included) and last report. */
export type LabStrategy = { id: string; name: string; inputs: Record<string, unknown>; report: BacktestReport | null };
/** A script of a Lab chart a repaint check runs (#445): a user script's indicator, or a strategy (the user's or a
 *  built-in one); its study id, name, inputs and source (null: a built-in strategy). */
export type LabScript = { id: string; name: string; kind: "indicator" | "strategy"; inputs: Record<string, unknown>; source: string | null };

export type LabProbe = {
  /** Every study's plots at bar `time`. */
  inspect: (time: number) => LabStudy[];
  /** The bar at `time` (the newest bar the studies run on when absent). */
  bar: (time?: number) => LabBar | null;
  /** The time of the bar `dir` bars after the one at `time` among the bars the studies run on (null: none). */
  step: (time: number, dir: -1 | 1) => number | null;
  /** Times of the bars the studies run on (UNIX seconds), oldest first. */
  barTimes: () => number[];
  /** What its scripts run on; null before the chart has bars. */
  setup: () => LabRunSetup | null;
  /** The chart's strategies (reactive: their reports). */
  strategies: () => LabStrategy[];
  /** The chart's user script indicators and strategies. */
  scripts: () => LabScript[];
  /** The loaded bars up to the last closed one; null before any. */
  loaded: () => TestRange | null;
  /** Load and show bars [from, to] (UNIX seconds). */
  goToRange: (from: number, to: number) => void;
  /** Show bar `time`. */
  goToTime: (time: number) => void;
};

const probes = new Map<string, LabProbe>();
const [probesRev, setProbesRev] = createSignal(0);
/** Bumped when a Lab chart's studies or bars changed. */
const [epoch, setEpoch] = createSignal(0);
const [hover, setHover] = createSignal<{ chart: string; time: number } | null>(null);
const [held, setHeld] = createSignal<{ chart: string; time: number } | null>(null);

export function registerLabProbe(chart: string, probe: LabProbe): () => void {
  probes.set(chart, probe);
  setProbesRev((n) => n + 1);
  return () => {
    if (probes.get(chart) !== probe) return;
    probes.delete(chart);
    setProbesRev((n) => n + 1);
    // A chart that registers again at once (its view rebuilt on a jump to a far date) keeps its held bar.
    queueMicrotask(() => {
      if (!probes.has(chart) && held()?.chart === chart) setHeld(null);
    });
  };
}

export function labProbe(chart: string): LabProbe | null {
  probesRev();
  return probes.get(chart) ?? null;
}

/** A Lab chart's studies or bars changed. */
export function labChanged(): void {
  setEpoch((n) => n + 1);
}
export const labEpoch = epoch;

/** The crosshair over Lab chart `chart` is on bar `time` (null: off it). */
export function labHover(chart: string, time: number | null): void {
  const cur = hover();
  if (time === null) {
    if (cur?.chart === chart) setHover(null);
    return;
  }
  if (cur?.chart !== chart || cur.time !== time) setHover({ chart, time });
}

/** A click on Lab chart `chart` at bar `time`: that bar is held (a click on the held bar lets it go). */
export function labClick(chart: string, time: number): void {
  const cur = held();
  setHeld(cur?.chart === chart && cur.time === time ? null : { chart, time });
}

/** Hold bar `time` of Lab chart `chart` (an order log row shown on the chart). */
export function holdLabBar(chart: string, time: number): void {
  setHeld({ chart, time });
}

export function releaseLabBar(): void {
  setHeld(null);
}

/** The bar the inspector of chart `chart` shows: the held one, else under the crosshair, else null (the newest). */
export function inspectedTime(chart: string): { time: number; held: boolean } | null {
  const h = held();
  if (h?.chart === chart) return { time: h.time, held: true };
  const c = hover();
  return c?.chart === chart ? { time: c.time, held: false } : null;
}
