/*
 * The chart of a Script Lab tab (#444): its probe for the Lab's panels (data/script-lab.ts), and the clicks that hold
 * a bar for the bar inspector.
 */
import { createEffect, on, onCleanup, untrack } from "solid-js";
import type { MouseEventParams, Time } from "lightweight-charts";
import { labClick, registerLabProbe, type LabBar, type LabRunSetup, type LabScript, type LabStrategy } from "../../../data/script-lab";
import { isTransformType } from "../chart-types";
import { serverNow } from "../../../data/server-clock";
import { studyBars } from "./series";
import { barsInRange, loadedRange } from "../../script-lab/test-range";
import { indexOfTime } from "../../../data/bars/time-search";
import { type ChartCx } from "./context";
import { onAppEvent } from "../../../data/app-events";
import { strategyTester } from "../../../data/strategy-tester-store";
import { recordRun } from "../../../data/lab-runs";
import * as scripts from "../../../data/oakscript-store";
import { STRATEGY_UPDATED_EVENT, getStrategyEntry, isStrategyId, strategyKeyOf } from "../indicators/strategy-entries";
import { scriptIdOfStudy } from "../indicators/script-studies";
import { trackScreenAction } from "../../../data/screen-telemetry";

/** With what the bars of the studies read (studyBars). */
type Needs = Pick<
  ChartCx,
  "activeType" | "allBars" | "chart" | "chartReady" | "controller" | "goToRange" | "goToTime" | "interval"
  | "lastBarForming" | "paneId" | "props" | "session" | "shownSeries"
> &
  Parameters<typeof studyBars>[0];

export function createLabProbe(cx: Needs): void {
  const { props } = cx;
  const chartId = () => props.chartUid ?? String(cx.paneId);
  const runBars = () => barsInRange(studyBars(cx), props.testRange);
  const studyName = (studyId: string) => {
    const scriptId = scriptIdOfStudy(studyId);
    const script = scriptId ? scripts.loadScript(scriptId) : null;
    return script?.name ?? (getStrategyEntry(studyId) as { name?: string } | undefined)?.name ?? studyId;
  };
  const studyInputs = (studyId: string) => (props.indicatorSettings?.[studyId]?.inputs ?? {}) as Record<string, unknown>;

  createEffect(() => {
    if (!props.lab) return;
    const id = chartId();
    const off = registerLabProbe(id, {
      inspect: (time) => cx.controller?.inspect(time) ?? [],
      bar: (time) => {
        const bars = runBars();
        const i = time === undefined ? bars.length - 1 : indexOfTime(bars, time);
        const b = i >= 0 ? bars[i] : undefined;
        return b ? ({ time: b.time as number, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? null } satisfies LabBar) : null;
      },
      step: (time, dir) => {
        const bars = runBars();
        const i = indexOfTime(bars, time);
        const b = i >= 0 ? bars[i + dir] : undefined;
        return b ? (b.time as number) : null;
      },
      barTimes: () => runBars().map((b) => b.time as number),
      setup: (): LabRunSetup | null => {
        const ctx = cx.controller?.closedBarsChart();
        const range = props.testRange ?? loadedRange(cx.allBars, cx.lastBarForming());
        if (!ctx || !range) return null;
        // The order log is the Lab chart's own.
        const { orderLog: _log, ...chart } = ctx.chart;
        const shown = cx.shownSeries();
        return {
          symbol: shown?.symbol ?? props.symbol ?? "",
          interval: shown?.interval ?? cx.interval(),
          session: (shown?.session ?? cx.session()) === "ETH" ? "ETH" : "RTH",
          chart: props.testRange ? chart : { ...chart, now: serverNow() },
          heikinAshi: ctx.heikinAshi,
          transformed: isTransformType(cx.activeType),
          bars: barsInRange(studyBars(cx), range).map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 })),
          range,
          pinned: !!props.testRange,
          split: props.testRange ? props.testSplit : undefined,
        };
      },
      strategies: () =>
        (props.indicators ?? []).filter(isStrategyId).map(
          (id): LabStrategy => ({
            id,
            name: studyName(id),
            inputs: studyInputs(id),
            report: strategyTester.run(String(cx.paneId), strategyKeyOf(id))?.report ?? null,
          }),
        ),
      scripts: () =>
        (props.indicators ?? []).flatMap((id): LabScript[] => {
          const strategy = isStrategyId(id);
          const scriptId = scriptIdOfStudy(id);
          if (!strategy && scriptId === null) return [];
          const source = scriptId ? (scripts.loadScript(scriptId)?.source ?? null) : null;
          return [{ id, name: studyName(id), kind: strategy ? "strategy" : "indicator", inputs: studyInputs(id), source }];
        }),
      loaded: () => loadedRange(cx.allBars, cx.lastBarForming()),
      goToRange: (from, to) => void cx.goToRange(from, to),
      goToTime: (time) => void cx.goToTime(time, { alignIfVisible: true, driver: true }),
    });
    onCleanup(off);
  });

  // A strategy run finished: the Lab keeps it in its run history (data/lab-runs.ts).
  const record = (studyId: string) => {
    const run = strategyTester.run(String(cx.paneId), strategyKeyOf(studyId));
    const report = run?.report;
    if (!report || run.status !== "done") return;
    const scriptId = scriptIdOfStudy(studyId);
    const script = scriptId ? scripts.loadScript(scriptId) : null;
    const from = report.range.from / 1000;
    const to = report.range.to / 1000;
    trackScreenAction("script_lab", "run");
    recordRun(
      {
        studyId,
        scriptId,
        name: studyName(studyId),
        source: script?.source ?? null,
        inputs: studyInputs(studyId),
        symbol: props.symbol ?? "",
        interval: cx.interval(),
        pinned: !!props.testRange,
        split: props.testSplit,
        barTimes: runBars()
          .map((b) => b.time as number)
          .filter((t) => t >= from && t <= to),
      },
      report,
    );
  };
  onCleanup(
    onAppEvent(STRATEGY_UPDATED_EVENT, (d) => {
      if (!props.lab || d.chartId !== String(cx.paneId)) return;
      const studyId = (props.indicators ?? []).find((id) => isStrategyId(id) && strategyKeyOf(id) === d.key);
      if (studyId) record(studyId);
    }),
  );
  // The split moved: the same runs are kept again with the figures of their new parts (the bars did not change, so
  // the strategies do not run again).
  createEffect(
    on(
      () => props.testSplit,
      () => {
        if (props.lab) for (const id of untrack(() => props.indicators ?? []).filter(isStrategyId)) untrack(() => record(id));
      },
      { defer: true },
    ),
  );

  // A click on a bar holds it in the inspector (not while a drawing tool is armed: that click draws).
  createEffect(() => {
    cx.chartReady();
    const chart = cx.chart;
    if (!props.lab || !chart) return;
    const onClick = (p: MouseEventParams<Time>) => {
      if (p.time === undefined || props.armedTool) return;
      labClick(chartId(), p.time as number);
    };
    chart.subscribeClick(onClick);
    onCleanup(() => chart.unsubscribeClick(onClick));
  });
}
