/*
 * The indicator and strategy tools: finding and explaining the built-in ones, the studies of the focused chart (add,
 * inputs, remove) and a strategy's Strategy Tester report.
 */
import * as scripts from "../data/oakscript-store";
import { isPluginStrategy, pluginScriptList } from "../data/plugin-scripts";
import { strategyTester } from "../data/strategy-tester-store";
import {
  CANDLESTICK_ROWS,
  COMMUNITY_ROWS,
  PROFILE_ROWS,
  STANDARD_ROWS,
  getIndicatorEntry,
  loadIndicatorLibrary,
} from "../window/chart/indicators/registry";
import {
  builtinStrategyRows,
  isStrategyId,
  strategyKeyOf,
  strategyRows,
  userStrategyId,
} from "../window/chart/indicators/strategy-entries";
import { typeIdOf } from "../data/studies/study-id";
import { userIndicatorId } from "../window/chart/indicators/user-scripts";
import { int, obj, str } from "./args";
import { focusedChart, waitFor, type AgentHost } from "./focused-chart";
import { AgentError, type AgentTool } from "./mcp";

/** The inputs of a registry entry, as an agent needs them. */
export function describeInputs(inputConfig: unknown[] | undefined) {
  return (inputConfig ?? []).map((c) => {
    const i = c as Record<string, unknown>;
    const out: Record<string, unknown> = { id: i.id, title: i.title, type: i.type, default: i.defval };
    for (const k of ["options", "optionsTitles", "min", "max", "step"]) if (i[k] !== undefined) out[k] = i[k];
    return out;
  });
}

