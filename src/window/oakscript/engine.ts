/*
 * OakEngine — main-thread host for the OakScript execution workers.
 *
 * A small pool of workers, like the library studies' (#448): the runs of a study or strategy on a chart (its run key)
 * stay on one worker, which keeps its bars and run; other requests go to the least busy one. The engine keeps the
 * source each script was last compiled with and compiles it on a worker before the first request of the script there
 * (again after that worker was replaced), so the callers compile once.
 *
 * The watchdog: every request carries a deadline, and a request that overruns it (user infinite loop, wedged worker)
 * terminates that worker — the UI thread never blocks on user code (priority 2). The request fails; the others that
 * were on that worker run again on a fresh one, and the other workers keep their compiled scripts and runs. A crash
 * fails the requests of its worker.
 *
 * The worker chunk (monaco-sized nothing — just oakscriptjs, ~100 KB) is fetched lazily on the first request; a
 * worker of the pool starts only when the ones started are busy.
 */
import oakWorkerUrl from "./oakscript-worker?worker&url";
import type { OakBacktestError, OakBar, OakCompiledMeta, OakProfile, OakRequest, OakResponse, OakScriptError, OakSourceData, OakSymbolData } from "./engine-types";
import type { ChartContext } from "oakscriptjs/script";
import type { StrategyProperties } from "../../backtester/types";
import type { BacktestOutput } from "../../backtester/worker-types";
import { intrabarsRef } from "../../backtester/intrabars";
import { translateWith } from "../../i18n/translator";
import { SentRuns } from "../../backtester/live-runs";
import { startWorker, type AppWorker } from "../../data/worker-start";

export type { OakBacktestError, OakBar, OakCompiledMeta, OakProfile, OakScriptError };

const COMPILE_TIMEOUT_MS = 10_000;
export const RUN_TIMEOUT_MS = 5_000;
/** Same budget as the backtest worker of the strategy ports. */
export const BACKTEST_TIMEOUT_MS = 20_000;

/** Workers of the app's engine: one per four cores, two to four (as the library studies' pool). */
export const POOL_SIZE = Math.min(4, Math.max(2, Math.floor((globalThis.navigator?.hardwareConcurrency ?? 8) / 4)));
/** Run keys whose worker is remembered (a closed chart's go after the newest ones). */
const KEPT_AFFINITY = 256;
/** Times a request runs again after its worker was replaced under it. */
const MAX_RETRIES = 2;

/** The last calculation of a script's study over all its bars (#325): how long it took, from the request to the
 *  reply as the watchdog counts, and the watchdog's limit for it. */
export type OakCalculation = { ms: number; limitMs: number };

export class OakEngineError extends Error {
  constructor(
    public readonly detail: OakBacktestError,
    /** True when the worker was killed (timeout/crash) rather than the
     *  script failing normally — compiled state was lost. */
    public readonly fatal: boolean = false,
  ) {
    super(detail.message);
  }
}

/** The worker of a request was replaced for another request's sake: the request runs again. */
class WorkerReplaced extends Error {}

