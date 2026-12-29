/*
 * Compared symbols of a chart view (header "Compare symbols"): one layer per
 * entry, its scale / pane placement, bars, live ticks and legend rows.
 */
import { createEffect, createSignal, on, onCleanup, untrack } from "solid-js";
import { PriceScaleMode, type ISeriesApi, type SeriesType } from "lightweight-charts";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type { CompareEntry } from "../../shell/tabs";
import { CompareLayer } from "../compare/compare-layer";
import { compareColor, type CompareStyleState } from "../compare/compare-style";
import { isVisibleOnInterval } from "lightweight-charts-drawing/core/types";
import { getBars, getBarsBefore, getTickerInfo, setLiveSymbol, splitSymbol, subscribeBars } from "../../../data/datafeed";
import { type OHLC } from "../chart-types";
import { chartPriceFormat } from "../price-format";
import { intervalKind } from "../../../data/interval";
import { cachedSymbolSessions } from "../../../data/session";
import { type IndicatorLegendRow } from "../indicators/indicator-controller";
import { toOHLC } from "./helpers";
import { type ChartCx } from "./context";
import { localNumber } from "../../../i18n/format";
import type { Setter } from "solid-js";
import { serverNow } from "../../../data/server-clock";

/** A compared symbol as an alert source: "Microsoft Corp. (NASDAQ)", its
 *  last value and price format. */
export type CompareSource = { id: string; symbol: string; label: string; description: string; hidden: boolean; last: number | null; format: (v: number) => string };

/** What createCompare adds to the chart context. */
export interface CompareApi {
  compareEntries: () => CompareEntry[];
  compareEntry: (id: string) => CompareEntry | undefined;
  compareLayers: Map<string, CompareLayer>;
  compareLegendRows: (time?: number) => IndicatorLegendRow[];
  compareLiveDirty: boolean;
  compareTitle: (e: CompareEntry) => string;
  compareSources: () => CompareSource[];
  holdCompares: (ids: string[]) => void;
  followMainPane: () => void;
  renderCompareAll: () => void;
  setComparePreview: Setter<{
    id: string;
    symbol: string;
    style: CompareStyleState;
  } | null>;
  studyOfSeries: (s: ISeriesApi<SeriesType>) => string | null;
  syncCompare: () => void;
  syncSideScales: () => void;
}

