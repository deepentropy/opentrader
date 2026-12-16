/*
 * A chart window of the desk: chart tabs' charts (its panes in the desk tab, screens/screen-charts.ts) in a layout of
 * the chart tabs' templates, with the chart tabs' toolbar above them (intervals, chart types, indicators, layout setup)
 * and their drawing panel at its start, which collapses. A press anywhere in a chart puts it in focus first, so the
 * toolbar and the app's chart actions act on it.
 */
import { createSignal } from "solid-js";
import { EdgeToggle } from "../../components/EdgeToggle";
import { ChartGrid } from "../chart/ChartGrid";
import type { LayoutId } from "../chart/layouts";
import type { Sizing } from "../chart/layout-sizes";
import type { PaneChart } from "../shell/tabs";
import type { ScreenCharts } from "../screens/screen-charts";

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
  onLayout: (layout: LayoutId) => void;
  drawingsOpen: boolean;
  onToggleDrawings: () => void;
  /** Put the chart of `cell` in focus. */
  onFocus: (cell: number) => void;
}) {
  const tools = () => props.charts.tools;
  // Alt + click on a chart, or its maximize button, fills the window with it, as in a chart tab; not kept.
  const [maximized, setMaximized] = createSignal(false);
  const focusedPane = () => props.panes[Math.max(0, props.activeCell)] ?? props.panes[0];
  return (
    <div class="desk-chart">
      <div
        class="desk-chart-toolbar"
        // The toolbar acts on the chart in focus: a press on it puts one of this window's charts in focus first.
        ref={(el) => el.addEventListener("pointerdown", () => props.onFocus(Math.max(0, props.activeCell)), true)}
      >
        <props.charts.Toolbar pane={focusedPane()} layout={props.layout} onLayout={props.onLayout} />
      </div>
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