type Pending = {
  /** The script the request runs (the profile of its reply is that script's). */
  scriptId?: string;
  resolve: (res: OakResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

/** What a script was compiled with: the engine compiles it so on each worker. `order`: when it was asked, among the
 *  compilations of the engine. */
type Compilation = { source: string; profile: boolean; order: number };

/** One worker of the pool and what it holds. */
type Slot = {
  index: number;
  worker: AppWorker;
  pending: Map<number, Pending>;
  /** Requests given to this worker that have not ended (counted from their start: the studies of one render, asked
   *  one after the other, spread over the workers). */
  load: number;
  /** Bar magnifier series version already sent to this worker, by key. */
  sent: Map<string, number>;
  /** The bars and results of the studies (`run:<run key>`) and strategies (`backtest:<run key>`) on the charts. */
  live: SentRuns;
  /** The compilation of each script on this worker (done: compiled; rejects when it failed). */
  compiled: Map<string, { want: Compilation; done: Promise<void> }>;
};

export class OakEngine {
  private readonly slots: (Slot | null)[];
  private seq = 0;
  private gen = 0;
  /** The last asked compilation of each script that succeeded, and its meta: what its runs run. */
  private sources = new Map<string, Compilation & { meta: OakCompiledMeta }>();
  /** The worker of each run key (its bars and run are kept there). */
  private affinity = new Map<string, number>();
  /** Scripts in profiler mode (#312): compiled with their timers. */
  private profiled = new Set<string>();
  private profileListeners = new Set<(scriptId: string, profile: OakProfile) => void>();
  private calculations = new Map<string, OakCalculation>();
  private calculationListeners = new Set<(scriptId: string, calculation: OakCalculation) => void>();

  /** `size`: the workers of the pool (Script Lab's batch runs have a pool of engines of one worker each). */
  constructor(size = POOL_SIZE) {
    this.slots = Array.from({ length: Math.max(1, size) }, () => null);
  }

  /** Engine generation: bumped when the engine forgets the scripts compiled on it (dispose), so callers compile
   *  them again. A worker replaced does not: the engine compiles the scripts on the new one itself. */
  get generation(): number {
    return this.gen;
  }

  private open(index: number): Slot {
    const slot: Slot = { index, worker: null as never, pending: new Map(), load: 0, sent: new Map(), live: new SentRuns(), compiled: new Map() };
    const onmessage = (e: MessageEvent<OakResponse>) => {
      const p = slot.pending.get(e.data.id);
      if (!p) return;
      const res = e.data;
      if (res.ok && "profile" in res && res.profile && p.scriptId !== undefined) {
        for (const fn of this.profileListeners) fn(p.scriptId, res.profile);
      }
      slot.pending.delete(e.data.id);
      clearTimeout(p.timer);
      p.resolve(e.data);
    };
    slot.worker = startWorker(oakWorkerUrl, "script", { message: onmessage, crash: () => this.restart(slot, "The script worker crashed.") });
    this.slots[index] = slot;
    return slot;
  }

  /**
   * The worker for `key` (a run key: the one its requests went to), else the least busy one. A worker not started
   * counts as a little busy: an idle one started already is taken first, a busy one after a new one.
   */
  private pick(key?: string): Slot {
    let index = key === undefined ? undefined : this.affinity.get(key);
    if (index === undefined || index >= this.slots.length) {
      let best = Infinity;
      index = 0;
      for (let i = 0; i < this.slots.length; i++) {
        const load = this.slots[i]?.load ?? 0.5;
        if (load < best) {
          best = load;
          index = i;
        }
      }
      if (key !== undefined) {
        this.affinity.set(key, index);
        if (this.affinity.size > KEPT_AFFINITY) this.affinity.delete(this.affinity.keys().next().value!);
      }
    }
    return this.slots[index] ?? this.open(index);
  }

  /** End `slot`'s worker: `culprit` fails with `reason` (all its requests, when none is named), the others run again
   *  on a new worker. */
  private restart(slot: Slot, reason: string, culprit?: number, culpritError?: OakEngineError): void {
    if (this.slots[slot.index] !== slot) return;
    this.slots[slot.index] = null;
    slot.worker.terminate();
    const pending = [...slot.pending];
    slot.pending.clear();
    for (const [id, p] of pending) {
      clearTimeout(p.timer);
      if (culprit === undefined) p.reject(new OakEngineError({ message: reason }, true));
      else if (id === culprit) p.reject(culpritError ?? new OakEngineError({ message: reason }, true));
      else p.reject(new WorkerReplaced(reason));
    }
  }

  /** Post `msg` to `slot`'s worker. `onPosted` runs once the message is posted. */
  private post(slot: Slot, msg: OakRequest, timeoutMs: number, onPosted?: () => void): Promise<OakResponse> {
    return new Promise<OakResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        // Watchdog: only a terminate can stop a busy-looping script.
        const seconds = Math.round(timeoutMs / 1000);
        this.restart(slot, `Script did not finish within ${seconds}s and was stopped.`, msg.id, new OakEngineError({ message: translateWith("Timed out after {0}s.", seconds) }, true));
      }, timeoutMs);
      slot.pending.set(msg.id, { scriptId: msg.scriptId, resolve, reject, timer });
      slot.worker.postMessage(msg);
      onPosted?.();
    });
  }

  /** Compile `scriptId` on `slot` as it was last compiled, unless it is so there already. */
  private async ensureCompiled(slot: Slot, scriptId: string): Promise<void> {
    const want = this.sources.get(scriptId);
    // Never compiled: the worker answers that it is not.
    if (!want) return;
    let c = slot.compiled.get(scriptId);
    if (c?.want !== want) {
      const done = this.post(slot, { id: ++this.seq, type: "compile", scriptId, source: want.source, ...(want.profile ? { profile: true } : {}) }, COMPILE_TIMEOUT_MS).then((res) => {
        if (res.type !== "compile") throw new OakEngineError({ message: "Protocol mismatch." }, true);
        if (!res.ok) throw new OakEngineError(res.error);
      });
      const made = { want, done };
      slot.compiled.set(scriptId, (c = made));
      done.catch(() => {
        if (slot.compiled.get(scriptId) === made) slot.compiled.delete(scriptId);
      });
    }
    await c.done;
  }

  /** Run `fn` on the worker of `key` (else the least busy one), with `scriptId` compiled there; again on a new worker
   *  when its worker was replaced for another request's sake. */
  private async onWorker<T>(key: string | undefined, scriptId: string | undefined, fn: (slot: Slot) => Promise<T>): Promise<T> {
    for (let tries = 0; ; tries++) {
      const slot = this.pick(key);
      slot.load++;
      try {
        if (scriptId !== undefined) await this.ensureCompiled(slot, scriptId);
        return await fn(slot);
      } catch (err) {
        if (!(err instanceof WorkerReplaced)) throw err;
        if (tries >= MAX_RETRIES) throw new OakEngineError({ message: err.message }, true);
      } finally {
        slot.load--;
      }
    }
  }

  /** Profiler mode of `scriptId` on or off: the next compile of it has the timers or not (the caller compiles it
   *  again). */
  setProfiled(scriptId: string, on: boolean): void {
    if (on) this.profiled.add(scriptId);
    else this.profiled.delete(scriptId);
  }

  isProfiled(scriptId: string): boolean {
    return this.profiled.has(scriptId);
  }

  /** `fn` gets the profile of each run of a script in profiler mode; returns the unsubscribe. */
  onProfile(fn: (scriptId: string, profile: OakProfile) => void): () => void {
    this.profileListeners.add(fn);
    return () => this.profileListeners.delete(fn);
  }

  /** The last calculation over all the bars of a study of `scriptId` on a chart (any instance). */
  calculation(scriptId: string): OakCalculation | undefined {
    return this.calculations.get(scriptId);
  }

  /** `fn` gets each calculation over all the bars of a script's study on a chart; returns the unsubscribe. A live
   *  update that calculates the newest bars only is not one: the heavy script warning is about the whole run. */
  onCalculation(fn: (scriptId: string, calculation: OakCalculation) => void): () => void {
    this.calculationListeners.add(fn);
    return () => this.calculationListeners.delete(fn);
  }

  private noteCalculation(scriptId: string, startedAt: number, limitMs: number): void {
    const calculation = { ms: performance.now() - startedAt, limitMs };
    this.calculations.set(scriptId, calculation);
    for (const fn of this.calculationListeners) fn(scriptId, calculation);
  }

  /** Compile `source` as scriptId; resolves with the script's declarative
   *  meta, rejects with OakEngineError carrying line/col when available. Its runs on every worker run this source,
   *  unless one asked later compiled first (this one waited behind a run): that one stays, and its meta is given. */
  async compile(scriptId: string, source: string): Promise<OakCompiledMeta> {
    const want: Compilation = { source, profile: this.profiled.has(scriptId), order: ++this.seq };
    const newer = () => {
      const last = this.sources.get(scriptId);
      return last && last.order > want.order ? last : undefined;
    };
    return this.onWorker(undefined, undefined, async (slot) => {
      // Asked again after its worker was replaced.
      const already = newer();
      if (already) return already.meta;
      const res = await this.post(slot, { id: ++this.seq, type: "compile", scriptId, source, ...(want.profile ? { profile: true } : {}) }, COMPILE_TIMEOUT_MS);
      if (res.type !== "compile") throw new OakEngineError({ message: "Protocol mismatch." }, true);
      if (!res.ok) throw new OakEngineError(res.error);
      const last = newer();
      if (last) {
        // This worker holds the older source now: compiled again before its next run.
        slot.compiled.set(scriptId, { want, done: Promise.resolve() });
        return last.meta;
      }
      const made = { ...want, meta: res.meta };
      this.sources.set(scriptId, made);
      slot.compiled.set(scriptId, { want: made, done: Promise.resolve() });
      return res.meta;
    });
  }

  /** The runs of `scriptId` run `source` (its compilation was not overtaken by a newer one). */
  runsSource(scriptId: string, source: string): boolean {
    return this.sources.get(scriptId)?.source === source;
  }

  /** Run a previously compiled script over `bars`. Returns the raw
   *  IndicatorResult-shaped object the script produced (validated by the
   *  chart layer in phase 6). */
  async run(scriptId: string, bars: OakBar[], inputs?: Record<string, unknown>, chart?: ChartContext, symbols?: OakSymbolData, sources?: OakSourceData): Promise<unknown> {
    return this.onWorker(undefined, scriptId, async (slot) => {
      const res = await this.post(slot, { id: ++this.seq, type: "run", scriptId, bars, inputs, chart, symbols, ...(sources ? { sources } : {}) }, RUN_TIMEOUT_MS);
      if (res.type !== "run") throw new OakEngineError({ message: "Protocol mismatch." }, true);
      if (!res.ok) throw new OakEngineError(res.error);
      return res.result;
    });
  }

  /**
   * Run a compiled script as the study `runKey` of a chart (one per chart and study instance): the worker keeps its
   * run and bars, so a live update sends the changed bars only and the script calculates the newest bars when it
   * can. `fullRunReason`: why it calculates every bar instead (null: it does not). The reply may be the changes from
   * the previous result, applied to it in place (the caller does not change the results it gets). `restamp`: the
   * chart's daily and longer bars, put at the session open in the worker (the result comes back on the chart's
   * times).
   */
  async update(
    runKey: string,
    scriptId: string,
    bars: OakBar[],
    inputs?: Record<string, unknown>,
    chart?: ChartContext,
    symbols?: OakSymbolData,
    sources?: OakSourceData,
    restamp = false,
  ): Promise<{ result: unknown; fullRunReason: string | null }> {
    const key = `run:${runKey}`;
    return this.onWorker(key, scriptId, async (slot) => {
      for (let whole = false; ; whole = true) {
        const sent = slot.live.request(key, bars, whole);
        const startedAt = performance.now();
        const res = await this.post(
          slot,
          { id: ++this.seq, type: "run", scriptId, bars: sent.bars, inputs, chart, symbols, live: sent.live, restamp, ...(sources ? { sources } : {}) },
          RUN_TIMEOUT_MS,
        );
        if (res.type !== "run") throw new OakEngineError({ message: "Protocol mismatch." }, true);
        if (!res.ok && "resend" in res && !whole) continue;
        if (!res.ok) {
          slot.live.forget(key);
          throw new OakEngineError(res.error);
        }
        if (sent.live.from === 0 || res.live?.fullRunReason) this.noteCalculation(scriptId, startedAt, RUN_TIMEOUT_MS);
        if (!res.live) return { result: res.result, fullRunReason: null };
        return { result: slot.live.received(key, res.result, res.live), fullRunReason: res.live.fullRunReason };
      }
    });
  }

  /** Backtest a compiled strategy script over `bars` on the OpenTrader broker.
   *  `properties` overrides the script's strategy() properties; `heikinAshi`:
   *  the chart shows Heikin Ashi bars of `bars`; `magnify`: the effective bar
   *  magnifier property (the lower-timeframe bars are fetched here). `live`: the run key of a strategy on a chart
   *  (see update()). */
  async backtest(
    scriptId: string,
    bars: OakBar[],
    inputs?: Record<string, unknown>,
    properties?: Partial<StrategyProperties>,
    chart?: ChartContext,
    heikinAshi?: boolean,
    magnify = properties?.barMagnifier === true,
    symbols?: OakSymbolData,
    live?: string,
  ): Promise<BacktestOutput> {
    const key = live === undefined ? null : `backtest:${live}`;
    return this.onWorker(key ?? undefined, scriptId, async (slot) => {
      const intrabars = await intrabarsRef(magnify, heikinAshi, bars, chart, slot.sent);
      for (let whole = false; ; whole = true) {
        const sent = key === null ? null : slot.live.request(key, bars, whole);
        const startedAt = performance.now();
        const res = await this.post(
          slot,
          { id: ++this.seq, type: "backtest", scriptId, bars: sent?.bars ?? bars, inputs, properties, chart, heikinAshi, intrabars, symbols, ...(sent ? { live: sent.live } : {}) },
          BACKTEST_TIMEOUT_MS,
          () => {
            if (intrabars?.bars) slot.sent.set(intrabars.key, intrabars.version);
          },
        );
        if (res.type !== "backtest") throw new OakEngineError({ message: "Protocol mismatch." }, true);
        if (!res.ok && "resend" in res && !whole) continue;
        if (!res.ok) {
          if (key !== null) slot.live.forget(key);
          throw new OakEngineError(res.error);
        }
        if (!sent || sent.live.from === 0 || res.live?.fullRunReason) this.noteCalculation(scriptId, startedAt, BACKTEST_TIMEOUT_MS);
        if (key === null || !res.live) return { report: res.report, visuals: res.visuals };
        return { report: res.report, visuals: slot.live.received(key, res.visuals, res.live), fullRunReason: res.live.fullRunReason };
      }
    });
  }

  dispose(): void {
    for (const slot of this.slots) if (slot) this.restart(slot, "Engine disposed.");
    this.sources.clear();
    this.affinity.clear();
    this.gen++;
  }
}

/** App-wide engine — the editor panel, the charts, the screener and the agent share its pool, so a script compiled on
 *  save runs on the charts without being compiled again by them. Never disposed; the watchdog replaces a worker on
 *  failure. */
let shared: OakEngine | null = null;
export function getOakEngine(): OakEngine {
  return (shared ??= new OakEngine());
}
