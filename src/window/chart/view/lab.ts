/*
 * The chart of a Script Lab tab (#444): its probe for the Lab's panels (data/script-lab.ts), and the clicks that hold
 * a bar for the bar inspector.
 */
import { createEffect, onCleanup } from "solid-js";
import type { MouseEventParams, Time } from "lightweight-charts";
import { labClick, registerLabProbe, type LabBar } from "../../../data/script-lab";
import { studyBars } from "./series";
import { barsInRange, loadedRange } from "../../script-lab/test-range";
import { indexOfTime } from "../time-search";
import { type ChartCx } from "./context";
import { onAppEvent } from "../../../data/app-events";
import { strategyTester } from "../../../data/strategy-tester-store";
import { recordRun } from "../../../data/lab-runs";
import * as scripts from "../../../data/oakscript-store";
import { STRATEGY_UPDATED_EVENT, getStrategyEntry, strategyKeyOf } from "../indicators/strategy-entries";
import { scriptIdOfStudy } from "../indicators/script-studies";

export function createLabProbe(cx: ChartCx): void {
  const { props } = cx;
  const chartId = () => props.chartUid ?? String(cx.paneId);
  const runBars = () => barsInRange(studyBars(cx), props.testRange);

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
      loaded: () => loadedRange(cx.allBars, cx.lastBarForming()),
      goToRange: (from, to) => void cx.goToRange(from, to),
      goToTime: (time) => void cx.goToTime(time, { alignIfVisible: true, driver: true }),
    });
    onCleanup(off);
  });

  // A strategy run finished: the Lab keeps it in its run history (data/lab-runs.ts).
  onCleanup(
    onAppEvent(STRATEGY_UPDATED_EVENT, (d) => {
      if (!props.lab || d.chartId !== String(cx.paneId)) return;
      const studyId = (props.indicators ?? []).find((id) => id.startsWith("strategy:") && strategyKeyOf(id) === d.key);
      const report = strategyTester.run(d.chartId, d.key)?.report;
      if (!studyId || !report || strategyTester.run(d.chartId, d.key)?.status !== "done") return;
      const scriptId = scriptIdOfStudy(studyId);
      const script = scriptId ? scripts.loadScript(scriptId) : null;
      const entry = getStrategyEntry(studyId) as { name?: string } | undefined;
      const from = report.range.from / 1000;
      const to = report.range.to / 1000;
      recordRun(
        {
          studyId,
          scriptId,
          name: script?.name ?? entry?.name ?? studyId,
          source: script?.source ?? null,
          inputs: (props.indicatorSettings?.[studyId]?.inputs ?? {}) as Record<string, unknown>,
          symbol: props.symbol ?? "",
          interval: props.interval ?? "1D",
          pinned: !!props.testRange,
          barTimes: runBars()
            .map((b) => b.time as number)
            .filter((t) => t >= from && t <= to),
        },
        report,
      );
    }),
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
