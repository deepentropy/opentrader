/*
 * oakscript-worker — executes user OakScript indicators off the main thread.
 *
 * The worker bundles oakscriptjs (vite builds ?worker entries as separate
 * chunks) and exposes it to user code through a generated ES-module shim: the
 * user source's `import ... from "oakscriptjs"` specifiers are rewritten to a
 * blob URL whose module re-exports every oakscriptjs binding from
 * globalThis.__oakscriptjs. The rewrite only touches the specifier string, so
 * user line/column numbers survive into runtime stack traces.
 *
 * Each compile imports the source as a real ES module via a blob URL — full
 * syntax (import/export) with no transpile step. A compiled module is cached
 * per scriptId for `run` requests. The host side (engine.ts) owns the
 * watchdog: a hung compile/run gets the whole worker terminated.
 */
import * as oak from "oakscriptjs";
import { setSourceResolver } from "oakscriptjs";
import * as oakScript from "oakscriptjs/script";
// The helpers a built-in indicator's source imports (chart context, higher timeframes, other symbols): a copy of a
// built-in runs as a user script with the same module.
import * as indicatorHelpers from "lightweight-charts-indicators/helpers";
import type { OakCompiledMeta, OakRequest, OakResponse, OakScriptError } from "./engine-types";
import { isConventionStyle, readsVisibleRange, SCRIPT_LINE_OFFSET, syntaxErrorPlace, wrapScriptStyle } from "./script-transform";
import { StrategyRuntimeError } from "../../backtester/broker";
import { BrokerEngine, brokerProperties, chartWithSymbols, DECLARATION_CHART, drawnResult } from "../../backtester/oakscript";
import { DEFAULT_SYMBOL } from "../../backtester/types";
import { KeptRuns, type KeptStrategy } from "../../backtester/live-runs";
import { runScriptRequest } from "../../backtester/script-request";
import { updateLiveScript, type Compiled, type LiveScript, type UserModule } from "./live-script";
import { instrumentSource } from "./profiler/instrument";
import { ProfileCollector } from "./profiler/collect";

const ctx = self as unknown as {
  postMessage(message: OakResponse): void;
  onmessage: ((e: MessageEvent<OakRequest>) => void) | null;
};

(globalThis as Record<string, unknown>).__oakscriptjs = oak;
(globalThis as Record<string, unknown>).__oakscript_script = oakScript;
(globalThis as Record<string, unknown>).__oakscript_helpers = indicatorHelpers;

// Every value the script API exports, made implicit globals (Pine has no
// imports). Injected as a module-scope import so a user's local `const close`
// simply shadows it, and names the user imports are left out of it (no
// redeclaration error). `executeScript` is host-only.
const SCRIPT_GLOBALS = Object.keys(oakScript as Record<string, unknown>).filter(
  (k) => k !== "default" && k !== "executeScript" && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k),
);

/** Blob module re-exporting every binding of `mod` from a worker global —
 *  how user code shares the worker's own oakscriptjs instance. */
function makeShim(mod: Record<string, unknown>, globalName: string): string {
  const names = Object.keys(mod).filter(
    (k) => k !== "default" && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k),
  );
  const body =
    `const m = globalThis.${globalName};\n` +
    names.map((n) => `export const ${n} = m[${JSON.stringify(n)}];`).join("\n");
  return URL.createObjectURL(new Blob([body], { type: "text/javascript" }));
}

let baseShimUrl: string | null = null;
let scriptShimUrl: string | null = null;
let helpersShimUrl: string | null = null;

