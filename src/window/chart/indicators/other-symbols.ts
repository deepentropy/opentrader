/*
 * Bars of other symbols for the studies of one chart (PineScript
 * `request.security` of another ticker). A study reads them through the
 * `bars(symbol, timeframe)` / `symbolInfo(symbol)` accessors of its chart
 * context; bars that are not loaded yet answer `undefined`, the study throws
 * a MissingSymbolDataError listing what it needs, and the store loads it and
 * tells the chart which studies to calculate again.
 *
 * - The other symbol's bars come in the regular session (a ticker without a
 *   session is the regular session in a script), on the requested timeframe
 *   ("" = the chart's), daily and longer bars at the session open of their
 *   trading day as the chart bars the studies see.
 * - They cover the chart's loaded history: when the chart pages back, the
 *   older bars of an intraday timeframe follow (daily bars are loaded whole;
 *   a timeframe below the chart's: its last 100,000 bars at most, as many as
 *   a script is given).
 * - Live updates of each symbol in use are merged; a symbol no study reads
 *   any more is dropped with its live subscription.
 * - A symbol that cannot be loaded (unknown, not served) answers no bars,
 *   once: it is not fetched again until the chart reloads.
 * - Lower-timeframe bars of the chart's own symbol (profile studies,
 *   `lowerBars`): the chart's session, raw bar times, loaded back to the
 *   time the study asks for (not limited to the chart's span).
 * - Bar Replay: the bars after the replay time are left out (`setCutoff`), as
 *   the reference app replays the other series of the chart with it.
 */
import { MAX_INTRABARS, type Bar } from "oakscriptjs";
import type { SessionId } from "../../../data/session";
import type { SymbolEvents, SymbolInfo } from "oakscriptjs/script";
import {
  getBars,
  getBarsBefore,
  getEvents,
  type ChartEvent,
  isIntradayResolution,
  isSecondResolution,
  isSupportedResolution,
  setLiveSymbol,
  subscribeBars,
  type LiveBar,
} from "../../../data/datafeed";
import { onTicks, setTickSubscription } from "../../../data/datafeed-live";
import { nextTickBarTime, tickCount } from "../../../data/tick-bars";
import { retryTransient } from "../../../data/connection";
import type { Tick } from "../../../bindings";
import { cachedSymbolSessions } from "../../../data/session";
import { getFundamentals, type Fundamentals } from "../../../data/fundamentals";
import { onPluginEventsChanged } from "../../../data/plugin-events";
import { scriptBars } from "../../../backtester/oakscript";
import { DEFAULT_SYMBOL } from "../../../backtester/types";
import { scriptChartContext, scriptSymbolFields, symbolDetails, symbolDetailsLoaded } from "./script-chart";
import { scriptEvents } from "./script-events";
import { intervalSeconds } from "../../../backtester/magnifier";

/** Session of another symbol's bars. */
const SESSION = "RTH";
/** Ticks a script's tick timeframe is loaded back to at most: a script is given the last 100,000 lower-timeframe bars
 *  at most (oakscriptjs MAX_INTRABARS), and a busy symbol's ticks behind a long chart would be millions. */
const MAX_TICKS = 100_000;
/** A symbol no study reads any more is kept this long: a study asks for its symbols again on another chart symbol or
 *  with other inputs (a comparison with SPY), they are not fetched again for that. */
const IDLE_MS = 10_000;

type Entry = {
  symbol: string;
  resolution: string;
  /** Session of the bars. */
  session: SessionId;
  /** Lower-timeframe entry: the bars as loaded (no restamp), loaded back to `wantFrom`. */
  lower: boolean;
  wantFrom: number;
  /** Bars as loaded (chart bar times); null while the first load runs. */
  bars: Bar[] | null;
  /** The bars the studies read (daily and longer at the session open); rebuilt on change. */
  seen: Bar[] | null;
  failed: boolean;
  /** No older bars before the first one. */
  exhausted: boolean;
  extending: boolean;
  /** Per-day volume baseline of a forming week / month bar (live). */
  volBase: { barTime: number; dayTime: number; base: number } | null;
  /** The newest daily bar the loaded week / month bars were made of: when it is the current day's, its volume so far
   *  is in the last bar already. */
  lastDay: { time: number; volume: number } | null;
  /** A tick timeframe: the live bar being filled and its ticks so far. */
  tickBar: { time: number; count: number } | null;
  stopLive: (() => void) | null;
  /** Drops the entry once it is not read for IDLE_MS (null: it is in use). */
  idle: ReturnType<typeof setTimeout> | null;
};

