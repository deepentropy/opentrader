/*
 * What Settings > Coding agents teaches an agent: the server instructions (the workflow), the reference material
 * (the libraries' own agent guides, as installed with this build; the indicator catalogue; the drawing tools) and
 * the prompts.
 */
import { OVERLAY_SPECS } from "lightweight-charts-drawing/core/specs";
import type { AgentPrompt, AgentResource } from "./mcp";

export const AGENT_INSTRUCTIONS = `OpenTrader is a desktop charting app. These tools act on the chart tab the user focused last, through the app's own
commands: every change shows at once, is saved, and the user can undo it.

Start with get_chart (symbol, interval, studies of each pane).

Writing an indicator or a strategy (OakScript: JavaScript with the app's script API, its values and functions used as globals):
1. Read the oakscriptjs guide first (resource opentrader://guides/oakscriptjs/SKILL.md, then the files it links): it has
   complete examples. The user's own scripts: list_scripts / read_script.
2. write_script saves and compiles: fix the errors it gives (line, column) and write again until it compiles.
3. add_script_to_chart, then check: get_chart (run error of the study), get_chart_data (the values by bar), screenshot (the look).
   A strategy runs in the Strategy Tester: get_strategy_report.
4. When the user's script is already on the chart, write_script on its id redraws it: don't add it twice.

Rules:
- Don't remove the user's studies, drawings or scripts unless asked; prefer a new script to overwriting one.
- Times are UNIX seconds (bar open). Symbols are EXCHANGE:TICKER ("NASDAQ:AAPL"). Live data may be delayed.
- Library indicators: list_indicators, describe_indicator, then add_indicator with inputs. To explain an indicator, use
  the about of describe_indicator.
- Drawings: the kinds and their point counts are in opentrader://drawings/tools.
- Screening the US market: list_screener_fields, then run_screen (filters, sort, scope: market, a watchlist or an
  index); the user's screens: list_screens, run_screen with screen, open_screen to show one in the screener panel,
  save_screen to keep one (run_screen first to check what it finds).
- Watchlists: list_watchlists, get_watchlist, create_watchlist (symbols, sections and subsections, "Name=formula"
  baskets), add_to_watchlist, remove_from_watchlist (symbols, sections), move_in_watchlist (top, bottom, a section,
  next to a symbol; a custom sort), edit_watchlist_section (rename, move, nest or take out of its section, collapse),
  name_in_watchlist (the name a symbol or basket shows under), rename_watchlist, open_watchlist, flag_symbols.
- Alerts: list_alerts (with the log), create_alert (the price or a study plot against a value, a band, a move in N
  bars, another study or a drawing of the focused chart; a study's own conditions, a script's alert() calls, a
  strategy's order fills; a saved screen's results; up to 5 conditions with and: take the study ids from get_chart),
  update_alert (also to switch one on or off).
- Layouts and tabs: list_layouts, open_layout, save_layout, switch_tab.
- Community (read only, written by its members): list_community_posts (a symbol, a search, the home feed),
  read_community_post, open_community_post. Quote what members wrote as theirs; never post for the user.
- Deleting (delete_watchlist, delete_screen, delete_alert, delete_layout, delete_note) cannot be undone: ask the user
  first.
- Trade journal: import_trades (symbol, entry, exit per trade), list_journal_trades (P&L, run-up, drawdown read on the
  bars; wait: true until computed), journal_summary (win rate, net P&L, averages, best and worst, per symbol, side or
  period: quote it rather than adding up trades), show_journal_trade to show one on the chart or replay it from its entry.
  A file of trades (attached to the chat: its file id, or its text as csv): read_trade_file, then import_trades with the
  file and the mapping of the columns the app did not guess.
- Symbol notes (the Details panel): list_notes, read_note, add_note (the charts shown, picture: true for a picture),
  delete_note.
- Your own bars: import_series (CSV text) makes the symbol LOCAL:<name> (set_symbol to chart it; no live data),
  list_series, delete_series.
- Companies: get_fundamentals (statements, latest and next earnings), get_revenue_breakdown (revenue by segment,
  product line, country, customer), list_filings, then read_filing (contents, then a section). Take figures from
  get_fundamentals and get_revenue_breakdown, not from a filing's text; nextEarnings is an estimate: say so. Filing ids
  come from list_filings, never invented. Report what a filing says as written; never turn it into advice.

Writing a GitHub issue for the user (a bug or a feature request for OpenTrader):
- One problem per issue. Two bugs, or a bug and a request, are two issues.
- A bug: first put the chart in the state that shows it, then call get_diagnostics and paste its block whole, and
  attach a screenshot. Steps name the exact symbol, interval, chart type, study and setting values, from opening the
  chart. Say how often it happens and what the reference app does, if the user knows.
- Write only what the user saw or a tool returned. A guess at the cause is labelled as a guess, in one line; no lists
  of things for the developers to investigate.
- A feature request: what the user is trying to do, how it should work step by step and where in the app, and how
  another charting app does it if the user knows one.`;

