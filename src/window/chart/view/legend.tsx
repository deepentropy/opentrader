/*
 * Legends of a chart view: the series status line (values of the hovered or
 * latest bar, data window), the studies legend of each pane and their layout
 * next to the price scale.
 */
/*
 * ChartView — single chart pane backed by lightweight-charts (v5).
 *
 * Chart and series are imperative state held in plain `let` bindings.
 * Theme + chart-type changes both flow in via Solid effects that swap the
 * active series via createSeriesForType / setDataForType.
 *
 * Drawings: every kind lives in the <DrawingsOverlay> SVG layer fed a
 * Coords bridge (refreshed on every series rebuild) and a `coordEpoch`
 * counter that bumps on pan/zoom. Horizontal-line was the last holdout
 * (native priceLine through Feature 5a); Feature 5c moved it to the
 * overlay for parity with the other 13 kinds.
 */
import { For, Show } from "solid-js";
import { reconcile } from "solid-js/store";
import { flagOf, flagSymbols, lastFlagColor, setFlag } from "../../../data/symbol-flags";
import { FlagColorPopup } from "../FlagColorPopup";
import { ChartSyncMenu, SYNC_GROUPS } from "../ChartSyncMenu";
import { FLAG_HEX } from "../../../data/watchlist";
import { type PriceSource } from "../../header/chart-settings";
import { isDwm } from "../../../data/interval";
import { economicCountry, intervalLabel, isClosedSymbol, isEconomicSymbol, isLocalSymbol, shownTicker, splitSymbol } from "../../../data/datafeed";
import { flagUrl } from "../../../data/country-flags";
import { CHART_TYPE_ICON, isTransformType, transformBarsOf, type OHLC } from "../chart-types";
import { ChartLegend } from "../ChartLegend";
import { IndicatorLegend } from "../IndicatorLegend";
import { OAKSCRIPT_OPEN_EVENT } from "../indicators/user-scripts";
import { editorScriptOfStudy, isOpenedInEditor } from "../../oakscript/editor-state";
import { publishDataWindow, type DataWindowState } from "../../../data/data-window-store";
import { type ChartCx } from "./context";
import { buildLegend } from "./helpers";
import { indexOfTime } from "../../../data/bars/time-search";
import { emitAppEvent } from "../../../data/app-events";
import { labChanged, labHover } from "../../../data/script-lab";
import { inSourceOrder } from "../tree-order";
import type { JSX } from "solid-js";

/** What createLegend adds to the chart context. */
export interface LegendApi {
  LegendStacks: () => JSX.Element;
  mainPriceSource: () => PriceSource;
  refreshIndicatorLegend: (time?: number) => void;
  refreshLegend: (time?: number) => void;
}