/** Timeframe of a script (`"D"`, `"60"`, `""`) as a chart interval id (`"1D"`, `"60"`). */
export function resolutionOf(timeframe: string, chartInterval: string): string {
  const tf = timeframe.trim().toUpperCase();
  if (tf === "") return chartInterval;
  if (/^[DWM]$/.test(tf)) return `1${tf}`;
  if (tf === "S") return "1S";
  return tf;
}

const keyOf = (symbol: string, resolution: string) => `${symbol}|${resolution}`;

export class OtherSymbolBars {
  private entries = new Map<string, Entry>();
  /** Dividends / splits of a symbol (`symbol|events`): null while loading. */
  private eventLists = new Map<string, ChartEvent[] | null>();
  /** Symbols whose reference data a study waits for (asked once). */
  private detailsAsked = new Set<string>();
  /** Fundamentals of a symbol (`symbol|fundamentals`): undefined while loading, null when it has none. */
  private fundamentalSets = new Map<string, Fundamentals | null | undefined>();
  /** First bar time of the chart's loaded bars (seconds): the span the other symbols cover. */
  private chartFirst = Infinity;
  private chartSeconds = 0;
  /** The chart's symbol and session: a study's requests for that symbol read its bars in the chart's session (its
   *  ticker id carries the session), another symbol's in the regular one. */
  private chartTicker = "";
  private chartSession: SessionId = SESSION;
  private disposed = false;
  /** Tell the studies; the keys whose forming bar is rebuilt from a changed key too. */
  private changed(keys: Set<string>, live: boolean): void {
    const all = new Set(keys);
    for (const k of keys) for (const d of this.dependents.get(k) ?? []) all.add(d);
    this.notify(all, live);
  }

  /** Bar Replay time (seconds): bars opening after it are not read; null = all. */
  private cutoff: number | null = null;
  private cutCache = new Map<string, { at: number; from: Bar[]; lower: Bar[] | undefined; bars: Bar[] }>();
  /** The chart's interval id: a higher-timeframe bar forming at the replay
   *  time is rebuilt from the other symbol's bars on it. */
  private chartInterval = '';
  /** Keys whose forming bar is rebuilt from another key's bars (lower key -> keys). */
  private dependents = new Map<string, Set<string>>();

  /** Bar Replay: read the bars up to `time` (null: all of them). The studies
   *  reading other symbols calculate again. */
  setCutoff(time: number | null): void {
    if (time === this.cutoff) return;
    this.cutoff = time;
    this.cutCache.clear();
    const keys = new Set([...this.entries.keys()].filter((k) => this.entries.get(k)?.bars));
    if (keys.size) this.changed(keys, false);
  }

  /** `bars` without the ones after the replay time (cached per key). A bar of
   *  a higher timeframe than the chart's still forming at the replay time is
   *  rebuilt from the symbol's bars on the chart's interval up to that time
   *  (left out while they load), as the reference app replays it. */
  private cut(key: string, bars: Bar[]): Bar[] {
    const t = this.cutoff;
    if (t === null || bars.length === 0) return bars;
    const e = this.entries.get(key);
    const forming = e && !e.lower ? this.formingSource(key, e) : null;
    const lower = forming ? this.bars(e!.symbol, '', this.chartInterval) : undefined;
    const c = this.cutCache.get(key);
    if (c && c.at === t && c.from === bars && c.lower === lower) return c.bars;
    let n = bars.length;
    while (n > 0 && (bars[n - 1].time as number) > t) n--;
    let out = n === bars.length ? bars : bars.slice(0, n);
    if (forming && n > 0) {
      const last = out[n - 1];
      const open = last.time as number;
      if (open + forming.period > t) {
        // The higher-timeframe bar is still forming at the replay time.
        const part = (lower ?? []).filter((b) => (b.time as number) >= open && (b.time as number) <= t);
        out = out.slice(0, n - 1);
        if (part.length) {
          out.push({
            time: last.time,
            open: part[0].open,
            high: Math.max(...part.map((b) => b.high)),
            low: Math.min(...part.map((b) => b.low)),
            close: part[part.length - 1].close,
            volume: part.reduce((s, b) => s + (b.volume ?? 0), 0),
          });
        }
      }
    }
    this.cutCache.set(key, { at: t, from: bars, lower, bars: out });
    return out;
  }

