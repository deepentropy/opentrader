/*
 * The tools of Settings > Coding agents: what an agent can read and do on the chart the user focused last, through
 * the same store functions as the app's own menus and dialogs (so every change is an undo step, saved and shown).
 * This file is their list, in the order an agent receives it; each family is in its own file.
 */
import { isStrategyId } from "../window/chart/indicators/strategy-entries";
import { typeIdOf } from "../data/studies/study-id";
import type { AgentTool } from "./mcp";
import { focusedChart, type AgentHost } from "./focused-chart";
import { createChartTools } from "./chart-tools";
import { createStudyTools } from "./study-tools";
import { createScriptTools } from "./script-tools";
import { createDrawingTools } from "./drawing-tools";
import { createScreenerTools } from "./screener-tools";
import { createJournalTools } from "./journal-tools";
import { createSeriesTools } from "./series-tools";
import { createWatchlistTools } from "./watchlist-tools";
import { createAlertTools } from "./alert-tools";
import { createCommunityTools } from "./community-tools";
import { createFilingsTools } from "./filings-tools";
import { createNotesTools } from "./notes-tools";
import { DEV_TOOLS, createDevTools } from "./dev-tools";
import { createLayoutTools } from "./layout-tools";
import { createViewTools } from "./view-tools";

export function createAgentTools(host: AgentHost): AgentTool[] {
  const { pane, tab, drawingKey } = focusedChart(host);
  const tools: AgentTool[] = [
    // ── Chart ──────────────────────────────────────────────────────────
    ...createChartTools(host),
    // ── Indicators and strategies ──────────────────────────────────────
    ...createStudyTools(host),
    // ── Scripts ────────────────────────────────────────────────────────
    ...createScriptTools(host),
    // ── Drawings ───────────────────────────────────────────────────────
    ...createDrawingTools(host),
    // ── What the chart shows, the window's panels ──────────────────────
    ...createViewTools({ studies: () => pane().indicators, isStrategy: (id) => isStrategyId(typeIdOf(id)), paneIndex: () => tab().activePane }),
    // ── Screener ───────────────────────────────────────────────────────
    ...createScreenerTools(),
    // ── Trade journal ──────────────────────────────────────────────────
    ...createJournalTools(),
    // ── Imported series ────────────────────────────────────────────────
    ...createSeriesTools(),
    // ── Watchlists ─────────────────────────────────────────────────────
    ...createWatchlistTools(),
    // ── Alerts ─────────────────────────────────────────────────────────
    ...createAlertTools(() => ({ symbol: pane().symbol, interval: pane().interval, session: pane().session, drawings: () => host.drawings.drawingsFor(drawingKey()) })),
    // ── Layouts and tabs ───────────────────────────────────────────────
    ...createLayoutTools({ tabs: host.tabs, layouts: host.layouts }),
    // ── Community (read only) ──────────────────────────────────────────
    ...createCommunityTools(),
    // ── Company fundamentals and filings (read only) ───────────────────
    ...createFilingsTools(() => pane().symbol),
    // ── Symbol notes ───────────────────────────────────────────────────
    ...createNotesTools(() => pane().symbol),
    ...(DEV_TOOLS ? createDevTools() : []),
  ];
  return tools;
}