export function createLegend(cx: ChartCx): LegendApi {
  const { appearance, currentTokens, flagPopup, indLegend, legend, props, removeStudy, selectStudy, selectedStudy, setFlagPopup, setIndLegendStore, setLegend, setSettingsForId, setSettingsTab, setSyncMenu, syncMenu, toggleSourceHidden } = cx;
  function refreshIndicatorLegend(time?: number) {
    setIndLegendStore("rows", reconcile([...(cx.controller?.getLegend(time) ?? []), ...cx.compareLegendRows(time)], { key: "id" }));
    // A Script Lab chart: its bar inspector reads the studies again.
    if (props.lab) labChanged();
  }

  /** Top of the legend stack inside its pane (`.ot-legend-stack` top). */
  const LEGEND_TOP = 4;
  /** The legends end 8 px before the right price scale (the plot width): a
   *  title too long for it is cut with an ellipsis, so the legend buttons stay
   *  in view on a narrow chart. */
  const legendMaxWidth = () => {
    const g = cx.scaleGeom();
    const right = g && !g.left ? g.w : 0;
    return `calc(100% - ${8 + cx.legendLeft() + right + 8}px)`;
  };
  /** The same width in px (read when the chart is resized or the scales
   *  change width). */
  const legendWidth = () => {
    void cx.coordEpoch();
    const g = cx.scaleGeom();
    const right = g && !g.left ? g.w : 0;
    return Math.max(0, cx.hostW - (8 + cx.legendLeft() + right + 8));
  };
  /** Studies legend of one pane (the price pane's under the series row), in
   *  the Object tree's order (front first). */
  const studyLegend = (pane: () => number) => (
    <IndicatorLegend
      rows={inSourceOrder(indLegend().filter((r) => r.pane === pane()), props.sourceOrder)}
      width={legendWidth()}
      paneHeight={cx.paneBoxes().find((b) => b.index === pane())?.height ?? 0}
      collapsed={!!props.indicatorsLegendCollapsed}
      onToggleCollapsed={cx.edits.toggleIndicatorsLegend}
      mainPane={pane() === (void cx.mainPaneEpoch(), cx.mainPane())}
      formatPrice={cx.legendPriceFormat()}
      showTitles={appearance().legendIndTitles}
      showInputs={appearance().legendIndInputs}
      showValues={appearance().legendIndValues}
      bgColor={appearance().bg}
      bgOpacity={appearance().legendIndBgOpacity}
      onToggleHide={toggleSourceHidden}
      onSettings={(id) => {
        selectStudy(id);
        if (cx.compareEntry(id)) cx.setCompareSettingsFor(id);
        else setSettingsForId(id);
      }}
      onRemove={removeStudy}
      selectedId={selectedStudy()}
      onSelect={selectStudy}
      onMore={(id, r) => (cx.compareEntry(id) ? cx.openCompareMoreMenu(id, r) : cx.openIndicatorMoreMenu(id, r))}
      hasSource={(id) => editorScriptOfStudy(id) !== null}
      onSource={(id) => {
        const scriptId = editorScriptOfStudy(id);
        if (scriptId) emitAppEvent(OAKSCRIPT_OPEN_EVENT, { scriptId });
      }}
      openedInEditor={isOpenedInEditor}
      onIntervalSettings={(id) => {
        selectStudy(id);
        setSettingsTab("visibility");
        setSettingsForId(id);
      }}
      onTitleClick={(id) => { if (cx.compareEntry(id)) props.onChangeCompareSymbol?.(id); }}
    />
  );

  /** Re-resolve the legend for a crosshair time (or the latest bar when
   *  omitted). Reads the live `raw` + `activeType` closures. */
  /** Price source of a single-value main series (Symbol tab "Price source"). */
  function mainPriceSource(): PriceSource {
    const st = currentTokens().styles;
    return cx.activeType === "line" || cx.activeType === "lineWithMarkers" || cx.activeType === "stepline" ? st[cx.activeType].source
      : cx.activeType === "area" ? st.area.source
      : cx.activeType === "baseline" ? st.baseline.source
      : cx.activeType === "column" ? st.column.source
      : cx.activeType === "tpo" ? st.tpo.source
      : "close";
  }

  function refreshLegend(time?: number) {
    if (props.lab) labHover(props.chartUid ?? String(cx.paneId), cx.crosshairActive && time != null ? time : null);
    if (cx.raw.length === 0) {
      setLegend(null);
      if (props.active) publishDataWindow(null);
      return;
    }
    // Price-based types: the hovered (or last) brick's values, its change
    // from the previous brick (reference app).
    const bricks = isTransformType(cx.activeType) ? transformBarsOf(cx.series)?.bars : null;
    if (bricks && bricks.length > 0) {
      let k = bricks.length - 1;
      if (time != null) {
        const hit = indexOfTime(bricks, time);
        if (hit >= 0) k = hit;
      }
      setLegend(buildLegend(bricks, k, cx.activeType, null, mainPriceSource()));
      return;
    }
    // Not hovering on a chart given a slice of older bars (bar-slice.ts): the newest loaded bar.
    const bars = time == null && !cx.sliceAtEnd() ? cx.allBars : cx.raw;
    let idx = bars.length - 1;
    if (time != null) {
      const hit = indexOfTime(bars, time);
      if (hit >= 0) idx = hit;
    }
    setLegend({
      ...buildLegend(bars, idx, cx.activeType, bars === cx.raw ? (cx.prevDayClose[idx] ?? null) : null, mainPriceSource()),
      profileVolumes: cx.activeType === "svp" ? (cx.profileVolumesAt(bars[idx].time as number) ?? []) : undefined,
    });
    publishDataWindowIfOwner(bars, idx, time);
  }

  /** Publish this pane's data-window snapshot for the bar at `idx`, but only
   *  when this pane owns the data window: the crosshair is over it, or it's the
   *  focused pane (so a sibling pane's live tick can't steal it), and not under a mirrored crosshair. Indicator
   *  values resolve at the same `time` the legend used. */
  function publishDataWindowIfOwner(bars: OHLC[], idx: number, time?: number) {
    if (cx.crosshairMirrored || !(props.active || cx.crosshairActive)) return;
    const bar = bars[idx];
    const prevClose = idx > 0 ? bars[idx - 1].close : null;
    const changeAbs = prevClose == null ? 0 : bar.close - prevClose;
    const changePct = prevClose ? (changeAbs / prevClose) * 100 : 0;
    const { exchange } = splitSymbol(props.symbol ?? "");
    const ticker = shownTicker(props.symbol ?? "");
    const iv = props.interval ?? "";
    const indicators: DataWindowState["indicators"] = (cx.controller?.getLegend(time) ?? []).map((r) => ({
      id: r.id,
      title: r.title,
      plots: r.plots,
    }));
    publishDataWindow({
      ticker,
      exchange,
      interval: iv,
      chartTypeIcon: CHART_TYPE_ICON[cx.activeType],
      time: bar.time as number,
      // Seconds/minutes/hours show a time-of-day row; D/W/M don't.
      intraday: !isDwm(iv),
      timeZone: props.timeZone,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      changeAbs,
      changePct,
      dir: bar.close >= bar.open ? "up" : "down",
      volume: bar.volume ?? null,
      indicators,
    });
  }

  /** Box of the price pane (the series legend sits at its top-left). */
  const mainBox = () => {
    void cx.mainPaneEpoch();
    const m = cx.mainPane();
    return cx.paneBoxes().find((b) => b.index === m);
  };
  /** Each pane's legend is cut at the pane's bottom edge (reference): a short
   *  pane shows the rows that fit, never over the pane below (#404). Before
   *  the panes are measured it spans the chart. */
  const paneClip = (b: { top: number; height: number } | undefined) =>
    b ? { top: `${b.top}px`, height: `${b.height}px` } : { top: "0px", bottom: "0px" };
  function LegendStacks() {
    return (
      <>
        <div class="ot-legend-pane" style={paneClip(mainBox())}>
          <div class="ot-legend-stack" style={{ top: `${LEGEND_TOP}px`, left: `${8 + cx.legendLeft()}px`, "max-width": legendMaxWidth() }}>
            <ChartLegend
              ticker={shownTicker(props.symbol ?? "")}
              interval={intervalLabel(cx.interval())}
              exchange={isEconomicSymbol(props.symbol) ? cx.legendSource() : splitSymbol(props.symbol ?? "").exchange}
              logoUrl={isEconomicSymbol(props.symbol) ? flagUrl(economicCountry(props.symbol!)) : undefined}
              profileTitle={cx.profileTitle()}
              valueColor={(props.chartType ?? "candle") === "tpo" ? (appearance().styles ?? currentTokens().styles).tpo.line.color : undefined}
              values={legend()}
              formatPrice={cx.legendPriceFormat()}
              titleMode={appearance().legendTitleMode}
              description={cx.legendDesc()}
              showLogo={appearance().legendLogo}
              showTitle={appearance().legendTitle}
              showChartValues={appearance().legendChartValues}
              showBarChange={appearance().legendBarChange}
              showVolume={appearance().legendVolume}
              showLastDayChange={appearance().legendLastDayChange}
              marketStatus={isEconomicSymbol(props.symbol) || isLocalSymbol(props.symbol) || isClosedSymbol(props.symbol) ? undefined : cx.marketSession()}
              showOpenStatus={appearance().legendMarketStatus ?? true}
              replayStatus={cx.replayStatus()}
              statusSymbol={isEconomicSymbol(props.symbol) || isLocalSymbol(props.symbol) || isClosedSymbol(props.symbol) ? undefined : props.symbol}
              footprint={(() => {
                const fp = cx.footprintStatus();
                if (!fp || fp.unavailable || fp.loading) return null;
                return { ...fp, tickData: cx.footprintStyle().tickData, symbol: props.symbol ?? "" };
              })()}
              onFootprintTicks={(on) => {
                // The setting is the chart's: focus it first (the patch goes to the focused chart).
                props.onFocus?.();
                emitAppEvent("chart-patch-scale-settings", { patch: { footprintTickData: on } });
              }}
              hideChangeValues={(props.chartType ?? "candle") === "hilo" || (props.chartType ?? "candle") === "svp"}
              seriesHidden={!!props.seriesHidden}
              onToggleSeries={cx.edits.toggleSeriesHidden}
              flagColor={(() => { const f = props.symbol ? flagOf(props.symbol) : null; return f ? FLAG_HEX[f] : null; })()}
              onFlag={(btn) => {
                // Reference marker click: an unflagged symbol is flagged in the
                // last used colour and the colour popup opens; a flagged one is
                // unflagged.
                const sym = props.symbol;
                if (!sym) return;
                if (flagOf(sym)) { setFlag(sym, null); setFlagPopup(null); return; }
                // A full colour list refuses the flag (its warning shows): no popup then.
                if (flagSymbols([sym], lastFlagColor())) setFlagPopup(btn);
              }}
              onChangeSymbol={props.onChangeSymbol}
              onChangeInterval={props.onChangeInterval}
              onMore={cx.openSeriesMoreMenu}
              width={legendWidth()}
              multiChart={(props.layoutCount ?? 1) > 1}
              linkVisible={!!props.linkSyncVisible}
              linkIcon={props.linkGroup != null ? SYNC_GROUPS[props.linkGroup]?.icon ?? null : null}
              onLink={(r) => setSyncMenu(syncMenu() ? null : r)}
            />
            {/* Buy / Sell buttons (replay trading), under the series row. */}
            {cx.TradingButtons()}
            <Show when={syncMenu()}>
              {(r) => (
                <ChartSyncMenu anchor={r()} group={props.linkGroup} onPick={(g) => cx.edits.setLinkGroup(g)} onClose={() => setSyncMenu(null)} />
              )}
            </Show>
            <Show when={flagPopup()}>
              {(btn) => (
                <FlagColorPopup
                  anchor={btn()}
                  value={props.symbol ? flagOf(props.symbol) : null}
                  onPick={(c) => { if (props.symbol) flagSymbols([props.symbol], c); }}
                  onClose={() => setFlagPopup(null)}
                />
              )}
            </Show>
            {studyLegend(() => (void cx.mainPaneEpoch(), cx.mainPane()))}
          </div>
        </div>
        {/* Study panes: each pane's legend at its own top-left, same offset
            as the main legend. */}
        <For each={cx.paneBoxes().filter((b) => (void cx.mainPaneEpoch(), b.index !== cx.mainPane()))}>
          {(b) => (
            <Show when={indLegend().some((r) => r.pane === b.index)}>
              <div class="ot-legend-pane" style={paneClip(b)}>
                <div class="ot-legend-stack" style={{ top: `${LEGEND_TOP}px`, left: `${8 + cx.legendLeft()}px`, "max-width": legendMaxWidth() }}>
                  {studyLegend(() => b.index)}
                </div>
              </div>
            </Show>
          )}
        </For>
      </>
    );
  }

  return {
    LegendStacks,
    mainPriceSource,
    refreshIndicatorLegend,
    refreshLegend,
  };
}
