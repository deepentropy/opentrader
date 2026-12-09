/*
 * Alert rules evaluated by the backend.
 *
 * A rule that compares the price with a fixed value or with a drawing's
 * levels needs nothing the window alone can compute, so the backend
 * evaluates it on every quote it receives (src-tauri/src/alerts.rs). This
 * module is the window's side of it:
 *  - one window runs the alerts (`whenAlertLeader`): the first one to ask,
 *    another one when it is closed;
 *  - that window compiles each rule into what the backend reads: the bars of
 *    the rule's interval and session (regular or extended hours) and the
 *    drawing's values on each of them. A sloped line is straight over the bars, not over the
 *    calendar, so its level skips the hours without bars as on the chart;
 *  - it delivers the fires the backend sends back, the offline ones (found
 *    in the bars missed while the app was not running) to the log and the
 *    rule's webhook only.
 *
 * The web build has no backend: the same engine (alert-eval.ts, the port the
 * shared vectors pin) runs in the window on the same compiled rules, fed the
 * same quotes (the regular-session last and the latest minute's range); it
 * keeps the time of each symbol's last quote in kv, as the backend keeps its
 * file, so the next visit replays the bars missed in between.
 *
 * Rules on an indicator, an anchored VWAP or a moving percentage stay in the
 * window's engine (alert-engine.ts).
 */
import { createEffect, createRoot } from "solid-js";
import { listen } from "@tauri-apps/api/event";
import type { Drawing } from "lightweight-charts-drawing/core/types";
import { commands, type AlertFired, type AlertLeader, type EngineGrid, type EngineRule } from "../bindings";
import { alertStore, runsHere, type AlertRule } from "./alert-store";
import { readAccountBeforeFire } from "./cloud-sync/device";
import { conditionRules, drawingValues, isBandOperator, isMovingOperator, LEVEL_OPERATORS, ruleQuoteSymbol, type TimeAxis } from "./alert-condition";
import { cachedSymbolSessions, localDay, localToUtc, sessionsVersion, type SymbolSessions } from "./session";
import type { SessionId } from "./session/symbol-sessions";
import { periodStart } from "../window/chart/chart-aggregate";
import { loadDrawings } from "../window/drawings/persistence";
import { AlertEvalEngine, type EvalFire, type Grid, type GridRule, type MinuteBar, type ReplayJob } from "./alert-eval";
import * as kv from "./kv";
import { ruleSignature } from "./alert-rule-state";
import { onTradeTick } from "./datafeed";
import { intervalSeconds, parseInterval as parseIntervalId, type IntervalUnit } from "./interval";
import { serverNow } from "./server-clock";

const HAS_TAURI = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** True when the backend's engine evaluates the rule (the window's own evaluation skips it): every condition reads
 *  only the price, all on the same symbol's quotes. */
export function evaluatedByBackend(rule: AlertRule): boolean {
  if (!rule.and?.length) return conditionByBackend(rule);
  const views = conditionRules(rule);
  const quotes = ruleQuoteSymbol(rule);
  return views.every((v) => conditionByBackend(v) && ruleQuoteSymbol(v) === quotes);
}

/** One condition the backend can evaluate. */
function conditionByBackend(rule: AlertRule): boolean {
  // The price of the symbol, or of a compared symbol (read on that symbol's quotes).
  if ((rule.left.kind !== "price" && rule.left.kind !== "symbol") || isMovingOperator(rule.op)) return false;
  // A channel between two numbers: a band.
  if (rule.right.kind === "value" && isBandOperator(rule.op)) return rule.right2?.kind === "value";
  if (rule.right.kind === "value") return LEVEL_OPERATORS.includes(rule.op);
  // A drawing's levels are the chart symbol's prices.
  return rule.left.kind === "price" && rule.right.kind === "drawing" && rule.right.plot == null;
}

/** Run `start` in the window that runs the alerts: at once when this window
 *  is the one, later when it takes over from a closed one. Outside the app
 *  shell (no backend) the main window is the one. */
export function whenAlertLeader(windowLabel: string, start: () => void): void {
  if (!HAS_TAURI) {
    if (windowLabel === "main") start();
    return;
  }
  void listen<AlertLeader>("alert-leader", (e) => {
    if (e.payload.window === windowLabel) start();
  });
  void commands.alertEngineClaim().then((mine) => {
    if (mine) start();
  });
}

