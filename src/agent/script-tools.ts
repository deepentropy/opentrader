/*
 * The script tools (OakScript editor): the user's and the plugins' scripts, reading, writing and compiling one, and
 * putting it on the focused chart.
 */
import { emitAppEvent } from "../data/app-events";
import * as scripts from "../data/oakscript-store";
import { isPluginScriptId, isPluginStrategy, pluginScriptList } from "../data/plugin-scripts";
import { notifyUserStrategyCompiled, userStrategyId } from "../window/chart/indicators/strategy-entries";
import { typeIdOf } from "../data/studies/study-id";
import { notifyScriptCompiled, userIndicatorId, userScriptErrors } from "../window/chart/indicators/user-scripts";
import { OakEngineError, getOakEngine, type OakCompiledMeta } from "../window/oakscript/engine";
import { str } from "./args";
import { focusedChart, sleep, type AgentHost } from "./focused-chart";
import { AgentError, type AgentTool } from "./mcp";
import { describeInputs } from "./study-tools";
import { locateSyntaxError } from "./syntax";

function compileError(e: unknown): { message: string; line?: number; column?: number } {
  if (e instanceof OakEngineError) return { message: e.detail.message, line: e.detail.line, column: e.detail.col };
  return { message: e instanceof Error ? e.message : String(e) };
}

function metaSummary(meta: OakCompiledMeta) {
  return {
    kind: meta.strategy ? "strategy" : "indicator",
    title: meta.title,
    overlay: meta.overlay,
    inputs: describeInputs(meta.inputConfig),
    plots: (meta.plotConfig ?? []).map((p) => {
      const c = p as Record<string, unknown>;
      return { id: c.id, title: c.title };
    }),
  };
}

export function createScriptTools(host: AgentHost): AgentTool[] {
  const { pane, addStudy } = focusedChart(host);
  /** Compile a saved script and tell the charts and the editor (as a save in the editor does). */
  async function compile(scriptId: string) {
    const script = scripts.loadScript(scriptId);
    if (!script) throw new AgentError(`No script "${scriptId}". Call list_scripts.`);
    try {
      const meta = await getOakEngine().compile(scriptId, script.source);
      notifyScriptCompiled(scriptId, meta);
      notifyUserStrategyCompiled(scriptId, meta);
      return { scriptId, name: script.name, compiled: true as const, ...metaSummary(meta) };
    } catch (e) {
      const error: { message: string; line?: number; column?: number; syntax?: string } = compileError(e);
      // A syntax error comes without its place: the editor's JavaScript service finds it.
      if (error.line === undefined) {
        const place = await locateSyntaxError(script.source).catch(() => null);
        if (place) Object.assign(error, { line: place.line, column: place.column, syntax: place.message });
      }
      return { scriptId, name: script.name, compiled: false as const, error };
    }
  }

  return [
    {
      name: "list_scripts",
      title: "List scripts",
      description:
        "The scripts (OakScript editor): the user's own (group \"mine\") and the data plugins' (group \"plugin: <name>\", read-only: write_script refuses them, copy the source into a new script to change one). Each with id, name, indicator or strategy, and whether the focused chart shows it.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      run: async () => {
        const on = new Set(pane().indicators.map(typeIdOf));
        const onChart = (id: string) => on.has(userIndicatorId(id)) || on.has(userStrategyId(id));
        const mine = scripts.listScripts().map((s) => {
          const meta = scripts.loadScript(s.id)?.meta;
          return {
            id: s.id,
            name: s.name,
            group: "mine",
            kind: meta ? (meta.strategy ? "strategy" : "indicator") : "not compiled",
            onChart: onChart(s.id),
          };
        });
        const plugins = pluginScriptList().map((s) => ({
          id: s.id,
          name: s.name,
          group: `plugin: ${s.pluginName}`,
          readOnly: true,
          kind: isPluginStrategy(s.id) ? "strategy" : "indicator",
          onChart: onChart(s.id),
        }));
        return [...mine, ...plugins];
      },
    },
    {
      name: "read_script",
      title: "Read script",
      description: "The source of a script.",
      inputSchema: { type: "object", properties: { scriptId: { type: "string" } }, required: ["scriptId"] },
      annotations: { readOnlyHint: true },
      run: async (args) => {
        const s = scripts.loadScript(str(args, "scriptId"));
        if (!s) throw new AgentError("No such script. Call list_scripts.");
        return { id: s.id, name: s.name, source: s.source };
      },
    },
    {
      name: "write_script",
      title: "Write script",
      description:
        "Save a script's source (a new script without scriptId) and compile it. Gives the compile result: its inputs and plots, or the error with line and column to fix. A chart showing the script redraws it.",
      inputSchema: {
        type: "object",
        properties: {
          scriptId: { type: "string", description: "Script to overwrite. Absent: a new script." },
          name: { type: "string", description: "Script name (new script, or rename)." },
          source: { type: "string", description: "The whole script source." },
        },
        required: ["source"],
      },
      run: async (args) => {
        const source = args.source;
        if (typeof source !== "string" || !source.trim()) throw new AgentError('"source" is required.');
        const name = str(args, "name", false);
        let id = str(args, "scriptId", false);
        if (id) {
          if (isPluginScriptId(id)) throw new AgentError(`"${id}" is a plugin's script, read-only. Omit scriptId to save the source as a new script.`);
          if (!scripts.loadScript(id)) throw new AgentError(`No script "${id}". Call list_scripts, or omit scriptId for a new one.`);
          scripts.saveSource(id, source);
          if (name) scripts.renameScript(id, name);
        } else {
          id = scripts.createScript(name || undefined, source).id;
        }
        // An open editor shows the new text.
        emitAppEvent("oakscript-source-changed", { scriptId: id, source });
        return compile(id);
      },
    },
    {
      name: "compile_script",
      title: "Compile script",
      description: "Compile a saved script: its inputs and plots, or the error with line and column.",
      inputSchema: { type: "object", properties: { scriptId: { type: "string" } }, required: ["scriptId"] },
      run: async (args) => compile(str(args, "scriptId")),
    },
    {
      name: "add_script_to_chart",
      title: "Add script to chart",
      description:
        "Add a script to the focused chart (an indicator, or a strategy that then runs in the Strategy Tester). Compiles it first when needed. Gives the study id; check its values with get_chart_data and errors with get_chart.",
      inputSchema: { type: "object", properties: { scriptId: { type: "string" } }, required: ["scriptId"] },
      run: async (args) => {
        const scriptId = str(args, "scriptId");
        const compiled = await compile(scriptId);
        if (!compiled.compiled) return compiled;
        const studyId = addStudy(compiled.kind === "strategy" ? userStrategyId(scriptId) : userIndicatorId(scriptId));
        // A run error shows on the chart: give it when the first run fails.
        await sleep(500);
        const errors = userScriptErrors(scriptId);
        return { studyId, kind: compiled.kind, ...(errors.length ? { runError: errors[0] } : {}) };
      },
    },
  ];
}