  /** A higher timeframe than the chart's: its period (seconds), and the key
   *  of the chart-interval bars its forming bar is rebuilt from. */
  private formingSource(key: string, e: Entry): { period: number } | null {
    if (!this.chartInterval || e.resolution === this.chartInterval) return null;
    const period = intervalSeconds(e.resolution) || (/M$/.test(e.resolution) ? 31 * 86400 * (parseInt(e.resolution, 10) || 1) : 0);
    if (!(period > this.chartSeconds) || !this.chartSeconds) return null;
    const lowerKey = this.entryKey(e.symbol, this.chartInterval);
    let deps = this.dependents.get(lowerKey);
    if (!deps) this.dependents.set(lowerKey, (deps = new Set()));
    deps.add(key);
    return { period };
  }

  /** `changed`: keys (`symbol|resolution`) whose bars arrived or moved (`live`: only the newest bar moved).
   *  `slot`: live subscription slot prefix. */
  constructor(
    private readonly notify: (keys: Set<string>, live: boolean) => void,
    private readonly slot: string,
  ) {
    // A data plugin changed some symbols' events: the studies reading them get the new ones.
    this.stopEventChanges = onPluginEventsChanged((affects) => {
      for (const [key, list] of this.eventLists) {
        const symbol = key.slice(0, key.lastIndexOf("|"));
        if (list && affects(symbol)) this.loadEvents(key, symbol);
      }
    });
  }
  private readonly stopEventChanges: () => void;

  /** The chart's symbol and session changed. */
  setChartSession(ticker: string | undefined, session: SessionId): void {
    this.chartTicker = (ticker ?? "").trim().toUpperCase();
    this.chartSession = session;
  }

  /** Session of a study's bars of `symbol` (upper case). */
  private sessionOf(symbol: string): SessionId {
    return symbol === this.chartTicker ? this.chartSession : SESSION;
  }

  /** Key of a study's bars of `symbol` (upper case) on `resolution`: the session is part of it when not the regular one. */
  private entryKey(symbol: string, resolution: string): string {
    const session = this.sessionOf(symbol);
    return session === SESSION ? keyOf(symbol, resolution) : `${keyOf(symbol, resolution)}@${session}`;
  }

  /** Accessor key of a request, for the studies' usage sets. */
  key(symbol: string, timeframe: string, chartInterval: string): string {
    return this.entryKey(symbol.trim().toUpperCase(), resolutionOf(timeframe, chartInterval));
  }

  /** Bars of `symbol` on `timeframe`; undefined while loading (the load starts), [] when it cannot be loaded. */
  bars(symbol: string, timeframe: string, chartInterval: string): Bar[] | undefined {
    const sym = symbol.trim().toUpperCase();
    const resolution = resolutionOf(timeframe, chartInterval);
    const key = this.entryKey(sym, resolution);
    let e = this.entries.get(key);
    if (!e) {
      e = { symbol: sym, resolution, session: this.sessionOf(sym), lower: false, wantFrom: Infinity, bars: null, seen: null, failed: false, exhausted: false, extending: false, volBase: null, lastDay: null, tickBar: null, stopLive: null, idle: null };
      this.entries.set(key, e);
      this.load(key, e);
    }
    this.inUse(e);
    if (e.failed) return [];
    if (!e.bars) return undefined;
    if (!e.seen) e.seen = scriptBars(e.bars, scriptChartContext(e.symbol, e.resolution, e.session));
    return this.cut(key, e.seen);
  }

  /** Accessor key of a lower-timeframe request. */
  lowerKey(symbol: string, resolution: string, session: SessionId): string {
    return `${symbol.trim().toUpperCase()}|${resolution}|${session}`;
  }

  /** Bars of `symbol` on `resolution` in `session` (raw bar times), loaded back to `from` (seconds): undefined
   *  while the first load runs, [] when they cannot be loaded; older bars follow while they load. */
  lowerBars(symbol: string, resolution: string, session: SessionId, from: number): Bar[] | undefined {
    const sym = symbol.trim().toUpperCase();
    const key = this.lowerKey(sym, resolution, session);
    let e = this.entries.get(key);
    if (!e) {
      e = { symbol: sym, resolution, session, lower: true, wantFrom: from, bars: null, seen: null, failed: false, exhausted: false, extending: false, volBase: null, lastDay: null, tickBar: null, stopLive: null, idle: null };
      this.entries.set(key, e);
      this.load(key, e);
    } else if (from < e.wantFrom) {
      e.wantFrom = from;
      this.extend(key, e);
    }
    this.inUse(e);
    if (e.failed) return [];
    return e.bars ? this.cut(key, e.bars) : undefined;
  }