// ── Bars of an interval ──

type Bars = [number, number][];
type Interval = { unit: IntervalUnit; n: number; stepSec: number };

function parseInterval(res: string): Interval | null {
  const iv = parseIntervalId(res);
  return iv ? { unit: iv.unit, n: iv.count, stepSec: intervalSeconds(iv)! } : null;
}

const isDaily = (iv: Interval) => iv.unit === "day" || iv.unit === "week" || iv.unit === "month";

/** Bars [open, close] of `iv` that close after `from` and open before `to`
 *  (UNIX seconds), as the engine buckets them: intraday bars anchored at the
 *  start of each interval of `session` (regular or extended hours), the last
 *  one cut at its end; daily / weekly / monthly bars from their stamp to the
 *  close of their last trading day. */
function barsBetween(sessions: SymbolSessions, session: SessionId, iv: Interval, from: number, to: number): Bars {
  const out: Bars = [];
  const tz = sessions.timeZone;
  if (isDaily(iv)) {
    const period = iv.unit as "day" | "week" | "month";
    // The period holding `to` is followed to its last trading day.
    for (let day = localDay(tz, from) - 1, guard = 0; guard < 4000; day++, guard++) {
      const bounds = sessions.regular.dayBounds(day);
      if (!bounds) continue;
      const stamp = localToUtc(tz, day, 0);
      const open = period === "day" && iv.n === 1 ? stamp : periodStart(stamp, { unit: period, n: iv.n }, sessions.regular);
      const last = out[out.length - 1];
      if (last && last[0] === open) last[1] = bounds.end;
      else if (last && last[0] >= to) break;
      else out.push([open, bounds.end]);
    }
    if (out.length > 0 && out[out.length - 1][0] >= to) out.pop();
    return out.filter((b) => b[1] > from);
  }
  for (let day = localDay(tz, from) - 2, end = localDay(tz, to) + 2; day <= end; day++) {
    for (const s of sessions.spec(session).dayIntervals(day)) {
      if (s.end <= from) continue;
      for (let open = s.start; open < s.end && open < to; open += iv.stepSec) {
        const close = Math.min(open + iv.stepSec, s.end);
        if (close > from) out.push([open, close]);
      }
    }
  }
  return out;
}

// ── Compilation ──

/** Bars ahead of now handed over each time, and how often they are renewed. */
const AHEAD_SEC = 5 * 86400;
const AHEAD_BARS = 5000;
const RENEW_MS = 10 * 60_000;
/** Oldest bars handed over (the backend replays no further back). */
const BACK_SEC = 30 * 86400;
const BACK_BARS = 50_000;
/** Longest bar axis built for a sloped line; a line whose points are further
 *  apart is followed over the calendar time instead. */
const AXIS_BARS = 400_000;

