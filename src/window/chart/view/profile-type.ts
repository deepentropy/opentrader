/*
 * The Session volume profile and TPO chart types (#472): the study of the same
 * name, run with the chart's settings (profiles/chart-profile.ts) and drawn by
 * its own drawing code on the main series, which itself shows no bars. The
 * profiles are calculated again when the bars, their lower-timeframe bars or
 * the settings change; the legend shows the settings in use and the volumes of
 * the row a bar closed in, and a TPO chart can have its summary table.
 */
import { createEffect, createSignal, on, onCleanup, untrack, type Accessor } from "solid-js";
import type { ISeriesPrimitive, Time } from "lightweight-charts";
import { scriptBars } from "../../../backtester/script-times";
import { emitAppEvent } from "../../../data/app-events";
import { indexOfTime } from "../../../data/bars/time-search";
import { translate } from "../../../i18n/translator";
import { uiTheme } from "../../header/chart-settings";
import type { LegendVolume } from "../ChartLegend";
import type { AnySeries, ChartTypeId } from "../chart-types";
import { splitMergeKey, splitMergeMap, type SplitMergeAction } from "../profiles/tpo";
import type { TpoDraw } from "../profiles/tpo-engine";
import { TpoPrimitive, type TpoBlockHit } from "../profiles/tpo-primitive";
import { DevelopingLines, type DevelopingLine } from "../profiles/developing-lines";
import { svpRun, svpTitle, tpoBySession, tpoRun, tpoTitle } from "../profiles/chart-profile";
import { VbpPrimitive } from "../profiles/vbp-primitive";
import type { VbpDraw } from "../profiles/vbp-studies";
import { TPO_SUMMARY_ID, TpoSummaryPane } from "../tpo-summary";
import { studyBars } from "./series";
import { createSummaryPane } from "./summary-pane";
import { type ChartCx } from "./context";

export interface ProfileTypeApi {
  /** The bars, their lower-timeframe bars or the settings changed: the profiles are calculated again (at once when
   *  the series shows none of its own yet, else shortly after). Nothing on other chart types. */
  updateProfiles: () => void;
  /** The profile settings in use, for the legend ("SVP [...]"); null on other chart types. */
  profileTitle: Accessor<string | null>;
  /** Up, down and total volume of the profile row the bar at `time` closed in (Session volume profile). */
  profileVolumesAt: (time: number) => LegendVolume[] | undefined;
  /** The block of a TPO chart at media point (x, y) of the price pane. */
  chartTpoBlockAt: (x: number, y: number) => TpoBlockHit | null;
  /** Change the splits and merges of the TPO chart's profiles. */
  editChartTpoMerges: (fn: (list: SplitMergeAction[]) => SplitMergeAction[]) => void;
}

/** What the study returns (vbp-studies.ts, tpo.ts). */
type StudyResult = {
  pending?: boolean;
  plots: Record<string, { value: number; color?: string }[]>;
  vbp?: VbpDraw;
  tpo?: TpoDraw;
  ticksPerRow?: number;
};

/** Shortest time between two calculations for live data. */
const RECALC_MS = 250;

const isProfileType = (t: ChartTypeId) => t === "svp" || t === "tpo";

