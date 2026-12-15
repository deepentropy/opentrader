/*
 * App errors in the usage statistics (event `app_error`): uncaught errors, unhandled promise
 * rejections, crashed workers and workers that did not start, so the failures nobody reports still show up. The listeners
 * start with the page; what happens before the statistics start (src/data/analytics.ts) waits in
 * a short buffer, and is dropped with the rest when statistics are off.
 *
 * A report holds the error's kind and type, its message and the top of its stack, cleaned:
 * quoted text (names, symbols, what the user wrote), e-mail addresses, the folders of file paths
 * and everything after a web address's host go, only the code's file names and lines stay.
 * A frame repeated deeper in the stack (a loop) is kept once. One report per distinct error and at most MAX_PER_RUN per run.
 * An uncaught error also carries the user's last few actions (`recent`): which control was pressed or which special key,
 * seconds before the error, and the window going to the background or back. Only the interface's names of the controls
 * (`data-name`, `aria-label`) are kept, never what the user typed: a stack that overflowed holds none of the app's code,
 * and what was done just before is then the only lead.
 *
 * The same cleaned errors, and the console's errors, are also kept in this window for a bug report (Settings > About >
 * Copy diagnostic info, the get_diagnostics agent tool): the last LOG_SIZE, whether statistics are on or off. They
 * never leave the computer unless the user pastes them.
 */

type Report = Record<string, string | number>;
type Send = (event: string, props: Report) => void;

const MAX_PER_RUN = 20;
const MAX_BUFFER = 10;
const STACK_FRAMES = 10;
/**
 * Frames an error keeps. The engine's default (10) holds only the framework's own frames when an effect loop
 * overflows the stack ("Maximum call stack size exceeded"); with more, the app code in the loop shows up.
 */
const STACK_TRACE_LIMIT = 50;
/** Actions kept for `recent`. */
const RECENT_ACTIONS = 8;

/** Browser noise with nothing to fix, and errors of other origins (their text is hidden). */
const IGNORED = [/ResizeObserver loop/, /^Script error\.?$/];
/** Browser extensions' scripts, on the web version. */
const FOREIGN = /^(chrome|moz|safari)(-web)?-extension:/;

let send: Send | null = null;
const buffer: Report[] = [];
const seen = new Set<string>();
let reported = 0;

const LOG_SIZE = 10;
/** An error of this run, for a bug report: when it last happened and how many times. */
export type LoggedError = { at: number; kind: string; text: string; count: number };
const log: LoggedError[] = [];

function remember(kind: string, text: string): void {
  const same = log.findIndex((e) => e.kind === kind && e.text === text);
  const entry = same >= 0 ? log.splice(same, 1)[0] : { at: 0, kind, text, count: 0 };
  entry.at = Date.now();
  entry.count++;
  log.push(entry);
  if (log.length > LOG_SIZE) log.shift();
}

/** The user's last actions: what, and when (ms since page start). */
const actions: { at: number; what: string }[] = [];

function noteAction(what: string): void {
  actions.push({ at: performance.now(), what });
  if (actions.length > RECENT_ACTIONS) actions.shift();
}

/** The control an event hit, by its interface name: the nearest `data-name`, else `aria-label`, else its tag. */
export function controlName(target: EventTarget | null): string {
  const el = target && typeof (target as Element).closest === "function" ? (target as Element) : null;
  if (!el) return "page";
  const named = el.closest("[data-name], [aria-label]");
  const name = named?.getAttribute("data-name") || named?.getAttribute("aria-label");
  if (name) return cleanText(name, 40);
  const tag = el.tagName.toLowerCase();
  return tag === "canvas" ? "chart" : tag;
}

/** Keys worth naming: the ones that act (Escape, Enter, Delete…) and shortcuts. A plain character is only "type". */
export function keyName(e: KeyboardEvent): string {
  const mods = `${e.ctrlKey ? "Ctrl+" : ""}${e.metaKey ? "Meta+" : ""}${e.altKey ? "Alt+" : ""}`;
  if (e.key.length === 1) return mods ? `${mods}${e.key.toUpperCase()}` : "type";
  return `${mods}${e.shiftKey ? "Shift+" : ""}${e.key}`;
}

/** The last actions, oldest first, with how long before `now` each happened: "12s press Add symbol; 3s key Escape". */
export function recentActions(now = performance.now()): string {
  return actions.map((a) => `${Math.max(0, Math.round((now - a.at) / 1000))}s ${a.what}`).join("; ");
}

/** The last errors of this run, oldest first. */
export const recentErrors = (): LoggedError[] => log.map((e) => ({ ...e }));