/** Bar index of a time: the axis a sloped line is straight on. */
function barAxis(bars: Bars): TimeAxis {
  return (t) => {
    let lo = 0;
    let hi = bars.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bars[mid][1] <= t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
}

/** Kinds whose level changes from bar to bar. */
const SLOPED_KINDS = new Set(["trend-line", "ray", "extended-line", "parallel-channel", "disjoint-channel", "flat-top-bottom"]);

/** The axis of `d`'s lines: the bars from its earliest point to the end of
 *  the grid. Undefined (calendar time) for a flat drawing or a span too long. */
function axisOf(d: Drawing, sessions: SymbolSessions, session: SessionId, iv: Interval, gridFrom: number, gridTo: number): TimeAxis | undefined {
  if (!SLOPED_KINDS.has(d.kind)) return undefined;
  const times = d.points.flatMap((p) => (typeof p.time === "number" ? [p.time as number] : []));
  if (times.length < 2) return undefined;
  const from = Math.min(gridFrom, ...times) - 1;
  const to = Math.max(gridTo, ...times) + 1;
  if ((to - from) / iv.stepSec > AXIS_BARS) return undefined;
  return barAxis(barsBetween(sessions, session, iv, from, to));
}

const sameValues = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

type Compiled = { rules: EngineRule[]; grids: EngineGrid[]; key: string };

/** Grid keys already handed over once with the bars since the previous run. */
const covered = new Set<string>();
/** Time of each symbol's last quote in the previous run (UNIX seconds). */
let previousRun: Record<string, number | null> = {};

/** The enabled backend rules as the backend takes them, with the bars of
 *  their intervals. `key` changes when anything handed over would. */
export function compileBackendRules(nowSec: number, epoch: number): Compiled {
  const rules: EngineRule[] = [];
  const grids = new Map<string, EngineGrid & { from: number; to: number }>();
  const keys: string[] = [];
  const enabled = alertStore.enabledRules().filter(evaluatedByBackend);
  /** The bars of a symbol on an interval and session, built once per compilation. */
  const gridFor = (symbol: string, sessions: SymbolSessions, resolution: string, iv: Interval, session: SessionId) => {
    const gridKey = `${symbol}|${resolution}|${session}`;
    let grid = grids.get(gridKey);
    if (!grid) {
      // The first time, the bars go back to the previous run (what the
      // backend replays); afterwards the current bar is enough.
      const symbolRules = enabled.filter((r) => ruleQuoteSymbol(r) === symbol);
      const oldest = Math.min(...symbolRules.map((r) => r.activeSince ?? r.createdAt)) / 1000;
      const back = covered.has(gridKey) ? nowSec : Math.max(nowSec - BACK_SEC, previousRun[symbol] ?? oldest);
      const from = Math.max(Math.min(back, nowSec) - iv.stepSec, nowSec - BACK_BARS * iv.stepSec);
      // Always up to the next bar to open, so the last bar of a session can
      // be seen closing.
      const next = (isDaily(iv) ? sessions.regular : sessions.spec(session)).currentOrNext(nowSec)?.start ?? nowSec;
      const to = Math.max(nowSec + Math.min(AHEAD_SEC, AHEAD_BARS * iv.stepSec), next + 2 * iv.stepSec);
      // The hours of the session, to the end of the bars handed over: a quote
      // outside them is not read.
      const regular: Bars = [];
      for (let day = localDay(sessions.timeZone, from) - 1, end = localDay(sessions.timeZone, nowSec) + 1; day <= end; day++) {
        for (const s of sessions.regular.dayIntervals(day)) regular.push([s.start, s.end]);
      }
      const hours: Bars = [];
      for (let day = localDay(sessions.timeZone, from) - 1, end = localDay(sessions.timeZone, to) + 1; day <= end; day++) {
        for (const s of sessions.spec(session).dayIntervals(day)) hours.push([s.start, s.end]);
      }
      const bars = barsBetween(sessions, session, iv, from, to);
      grids.set(gridKey, (grid = { key: gridKey, bars, regular, session: hours, extendedHours: session === "ETH", from, to }));
    }
    return grid;
  };
  /** One condition as the backend reads it (null: its drawing or its symbol's sessions are not known). */
  const compile = (rule: AlertRule, symbol: string, since: number, session: SessionId): EngineRule | null => {
    const iv = parseInterval(rule.resolution);
    const sessions = cachedSymbolSessions(symbol);
    if (!iv || !sessions) return null;
    const right = rule.right;
    const drawing = right.kind === "drawing" ? loadDrawings(rule.symbol).find((d) => d.id === right.drawingId) : undefined;
    if (right.kind === "drawing" && !drawing) return null;
    const grid = gridFor(symbol, sessions, rule.resolution, iv, session);
    const compiled: EngineRule = {
      id: rule.id,
      symbol,
      sig: "",
      op: rule.op,
      shape: "level",
      frequency: rule.frequency,
      expiresAt: rule.expiresAt,
      since,
      grid: grid.key,
      values: [],
      perBar: null,
      absentIsOutside: false,
      and: [],
    };
    if (right.kind === "value" && rule.right2?.kind === "value" && isBandOperator(rule.op)) {
      compiled.shape = "band";
      compiled.values = [right.value, rule.right2.value];
    } else if (right.kind === "value") {
      compiled.values = [right.value];
    } else if (right.kind === "drawing" && drawing) {
      compiled.shape = right.band === "time" ? "time" : right.band === "position" ? "position" : isBandOperator(rule.op) || right.band === "rectangle" ? "band" : "level";
      compiled.absentIsOutside = right.band === "rectangle";
      const axis = axisOf(drawing, sessions, session, iv, grid.from, grid.to);
      const perBar = (grid.bars as Bars).map(([open]) => drawingValues(drawing, right, rule.op, open, axis, sessions.mintick) ?? []);
      // The same values on every bar: one entry is enough.
      if (perBar.length > 0 && perBar.every((v) => sameValues(v, perBar[0]))) compiled.values = perBar[0];
      else compiled.perBar = perBar;
    }
    return compiled;
  };
  for (const rule of enabled) {
    // The quotes the rule reads: its symbol's, or the compared symbol's.
    const symbol = ruleQuoteSymbol(rule);
    const since = rule.activeSince ?? rule.createdAt;
    // Older rules without a session: regular hours, a chart's default.
    const session: SessionId = rule.session ?? "RTH";
    const parts = conditionRules(rule).map((v) => compile(v, symbol, since, session));
    if (parts.some((p) => p === null)) continue;
    const [first, ...more] = parts as EngineRule[];
    // The window signs its own rules the same way (alert-rule-state.ts).
    const sig = ruleSignature(rule);
    const compiled: EngineRule = { ...first, sig, and: more.map((p) => ({ ...p, sig })) };
    rules.push(compiled);
    keys.push(`${rule.id}\u0001${sig}\u0001${rule.expiresAt}`);
  }
  for (const k of grids.keys()) covered.add(k);
  return {
    rules,
    grids: [...grids.values()].map(({ key, bars, regular, session, extendedHours }) => ({ key, bars, regular, session, extendedHours })),
    key: `${epoch}\u0002${keys.join("\u0002")}`,
  };
}

// ── Sync with the backend ──

/** A fire to deliver: the rule, the price it fired at, the bar it fired in
 *  (UNIX ms) and, for an offline fire, when it happened. */
export type BackendFire = { rule: AlertRule; price: number; barTime: number | null; offline: boolean; fireTime: number };

let started = false;
let lastKey: string | null = null;

/** `deliver` for the fires of rules this computer still runs once the account was read: with account sync, another
 *  computer may have taken a rule over since the last read, and the rule then fires there only. */
function ownerChecked(deliver: (fire: BackendFire) => void): (fire: BackendFire) => void {
  return (fire) =>
    void readAccountBeforeFire().then(() => {
      const rule = alertStore.rule(fire.rule.id);
      if (rule?.enabled && runsHere(rule)) deliver({ ...fire, rule });
    });
}

function sync(): void {
  const now = serverNow();
  const { rules, grids, key } = compileBackendRules(Math.floor(now / 1000), Math.floor(now / RENEW_MS));
  if (key === lastKey) return;
  lastKey = key;
  void commands.alertEngineSet(rules, grids).catch((e) => {
    lastKey = null;
    console.warn("[alerts] rules not handed to the backend", e);
  });
}

/** The rules and sessions the compiled rules depend on, read so an effect follows them (a moved drawing is caught by
 *  the timer: its storage has no signal in the window that writes it). */
function trackRules(): void {
  alertStore.rules().forEach((r) => [r.enabled, r.op, r.frequency, r.expiresAt, r.activeSince, JSON.stringify(r.left), JSON.stringify(r.right), JSON.stringify(r.right2), JSON.stringify(r.and)]);
  sessionsVersion();
}

/** Hand the backend its rules and keep them current; `deliver` receives its
 *  fires. Call in the window that runs the alerts. Idempotent. */
export function startAlertBackend(deliverAny: (fire: BackendFire) => void, windowLabel: string): void {
  if (started) return;
  started = true;
  const deliver = ownerChecked(deliverAny);
  if (!HAS_TAURI) {
    startWindowEngine(deliver);
    return;
  }

  void listen<AlertFired>("alert-fired", (e) => {
    const f = e.payload;
    if (f.window !== windowLabel || f.price == null || f.time == null) return;
    const rule = alertStore.rule(f.ruleId);
    if (!rule || !rule.enabled) return;
    deliver({
      rule,
      price: f.price,
      barTime: f.barTime == null ? null : f.barTime * 1000,
      offline: f.offline,
      fireTime: f.offline ? f.time * 1000 : serverNow(),
    });
  });

  void previousRunQuotes().then((previous) => {
    previousRun = previous ?? {};
    createRoot(() => {
      createEffect(() => {
        trackRules();
        sync();
      });
    });
    setInterval(sync, 5000);
  });
}

// ── The previous run ──

/** The web build: per symbol, the time (UNIX seconds) of the last quote evaluated, kept as the backend keeps its file
 *  (src-tauri/src/alerts.rs). */
const LAST_QUOTES_KEY = "alerts.last-quotes.v1";
/** How often it is written while quotes come in (the backend's pace); also when the page is left. */
const SAVE_MS = 30_000;

let previousQuotes: Promise<Record<string, number> | null> | null = null;

/** Per symbol, the time (UNIX seconds) of its last quote evaluated by the previous run: the backend's in the app, the
 *  one kept in kv on the web build (null there before any was kept). Read once per run, before this run writes its
 *  own. */
export function previousRunQuotes(): Promise<Record<string, number> | null> {
  previousQuotes ??= HAS_TAURI ? commands.alertEngineInfo().then((info) => info.previous as Record<string, number>) : Promise.resolve(readLastQuotes());
  return previousQuotes;
}

function readLastQuotes(): Record<string, number> | null {
  try {
    const raw = kv.getItem(LAST_QUOTES_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== "object") return null;
    return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1])));
  } catch {
    return null;
  }
}