export function createProfileType(cx: ChartCx): ProfileTypeApi {
  const { appearance, currentTokens, hidden, onShownHooks, props } = cx;
  /** The settings, read reactively (currentTokens does not track them). */
  const styles = () => appearance().styles ?? currentTokens().styles;
  const chartType = () => props.chartType ?? "candle";

  /** The profiles on the chart: the series they are drawn with, the bars they are of, and what was drawn. */
  let shown: { series: AnySeries; key: string; times: number[]; result: StudyResult; primitives: ISeriesPrimitive<Time>[] } | null = null;
  const [ticksPerRow, setTicksPerRow] = createSignal<number | null>(null);

  function clear() {
    if (!shown) return;
    // A series built again took its primitives with it.
    if (shown.series === cx.series) for (const p of shown.primitives) shown.series.detachPrimitive(p);
    shown = null;
  }

  const summary = createSummaryPane(
    cx,
    TPO_SUMMARY_ID,
    () => chartType() === "tpo" && styles().tpo.summary,
    (...parts) => new TpoSummaryPane(...parts),
    fillSummary,
  );
  /** The table's columns: the profiles that start and end in the bars the chart is given (a slice of the loaded ones
   *  on a long history, bar-slice.ts). */
  function fillSummary() {
    const table = summary();
    const tpo = shown?.result.tpo;
    if (!table || !tpo || !shown || !cx.raw.length) return;
    const first = indexOfTime(shown.times, cx.raw[0].time as number);
    if (first < 0) return;
    const profiles = tpo.profiles
      .map((p) => ({ ...p, i0: p.i0 - first, i1: p.i1 - first }))
      .filter((p) => p.i0 >= 0 && p.i1 < cx.raw.length);
    table.setProfiles(cx.raw.map((b) => b.time as number), profiles, currentTokens().styles.tpo.summaryRows);
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  function calculate() {
    if (timer) clearTimeout(timer);
    timer = null;
    const { series, controller, activeType } = cx;
    if (!series || !controller || !isProfileType(activeType) || hidden()) return;
    const key = seriesKey();
    if (shown && (shown.key !== key || shown.series !== series)) clear();
    const context = controller.profileContext();
    if (!context) return;
    const st = currentTokens().styles;
    const run = activeType === "svp" ? svpRun(st.svp, props.timeZone) : tpoRun(st.tpo, props.timeZone);
    const bars = studyBars(cx);
    // Daily and longer bars at their session's open, as the studies read them.
    const result = run.entry.calculate(scriptBars(bars, context), run.inputs, context) as unknown as StudyResult;
    // Its data is on its way: what is drawn stays until it is there.
    if (result.pending) return;
    clear();
    const times = bars.map((b) => b.time as unknown as number);
    const primitives = props.seriesHidden ? [] : drawn(result, times);
    for (const p of primitives) series.attachPrimitive(p);
    shown = { series, key, times, result, primitives };
    setTicksPerRow(result.ticksPerRow ?? null);
    fillSummary();
    cx.refreshLegend(cx.crosshairActive ? cx.lastLegendTime : undefined);
  }

  /** The drawing of a result. */
  function drawn({ vbp, tpo, plots }: StudyResult, times: number[]): ISeriesPrimitive<Time>[] {
    if (tpo) return [new TpoPrimitive(tpo, times, uiTheme() !== "light")];
    if (!vbp) return [];
    const { devPoc, devVa } = currentTokens().styles.svp;
    const line = (plot: string, style: typeof devPoc): DevelopingLine[] =>
      style.on ? [{ color: style.color, width: style.width, style: style.style, values: plots[plot].map((p) => p.value) }] : [];
    const lines = [...line("developingVAHigh", devVa), ...line("developingVALow", devVa), ...line("developingPoc", devPoc)];
    return [
      new VbpPrimitive(vbp, times, false),
      ...(lines.length ? [new DevelopingLines(lines, times, new Set(vbp.profiles.map((p) => p.i0)))] : []),
    ];
  }

  /** The series whose bars the chart shows, as text. */
  function seriesKey(): string {
    const s = cx.shownSeries();
    return s ? `${s.symbol}|${s.interval}|${s.session}` : "";
  }

  const updateProfiles = () => untrack(() => {
    if (!isProfileType(cx.activeType)) {
      clear();
      return;
    }
    // Hidden tabs catch up when they are shown.
    if (hidden()) return;
    if (!shown || shown.series !== cx.series || shown.key !== seriesKey()) calculate();
    else if (!timer) timer = setTimeout(recalculate, RECALC_MS);
  });
  /** While another series loads, its bars bring the calculation. */
  function recalculate() {
    timer = null;
    if (!cx.swapping) calculate();
  }

  onShownHooks.add(updateProfiles);
  onCleanup(() => {
    onShownHooks.delete(updateProfiles);
    if (timer) clearTimeout(timer);
  });
  // The legend's eye, and the time zone of a custom session.
  createEffect(on([() => props.seriesHidden, () => props.timeZone], () => calculate(), { defer: true }));

  const profileTitle = () => {
    const t = chartType();
    if (t === "svp") return svpTitle(styles().svp, translate);
    if (t === "tpo") return tpoTitle(styles().tpo, ticksPerRow(), translate);
    return null;
  };

  function profileVolumesAt(time: number): LegendVolume[] | undefined {
    if (!shown?.result.vbp) return undefined;
    const i = indexOfTime(shown.times, time);
    if (i < 0) return undefined;
    const { upVolume, downVolume, totalVolume } = shown.result.plots;
    const volumes = [upVolume, downVolume, totalVolume].map((p) => p[i]).filter((p) => p && !Number.isNaN(p.value));
    return volumes.map((p) => ({ value: p.value, color: p.color ?? "" }));
  }

  function chartTpoBlockAt(x: number, y: number): TpoBlockHit | null {
    const p = shown?.primitives[0];
    return p instanceof TpoPrimitive ? p.blockAt(x, y) : null;
  }

  function editChartTpoMerges(fn: (list: SplitMergeAction[]) => SplitMergeAction[]) {
    const st = currentTokens().styles.tpo;
    const { inputs } = tpoRun(st, props.timeZone);
    const key = splitMergeKey(props.symbol ?? "", inputs, tpoBySession(st));
    const map = splitMergeMap(inputs);
    const list = fn(map[key] ?? []);
    if (list.length) map[key] = list;
    else delete map[key];
    // The setting is the chart's: focus it first (the patch goes to the focused chart).
    props.onFocus?.();
    emitAppEvent("chart-patch-scale-settings", { patch: { tpoMergePoints: JSON.stringify(map) } });
  }

  return { updateProfiles, profileTitle, profileVolumesAt, chartTpoBlockAt, editChartTpoMerges };
}