  /** Accessor key of a symbol's dividends / splits. */
  eventsKey(symbol: string): string {
    return `${symbol.trim().toUpperCase()}|events`;
  }

  /** Dividends and splits of `symbol`, time-ascending; undefined while they load (the studies that read them
   *  calculate again when they arrive), [] when there are none or they cannot be loaded. */
  events(symbol: string): ChartEvent[] | undefined {
    const key = this.eventsKey(symbol);
    if (!this.eventLists.has(key)) {
      this.eventLists.set(key, null);
      this.loadEvents(key, symbol.trim().toUpperCase());
    }
    return this.eventLists.get(key) ?? undefined;
  }

  /** Dividends, splits and earnings of `symbol` as scripts read them (`request.dividends`...); undefined while they
   *  load. */
  scriptEvents(symbol: string): SymbolEvents | undefined {
    const list = this.events(symbol);
    return list && scriptEvents(list);
  }

  /** Read a symbol's events; the studies reading them calculate again when they arrive. */
  private loadEvents(key: string, symbol: string): void {
    getEvents(symbol)
      .catch(() => [] as ChartEvent[])
      .then((list) => {
        if (this.disposed || !this.eventLists.has(key)) return;
        this.eventLists.set(key, list);
        this.changed(new Set([key]), false);
      });
  }

  /** Accessor key of a symbol's fundamentals. */
  fundamentalsKey(symbol: string): string {
    return `${symbol.trim().toUpperCase()}|fundamentals`;
  }

  /** Financial statement items and earnings of `symbol`: undefined while they load (the studies that read them
   *  calculate again when they arrive), null when the symbol has none or they cannot be loaded. */
  fundamentals(symbol: string): Fundamentals | null | undefined {
    const key = this.fundamentalsKey(symbol);
    if (!this.fundamentalSets.has(key)) {
      this.fundamentalSets.set(key, undefined);
      getFundamentals(symbol).then((f) => {
        if (this.disposed || !this.fundamentalSets.has(key)) return;
        this.fundamentalSets.set(key, f);
        this.changed(new Set([key]), false);
      });
    }
    return this.fundamentalSets.get(key);
  }

  /** The bars of a key (`symbol|interval`) could not be loaded (unknown symbol, not served). */
  failed(key: string): boolean {
    return this.entries.get(key)?.failed ?? false;
  }

  /** Time zone, session, price grid and the other fields of `symbol`: undefined until its session and its reference
   *  data are known (the studies that read it calculate again when the reference data arrives). */
  symbolInfo(symbol: string): SymbolInfo | undefined {
    const sym = symbol.trim().toUpperCase();
    const s = cachedSymbolSessions(sym);
    if (!s) return undefined;
    if (!symbolDetails(sym)) {
      if (!this.detailsAsked.has(sym)) {
        this.detailsAsked.add(sym);
        void symbolDetailsLoaded(sym).then(() => {
          if (this.disposed) return;
          this.changed(new Set([...this.entries.keys()].filter((k) => this.entries.get(k)!.symbol === sym)), false);
        });
      }
      return undefined;
    }
    return {
      ...scriptSymbolFields(sym),
      timezone: s.timeZone,
      session: s.regularScript,
      regularSession: s.regularScript,
      mintick: s.mintick,
      minmove: s.minmove,
      pricescale: s.pricescale,
      pointvalue: s.pointValue,
      mincontract: DEFAULT_SYMBOL.qtyStep,
    };
  }

  /** The chart's loaded bars changed: the other symbols cover them back to their first bar. */
  setChartSpan(firstTime: number | undefined, chartSeconds: number, chartInterval = ''): void {
    this.chartFirst = firstTime ?? Infinity;
    this.chartSeconds = chartSeconds;
    this.chartInterval = chartInterval;
    for (const [key, e] of this.entries) this.extend(key, e);
  }

  /** Drop the symbols no study read in the last calculations (`used`: keys in use), after a while; one that could not
   *  be loaded at once, so that it is tried again when a study asks for it again. */
  retain(used: Set<string>): void {
    for (const [key, e] of [...this.entries]) {
      if (used.has(key)) this.inUse(e);
      else if (e.failed) this.drop(key, e);
      else if (e.bars) e.idle ??= setTimeout(() => this.drop(key, e), IDLE_MS);
    }
  }