/** An address: the file name for the app's code, the host alone for anything else. */
function cleanAddress(url: string): string {
  const bare = url.replace(/[?#].*$/, "");
  const file = /^(.*\/)?([^/]+\.(?:m?js|ts|tsx|wasm))(:\d+(?::\d+)?)?$/.exec(bare);
  if (file) return file[2] + (file[3] ?? "");
  const host = /^[a-z-]+:\/\/([^/?#]+)/i.exec(url);
  return host ? `${host[1]}/…` : "…";
}

/** Text of an error with nothing personal left in it (see the top of the file). */
export function cleanText(text: string, max = 300): string {
  return text
    // Addresses first, before the code's addresses become file names: a macOS / Linux frame "fn@index-x.js:2:9" reads as one.
    .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "…@…")
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s)'"`]+/gi, cleanAddress)
    // The property a TypeError names ("Cannot read properties of undefined (reading 'time')") is code, kept.
    .replace(/(\((?:reading|setting) )?(["'`])([^"'`\n]{1,200})\2/g, (_m, prop: string | undefined, q: string, inner: string) =>
      prop && /^[\w$]{1,60}$/.test(inner) ? `${prop}${q}${inner}${q}` : `${prop ?? ""}${q}…${q}`)
    .replace(/(?:\b[A-Za-z]:)?(?:[\\/][^\\/\s:)'"`]+)+[\\/]([^\\/\s:)'"`]+)/g, (_m, last: string) => `…/${last}`)
    .slice(0, max);
}

/** The first distinct frames of a stack, cleaned, one per line: a loop's frames once each, so what runs it shows too. */
function cleanStack(stack: string | undefined): string {
  if (!stack) return "";
  const frames = new Set<string>();
  for (const line of stack.split("\n")) {
    const l = line.trim();
    if (!/^at |@/.test(l)) continue;
    frames.add(cleanText(l, 160));
    if (frames.size >= STACK_FRAMES) break;
  }
  return [...frames].join("\n");
}

function deliver(report: Report): void {
  if (send) send("app_error", report);
  else if (buffer.length < MAX_BUFFER) buffer.push(report);
}

/**
 * Report one error. `kind`: uncaught, rejection, worker. `where` names the part of the app
 * (a worker), `source` the code file when the error event gives one.
 */
export function reportError(kind: string, error: unknown, at: { where?: string; source?: string; line?: number; column?: number } = {}): void {
  const err = error instanceof Error ? error : null;
  const name = err?.name || (error === undefined || error === null ? "" : typeof error === "object" ? "Object" : typeof error);
  const carried = typeof error === "object" && error !== null ? (error as { message?: unknown }).message : undefined;
  const raw = err ? err.message : typeof error === "string" ? error : typeof carried === "string" ? carried : "";
  if (IGNORED.some((r) => r.test(raw))) return;
  if (at.source && FOREIGN.test(at.source)) return;
  const stack = cleanStack(err?.stack);
  if (/(chrome|moz|safari)(-web)?-extension:/.test(err?.stack ?? "")) return;
  const recent = kind === "uncaught" || kind === "rejection" ? recentActions() : "";
  submit(kind, name, cleanText(raw), stack, at, recent ? { recent } : {});
}

/** Log, then send once per distinct error. `detail`: the report's message, cleaned already. */
function submit(kind: string, name: string, detail: string, stack: string, at: { where?: string; source?: string; line?: number; column?: number }, extra: Report = {}): void {
  const top = stack.split("\n")[0] ?? "";
  remember(at.where ? `${kind} (${at.where})` : kind, [name && `${name}:`, detail, top && `(${top})`].filter(Boolean).join(" "));
  const { recent: _recent, ...distinct } = extra;
  const key = [kind, at.where ?? "", name, detail, top, ...Object.values(distinct)].join("|");
  if (seen.has(key) || reported >= MAX_PER_RUN) return;
  seen.add(key);
  reported++;
  const report: Report = { kind, name, message: detail, stack, run_seconds: Math.round(performance.now() / 1000), ...extra };
  if (at.where) report.where = at.where;
  if (at.source) report.source = cleanAddress(at.source);
  if (at.line) report.line = at.line;
  if (at.column) report.column = at.column;
  deliver(report);
}

/** A worker's `error` event. A crash carries its error; an event with nothing in it is a script that did not load. */
export function reportWorkerError(where: string, ev: Event): void {
  const e = ev as ErrorEvent;
  if (e.error == null && !e.message) {
    reportWorkerLoad(where, "", "unknown", 1);
    return;
  }
  reportError("worker", e.error ?? e.message, { where, source: e.filename || undefined, line: e.lineno || undefined, column: e.colno || undefined });
}

/**
 * A worker whose script did not load (src/data/worker-start.ts), counted apart from the crashes: `url` its script,
 * `cause` what the check after the failure found, `attempt` 1 for the first start, 2 for the start again.
 */
export function reportWorkerLoad(where: string, url: string, cause: string, attempt: number): void {
  submit("worker_load", "WorkerLoadError", `worker failed to start (${cause})`, "", { where, source: url || undefined }, { attempt });
}

const unorderedSeen = new Set<string>();

/**
 * A study output whose points were not in ascending time order: the indicators' renderer put them in order (the chart
 * library throws "Value is null" at paint on them, #360). Sent once per study and output, with what locates the cause.
 */
export function reportUnorderedData(
  study: string,
  info: { output: string; seriesType: string; points: number; dropped: number; index: number; time: number; previous: number },
  live: boolean,
): void {
  const key = `${study}|${info.output}`;
  if (unorderedSeen.has(key)) return;
  unorderedSeen.add(key);
  const { seriesType, ...rest } = info;
  submit("study_data", "UnorderedData", `${seriesType} points out of time order`, "", { where: `study ${study}` }, { ...rest, live: live ? 1 : 0 });
}

/**
 * A chart's bars not in ascending time order (or two at one time): the chart put them in order before drawing them
 * (the chart library throws "Value is null" at paint on them). Sent once per chart type, with what locates the cause.
 */
export function reportUnorderedBars(
  chartType: string,
  info: { points: number; dropped: number; index: number; time: number; previous: number },
  /** The chart's interval, in Bar Replay, given a slice of its loaded bars. */
  context?: { interval: string; replay: boolean; sliced: boolean },
): void {
  const key = `bars|${chartType}`;
  if (unorderedSeen.has(key)) return;
  unorderedSeen.add(key);
  const shown: Report = context ? { interval: context.interval, replay: context.replay ? 1 : 0, sliced: context.sliced ? 1 : 0 } : {};
  submit("chart_data", "UnorderedData", "bars out of time order", "", { where: `chart ${chartType}` }, { ...info, ...shown });
}

/** Listen for uncaught errors and unhandled rejections, from page start. */
export function installErrorReports(): void {
  // V8 and JavaScriptCore read this engine setting (not in the standard library's types).
  const engine = Error as { stackTraceLimit?: number };
  if ((engine.stackTraceLimit ?? 0) < STACK_TRACE_LIMIT) engine.stackTraceLimit = STACK_TRACE_LIMIT;
  window.addEventListener("error", (e: ErrorEvent) => {
    // Failed loads of images and scripts come here too, without an error: not code errors.
    if (!(e instanceof ErrorEvent)) return;
    reportError("uncaught", e.error ?? e.message, { source: e.filename || undefined, line: e.lineno || undefined, column: e.colno || undefined });
  });
  window.addEventListener("unhandledrejection", (e: PromiseRejectionEvent) => reportError("rejection", e.reason));
  // The user's actions, seen before any handler can stop them.
  window.addEventListener("pointerdown", (e) => noteAction(`press ${controlName(e.target)}`), { capture: true, passive: true });
  window.addEventListener("keydown", (e) => {
    const key = keyName(e);
    // A run of typing is one action.
    if (key === "type" && actions[actions.length - 1]?.what === "key type") actions[actions.length - 1].at = performance.now();
    else noteAction(`key ${key}`);
  }, { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => noteAction(document.hidden ? "window hidden" : "window shown"));
  // Errors the code caught and logged: often the only trace of a feature that silently failed.
  const consoleError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    consoleError(...args);
    logConsoleError(args);
  };
}

/** A console.error call in the bug-report log (not in the statistics). */
export function logConsoleError(args: unknown[]): void {
  const text = args
    .map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === "string" ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })()))
    .join(" ");
  if (IGNORED.some((r) => r.test(text))) return;
  remember("console", cleanText(text));
}

/** The statistics have started: send what waited, then each report as it comes. */
export function startErrorReports(to: Send): void {
  send = to;
  for (const r of buffer.splice(0)) to("app_error", r);
}

/** Tests: back to a fresh run. */
export function resetErrorReports(): void {
  send = null;
  buffer.length = 0;
  seen.clear();
  unorderedSeen.clear();
  reported = 0;
  log.length = 0;
  actions.length = 0;
}

/** Tests: record an action as the listeners do. */
export const noteActionForTest = noteAction;
