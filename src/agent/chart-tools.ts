/*
 * The chart tools: what the focused chart tab shows (its panes, bars, values, a picture, the diagnostic info of a bug
 * report) and changing its symbol or interval.
 */
import { diagnosticsText } from "../data/diagnostics";
import { chartBars, chartComparesFor } from "../data/chart-state-registry";
import { isChartableResolution, supportedResolutions, toFullSymbol } from "../data/datafeed";
import { exportableCharts } from "../window/chart/chart-export";
import { layoutSnapshot, snapshotTheme } from "../window/chart/layout-snapshot";
import { getIndicatorEntry, indicatorName, loadIndicatorLibrary } from "../window/chart/indicators/registry";
import { typeIdOf } from "../data/studies/study-id";
import { scriptIdOfStudy, userScriptErrors } from "../window/chart/indicators/user-scripts";
import { int, str } from "./args";
import { focusedChart, num, sleep, waitFor, type AgentHost } from "./focused-chart";
import { AgentError, type AgentTool } from "./mcp";

/** The symbols compared on the chart of a pane (shown ones only: a chart in another tab is not built), for get_chart. */
function comparesOf(symbol: string): { compares?: { symbol: string; label: string; hidden?: true }[] } {
  const list = chartComparesFor(symbol).map((c) => ({ symbol: c.symbol, label: c.label, ...(c.hidden ? { hidden: true as const } : {}) }));
  return list.length ? { compares: list } : {};
}

export function createChartTools(host: AgentHost): AgentTool[] {
  const { pane, tab } = focusedChart(host);
  /** The focused chart's export source (bars and study values by time). */
  const activeExport = () => {
    const charts = exportableCharts();
    return (charts.find((c) => c.source.active()) ?? charts[0])?.source ?? null;
  };
  /** Once the focused chart has the bars of its symbol and interval: how many (the chart shows them). */
  const loaded = async () => {
    // The change reaches the chart on its next frame.
    await sleep(50);
    const p = pane();
    const bars = await waitFor(() => chartBars(p.symbol, p.interval, p.session), 15000);
    return bars ? { bars: bars.length } : { bars: 0, note: "No bars yet: the chart is still loading or has no data for it." };
  };

  return [
    {
      name: "get_chart",
      title: "Get chart",
      description:
        "The focused chart tab: its layout, the focused pane, and for each pane the symbol, interval, chart type, session, studies (id, type, name, input values) and compared symbols (symbol, label). Call it first.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      run: async () => {
        await loadIndicatorLibrary();
        const t = tab();
        return {
          layout: t.layout,
          focusedPane: t.activePane,
          panes: t.panes.map((p, index) => ({
            index,
            symbol: p.symbol,
            interval: p.interval,
            chartType: p.chartType,
            session: p.session,
            studies: p.indicators.map((id) => {
              const scriptId = scriptIdOfStudy(id);
              const errors = scriptId ? userScriptErrors(scriptId) : [];
              return {
                id,
                type: typeIdOf(id),
                name: getIndicatorEntry(id)?.name ?? indicatorName(id) ?? id,
                inputs: p.indicatorSettings?.[id]?.inputs ?? {},
                ...(p.indicatorSettings?.[id]?.hidden ? { hidden: true } : {}),
                ...(errors.length ? { error: errors[0] } : {}),
              };
            }),
            ...comparesOf(p.symbol),
          })),
        };
      },
    },
    {
      name: "get_diagnostics",
      title: "Get diagnostic info",
      description:
        "For a bug report: the app version, the computer, the window size and scaling, the focused tab's charts (symbol, interval, chart type, data source, bars loaded, studies with their changed inputs, drawings), Bar Replay, the plugins and the last errors, as Markdown to paste whole in the issue.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      run: () => diagnosticsText(),
    },
    {
      name: "set_symbol",
      title: "Set symbol",
      description: 'Show a symbol on the focused chart ("AAPL" or "NASDAQ:AAPL"). Linked charts follow, as when the user picks it.',
      inputSchema: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"] },
      run: async (args) => {
        const asked = str(args, "symbol");
        const symbol = await toFullSymbol(asked).catch(() => {
          throw new AgentError(`Unknown symbol "${asked}".`);
        });
        host.setSymbol(symbol);
        return { symbol, ...(await loaded()) };
      },
    },
    {
      name: "set_interval",
      title: "Set interval",
      description: 'Change the focused chart\'s interval. Ids: minutes as a number ("1", "5", "60", "240"), "1D", "1W", "1M", seconds as "1S", ticks as "10T" (the symbols of a data plugin with ticks).',
      inputSchema: { type: "object", properties: { interval: { type: "string" } }, required: ["interval"] },
      run: async (args) => {
        const interval = str(args, "interval");
        if (!isChartableResolution(interval)) throw new AgentError(`Interval "${interval}" is not served. Served: ${supportedResolutions().join(", ")}.`);
        host.setInterval(interval);
        return { interval, ...(await loaded()) };
      },
    },
    {
      name: "get_bars",
      title: "Get bars",
      description: "The latest OHLCV bars of the focused chart, oldest first. time = bar open, UNIX seconds. Live data may be delayed.",
      inputSchema: { type: "object", properties: { limit: { type: "integer", description: "Bars to return (default 100, max 5000)." } } },
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const limit = int(args, "limit", 100, 5000);
        const p = pane();
        const bars = await waitFor(() => chartBars(p.symbol, p.interval, p.session), 15000);
        if (!bars) throw new AgentError(`No bars loaded for ${p.symbol} on ${p.interval} yet.`);
        return {
          symbol: p.symbol,
          interval: p.interval,
          loaded: bars.length,
          columns: ["time", "open", "high", "low", "close", "volume"],
          rows: bars.slice(-limit).map((b) => [b.time, num(b.open), num(b.high), num(b.low), num(b.close), b.volume === undefined ? null : Math.round(b.volume)]),
        };
      },
    },
    {
      name: "get_chart_data",
      title: "Get chart data",
      description:
        "The values of the focused chart by bar, oldest first: the main series and every visible study output and compared symbol (one column each, as the chart's data export). Use it to check what a study computes.",
      inputSchema: { type: "object", properties: { limit: { type: "integer", description: "Bars to return (default 50, max 2000)." } } },
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const limit = int(args, "limit", 50, 2000);
        const source = activeExport();
        if (!source) throw new AgentError("No chart is shown.");
        // Studies just added or changed compute on the next frames.
        await sleep(300);
        const { times, columns } = source.data();
        const last = times.slice(-limit);
        return {
          chart: source.title(),
          columns: ["time", ...columns.map((c) => c.title)],
          rows: last.map((t) => [t, ...columns.map((c) => num(c.values.get(t)))]),
        };
      },
    },
    {
      name: "screenshot",
      title: "Screenshot",
      description: "A PNG image of the focused chart tab as the user sees it (all charts of its layout, legends, studies, drawings).",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      run: async () => {
        const source = activeExport();
        const grid = source?.host()?.closest<HTMLElement>(".chart-grid");
        if (!source || !grid) throw new AgentError("No chart is shown.");
        await sleep(300);
        const theme = document.documentElement.classList.contains("theme-light") ? "light" : "dark";
        const canvas = await layoutSnapshot(grid, snapshotTheme(theme), source.timeZone());
        if (!canvas) throw new AgentError("The chart could not be pictured.");
        const data = canvas.toDataURL("image/png").split(",")[1] ?? "";
        return { content: [{ type: "image", data, mimeType: "image/png" }] };
      },
    },
  ];
}
