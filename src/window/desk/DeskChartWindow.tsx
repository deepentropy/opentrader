/*
 * A chart window of the desk: chart tabs' charts (its panes in the desk tab, screens/screen-charts.ts) in a layout of
 * the chart tabs' templates, with their drawing panel at its start, which collapses. The chart tabs' toolbar
 * (intervals, chart types, indicators, layout setup) sits in the window's title bar, after its symbol: one bar. A press
 * anywhere in a chart puts it in focus first, so the toolbar and the app's chart actions act on it. At the toolbar's
 * end, an intraday chart switches between the regular session (RTH) and the extended one (ETH), as the chart tabs'
 * bottom bar does for the chart in focus.
 */
import { For, Show, createSignal } from "solid-js";
import { isIntradayInterval, type SessionId } from "../../data/datafeed";
import { EdgeToggle } from "../../components/EdgeToggle";
import { Tooltip } from "../../components/Tooltip";
import { ChartGrid } from "../chart/ChartGrid";
import type { LayoutId } from "../chart/layouts";
import type { Sizing } from "../chart/layout-sizes";
import type { PaneChart } from "../shell/tabs";
import type { ScreenCharts } from "../screens/screen-charts";

const SESSIONS: { id: SessionId; title: string }[] = [
  { id: "RTH", title: "Regular trading hours" },
  { id: "ETH", title: "Extended trading hours" },
];

export function DeskChartWindow(props: {
  charts: ScreenCharts;
  tabId: string;
  layout: LayoutId;
  /** The window's charts, one per cell, and their indexes in the tab's panes. */
  panes: PaneChart[];
  paneIndexes: number[];
  /** The cell whose chart is the one in focus (-1: none of this window's). */
  activeCell: number;
  sizes: Sizing | undefined;
  onSizes: (sizes: Sizing | undefined) => void;
  drawingsOpen: boolean;
  onToggleDrawings: () => void;
  /** Put the chart of `cell` in focus. */
  onFocus: (cell: number) => void;
}) {
  const tools = () => props.charts.tools;
  // Alt + click on a chart, or its maximize button, fills the window with it, as in a chart tab; not kept.
  const [maximized, setMaximized] = createSignal(false);
  return (
    <div class="desk-chart">
      <div class="desk-chart-body">
        <div class="drawing-toolbar-side desk-chart-drawings">
          <props.charts.DrawingBar collapsed={!props.drawingsOpen} />
          <EdgeToggle side="left" open={props.drawingsOpen} onToggle={props.onToggleDrawings} name="desk-drawing-toolbar-toggle" />
        </div>
        <div class="desk-chart-view">
          <ChartGrid
            shown
            tabId={props.tabId}
            chartEdits={tools().chartEdits}
            drawingStore={tools().drawingStore}
            layout={props.layout}
            panes={props.panes}
            activePane={props.activeCell}
            paneIndexOf={(cell) => props.paneIndexes[cell] ?? props.paneIndexes[0]}
            setActivePane={props.onFocus}
            maximized={maximized()}
            onToggleMaximize={() => setMaximized((m) => !m)}
            sizes={props.sizes}
            onSizes={props.onSizes}
            theme={tools().theme}
            timeZone={tools().timeZone}
            timeZoneLabel={tools().timeZoneLabel}
            onChangeCompareSymbol={(cell, id) => tools().onChangeCompareSymbol(props.tabId, props.paneIndexes[cell] ?? 0, id)}
            linkSyncVisible={false}
            onChangeSymbol={tools().onChangeSymbol}
            onChangeInterval={tools().onChangeInterval}
            onSetInterval={tools().onSetInterval}
            indicatorsHidden={tools().indicatorsHidden}
            indicatorsLocked={tools().indicatorsLocked}
            armedTool={tools().armedTool}
            cursorMode={tools().cursorMode}
            armedGlyph={tools().armedGlyph}
            magnet={tools().magnet}
            magnetMode={tools().magnetMode}
            magnetSnapsToIndicators={tools().magnetSnapsToIndicators}
            stayMode={tools().stayMode}
            onDisarm={tools().onDisarm}
            selectedDrawingId={tools().selectedDrawingId}
            selectedDrawingIds={tools().selectedDrawingIds}
            setSelectedDrawingId={tools().setSelectedDrawingId}
            toggleSelectedDrawing={tools().toggleSelectedDrawing}
          />
        </div>
      </div>
    </div>
  );
}

/** The chart window's toolbar, in its title bar: the chart tabs' toolbar for the chart in focus (`activeCell`, else the
 *  first), then RTH / ETH on an intraday chart. */
export function DeskChartToolbar(props: {
  charts: ScreenCharts;
  layout: LayoutId;
  panes: PaneChart[];
  activeCell: number;
  onLayout: (layout: LayoutId) => void;
  /** Put the chart of `cell` in focus. */
  onFocus: (cell: number) => void;
  /** The session of the chart `paneId` picked. */
  onSession: (paneId: string, session: SessionId) => void;
}) {
  const focusedPane = () => props.panes[Math.max(0, props.activeCell)] ?? props.panes[0];
  return (
    <Show when={focusedPane()}>
      {(pane) => (
        <div
          class="desk-chart-toolbar"
          // The toolbar acts on the chart in focus: a press on it puts one of this window's charts in focus first.
          ref={(el) => el.addEventListener("pointerdown", () => props.onFocus(Math.max(0, props.activeCell)), true)}
        >
          <props.charts.Toolbar pane={pane()} layout={props.layout} onLayout={props.onLayout} />
          <Show when={isIntradayInterval(pane().interval)}>
            <div class="desk-session" role="radiogroup" aria-label="Session">
              <For each={SESSIONS}>
                {(s) => (
                  <Tooltip text={s.title} side="bottom">
                    <button
                      type="button"
                      role="radio"
                      class="desk-session-button"
                      classList={{ "is-current": pane().session === s.id }}
                      aria-checked={pane().session === s.id}
                      onClick={() => pane().session !== s.id && props.onSession(pane().id, s.id)}
                    >
                      <span data-no-translate>{s.id}</span>
                    </button>
                  </Tooltip>
                )}
              </For>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}
