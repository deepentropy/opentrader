/*
 * What the focused chart shows and which panel is open: the dates in view (as the Go to dialog's Custom range) and the
 * window's panels (the right rail's pages and toggles, the Strategy Tester under the chart).
 */
import { emitAppEvent, type AppEvents } from "../data/app-events";
import { screenerPanel } from "../data/screener-store";
import { strategyTester } from "../data/strategy-tester-store";
import { tradeJournal } from "../data/trade-journal";
import { setActiveRailTab, setOakPanelOpen } from "../window/shell/app-dialogs";
import { AgentError, type AgentTool } from "./mcp";

/** The panels open_panel shows, by the id agents use: what each does. */
export const PANELS: Record<string, { what: string; open: () => void }> = {
  watchlist: { what: "the watchlist and the symbol's details", open: () => setActiveRailTab("base") },
  alerts: { what: "the alerts and their log", open: () => setActiveRailTab("alerts") },
  object_tree: { what: "the chart's objects (studies, drawings) and the data window", open: () => setActiveRailTab("object_tree") },
  community: { what: "the community posts", open: () => setActiveRailTab("community") },
  screener: { what: "the stock screener", open: () => screenerPanel.setOpen(true) },
  trade_journal: { what: "the trade journal", open: () => tradeJournal.setOpen(true) },
  script_editor: { what: "the script editor (OakScript)", open: () => setOakPanelOpen(true) },
  strategy_tester: { what: "the Strategy Tester (a strategy's backtest report, under the chart)", open: () => strategyTester.setCollapsed(false) },
};

/** A time given as UNIX seconds (or milliseconds), or as a date "YYYY-MM-DD" (UTC midnight, "THH:MM" allowed). */
export function parseTime(v: unknown, key: string): number {
  if (typeof v === "number" && Number.isFinite(v)) return v > 1e11 ? Math.floor(v / 1000) : Math.floor(v);
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v)) {
    const ms = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(v) || v.length === 10 ? v : `${v}Z`);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  if (typeof v === "string" && /^\d+$/.test(v)) return parseTime(Number(v), key);
  throw new AgentError(`"${key}" must be UNIX seconds or a date "YYYY-MM-DD".`);
}

export type ViewHost = {
  /** The focused chart's study ids. */
  studies: () => string[];
  /** Whether a study id is a strategy's. */
  isStrategy: (id: string) => boolean;
  /** The chart index of the focused pane in its tab. */
  paneIndex: () => number;
};

export function createViewTools(host: ViewHost): AgentTool[] {
  return [
    {
      name: "set_visible_range",
      title: "Set visible range",
      description:
        'Show the dates from → to on the focused chart (as Go to > Custom range): older history loads when needed. from, to: UNIX seconds or "YYYY-MM-DD". Gives the first and last bars now in view.',
      inputSchema: {
        type: "object",
        properties: {
          from: { type: ["number", "string"], description: 'Start: UNIX seconds or "YYYY-MM-DD".' },
          to: { type: ["number", "string"], description: 'End: UNIX seconds or "YYYY-MM-DD". Default: now.' },
        },
        required: ["from"],
      },
      run: async (args) => {
        const from = parseTime(args.from, "from");
        const to = args.to === undefined || args.to === "" ? Math.floor(Date.now() / 1000) : parseTime(args.to, "to");
        if (to <= from) throw new AgentError(`"to" must come after "from".`);
        // The chart frames the range once its history reaches it (it may load older bars first). A chart still settling
        // after a symbol or interval change can drop the request: asked again once.
        let shown: { from: number; to: number } | undefined;
        for (let attempt = 0; attempt < 2; attempt++) {
          if (attempt) await new Promise((r) => setTimeout(r, 500));
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 20_000);
            emitAppEvent("chart-show-range", { from, to, done: () => (clearTimeout(timer), resolve()) });
          });
          const q: AppEvents["chart-view-query"] = { ranges: {} };
          emitAppEvent("chart-view-query", q);
          shown = q.ranges[host.paneIndex()];
          if (shown && shown.from <= to && shown.to >= from) break;
        }
        if (!shown) throw new AgentError("The chart has no bars to show yet: try again once it has loaded.");
        if (shown.from > to || shown.to < from) {
          throw new AgentError(`The chart has no bars between those dates (it shows ${shown.from} to ${shown.to}, UNIX seconds).`);
        }
        return {
          visible: shown,
          ...(shown.from > from + 86_400 ? { note: "The chart's history starts later than the date asked: it shows from its first bar." } : {}),
        };
      },
    },
    {
      name: "open_panel",
      title: "Open panel",
      description: `Show a panel of the window: ${Object.entries(PANELS)
        .map(([id, p]) => `${id} (${p.what})`)
        .join(", ")}.`,
      inputSchema: { type: "object", properties: { panel: { type: "string", enum: Object.keys(PANELS) } }, required: ["panel"] },
      run: async (args) => {
        const id = String(args.panel ?? "");
        const p = PANELS[id];
        if (!p) throw new AgentError(`Unknown panel "${id}". Panels: ${Object.keys(PANELS).join(", ")}.`);
        // The Strategy Tester shows under the chart while a strategy is on it.
        if (id === "strategy_tester" && !host.studies().some(host.isStrategy)) {
          throw new AgentError("No strategy on the focused chart: the Strategy Tester shows once one is added (add_indicator with a strategy id from list_indicators).");
        }
        p.open();
        return { opened: id };
      },
    },
  ];
}