export function createCompare(cx: ChartCx): CompareApi {
  const { chartReady, currentTokens, hidden, paneId, props, refreshIndicatorLegend, reloadTick, selectedStudy, studySelectionBg } = cx;
  // ── Compare symbols (header "Compare symbols") ─────────────────────────
  // One CompareLayer per entry (compare/compare-layer.ts). Placement:
  //   percent : the main series' scale, switched to Percent while at least
  //             one such entry exists, back to Regular when the last goes;
  //   scale   : a scale of its own (view/scales.tsx: a new scale at the end
  //             of a side, kept with the entry);
  //   pane    : a stacked pane claimed through the indicator controller.
  // Bars are fetched per symbol under the pane's interval / session; live
  // ticks for compared symbols stay out of scope (lines refresh on fetch).
  const compareLayers = new Map<string, CompareLayer>();
  /** Bars per symbol under `compareBasis`. */
  const compareFetch = new Map<string, Promise<OHLC[]>>();
  /** Bars per symbol once fetched (extended to cover the chart's bars). */
  const compareBarsOf = new Map<string, OHLC[]>();
  /** Window last asked for per symbol (not asked again), and the requests running. */
  const coverAsked = new Map<string, { from: number; to: number }>();
  const covering = new Set<string>();
  let compareBasis = "";
  /** Main scale switched to Percent by a "Same % scale" entry. */
  let comparePercentOn = false;
  /** Description of each compared symbol (legend / dialog titles). */
  const [compareNames, setCompareNames] = createSignal<Record<string, string>>({});
  /** Settings dialog draft drawn live (Cancel drops it). */
  const [comparePreview, setComparePreview] = createSignal<{ id: string; symbol: string; style: CompareStyleState } | null>(null);
  const compareEntries = (): CompareEntry[] => {
    const list = props.compare ?? [];
    const pv = comparePreview();
    return pv ? list.map((e) => (e.id === pv.id ? { ...e, symbol: pv.symbol, style: pv.style } : e)) : list;
  };
  const compareEntry = (id: string) => compareEntries().find((e) => e.id === id);
  /** Legend / dialog title: "description · exchange". */
  const compareTitle = (e: CompareEntry) => {
    const { ticker, exchange } = splitSymbol(e.symbol);
    const name = compareNames()[e.symbol] || ticker;
    return exchange ? `${name} · ${exchange}` : name;
  };

  /** The compared symbols as alert sources: "<description> (<exchange>)" (the ticker before the description is
   *  known). */
  const compareSources = (): CompareSource[] =>
    compareEntries().map((e) => {
      const { ticker, exchange } = splitSymbol(e.symbol);
      const description = compareNames()[e.symbol] || ticker;
      const layer = compareLayers.get(e.id);
      const fmt = compareFormat(e)?.format ?? ((n: number) => localNumber(n.toFixed(2)));
      return { id: e.id, symbol: e.symbol, label: exchange ? `${description} (${exchange})` : description, description, hidden: !compareVisible(e), last: layer?.valueAt()?.value ?? null, format: fmt };
    });

  /** Scale id of every entry (scales/scale-layout.ts): over the series on
   *  the series' scale ("Same % scale"), on the scale it was given ("New price
   *  scale": a new scale at the end of a side, reference placement rules), in
   *  its pane on the pane's scale or the one it was pinned to; no scale = an
   *  overlay scale of its own without axis. */
  function compareScaleIds(): Map<string, string> {
    const out = new Map<string, string>();
    for (const e of compareEntries()) {
      const pane = e.placement === "pane" ? compareLayers.get(e.id)?.paneIndex ?? cx.mainPane() : cx.mainPane();
      out.set(e.id, cx.compareScaleId(e, pane));
    }
    return out;
  }
  /** Compared symbols over the series that stay in the pane the series left
   *  (reference: they are not the series' children): they are not moved with
   *  it until their entry turns into "pane" placement. The series' scale
   *  keeps its percent mode (its new scale takes the former one's modes). */
  const held = new Set<string>();
  const heldPercent = new Set<string>();
  function holdCompares(ids: string[]) {
    for (const id of ids) {
      held.add(id);
      if (compareEntry(id)?.placement === "percent") heldPercent.add(id);
    }
    if (ids.length) comparePercentOn = compareEntries().some((e) => e.placement === "percent" && !held.has(e.id)) && comparePercentOn;
  }
  /** The price pane moved or the series changed scale: the compared symbols
   *  over the series follow it (not the ones staying where it was). */
  function followMainPane() {
    if (!cx.chart) return;
    const ids = compareScaleIds();
    for (const [id, layer] of compareLayers) {
      if (layer.entry.placement === "pane" || held.has(id)) continue;
      layer.moveToPane(cx.mainPane());
      layer.setScaleId(ids.get(id) ?? cx.mainSide());
      renderCompare(layer);
    }
    cx.syncScaleSides();
  }
  /** Studies changed their scale ("Pin to scale"): the other side's scale follows. */
  const syncSideScales = () => cx.syncScaleSides();
  function compareVisible(e: CompareEntry): boolean {
    return !e.hidden && isVisibleOnInterval(e.style.visibility, props.interval);
  }
  function compareFormat(e: CompareEntry) {
    return chartPriceFormat(e.style.minTick, cachedSymbolSessions(e.symbol));
  }
  // Bar times of the main series (cached per bars array / length).
  let mainTimesOf: OHLC[] | null = null;
  let mainTimesLen = -1;
  let mainTimes = new Set<number>();
  function mainTimeSet(): Set<number> {
    if (cx.raw !== mainTimesOf || cx.raw.length !== mainTimesLen) {
      mainTimes = new Set(cx.raw.map((b) => b.time as number));
      mainTimesOf = cx.raw;
      mainTimesLen = cx.raw.length;
    }
    return mainTimes;
  }
  function renderCompare(layer: CompareLayer) {
    layer.render(currentTokens(), compareVisible(layer.entry), compareFormat(layer.entry), mainTimeSet());
    cx.scheduleSourceOrder();
    // Studies calculated on it follow its values.
    cx.controller?.sourceChanged(layer.entry.id);
  }
  /**
   * The bars of a compared symbol cover the chart's loaded bars: an intraday
   * chart showing an older window (Bar Replay far back, the bars the chart
   * paged back to) gets the symbol's bars of that window, and of the next
   * days while the replay moves on (the reference app replays them with the
   * chart). Daily and longer bars are loaded whole.
   */
  function coverChart(sym: string) {
    const iv = props.interval ?? "1D";
    const bars = compareBarsOf.get(sym);
    if (!bars || covering.has(sym) || cx.raw.length === 0) return;
    // Tick bars are loaded whole as well.
    const kind = intervalKind(iv);
    if (kind?.kind !== "second" && kind?.kind !== "minute") return;
    const first = cx.raw[0].time as number;
    const last = cx.raw[cx.raw.length - 1].time as number;
    const have0 = bars.length ? (bars[0].time as number) : Infinity;
    const have1 = bars.length ? (bars[bars.length - 1].time as number) : -Infinity;
    const now = serverNow() / 1000;
    // A second chart keeps a minute of slack.
    const step = kind.kind === "minute" ? kind.count * 60 : 60;
    const needOld = first < have0 - step;
    const needNew = last > have1 + step && have1 < now - 2 * step;
    if (!needOld && !needNew) return;
    // A few days ahead, so the replay does not ask at every step.
    const to = Math.min(now, last + 5 * 86400);
    const from = needOld ? first : Math.max(first, have1);
    const asked = coverAsked.get(sym);
    if (asked && asked.from <= from && asked.to >= Math.min(to, last + step)) return;
    coverAsked.set(sym, { from, to });
    covering.add(sym);
    const basis = compareBasis;
    const days = Math.ceil((to - from) / 86400) + 1;
    getBarsBefore(sym, iv, to, props.session ?? "RTH", days)
      .then((rows) => {
        if (basis !== compareBasis) return;
        const got = toOHLC(rows.filter((c) => c.time != null && c.close != null));
        if (got.length === 0) return;
        const byTime = new Map<number, OHLC>();
        for (const b of compareBarsOf.get(sym) ?? []) byTime.set(b.time as number, b);
        for (const b of got) byTime.set(b.time as number, b);
        const merged = [...byTime.values()].sort((a, b) => (a.time as number) - (b.time as number));
        compareBarsOf.set(sym, merged);
        for (const layer of compareLayers.values()) {
          if (layer.entry.symbol !== sym) continue;
          layer.setBars(merged);
          renderCompare(layer);
        }
        refreshIndicatorLegend(cx.crosshairActive ? cx.lastLegendTime : undefined);
      })
      .catch(() => { /* not served: the line stays as it is */ })
      .finally(() => covering.delete(sym));
  }

  /** Main bars changed (load, scroll-back, replay): redraw the compared
   *  symbols on the new bar times. */
  function renderCompareAll() {
    for (const sym of new Set([...compareLayers.values()].map((l) => l.entry.symbol))) coverChart(sym);
    for (const layer of compareLayers.values()) renderCompare(layer);
    // Study panes drawn after the last sync take their stacking place and their saved sizes.
    cx.controller?.applyPaneOrder();
    cx.schedulePaneSizes();
  }
  // The saved pane order, applied when the chart is ready and when it changes (not again on other edits of the
  // chart: a move that saves it later, like the series dropped on another pane, would be undone).
  let appliedOrder: string | null = null;
  createEffect(() => {
    const ready = chartReady();
    const order = props.paneOrder ?? [];
    const key = `${ready}|${order.join(",")}`;
    if (key === appliedOrder) return;
    appliedOrder = key;
    untrack(() => cx.controller?.setPaneOrder(order));
  });
  /** Reconcile the layers with the entries (structure, style, scales). */
  /** A sync asked for while one runs (the price pane moved under it): it
   *  runs again after. */
  let syncing = false;
  let syncAgain = false;
  function syncCompare() {
    if (syncing) { syncAgain = true; return; }
    syncing = true;
    try {
      do {
        syncAgain = false;
        syncCompareOnce();
      } while (syncAgain);
    } finally {
      syncing = false;
    }
  }
  function syncCompareOnce() {
    if (!cx.chart) return;
    const want = compareEntries();
    const basis = `${props.interval ?? "1D"}|${props.session ?? "RTH"}|${reloadTick()}`;
    if (basis !== compareBasis) {
      compareBasis = basis;
      compareFetch.clear();
      compareBarsOf.clear();
      coverAsked.clear();
      // The loaded bars belong to the old interval / session.
      for (const layer of compareLayers.values()) layer.setBars([]);
    }
    // Removed entries, and entries whose placement or symbol changed (rebuilt).
    for (const [id, layer] of [...compareLayers]) {
      const e = want.find((x) => x.id === id);
      if (!e || e.placement !== layer.entry.placement || e.symbol !== layer.entry.symbol || (e.group ?? null) !== (layer.entry.group ?? null)) dropCompareLayer(id);
    }
    const scaleIds = compareScaleIds();
    for (const e of want) {
      let layer = compareLayers.get(e.id);
      const scaleId = scaleIds.get(e.id) ?? currentTokens().scalesPlacement;
      let created = false;
      if (!layer) {
        // Over the series: in the price pane.
        layer = new CompareLayer(cx.chart, e, cx.mainPane(), scaleId);
        if (e.placement === "pane" && cx.controller) {
          layer.setPaneIndex(cx.controller.claimPaneFor(e.id, layer, e.group));
          // Studies above it may not be drawn yet (no bars): open their panes
          // now, else the library puts this series in the next new pane.
          while (cx.chart.panes().length < layer.paneIndex) cx.chart.addPane(true);
        }
        compareLayers.set(e.id, layer);
        if (untrack(selectedStudy) === e.id) layer.setSelected(untrack(studySelectionBg));
        layer.setSeriesOnlyScale(untrack(cx.seriesOnlyScale));
        startCompareLive(layer);
        created = true;
      } else {
        layer.entry = e;
        // Over the series: it follows the price pane (not one staying where
        // the series was, about to get that pane).
        if (!held.has(e.id)) {
          if (e.placement !== "pane") layer.moveToPane(cx.mainPane());
          layer.setScaleId(scaleId);
        }
      }
      renderCompare(layer);
      // A new pane copies the main scale's mode (Percent with a same % scale
      // entry): its own scale starts Regular.
      // One staying where the series was keeps its percent scale.
      if (created && e.placement === "pane") {
        const mode = heldPercent.has(e.id) ? PriceScaleMode.Percentage : PriceScaleMode.Normal;
        try { cx.chart.priceScale(scaleId, layer.paneIndex).applyOptions({ mode }); } catch { /* pane not built yet */ }
      }
      if (e.placement === "pane") { held.delete(e.id); heldPercent.delete(e.id); }
      loadCompareBars(layer);
    }
    cx.syncScaleSides();
    cx.syncScaleLayout();
    cx.controller?.applyPaneOrder();
    // Same % scale: the main scale shows percent while such an entry exists.
    const percent = want.some((e) => e.placement === "percent");
    if (percent !== comparePercentOn) {
      comparePercentOn = percent;
      cx.mainScale()?.applyOptions({ mode: percent ? PriceScaleMode.Percentage : PriceScaleMode.Normal });
      cx.refreshScaleOverlays();
    }
    cx.setPaneEpoch((n) => n + 1);
    queueMicrotask(cx.refreshPaneBoxes);
    refreshIndicatorLegend(cx.crosshairActive ? cx.lastLegendTime : undefined);
  }
  // Live ticks of the compared symbols: one subscription slot per entry.
  const compareLive = new Map<string, () => void>();
  /** Live bars merged while the tab was hidden (drawn when shown). */
  let compareLiveDirty = false;
  function startCompareLive(layer: CompareLayer) {
    const id = layer.entry.id;
    const slot = `${paneId}:cmp:${id}`;
    const sym = layer.entry.symbol;
    setLiveSymbol(sym, slot).catch(() => {});
    let off: UnlistenFn | null = null;
    let dead = false;
    subscribeBars(() => sym, () => props.interval ?? "1D", (bar) => {
      if (compareLayers.get(id) !== layer || !layer.mergeLive(bar)) return;
      if (hidden()) { compareLiveDirty = true; return; }
      renderCompare(layer);
      if (!cx.crosshairActive) refreshIndicatorLegend();
    }, () => props.session ?? "RTH").then((u) => { if (dead) u(); else off = u; });
    compareLive.set(id, () => {
      dead = true;
      off?.();
      setLiveSymbol(null, slot).catch(() => {});
    });
  }
  /** Study or compared symbol drawing the series `s`, or null. */
  function studyOfSeries(s: ISeriesApi<SeriesType>): string | null {
    const id = cx.controller?.studyOfSeries(s) ?? null;
    if (id) return id;
    for (const [cid, layer] of compareLayers) if (layer.firstSeries() === s) return cid;
    return null;
  }

  function dropCompareLayer(id: string) {
    const layer = compareLayers.get(id);
    if (!layer) return;
    compareLive.get(id)?.();
    compareLive.delete(id);
    compareLayers.delete(id);
    if (layer.entry.placement === "pane" && cx.controller) cx.controller.releasePane(id);
    else layer.clear();
  }
  function loadCompareBars(layer: CompareLayer) {
    const sym = layer.entry.symbol;
    let p = compareFetch.get(sym);
    if (!p) {
      p = getBars(sym, props.interval ?? "1D", props.session ?? "RTH").then((r) =>
        toOHLC(r.bars.filter((c) => c.time != null && c.close != null)),
      );
      compareFetch.set(sym, p);
    }
    const basis = compareBasis;
    p.then((fetched) => {
      // The pane may have moved on, or the layer gone, before the fetch lands.
      if (basis !== compareBasis || compareLayers.get(layer.entry.id) !== layer) return;
      if (!compareBarsOf.has(sym)) compareBarsOf.set(sym, fetched);
      const bars = compareBarsOf.get(sym)!;
      coverChart(sym);
      if (layer.source === bars) return;
      layer.setBars(bars);
      renderCompare(layer);
      refreshIndicatorLegend(cx.crosshairActive ? cx.lastLegendTime : undefined);
    }).catch(() => { /* symbol not found / transient: the series stays empty */ });
    // Description for the legend title.
    if (!(sym in untrack(compareNames))) {
      setCompareNames((m) => ({ ...m, [sym]: "" }));
      getTickerInfo(sym)
        .then((info) => {
          setCompareNames((m) => ({ ...m, [sym]: info?.name ?? "" }));
          refreshIndicatorLegend(cx.crosshairActive ? cx.lastLegendTime : undefined);
        })
        .catch(() => {});
    }
  }
  createEffect(() => {
    chartReady();
    void props.compare;
    void comparePreview();
    void props.interval;
    void props.session;
    void reloadTick();
    untrack(syncCompare);
  });
  // A reload (adjustment changed...) fetches the other symbols the studies read again.
  createEffect(on(reloadTick, () => cx.controller?.reloadOtherSymbols(), { defer: true }));
  onCleanup(() => {
    for (const id of [...compareLayers.keys()]) dropCompareLayer(id);
  });

  /** Legend rows of the compared symbols at `time` (or the last bar). */
  function compareLegendRows(time?: number): IndicatorLegendRow[] {
    const rows: IndicatorLegendRow[] = [];
    if (!cx.chart) return rows;
    const visFrom = cx.chart.timeScale().getVisibleRange()?.from as number | undefined;
    for (const e of compareEntries()) {
      const layer = compareLayers.get(e.id);
      if (!layer) continue;
      const color = compareColor(e.style);
      const v = layer.valueAt(time);
      const texts: { text: string; color: string }[] = [];
      if (v) {
        if (e.placement === "percent") {
          // Percent from the first visible value (the scale's base).
          const base = visFrom != null ? layer.baseAt(visFrom) : null;
          if (base) {
            const pct = (v.value / base - 1) * 100;
            texts.push({ text: localNumber(`${pct < 0 ? "−" : ""}${Math.abs(pct).toFixed(2)}%`), color });
          }
        } else {
          const f = compareFormat(e)?.format ?? ((n: number) => localNumber(n.toFixed(2)));
          texts.push({ text: f(v.value), color });
          if (v.prev != null && v.prev !== 0) {
            const d = v.value - v.prev;
            const sign = d < 0 ? "−" : "+";
            texts.push({ text: `${sign}${f(Math.abs(d))} (${sign}${localNumber(Math.abs((d / v.prev) * 100).toFixed(2))}%)`, color });
          }
        }
      }
      const offInterval = !isVisibleOnInterval(e.style.visibility, props.interval);
      rows.push({
        id: e.id,
        title: compareTitle(e),
        hidden: !!e.hidden || offInterval,
        plots: [],
        pane: e.placement === "pane" ? layer.paneIndex : cx.mainPane(),
        inputs: "",
        showValues: true,
        showInputs: false,
        precision: null,
        offInterval,
        eyeHidden: !!e.hidden,
        compare: { texts, name: compareNames()[e.symbol] || splitSymbol(e.symbol).ticker },
      });
    }
    return rows;
  }

  return {
    compareEntries,
    compareEntry,
    compareLayers,
    compareLegendRows,
    get compareLiveDirty() {
      return compareLiveDirty;
    },
    set compareLiveDirty(v: typeof compareLiveDirty) {
      compareLiveDirty = v;
    },
    compareTitle,
    compareSources,
    holdCompares,
    followMainPane,
    renderCompareAll,
    setComparePreview,
    studyOfSeries,
    syncCompare,
    syncSideScales,
  };
}