/** The bars missed since the previous run, for a replay job of the web build: the minute bars (pre- and post-market
 *  included) from the day before the job's start, as the backend fetches them; null when they cannot be read. */
async function replayMinuteBars(job: ReplayJob, nowSec: number): Promise<MinuteBar[] | null> {
  // Trading days counted back from today: the calendar days cover them.
  const days = Math.ceil((nowSec - job.from) / 86400) + 2;
  try {
    const res = await commands.getMinuteHistory(job.symbol, days, 1, true);
    if (res.status === "error") throw new Error(res.error);
    return res.data.bars.flatMap((b) =>
      b.time != null && b.open != null && b.high != null && b.low != null && b.close != null ? [{ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }] : [],
    );
  } catch (e) {
    console.warn(`[alerts] replay of ${job.symbol} failed`, e);
    return null;
  }
}

/** The web build: the backend's engine runs here, on every quote the window receives. As the backend does, it keeps
 *  the time of each symbol's last quote and, on the next visit, replays the minute bars missed since then for its
 *  rules (the fires found are offline ones). */
function startWindowEngine(deliver: (fire: BackendFire) => void): void {
  void previousRunQuotes().then((previous) => runWindowEngine(deliver, previous));
}

function runWindowEngine(deliver: (fire: BackendFire) => void, previous: Record<string, number> | null): void {
  previousRun = previous ?? {};
  const engine = new AlertEvalEngine(previous ? new Map(Object.entries(previous)) : null);
  const toFire = (f: EvalFire, offline: boolean): BackendFire | null => {
    const rule = alertStore.rule(f.ruleId);
    if (!rule || !rule.enabled) return null;
    return { rule, price: f.price, barTime: f.barTime == null ? null : f.barTime * 1000, offline, fireTime: offline ? f.time * 1000 : serverNow() };
  };
  const push = () => {
    const now = serverNow();
    const { rules, grids, key } = compileBackendRules(Math.floor(now / 1000), Math.floor(now / RENEW_MS));
    if (key === lastKey) return;
    lastKey = key;
    // The bindings type the compiled numbers as nullable; the compilation never leaves one out.
    const jobs = engine.set(rules as unknown as GridRule[], grids as unknown as Grid[], now / 1000);
    for (const job of jobs) {
      void replayMinuteBars(job, now / 1000).then((bars) => {
        for (const f of engine.finishReplay(job, bars)) {
          const fire = toFire(f, true);
          if (fire) deliver(fire);
        }
      });
    }
  };
  // This run's last quotes over the previous run's: a symbol without a quote this time keeps its time.
  let savedAt = Date.now();
  const save = () => {
    savedAt = Date.now();
    kv.setItem(LAST_QUOTES_KEY, JSON.stringify({ ...previous, ...Object.fromEntries(engine.last) }));
  };
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("pagehide", save);
  createRoot(() => {
    createEffect(() => {
      trackRules();
      push();
    });
  });
  setInterval(push, 5000);
  void onTradeTick((t) => {
    // The latest minute bar, as the backend gets it with a quote (its open is not read).
    const p = t.tradePrice;
    const bar = t.tradeTime != null && p != null ? { time: t.tradeTime, open: p, high: t.tradeHigh ?? p, low: t.tradeLow ?? p, close: p } : null;
    for (const f of engine.sample(t.symbol.toUpperCase(), t.price, bar, serverNow() / 1000)) {
      const fire = toFire(f, false);
      if (fire) deliver(fire);
    }
    if (Date.now() - savedAt >= SAVE_MS) save();
  });
}
