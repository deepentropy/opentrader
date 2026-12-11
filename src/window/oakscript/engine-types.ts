/*
 * Message protocol between the OakScript engine host (engine.ts, main thread)
 * and the execution worker (oakscript-worker.ts). Everything crossing the
 * boundary is plain structured-cloneable data.
 */

/** Bar shape the worker feeds to `calculate` — oakscriptjs `Bar` (time in
 *  UNIX seconds, same as the app's `Candle`). */
export type OakBar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

/** A script failure, mapped back to user-source coordinates when the runtime
 *  exposed them (blob stack frames keep the original line numbers — the
 *  import rewrite preserves line structure). */
import type { ChartContext } from "oakscriptjs/script";
import type { BacktestReport, StrategyProperties } from "../../backtester/types";
import type { IntrabarsRef } from "../../backtester/worker-types";
import type { OtherSymbolData } from "../../backtester/oakscript";
import type { LiveReply, LiveRequest } from "../../backtester/live-runs";

export type OakScriptError = {
  message: string;
  line?: number;
  col?: number;
  /** The run needs bars of other symbols the host did not give (`request.security` of another ticker): load
   *  them and run again with {@link OakSymbolData}. */
  missing?: { symbol: string; timeframe: string; events?: boolean }[];
};

/** Bars of other symbols for `request.security` (keyed `symbol|timeframe` as the script asks) and the calendar
 *  and properties of each symbol. */
export type OakSymbolData = OtherSymbolData;

/** Declarative surface of a compiled script (the lightweight-charts-indicators
 *  convention), echoed back so the host can render legend/inputs without
 *  another round trip. Configs are passed through untyped — the chart layer
 *  owns their validation (phase 6). */
export type OakCompiledMeta = {
  title: string;
  shortTitle?: string;
  overlay: boolean;
  inputConfig?: unknown[];
  plotConfig?: unknown[];
  hlineConfig?: unknown[];
  fillConfig?: unknown[];
  // Tier 1 visual declarations (oakscriptjs 0.5.0): plotshape/plotchar and
  // bgcolor/barcolor config. Per-bar data rides on the run result; these carry
  // only the declarations (for legend/settings).
  shapeConfig?: unknown[];
  barColorConfig?: unknown[];
  /** plotarrow declarations (colors, min / max heights); the arrows ride in the run result. */
  arrowConfig?: unknown[];
  /** plotcandle / plotbar declarations (oakscriptjs CandleConfig): title, colours. */
  candleConfig?: unknown[];
  /** Markers that are not in shapeConfig are drawings of this kind (built-in sources copied as scripts). */
  markerDrawing?: string;
  /** The kinds of drawing objects the script creates (label, line, box, linefill, polyline, table). */
  drawingKinds?: string[];
  /** The plot / plotshape / plotchar / plotarrow / plotcandle / plotbar declarations in the script's order (kind, id
   *  in its config, title): alert messages number the outputs this way. */
  outputs?: { kind: "plot" | "shape" | "char" | "arrow" | "candle" | "bar"; id: string; title?: string }[];
  defaultInputs?: Record<string, unknown>;
  /** strategy() properties (oakscriptjs StrategyProperties) when the script
   *  declares a strategy: it then runs in the Strategy Tester. */
  strategy?: Record<string, unknown>;
  /** alertcondition() declarations of an indicator (id, title, default message): conditions an alert can watch; the
   *  run result's `alerts` gives the bars on which each one is true. */
  alertConditions?: { id: string; title: string; message?: string }[];
  /** The indicator calls alert(): an alert can watch "Any alert() function call"; the run result's `alertCalls`
   *  gives the calls (bar time, message, frequency). */
  hasAlertFunction?: boolean;
  /** The script reads the visible range of the chart: calculated again when the user scrolls or zooms. */
  usesVisibleRange?: boolean;
  /** The price scale the declaration gives (indicator / strategy `scale`): the study is put there unless the user
   *  pinned it elsewhere. */
  scale?: "left" | "right" | "none";
  /** The declaration's `scale_margins`, in fractions of the pane's height: the margins of the study's scale when it
   *  is on no scale over the series (a side not given: the pane's). */
  scaleMargins?: { top?: number; bottom?: number };
};

/** A backtest failure: a script error, or a strategy runtime error (Pine
 *  code such as RE10141, with the bar it stopped on). */
export type OakBacktestError = OakScriptError & { code?: string; bar?: number };

/** Profiler mode (#312): the time of each statement of a script over its runs, in µs. `lines`: the first line of a
 *  statement, and its last one when it is a code block (a loop, an if, a statement with a callback); `invocations`: how
 *  many times it ran. `total`: the time of the runs. */
export type OakProfile = {
  total: number;
  lines: { lines: [number] | [number, number]; invocations: number; time: number }[];
};

export type OakRequest =
  /** `profile`: compile it with the timers of profiler mode; its runs reply with their profile. */
  | { id: number; type: "compile"; scriptId: string; source: string; profile?: boolean }
  | {
      id: number;
      type: "run";
      scriptId: string;
      bars: OakBar[];
      inputs?: Record<string, unknown>;
      chart?: ChartContext;
      symbols?: OakSymbolData;
      sources?: OakSourceData;
      /** A study on a chart: the worker keeps its run, `bars` are the bars from `live.from` (see live-runs.ts). */
      live?: LiveRequest;
      /** The chart's daily and longer bars: the worker puts them at the session open as scripts read them, and the
       *  result back on the chart's times. */
      restamp?: boolean;
    }
  | {
      id: number;
      type: "backtest";
      scriptId: string;
      bars: OakBar[];
      inputs?: Record<string, unknown>;
      /** Overrides of the script's strategy() properties. */
      properties?: Partial<StrategyProperties>;
      /** Chart context (timeframe, session...). */
      chart?: ChartContext;
      /** The chart shows Heikin Ashi bars of `bars`. */
      heikinAshi?: boolean;
      /** Bar magnifier series. */
      intrabars?: IntrabarsRef;
      /** Bars of other symbols the script reads. */
      symbols?: OakSymbolData;
      /** A strategy on a chart: the worker keeps its run, `bars` are the bars from `live.from` (see live-runs.ts). */
      live?: LiveRequest;
    };

export type OakResponse =
  | { id: number; type: "compile"; ok: true; meta: OakCompiledMeta }
  | { id: number; type: "compile"; ok: false; error: OakScriptError }
  | { id: number; type: "run"; ok: true; result: unknown; live?: LiveReply; profile?: OakProfile }
  | { id: number; type: "run"; ok: false; error: OakScriptError }
  | { id: number; type: "backtest"; ok: true; report: BacktestReport; visuals?: unknown; live?: LiveReply; profile?: OakProfile }
  | { id: number; type: "backtest"; ok: false; error: OakBacktestError }
  /** A live request counts on bars the worker no longer has (a new worker, a run dropped): send them all again. */
  | { id: number; type: "run" | "backtest"; ok: false; resend: true; error: OakScriptError };

/** Values of the sources a script's source inputs name besides the bar fields (study on study), by input value,
 *  aligned with the bars of the run. */
export type OakSourceData = Record<string, number[]>;