  private inUse(e: Entry): void {
    if (e.idle) clearTimeout(e.idle);
    e.idle = null;
  }

  private drop(key: string, e: Entry): void {
    if (this.entries.get(key) !== e) return;
    this.release(e);
    this.entries.delete(key);
  }

  private release(e: Entry): void {
    this.inUse(e);
    e.stopLive?.();
  }

  /** Symbol, interval or session of the chart changed, or the chart reloads: everything is fetched again. */
  clear(): void {
    for (const e of this.entries.values()) this.release(e);
    this.entries.clear();
    this.eventLists.clear();
    this.fundamentalSets.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.stopEventChanges();
    this.clear();
  }

  private alive(key: string, e: Entry): boolean {
    return !this.disposed && this.entries.get(key) === e;
  }

  private load(key: string, e: Entry): void {
    if (!isSupportedResolution(e.resolution) && tickCount(e.resolution) === null) {
      e.failed = true;
      return;
    }
    getBars(e.symbol, e.resolution, e.session)
      .then((r) => {
        if (!this.alive(key, e)) return;
        e.bars = r.bars
          .filter((c) => c.time != null && c.open != null && c.high != null && c.low != null && c.close != null)
          .map((c) => ({ time: c.time!, open: c.open!, high: c.high!, low: c.low!, close: c.close!, volume: c.volume ?? 0 }));
        const day = r.daily?.[r.daily.length - 1];
        e.lastDay = day?.time != null ? { time: day.time, volume: day.volume ?? 0 } : null;
        e.seen = null;
        this.startLive(key, e);
        this.extend(key, e);
        this.changed(new Set([key]), false);
      })
      .catch((err) => {
        if (!this.alive(key, e)) return;
        console.warn(`[indicators] bars of ${e.symbol} (${e.resolution}) could not be loaded`, err);
        e.failed = true;
        this.changed(new Set([key]), false);
      });
  }

  /** Older bars of an intraday timeframe back to the chart's first bar (a lower-timeframe entry: back to the time
   *  its study asks for). A timeframe below the chart's goes back MAX_INTRABARS bars at most, ticks MAX_TICKS. */
  private extend(key: string, e: Entry): void {
    const target = e.lower ? e.wantFrom : this.chartFirst;
    if (!e.bars || e.failed || e.exhausted || e.extending || !Number.isFinite(target)) return;
    const ticks = tickCount(e.resolution);
    if (!isIntradayResolution(e.resolution) && !isSecondResolution(e.resolution) && ticks === null) return;
    if (ticks !== null && e.bars.length * ticks >= MAX_TICKS) return;
    const first = e.bars.length ? (e.bars[0].time as number) : Infinity;
    if (first <= target || !Number.isFinite(first)) return;
    let spanDays = Math.ceil((first - target) / 86400) + 1;
    // Below the chart's timeframe (`request.security_lower_tf`): the last MAX_INTRABARS bars at most, the ones a
    // script is given, in pages of what is left of them (a whole long chart's span of seconds in one request is
    // millions of bars).
    const seconds = intervalSeconds(e.resolution);
    if (!e.lower && seconds && this.chartSeconds && seconds < this.chartSeconds) {
      const left = MAX_INTRABARS - e.bars.length;
      if (left <= 0) return;
      spanDays = Math.min(spanDays, Math.ceil((left * seconds) / 86400));
    }
    e.extending = true;
    // A server that cannot be reached is tried again, as for the first load: only an answer ends the history.
    retryTransient(() => getBarsBefore(e.symbol, e.resolution, first, e.session, spanDays), () => this.alive(key, e))
      .then((rows) => {
        if (!this.alive(key, e) || !e.bars) return;
        const older = rows
          .filter((c) => c.time != null && c.close != null && (c.time as number) < first)
          .map((c) => ({ time: c.time!, open: c.open!, high: c.high!, low: c.low!, close: c.close!, volume: c.volume ?? 0 }));
        if (older.length === 0) e.exhausted = true;
        else {
          e.bars = [...older, ...e.bars];
          e.seen = null;
          this.changed(new Set([key]), false);
        }
      })
      .catch(() => {
        e.exhausted = true;
      })
      .finally(() => {
        e.extending = false;
        if (this.alive(key, e)) this.extend(key, e);
      });
  }