export function createStudyTools(host: AgentHost): AgentTool[] {
  const { pane, tab, addStudy } = focusedChart(host);
  const requireStudy = (id: string) => {
    if (!pane().indicators.includes(id)) {
      throw new AgentError(`No study "${id}" on the focused chart. Its studies: ${pane().indicators.join(", ") || "none"}.`);
    }
  };

  /** Throws on input ids the study type does not have. */
  function checkInputs(id: string, inputs: Record<string, unknown>) {
    const known = new Set((getIndicatorEntry(id)?.inputConfig ?? []).map((c) => (c as { id: string }).id));
    const unknown = Object.keys(inputs).filter((k) => !known.has(k));
    if (unknown.length) throw new AgentError(`Unknown input(s) ${unknown.join(", ")}. Inputs: ${[...known].join(", ") || "none"}.`);
  }

  /** Set inputs of a study on the focused chart (one undo step, as the Settings dialog's Ok); the chart draws them
   *  from the saved settings. */
  function setInputs(studyId: string, inputs: Record<string, unknown>) {
    checkInputs(studyId, inputs);
    const t = tab();
    host.edits.patchStudyInputs(t.id, t.activePane, studyId, inputs);
  }

  return [
    {
      name: "list_indicators",
      title: "List indicators",
      description: "Find built-in indicators, strategies and the user's scripts by name or id. Gives ids for add_indicator.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: 'Words of the name or id ("rsi", "moving average"). Empty: all.' },
          limit: { type: "integer", description: "Default 50, max 500." },
        },
      },
      annotations: { readOnlyHint: true },
      run: async (args) => {
        await loadIndicatorLibrary();
        const words = str(args, "query", false).toLowerCase().split(/\s+/).filter(Boolean);
        const limit = int(args, "limit", 50, 500);
        const rows: { id: string; name: string; group: string }[] = [
          ...STANDARD_ROWS.map((r) => ({ id: r.id, name: r.name, group: "indicator" })),
          ...PROFILE_ROWS.map((r) => ({ id: r.id, name: r.name, group: "volume profile" })),
          ...CANDLESTICK_ROWS.map((r) => ({ id: r.id, name: r.name, group: "candlestick pattern" })),
          ...COMMUNITY_ROWS.map((r) => ({ id: r.id, name: r.name, group: "community indicator" })),
          ...builtinStrategyRows().map((r) => ({ id: r.id, name: r.name, group: "strategy" })),
          ...strategyRows().map((r) => ({ id: r.id, name: r.name, group: "community strategy" })),
          ...scripts.listScripts().map((s) => {
            const strategy = !!scripts.loadScript(s.id)?.meta?.strategy;
            return { id: strategy ? userStrategyId(s.id) : userIndicatorId(s.id), name: s.name, group: strategy ? "my strategy" : "my script" };
          }),
          ...pluginScriptList().map((s) => {
            const strategy = isPluginStrategy(s.id);
            return { id: strategy ? userStrategyId(s.id) : userIndicatorId(s.id), name: s.name, group: `${s.pluginName} ${strategy ? "strategy" : "script"}` };
          }),
        ].filter((r) => !r.id.startsWith("tool:"));
        const hits = rows.filter((r) => words.every((w) => r.name.toLowerCase().includes(w) || r.id.toLowerCase().includes(w)));
        return { total: hits.length, indicators: hits.slice(0, limit) };
      },
    },
    {
      name: "describe_indicator",
      title: "Describe indicator",
      description:
        "An indicator's or strategy's help text (about: what it computes, how to read it, its main inputs), inputs (id, type, default, options, range) " +
        "and outputs, by id from list_indicators. Explain an indicator from its about, not from memory.",
      inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
      annotations: { readOnlyHint: true },
      run: async (args) => {
        await loadIndicatorLibrary();
        const id = str(args, "id");
        const e = getIndicatorEntry(id);
        if (!e) throw new AgentError(`Unknown indicator "${id}". Call list_indicators.`);
        // The library's help texts load on the first explanation (about 700 kB).
        const { aboutIndicator } = await import("lightweight-charts-indicators/about");
        const about = aboutIndicator(typeIdOf(id)) ?? e.description;
        return {
          id: typeIdOf(id),
          name: e.name,
          overlay: e.overlay,
          strategy: isStrategyId(typeIdOf(id)),
          ...(about ? { about } : {}),
          inputs: describeInputs(e.inputConfig),
          plots: (e.plotConfig ?? []).map((p) => ({ id: p.id, title: p.title })),
        };
      },
    },
    {
      name: "add_indicator",
      title: "Add indicator",
      description: "Add an indicator or strategy to the focused chart (one more instance each call), optionally with inputs. Gives the study id.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Id from list_indicators." },
          inputs: { type: "object", description: "Input id → value (describe_indicator)." },
        },
        required: ["id"],
      },
      run: async (args) => {
        await loadIndicatorLibrary();
        const typeId = typeIdOf(str(args, "id"));
        if (!getIndicatorEntry(typeId)) throw new AgentError(`Unknown indicator "${typeId}". Call list_indicators.`);
        const inputs = obj(args, "inputs");
        if (inputs) checkInputs(typeId, inputs);
        const studyId = addStudy(typeId);
        if (inputs && Object.keys(inputs).length) setInputs(studyId, inputs);
        return { studyId };
      },
    },
    {
      name: "set_indicator_inputs",
      title: "Set indicator inputs",
      description: "Change inputs of a study on the focused chart (study id from get_chart). Other inputs keep their values.",
      inputSchema: {
        type: "object",
        properties: { studyId: { type: "string" }, inputs: { type: "object", description: "Input id → value." } },
        required: ["studyId", "inputs"],
      },
      run: async (args) => {
        await loadIndicatorLibrary();
        const studyId = str(args, "studyId");
        requireStudy(studyId);
        setInputs(studyId, obj(args, "inputs") ?? {});
        return { studyId, inputs: pane().indicatorSettings?.[studyId]?.inputs ?? {} };
      },
    },
    {
      name: "remove_indicator",
      title: "Remove indicator",
      description: "Remove a study from the focused chart (with the studies built on it). The user can undo it.",
      inputSchema: { type: "object", properties: { studyId: { type: "string" } }, required: ["studyId"] },
      annotations: { destructiveHint: true },
      run: async (args) => {
        const studyId = str(args, "studyId");
        requireStudy(studyId);
        const t = tab();
        host.edits.removeIndicatorFromPane(t.id, t.activePane, studyId);
        return { removed: studyId };
      },
    },
    {
      name: "get_strategy_report",
      title: "Get strategy report",
      description:
        "The Strategy Tester results of a strategy on the focused chart: performance (net profit, drawdown, profit factor, trades…) and the latest trades. Waits while it runs. Amounts are in the report currency; *Percent values are fractions (0.05 = 5%).",
      inputSchema: {
        type: "object",
        properties: {
          studyId: { type: "string", description: "Strategy study id (get_chart). Default: the chart's first strategy." },
          trades: { type: "integer", description: "Latest trades to include (default 20, max 500)." },
        },
      },
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const studyId = str(args, "studyId", false) || pane().indicators.find((id) => isStrategyId(typeIdOf(id)));
        if (!studyId) throw new AgentError("No strategy on the focused chart.");
        requireStudy(studyId);
        if (!isStrategyId(typeIdOf(studyId))) throw new AgentError(`"${studyId}" is not a strategy.`);
        const key = strategyKeyOf(studyId);
        const run = await waitFor(() => {
          const r = strategyTester.run(strategyTester.activeChartId(), key);
          return r && r.status !== "running" ? r : null;
        }, 60000);
        if (!run) throw new AgentError("The strategy has not finished running (the chart may still be loading).");
        if (run.status === "error" || !run.report) return { status: "error", error: run.error };
        const r = run.report;
        const trades = int(args, "trades", 20, 500);
        return {
          status: "done",
          bars: run.bars,
          currency: r.currency,
          range: { from: Math.floor(r.range.from / 1000), to: Math.floor(r.range.to / 1000) },
          performance: r.performance,
          totalTrades: r.trades.length,
          // Times in UNIX seconds, as everywhere else in these tools.
          latestTrades: r.trades.slice(-trades).map((t) => ({
            ...t,
            entry: { ...t.entry, time: Math.floor(t.entry.time / 1000) },
            exit: { ...t.exit, time: Math.floor(t.exit.time / 1000) },
          })),
        };
      },
    },
  ];
}