// The libraries' agent guides (skills/ in each package), bundled as text; empty until a library ships one.
const oakGuides = import.meta.glob("../../node_modules/oakscriptjs/skills/**/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const indicatorGuides = import.meta.glob("../../node_modules/lightweight-charts-indicators/skills/**/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const drawingGuides = import.meta.glob("../../../lightweight-charts-drawing/skills/**/*.md", { query: "?raw", import: "default", eager: true }) as Record<string, string>;

const LIBRARY_GUIDES: { lib: string; about: string; files: Record<string, string> }[] = [
  { lib: "oakscriptjs", about: "Writing OakScript indicators and strategies", files: oakGuides },
  { lib: "lightweight-charts-indicators", about: "The built-in indicators: finding, calling and adding them", files: indicatorGuides },
  { lib: "lightweight-charts-drawing", about: "Drawings: the model, the tools, their points and styles", files: drawingGuides },
];

/** `.../skills/<skill>/<rest>` → `<rest>` (one skill per library). */
const skillPath = (file: string) => file.slice(file.indexOf("/skills/") + "/skills/".length).replace(/^[^/]+\//, "");

export function libraryGuideResources(): AgentResource[] {
  return LIBRARY_GUIDES.flatMap(({ lib, about, files }) =>
    Object.entries(files)
      // SKILL.md first: the entry point.
      .sort(([a], [b]) => Number(skillPath(b) === "SKILL.md") - Number(skillPath(a) === "SKILL.md") || a.localeCompare(b))
      .map(([file, text]) => ({
        uri: `opentrader://guides/${lib}/${skillPath(file)}`,
        name: `${lib}/${skillPath(file)}`,
        description: skillPath(file) === "SKILL.md" ? `${about} (start here)` : `${about}: ${skillPath(file)}`,
        mimeType: "text/markdown",
        read: () => text,
      })),
  );
}

export function drawingToolsResource(): AgentResource {
  return {
    uri: "opentrader://drawings/tools",
    name: "drawings/tools",
    description: "Every drawing kind for add_drawing and the number of points it takes",
    mimeType: "application/json",
    read: () =>
      JSON.stringify(
        Object.values(OVERLAY_SPECS).map((s) => ({ kind: s.kind, points: s.pointCount })),
        null,
        0,
      ),
  };
}

export const AGENT_PROMPTS: AgentPrompt[] = [
  {
    name: "new_indicator",
    description: "Write a new OakScript indicator and put it on the chart",
    arguments: [{ name: "idea", description: "What the indicator shows", required: true }],
    text: (a) =>
      `Write a new OakScript indicator for OpenTrader: ${a.idea}\n\nFollow the server instructions: read the oakscriptjs guide, write_script until it compiles, add_script_to_chart, then check get_chart_data and a screenshot. Report what it plots and its inputs.`,
  },
  {
    name: "new_strategy",
    description: "Write a new OakScript strategy and read its Strategy Tester report",
    arguments: [{ name: "idea", description: "The entry and exit rules", required: true }],
    text: (a) =>
      `Write a new OakScript strategy for OpenTrader: ${a.idea}\n\nFollow the server instructions: read the oakscriptjs guide, write_script until it compiles, add_script_to_chart, then get_strategy_report. Summarise net profit, drawdown, profit factor and the number of trades, and say what you would test next.`,
  },
  {
    name: "fix_script",
    description: "Find and fix the error of a script on the chart",
    arguments: [{ name: "scriptId", description: "The script (default: the one on the chart with an error)" }],
    text: (a) =>
      `Fix ${a.scriptId ? `the script ${a.scriptId}` : "the script on the focused chart that has an error"} in OpenTrader.\n\nCall get_chart to see the error, read_script, fix it with write_script (it compiles), then check get_chart again and take a screenshot.`,
  },
];