  private startLive(key: string, e: Entry): void {
    const slot = `${this.slot}:sym:${key}`;
    setLiveSymbol(e.symbol, slot).catch(() => {});
    const n = tickCount(e.resolution);
    // A tick timeframe takes the symbol's ticks: its data plugin's, or the app's own on a real-time session.
    if (n !== null) setTickSubscription(e.symbol, slot).catch(() => {});
    let off: (() => void) | null = null;
    let dead = false;
    const moved = () => {
      e.seen = null;
      this.changed(new Set([key]), true);
    };
    const listening =
      n !== null
        ? onTicks((ev) => {
            if (!this.alive(key, e) || !e.bars || ev.symbol.toUpperCase() !== e.symbol) return;
            if (this.mergeTicks(e, ev.ticks, n)) moved();
          })
        : subscribeBars(() => e.symbol, () => e.resolution, (bar) => {
            if (!this.alive(key, e) || !e.bars) return;
            if (this.mergeLive(e, bar)) moved();
          }, () => e.session);
    listening.then((u) => {
      if (dead) u();
      else off = u;
    });
    e.stopLive = () => {
      dead = true;
      off?.();
      setLiveSymbol(null, slot).catch(() => {});
      if (n !== null) setTickSubscription(null, slot).catch(() => {});
    };
  }

  /** Live ticks into the bars of `n` ticks, as the tick charts do: a tick goes into the last bar until it holds `n`,
   *  then starts the next one; a bar loaded with the history is a whole one. Ticks out of the entry's session are left
   *  out, as in the history. False = nothing moved. */
  private mergeTicks(e: Entry, ticks: readonly Tick[], n: number): boolean {
    const bars = e.bars!;
    const spec = cachedSymbolSessions(e.symbol)?.spec(e.session);
    let moved = false;
    for (const t of ticks) {
      if (t.timeMs === null || t.price === null) continue;
      if (spec && !spec.contains(Math.floor(t.timeMs / 1000))) continue;
      const last = bars[bars.length - 1];
      const volume = t.volume ?? 0;
      if (last && e.tickBar && e.tickBar.time === last.time && e.tickBar.count < n) {
        bars[bars.length - 1] = { ...last, high: Math.max(last.high, t.price), low: Math.min(last.low, t.price), close: t.price, volume: (last.volume ?? 0) + volume };
        e.tickBar.count++;
      } else {
        // A tick older than the last bar is in the history already.
        if (last && t.timeMs / 1000 < (last.time as number)) continue;
        const time = last ? nextTickBarTime(t.timeMs, last.time as number) : t.timeMs / 1000;
        bars.push({ time, open: t.price, high: t.price, low: t.price, close: t.price, volume });
        e.tickBar = { time, count: 1 };
      }
      moved = true;
    }
    return moved;
  }

  /** A live bar into the loaded bars, with the chart's volume rules per source. False = nothing moved. */
  private mergeLive(e: Entry, bar: LiveBar): boolean {
    const bars = e.bars!;
    const last = bars[bars.length - 1];
    const lastTime = last ? (last.time as number) : -1;
    if (bar.time < lastTime) return false;
    if (!last || bar.time > lastTime) {
      bars.push({ time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume });
      // A new week / month bar holds the current day's volume only: the day's next updates replace it.
      e.volBase = { barTime: bar.time, dayTime: bar.dayTime ?? 0, base: 0 };
      return true;
    }
    const iv = e.resolution;
    let volume: number;
    if (bar.volumeIsIncrement) volume = (last.volume ?? 0) + bar.volume;
    else if (iv === "1" || iv === "1D" || isSecondResolution(iv)) volume = bar.volume;
    else if (!isIntradayResolution(iv)) {
      const day = bar.dayTime ?? 0;
      if (!e.volBase || e.volBase.barTime !== bar.time || e.volBase.dayTime !== day) {
        // The volume of the days before the current one.
        const today = e.lastDay?.time === day ? e.lastDay.volume : 0;
        e.volBase = { barTime: bar.time, dayTime: day, base: Math.max(0, (last.volume ?? 0) - today) };
      }
      volume = e.volBase.base + bar.volume;
    } else volume = Math.max(last.volume ?? 0, bar.volume);
    const next = { time: last.time, open: last.open, high: Math.max(last.high, bar.high), low: Math.min(last.low, bar.low), close: bar.close, volume };
    if (next.high === last.high && next.low === last.low && next.close === last.close && next.volume === last.volume) return false;
    bars[bars.length - 1] = next;
    return true;
  }
}