/** Point the user's oakscriptjs / indicator helpers imports (static or dynamic) at the shims. */
function rewriteImports(source: string): string {
  return source.replace(
    /(from\s*|import\s*\(\s*)(["'])(oakscriptjs(?:\/script)?|lightweight-charts-indicators\/helpers)\2/g,
    (_m, pre: string, q: string, spec: string) => {
      const url =
        spec === "oakscriptjs/script"
          ? (scriptShimUrl ??= makeShim(oakScript as unknown as Record<string, unknown>, "__oakscript_script"))
          : spec === "oakscriptjs"
            ? (baseShimUrl ??= makeShim(oak as unknown as Record<string, unknown>, "__oakscriptjs"))
            : (helpersShimUrl ??= makeShim(indicatorHelpers as unknown as Record<string, unknown>, "__oakscript_helpers"));
      return `${pre}${q}${url}${q}`;
    },
  );
}

/** The first blob:...:line:col frame of a stack: the user module. Lazy body + lookahead so the URL's own colons
 *  (blob:http://host:port/) don't eat the trailing :line:col pair. */
function blobFrame(stack: string): { line: number; col: number } | undefined {
  const m = stack.match(/blob:[^\s)]+?:(\d+):(\d+)(?=[\s):]|$)/);
  return m ? { line: Number(m[1]), col: Number(m[2]) } : undefined;
}

/** Best-effort mapping of a thrown value to user-source coordinates.
 *  `lineOffset` subtracts the wrap transform's shift for script-style code. A syntax error's stack has no frame in
 *  the script: `source` (the user's own, when compiling) gives its place. */
function toScriptError(err: unknown, lineOffset = 0, source?: string): OakScriptError {
  const message = err instanceof Error ? err.message : String(err);
  const frame = blobFrame(err instanceof Error ? (err.stack ?? "") : "");
  if (frame) return { message, line: Math.max(1, frame.line - lineOffset), col: frame.col };
  const place = source !== undefined && err instanceof SyntaxError ? syntaxErrorPlace(source) : undefined;
  if (place) return { message, ...place };
  return { message };
}

/** The wrap transform's shift of the script being run: log.*() messages get the line in the script's own source. */
let runLineOffset = 0;
oakScript.setLogLineResolver((stack) => {
  const frame = blobFrame(stack);
  return frame ? Math.max(1, frame.line - runLineOffset) : undefined;
});

const compiled = new Map<string, Compiled>();
/** The margins a declaration gives (`scale_margins`, fractions of the pane), else undefined. */
function declaredMargins(m: unknown): OakCompiledMeta["scaleMargins"] {
  if (!m || typeof m !== "object") return undefined;
  const side = (v: unknown) => (typeof v === "number" && v >= 0 && v < 1 ? v : undefined);
  const top = side((m as { top?: unknown }).top);
  const bottom = side((m as { bottom?: unknown }).bottom);
  return top === undefined && bottom === undefined ? undefined : { top, bottom };
}

/** The runs of the studies and strategies on the charts, by script and run key (see live-runs.ts). */
const liveScripts = new KeptRuns<LiveScript>();
const liveStrategies = new KeptRuns<KeptStrategy | null>();
const liveKey = (scriptId: string, key: string) => `${scriptId}\n${key}`;

/** The reply to a live request whose bars the worker no longer has. */
function resend(id: number, type: "run" | "backtest"): OakResponse {
  return { id, type, ok: false, resend: true, error: { message: "The worker no longer has the bars of this run." } };
}

/** The meta of a calculate() module; `source`: its source (a module says whether it reads the visible range, as the
 *  built-ins do, else its source tells). */
function metaOf(mod: UserModule, source: string): OakCompiledMeta {
  const md = (mod.metadata ?? {}) as Record<string, unknown>;
  return {
    title: typeof md.title === "string" ? md.title : "Untitled",
    shortTitle: typeof md.shortTitle === "string" ? md.shortTitle : undefined,
    overlay: md.overlay !== false,
    inputConfig: Array.isArray(mod.inputConfig) ? mod.inputConfig : undefined,
    plotConfig: Array.isArray(mod.plotConfig) ? mod.plotConfig : undefined,
    hlineConfig: Array.isArray(mod.hlineConfig) ? mod.hlineConfig : undefined,
    fillConfig: Array.isArray(mod.fillConfig) ? mod.fillConfig : undefined,
    shapeConfig: Array.isArray(mod.shapeConfig) ? mod.shapeConfig : undefined,
    barColorConfig: Array.isArray(mod.barColorConfig) ? mod.barColorConfig : undefined,
    arrowConfig: Array.isArray(mod.arrowConfig) ? mod.arrowConfig : undefined,
    candleConfig: Array.isArray(mod.plotCandleConfig) ? mod.plotCandleConfig : undefined,
    markerDrawing: typeof mod.markerDrawing === "string" ? mod.markerDrawing : undefined,
    drawingKinds: Array.isArray(mod.drawingKinds) ? mod.drawingKinds : undefined,
    defaultInputs:
      mod.defaultInputs && typeof mod.defaultInputs === "object"
        ? (mod.defaultInputs as Record<string, unknown>)
        : undefined,
    hasAlertFunction: mod.hasAlertFunction === true || undefined,
    usesVisibleRange: (typeof mod.usesVisibleRange === "boolean" ? mod.usesVisibleRange : readsVisibleRange(source)) || undefined,
    scale: declaredScale(md.scale),
    scaleMargins: declaredMargins(md.scaleMargins),
  };
}

/** The price scale of a declaration (`scale.left`, `scale.right`, `scale.none`), else undefined. */
function declaredScale(scale: unknown): OakCompiledMeta["scale"] {
  return scale === "left" || scale === "right" || scale === "none" ? scale : undefined;
}

/** The source calls alert() (comments, strings and member calls such as `x.alert(` left out): known before any bar
 *  runs, as the compile step knows it (a call inside a bar loop does not run in the dry run). */
function callsAlert(source: string): boolean {
  // One pass, so that "//" in a string and quotes in a comment are read as such.
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|(["'`])(?:\\.|(?!\1)[^\\])*\1/g, " ");
  // No lookbehind: the macOS 12 WebView (Safari 15) rejects it, which failed every compile.
  return /(?:^|[^\w$.])alert\s*\(/.test(code);
}

/** ScriptRunResult (meta + configs) → the compile-response meta shape. `source`: the script's source. */
function scriptMetaOf(run: oakScript.ScriptRunResult, source: string): OakCompiledMeta {
  return {
    title: run.metadata.title,
    shortTitle: run.metadata.shortTitle,
    overlay: run.metadata.overlay,
    inputConfig: run.inputConfig,
    plotConfig: run.plotConfig,
    hlineConfig: run.hlineConfig.length ? run.hlineConfig : undefined,
    fillConfig: run.fillConfig.length ? run.fillConfig : undefined,
    shapeConfig: run.shapeConfig.length ? run.shapeConfig : undefined,
    barColorConfig: run.barColorConfig.length ? run.barColorConfig : undefined,
    arrowConfig: run.arrowConfig.length ? run.arrowConfig : undefined,
    candleConfig: run.candleConfig.length ? run.candleConfig : undefined,
    // Drawings made on the zero-bar run only (the kinds of a full run come with its result).
    drawingKinds: run.drawingKinds.length ? run.drawingKinds : undefined,
    // The outputs in declaration order (oakscriptjs with ScriptRunResult.outputs).
    outputs: (run as { outputs?: OakCompiledMeta["outputs"] }).outputs?.length ? (run as { outputs?: OakCompiledMeta["outputs"] }).outputs : undefined,
    defaultInputs: run.defaultInputs,
    strategy: run.strategyConfig as Record<string, unknown> | undefined,
    // A strategy's alerts are its orders, not conditions.
    alertConditions: !run.strategyConfig && run.alertConfig.length ? run.alertConfig : undefined,
    // A strategy's alert() calls: its conditions "Order fills and alert() function calls" and "alert() function
    // calls only".
    hasAlertFunction: run.hasAlertFunction || callsAlert(source) ? true : undefined,
    usesVisibleRange: run.usesVisibleRange || readsVisibleRange(source) || undefined,
    scale: declaredScale(run.metadata.scale),
    scaleMargins: declaredMargins(run.metadata.scaleMargins),
  };
}

/** The source with the timers of profiler mode, and their collector; a source that does not parse is compiled as it
 *  is (for the engine's own error). */
function profiled(source: string): { source: string; profile?: ProfileCollector } {
  try {
    const { code, spans } = instrumentSource(source);
    return { source: code, profile: new ProfileCollector(spans) };
  } catch {
    return { source };
  }
}

async function handleCompile(req: Extract<OakRequest, { type: "compile" }>): Promise<OakResponse> {
  const scriptStyle = !isConventionStyle(req.source);
  const { source: user, profile } = req.profile ? profiled(req.source) : { source: req.source };
  const source = scriptStyle ? wrapScriptStyle(user, SCRIPT_GLOBALS) : user;
  const lineOffset = scriptStyle ? SCRIPT_LINE_OFFSET : 0;
  const url = URL.createObjectURL(new Blob([rewriteImports(source)], { type: "text/javascript" }));
  try {
    // The top level of a calculate() module runs on import: its timers need their collector.
    const load = () => import(/* @vite-ignore */ url) as Promise<UserModule>;
    const mod = await (profile ? profile.measure(load) : load());
    if (scriptStyle) {
      if (typeof mod.__run !== "function") {
        return { id: req.id, type: "compile", ok: false, error: { message: "Script transform failed." } };
      }
      // Dry run on zero bars registers the declarations (metadata, inputs,
      // plots) without computing anything — Pine's compile step.
      // A strategy gets an engine on the same zero bars, so strategy.eachBar() runs (no bar).
      const run = mod.__run;
      const declare = () =>
        oakScript.executeScript(run, [], {}, DECLARATION_CHART, {
          strategyEngine: ({ properties }) => new BrokerEngine([], brokerProperties(properties), DEFAULT_SYMBOL),
        });
      const dry = profile ? profile.measure(declare) : declare();
      profile?.reset();
      compiled.set(req.scriptId, { kind: "script", run, profile });
      dropLiveRuns(req.scriptId);
      return { id: req.id, type: "compile", ok: true, meta: scriptMetaOf(dry, req.source) };
    }
    if (typeof mod.calculate !== "function") {
      return {
        id: req.id,
        type: "compile",
        ok: false,
        error: {
          message:
            'Script must export a function "calculate(bars, inputs, chart)" or use the oakscriptjs/script API.',
        },
      };
    }
    profile?.reset();
    compiled.set(req.scriptId, { kind: "convention", mod, profile });
    dropLiveRuns(req.scriptId);
    return { id: req.id, type: "compile", ok: true, meta: metaOf(mod, req.source) };
  } catch (err) {
    return { id: req.id, type: "compile", ok: false, error: toScriptError(err, lineOffset, req.source) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A script compiled again: the runs of the module before are not used again. */
function dropLiveRuns(scriptId: string): void {
  const prefix = liveKey(scriptId, "");
  liveScripts.dropWhere((k) => k.startsWith(prefix));
  liveStrategies.dropWhere((k) => k.startsWith(prefix));
}

function handleRun(req: Extract<OakRequest, { type: "run" }>): OakResponse {
  const entry = compiled.get(req.scriptId);
  if (!entry) {
    return {
      id: req.id,
      type: "run",
      ok: false,
      error: { message: "Script is not compiled — save it (or fix compile errors) first." },
    };
  }
  // Source inputs naming another source of the chart (study on study) read the values the chart sent.
  const sources = req.sources;
  setSourceResolver(sources ? (name) => sources[name] ?? null : null);
  runLineOffset = entry.kind === "script" ? SCRIPT_LINE_OFFSET : 0;
  try {
    return withProfile(entry, !req.live || req.live.from === 0, (): OakResponse => {
      if (req.live) {
        const live = { ...req.live, key: liveKey(req.scriptId, req.live.key) };
        const out = updateLiveScript(liveScripts, entry, { ...req, live });
        return out ? { id: req.id, type: "run", ok: true, result: out.result, live: out.live } : resend(req.id, "run");
      }
      if (entry.kind === "script") {
        const run = oakScript.executeScript(entry.run, req.bars as never[], req.inputs ?? {}, chartWithSymbols(req.chart, req.symbols));
        return { id: req.id, type: "run", ok: true, result: drawnResult(run) };
      }
      const result = entry.mod.calculate!(req.bars, req.inputs ?? {}, chartWithSymbols(req.chart, req.symbols));
      return { id: req.id, type: "run", ok: true, result };
    });
  } catch (err) {
    const error = toScriptError(err, entry.kind === "script" ? SCRIPT_LINE_OFFSET : 0);
    if (err instanceof oakScript.MissingSymbolDataError) error.missing = err.requests.map((r) => ({ symbol: r.symbol, timeframe: r.timeframe, ...(r.events ? { events: true } : {}) }));
    return { id: req.id, type: "run", ok: false, error };
  } finally {
    setSourceResolver(null);
  }
}

/** Runs a request of `entry`; in profiler mode, with its timers and the profile in the reply. `whole`: the run
 *  calculates all the bars (the profile starts again). */
function withProfile(entry: Compiled, whole: boolean, fn: () => OakResponse): OakResponse {
  const profile = entry.profile;
  if (!profile) return fn();
  if (whole) profile.reset();
  const res = profile.measure(fn);
  return res.ok && (res.type === "run" || res.type === "backtest") ? { ...res, profile: profile.snapshot() } : res;
}

/** Backtest of a compiled strategy script on the OpenTrader broker. */
function handleBacktest(req: Extract<OakRequest, { type: "backtest" }>): OakResponse {
  const entry = compiled.get(req.scriptId);
  if (!entry || entry.kind !== "script") {
    const message = entry
      ? "Only scripts written with the oakscriptjs/script API can declare a strategy."
      : "Script is not compiled — save it (or fix compile errors) first.";
    return { id: req.id, type: "backtest", ok: false, error: { message } };
  }
  runLineOffset = SCRIPT_LINE_OFFSET;
  try {
    return withProfile(entry, !req.live || req.live.from === 0, (): OakResponse => {
      const live = req.live && { ...req.live, key: liveKey(req.scriptId, req.live.key) };
      const out = runScriptRequest(liveStrategies, entry.run, { ...req, live });
      if (!out) return resend(req.id, "backtest");
      const { report, visuals } = out;
      if (!report) {
        return {
          id: req.id,
          type: "backtest",
          ok: false,
          error: { message: "The script must declare strategy() and run its logic in strategy.eachBar()." },
        };
      }
      return { id: req.id, type: "backtest", ok: true, report, visuals, ...(out.live ? { live: out.live } : {}) };
    });
  } catch (err) {
    if (err instanceof StrategyRuntimeError) {
      return { id: req.id, type: "backtest", ok: false, error: { message: err.message, code: err.code, bar: err.bar } };
    }
    const error = toScriptError(err, SCRIPT_LINE_OFFSET);
    if (err instanceof oakScript.MissingSymbolDataError) error.missing = err.requests.map((r) => ({ symbol: r.symbol, timeframe: r.timeframe, ...(r.events ? { events: true } : {}) }));
    return { id: req.id, type: "backtest", ok: false, error };
  }
}

ctx.onmessage = (e: MessageEvent<OakRequest>) => {
  const req = e.data;
  if (req.type === "compile") {
    void handleCompile(req).then((res) => ctx.postMessage(res));
  } else if (req.type === "backtest") {
    ctx.postMessage(handleBacktest(req));
  } else {
    ctx.postMessage(handleRun(req));
  }
};
