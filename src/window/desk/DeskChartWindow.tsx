/*
 * A chart window of the desk: a chart tab's chart (its pane in the desk tab, screens/screen-charts.ts), with the chart
 * tabs' toolbar above it (intervals, chart types, indicators) and their drawing panel at its start, which collapses.
 * A press anywhere in the window puts its chart in focus first, so the toolbar and the app's chart actions act on it.
 */
import { Show } from "solid-js";
import { EdgeToggle } from "../../components/EdgeToggle";
import { ChartView } from "../chart/ChartView";
import { displayTimeZone } from "../../data/session";
import type { PaneChart } from "../shell/tabs";
import type { ScreenCharts } from "../screens/screen-charts";

export function DeskChartWindow(props: {
  charts: ScreenCharts;
  tabId: string;
  pane: PaneChart;
  paneIndex: number;
  /** Its chart is the one in focus. */
  active: boolean;
  drawingsOpen: boolean;
  onToggleDrawings: () => void;
  onFocus: () => void;
}) {
  const tools = () => props.charts.tools;
  const drawingKey = () => tools().drawingStore.drawingKeyFor(props.pane, props.tabId);
  return (
    <div
      class="desk-chart"
      // Capture: the drawings take their presses before they bubble.
      ref={(el) => el.addEventListener("pointerdown", () => props.onFocus(), true)}
    >
      <div class="desk-chart-toolbar">
        <props.charts.Toolbar pane={props.pane} />
      </div>
      <div class="desk-chart-body">
        <div class="drawing-toolbar-side desk-chart-drawings">
          <props.charts.DrawingBar collapsed={!props.drawingsOpen} />
          <EdgeToggle side="left" open={props.drawingsOpen} onToggle={props.onToggleDrawings} name="desk-drawing-toolbar-toggle" />
        </div>
        <div class="desk-chart-view">
          <Show when={props.pane.id} keyed>
            <ChartView
              chartUid={props.pane.id}
              symbol={props.pane.symbol}
              interval={props.pane.interval}
              session={props.pane.session}
              chartType={props.pane.chartType}
              indicators={props.pane.indicators}
              compare={props.pane.compare}
              indicatorSettings={props.pane.indicatorSettings}
              visibleLogicalRange={props.pane.visibleLogicalRange}
              initialScale={props.pane.initialScale}
              settings={props.pane.settings}
              paneOrder={props.pane.paneOrder}
              seriesPane={props.pane.seriesPane}
              paneSizes={props.pane.paneSizes}
              seriesScale={props.pane.seriesScale}
              sourceOrder={props.pane.sourceOrder}
              seriesHidden={!!props.pane.seriesHidden}
              indicatorsLegendCollapsed={!!props.pane.indicatorsLegendCollapsed}
              linkGroup={props.pane.linkGroup}
              linkSyncVisible={false}
              theme={tools().theme}
              timeZone={displayTimeZone(tools().timeZoneLabel, tools().timeZone, props.pane.symbol)}
              timeZoneLabel={tools().timeZoneLabel}
              active={props.active}
              shown
              tabId={props.tabId}
              paneIndex={props.paneIndex}
              chartEdits={tools().chartEdits}
              drawingStore={tools().drawingStore}
              drawingKey={drawingKey()}
              drawings={tools().drawingStore.drawingsFor(drawingKey())}
              onFocus={props.onFocus}
              layoutCount={1}
              indicatorsHidden={tools().indicatorsHidden}
              indicatorsLocked={tools().indicatorsLocked}
              cursorMode={tools().cursorMode}
              armedTool={tools().armedTool}
              armedGlyph={tools().armedGlyph}
              magnet={tools().magnet}
              magnetMode={tools().magnetMode}
              magnetSnapsToIndicators={tools().magnetSnapsToIndicators}
              stayMode={tools().stayMode}
              onDisarm={tools().onDisarm}
              selectedDrawingId={tools().selectedDrawingId}
              selectedDrawingIds={tools().selectedDrawingIds}
              setSelectedDrawingId={(id) => {
                props.onFocus();
                tools().setSelectedDrawingId(id);
              }}
              toggleSelectedDrawing={(id) => {
                props.onFocus();
                tools().toggleSelectedDrawing(id);
              }}
              onChangeSymbol={tools().onChangeSymbol}
              onChangeInterval={tools().onChangeInterval}
              onSetInterval={tools().onSetInterval}
              onChangeCompareSymbol={(id) => tools().onChangeCompareSymbol(props.tabId, props.paneIndex, id)}
            />
          </Show>
        </div>
      </div>
    </div>
  );
}
