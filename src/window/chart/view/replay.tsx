/*
 * Bar Replay on a chart view: the pane's replay handle (cut the loaded bars at
 * the replay time, reveal them update by update, back to live), the bar
 * selection layer (blue line, scissors, dimmed future, "Re:" time label), the
 * "Replay" watermark and the legend status.
 *
 * The replay cursor and the toolbar state live in data/replay.ts; this part
 * only serves its pane.
 */
import { Show, createEffect, createMemo, createSignal, on, onCleanup, untrack, type Accessor, type JSX } from "solid-js";
import { CrosshairMode, MismatchDirection, type Time } from "lightweight-charts";
import {
  bumpReplayEpoch,
  isPaneInReplay,
  isPaneTooDeep,
  registerReplayPane,
  replayOfTab,
  replayPaneReloaded,
  selectBar,
  leavePane,
  setReplayActivePane,
  type ReplayUnavailable,
} from "../../../data/replay";
import {
  DAILY_ARCHIVE_START,
  getBars,
  getBarsBefore,
  getTicksFrom,
  isChartableResolution,
  isEconomicSymbol,
  isLocalSymbol,
  isIntradayResolution,
  isSecondResolution,
  isTickResolution,
  symbolServesResolution,
  tickCount,
} from "../../../data/datafeed";
import { tickBarMs, tickBars, type TickRow } from "../../../data/tick-bars";
import { TickReplayFeed } from "../tick-replay-feed";
import { lastAtOrBefore } from "../time-search";
import { barTimeToDate, dateToBarTime, utcToWall, wallTimeToUtc } from "../day-key";
import { cachedSymbolSessions } from "../../../data/session";
import { providerCapabilities } from "../../../data/providers/capabilities";
import { ReplayFeed, shownEnd } from "../replay-feed";
import { ReplayWatermarkPrimitive } from "../replay-watermark";
import { readFontFamily } from "../chart-tokens";
import { iconNode } from "../inline-icon";
import type { ChartTypeId, OHLC } from "../chart-types";
import { toOHLC } from "./helpers";
import { replayBroker } from "../../../data/trading/replay-broker";
import type { Bar } from "../../../backtester/types";
import { type ChartCx } from "./context";
import { translate, translateWith } from "../../../i18n/translator";
import { serverNow } from "../../../data/server-clock";

/** Chart styles Bar Replay does not run on (the reference app: price-based styles and
 *  the profile styles). */
const UNSUPPORTED: ReadonlySet<ChartTypeId> = new Set<ChartTypeId>(["renko", "pb", "kagi", "pnf", "range", "volFootprint", "tpo", "svp"]);

/** Status of the chart in the legend while replay is on. */
export type ReplayLegendStatus = "select" | "pause" | "play" | null;

/** What createReplay adds to the chart context. */
export interface ReplayApi {
  /** The chart shows replayed bars (live bars are not merged). */
  readonly replayActive: boolean;
  /** The apply of loaded bars ended (symbol-load): a chart in replay is cut
   *  again at the replay time; one leaving it goes to the last bar. */
  replayAfterApply: () => void;
  /** Older bars were put in front of the series during the replay. */
  replayOnPrepend: (older: OHLC[]) => void;
  /** Legend status of this chart. */
  replayStatus: Accessor<ReplayLegendStatus>;
  /** The chart is in Bar Replay: the replay watermark draws the symbol lines. */
  replayWatermark: Accessor<boolean>;
  ReplaySelectLayer: () => JSX.Element;
}

/** Trading days of sub-bars loaded per request, by update interval. */
function chunkDays(update: string): number {
  if (/S$/.test(update)) return 1;
  const m = Number(update);
  if (m <= 5) return 5;
  if (m < 60) return 20;
  return 60;
}

/** Trading days of chart bars loaded before an old replay time (the
 *  interval's own first window, as the chart loads it). */
function windowDays(iv: string): number {
  if (/S$/.test(iv)) return 2;
  const m = Number(iv);
  if (m <= 1) return 5;
  if (m <= 5) return 10;
  if (m <= 15) return 30;
  if (m <= 30) return 60;
  if (m <= 60) return 90;
  if (m <= 120) return 180;
  return 252;
}

/** Load ahead while fewer sub-bars than this are queued. */
const LOW_WATER = 120;
/** Ticks read per request in a tick chart's replay. */
const TICK_PAGE = 5000;

/** The scissors glyph of the selection line (24 x 24): the open icon set's scissors on its 256 grid, turned
 *  blades up and fitted to the box by SCISSORS_FIT (the 1 px outline is 12.56 units of that grid). */
const SCISSORS =
  "M236.52,187.09l-143-97.87a36,36,0,1,0-14.38,17.27l21.39,21.69L79.15,149.54l0,0a35.91,35.91,0,1,0,14.38,17.27l26.91-18.41L170,198.64a32.26,32.26,0,0,0,22.7,9.37,31.52,31.52,0,0,0,4.11-.27l.28,0,36.27-6.11a8,8,0,0,0,3.19-14.5Zm-162.38-97A20,20,0,1,1,80,76,20,20,0,0,1,74.14,90.13Zm0,104A20,20,0,1,1,80,180,20,20,0,0,1,74.14,194.15Zm61-101.5L169.94,57.4a32.19,32.19,0,0,1,26.84-9.14l.28,0,36,6.07a8.21,8.21,0,0,1,6.09,4.42,8,8,0,0,1-2.67,10.12l-69.93,47.85a4,4,0,0,1-4.51,0l-26.31-18A4,4,0,0,1,135.18,92.65Z";
const SCISSORS_FIT = "translate(1.82 2.03) scale(0.0796) rotate(-90 128 128)";

const isoDay = (iso: string | null | undefined) => (iso ? Date.parse(`${iso}T00:00:00Z`) / 1000 : -Infinity);

export function createReplay(cx: ChartCx): ReplayApi {
  const { paneId, props } = cx;
  // The replay of the pane's tab (each tab has its own).
  const rs = replayOfTab(props.tabId ?? "");
  let feed: ReplayFeed | TickReplayFeed | null = null;
  let active = false;
  /** Bumped by every start / stop: async loads of an older one are dropped. */
  let gen = 0;
  let update = "";
  /** Interval of the feed's bars (the chart's may have changed, its bars not loaded yet). */
  let feedInterval = "";
  /** Time the data shown ends at. */
  let shownUntil: number | null = null;
  /** Start of the next sub-bar request. */
  let nextFrom = 0;
  /** Start of the next request of newer chart bars (a window around an old
   *  replay time). */
  let fullFrom = 0;
  let loading: Promise<void> | null = null;
  /** Back from a replay: the reload lands on the last bar. */
  let exitScroll = false;
  const [firstDaily, setFirstDaily] = createSignal<number | null>(null);

  const interval = () => props.interval ?? "1D";
  /** Bars at a time of day (seconds, minutes, ticks), not dates. */
  const timeBased = () => isIntradayResolution(interval()) || isSecondResolution(interval()) || isTickResolution(interval());

  const unavailable = (): ReplayUnavailable => {
    if (UNSUPPORTED.has(props.chartType ?? "candle")) return "chartType";
    if (!isChartableResolution(interval())) return "interval";
    // Ticks: only a data plugin's symbols with ticks have them (#377).
    if (isTickResolution(interval()) && !symbolServesResolution(props.symbol, interval())) return "interval";
    if (isEconomicSymbol(cx.fullSymbol())) return "symbol";
    return null;
  };

  /** Earliest time the data plan serves an interval at. */
  const depthOf = (id: string): number => {
    // An imported series: its file is the whole depth.
    if (isLocalSymbol(cx.fullSymbol())) return 0;
    const floor = providerCapabilities()?.entitlements?.historyFloor;
    // An interval the symbol has no bars on is never reached: seconds of a data plugin that serves none, ticks of a
    // symbol without them (#378).
    if (!symbolServesResolution(props.symbol, id)) return Infinity;
    if (/^\d+[DWM]$/.test(id)) return isoDay(DAILY_ARCHIVE_START);
    if (/S$/.test(id)) return isoDay(floor?.second);
    return isoDay(floor?.minute);
  };

  // The symbol's first daily bar: where intraday data can start at the most.
  createEffect(() => {
    const sym = props.symbol;
    setFirstDaily(null);
    if (!rs.enabled() || !sym || isEconomicSymbol(cx.fullSymbol())) return;
    let alive = true;
    getBars(sym, "1D", "RTH")
      .then((r) => {
        if (!alive) return;
        const t0 = r.daily?.[0]?.time ?? r.bars[0]?.time;
        setFirstDaily(t0 != null ? (t0 as number) : null);
        bumpReplayEpoch(paneId);
      })
      .catch(() => {});
    onCleanup(() => { alive = false; });
  });

  const firstAvailable = (): number | null => {
    const iv = interval();
    if (/^\d+[DWM]$/.test(iv)) {
      const d = cx.rawDaily[0]?.time as number | undefined;
      return d ?? firstDaily();
    }
    const f = firstDaily();
    return f === null ? null : Math.max(f, depthOf(iv));
  };

  /** Draw `cx.raw` again after a cut. */
  const repaint = () => {
    if (!cx.series) return;
    cx.paintLive(null, true);
  };

  /** Bars per update are shorter than the chart's. */
  const isSub = (upd: string) => {
    // Ticks build the bars of a second / minute / hour chart (#378).
    if (isTickResolution(upd)) return !isTickResolution(interval());
    const sec = (id: string) => {
      const m = /^(\d+)([SDWM])$/.exec(id);
      if (m) return Number(m[1]) * ({ S: 1, D: 86400, W: 7 * 86400, M: 30 * 86400 } as Record<string, number>)[m[2]];
      return Number(id) * 60;
    };
    return sec(upd) < sec(interval());
  };

  /** Load what the feed needs next: newer chart bars of a window around an
   *  old replay time, or the next window of sub-bars. */
  const loadMore = (): Promise<void> => {
    if (loading) return loading;
    const f = feed;
    const g = gen;
    if (f instanceof TickReplayFeed) return loadTicks(f);
    const need = f?.needs() ?? null;
    if (!f || need === null) return Promise.resolve();
    const sym = props.symbol ?? "";
    const sess = props.session ?? "RTH";
    const now = serverNow() / 1000;
    if (need === "full") {
      const days = chunkDays(interval());
      const from = fullFrom;
      const before = from + days * 86400;
      loading = getBarsBefore(sym, interval(), before, sess, days)
        .then((rows) => {
          if (g !== gen || f !== feed) return;
          f.appendFull(toOHLC(rows).filter((b) => (b.time as number) >= from));
          fullFrom = before;
          if (before > now) f.fullOpen = false;
        })
        .catch(() => {
          // A failed request: the next step tries again.
        })
        .finally(() => {
          loading = null;
        });
      return loading;
    }
    if (isTickResolution(update)) {
      loading = readTickSubs(f.queuedUntil ?? -Infinity)
        .then((r) => {
          if (g !== gen || f !== feed || !r) return;
          f.push(r.subs);
          if (!r.more) f.subDone = true;
        })
        .finally(() => {
          loading = null;
        });
      return loading;
    }
    const days = chunkDays(update);
    const from = nextFrom;
    const before = from + days * 86400;
    loading = getBarsBefore(sym, update, before, sess, days)
      .then((rows) => {
        if (g !== gen || f !== feed) return;
        f.push(toOHLC(rows).filter((b) => (b.time as number) >= from));
        nextFrom = before;
        if (before > now) f.subDone = true;
      })
      .catch(() => {
        // A failed request: the next step tries again.
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  };

  // ── Tick updates of a second / minute / hour chart (#378) ──────────────
  /** The next ticks to read: from this millisecond, the first `tickSkip` of it read already. */
  let tickFrom = 0;
  let tickSkip = 0;
  /** A page of ticks from `tickFrom`, as 1-tick sub-bars after `after` (a tick per update). */
  const readTickSubs = async (after: number): Promise<{ subs: OHLC[]; more: boolean } | null> => {
    const p = await getTicksFrom(props.symbol ?? "", tickFrom, TICK_PAGE, props.session ?? "RTH", tickSkip).catch(() => null);
    if (!p) return null;
    if (p.lastMs !== null) {
      tickSkip = p.lastMs === tickFrom ? tickSkip + p.atLast : p.atLast;
      tickFrom = p.lastMs;
    }
    return { subs: toOHLC(tickBars(p.ticks as TickRow[], 1, after)), more: p.more };
  };

  /** The next page of ticks after the replay time (a tick chart). */
  const loadTicks = (f: TickReplayFeed): Promise<void> => {
    if (loading) return loading;
    const g = gen;
    loading = getTicksFrom(props.symbol ?? "", f.fromMs, TICK_PAGE, props.session ?? "RTH", f.skip)
      .then((p) => {
        if (g !== gen || f !== feed) return;
        f.pushPage(p.ticks, p.more, p.lastMs, p.atLast);
      })
      .catch(() => {
        // A failed request: the next step tries again.
      })
      .finally(() => {
        loading = null;
      });
    return loading;
  };

  /** Cut a tick chart at `point`: the bars up to it (a page before it when it is
   *  before the loaded ones), then its ticks one update at a time (#377). */
  const startTicks = async (point: number, n: number, g: number): Promise<boolean> => {
    const raw = cx.raw;
    let bars: OHLC[];
    let fromMs: number;
    if (raw.length > 0 && (raw[0].time as number) <= point) {
      const k = lastAtOrBefore(raw, point);
      bars = raw.slice(0, k + 1);
      // The ticks after the chosen bar: from the first tick of the next one.
      const next = raw[k + 1];
      fromMs = next ? tickBarMs(next.time as number) : serverNow();
    } else {
      const rows = await getBarsBefore(props.symbol ?? "", interval(), point, props.session ?? "RTH").catch(() => null);
      if (g !== gen) return false;
      if (!rows) {
        active = false;
        return false;
      }
      bars = toOHLC(rows);
      fromMs = tickBarMs(point);
      cx.historyExhausted = false;
    }
    const f = new TickReplayFeed(bars, n, fromMs);
    feed = f;
    cx.raw = f.shown;
    repaint();
    cx.chart?.timeScale().scrollToPosition(Math.max(cx.currentTokens().rightOffset, 0), false);
    await loadTicks(f);
    if (g !== gen || f !== feed) return false;
    // Nothing before the replay time nor after it: nothing to replay.
    if (f.shown.length === 0 && f.queueLength === 0) {
      active = false;
      return false;
    }
    return true;
  };

  /** Cut the chart at `point`. */
  const start = async (point: number, upd: string): Promise<boolean> => {
    if (!cx.chart || !cx.series || unavailable() !== null) return false;
    const g = ++gen;
    // Already in replay: start again from the real bars.
    let open = false;
    if (feed) {
      cx.raw = feed.full;
      open = feed.fullOpen;
    } else if (cx.pastWindowEnd !== null) {
      // A window of past bars (Go to far back): its newer bars load as the replay moves on.
      open = true;
      fullFrom = cx.pastWindowEnd;
    } else if (!cx.sliceAtEnd() && cx.raw.length > 0) {
      // The chart is given a slice of older bars (bar-slice.ts): the bars after it load as the replay moves on.
      open = true;
      fullFrom = (cx.raw[cx.raw.length - 1].time as number) + 1;
    }
    feed = null;
    loading = null;
    active = true;
    update = upd;
    const iv = interval();
    feedInterval = iv;
    shownUntil = point;
    const ticks = tickCount(iv);
    if (ticks !== null) return startTicks(point, ticks, g);
    const daily = cx.rawDaily.length > 0;
    // An intraday time outside the loaded bars (before them, or after a
    // window that does not reach today): a window of bars around it (older
    // ones load on scroll-back, newer ones as the replay moves on).
    const lastLoaded = cx.raw.length > 0 ? (cx.raw[cx.raw.length - 1].time as number) : -Infinity;
    if (!daily && (cx.raw.length === 0 || (cx.raw[0].time as number) > point || (open && point > lastLoaded))) {
      const back = windowDays(iv);
      const ahead = chunkDays(iv);
      const before = point + ahead * 86400;
      const rows = await getBarsBefore(props.symbol ?? "", iv, before, props.session ?? "RTH", back + ahead).catch(() => null);
      if (g !== gen) return false;
      if (!rows) {
        active = false;
        return false;
      }
      cx.raw = toOHLC(rows);
      fullFrom = before;
      open = before < serverNow() / 1000;
      cx.historyExhausted = false;
    }
    // No bar at all: nothing to replay. (At the first available time no
    // bar is shown yet; the first update brings it.)
    if (cx.raw.length === 0) {
      active = false;
      return false;
    }
    const sub = isSub(upd);
    const f = new ReplayFeed(cx.raw.slice(), point, sub);
    f.fullOpen = open;
    feed = f;
    cx.raw = f.shown;
    repaint();
    cx.chart.timeScale().scrollToPosition(Math.max(cx.currentTokens().rightOffset, 0), false);
    if (sub) {
      const from = f.subStart;
      if (/^\d+D$/.test(upd)) {
        // Daily sub-bars of a weekly / monthly chart: all loaded already.
        f.seed(toOHLC(cx.rawDaily), point);
        f.subDone = true;
      } else if (from !== null && isTickResolution(upd)) {
        // Ticks from the start of the bar the replay time falls in.
        tickFrom = Math.floor(from * 1000);
        tickSkip = 0;
        const r = await readTickSubs(-Infinity);
        if (g !== gen || f !== feed) return false;
        f.seed(r?.subs ?? [], point);
        if (r && !r.more) f.subDone = true;
      } else if (from !== null) {
        nextFrom = from;
        const days = chunkDays(upd);
        const before = from + days * 86400;
        const rows = await getBarsBefore(props.symbol ?? "", upd, before, props.session ?? "RTH", days).catch(() => null);
        if (g !== gen || f !== feed) return false;
        f.seed(toOHLC(rows ?? []).filter((b) => (b.time as number) >= from), point);
        nextFrom = before;
        if (before > serverNow() / 1000) f.subDone = true;
      } else {
        f.subDone = true;
      }
      cx.raw = f.shown;
      repaint();
    }
    return true;
  };

  const next = async (): Promise<number | null> => {
    for (let i = 0; i < 400; i++) {
      const f = feed;
      if (!f) return null;
      const n = f.nextTime();
      if (n !== undefined) {
        // Load ahead while the queue runs low.
        if (f.subMode && !f.subDone && f.queueLength < LOW_WATER) void loadMore();
        return n;
      }
      await loadMore();
    }
    return null;
  };

  /** A bar for replay trading. */
  const asBar = (b: OHLC): Bar => ({ time: b.time as number, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume ?? 0 });
  const lastShown = (): Bar | null => {
    const s = feed?.shown;
    return s && s.length ? asBar(s[s.length - 1]) : null;
  };

  const advanceTo = (time: number) => {
    const f = feed;
    if (!f || !cx.series) return;
    const changes = f.advanceTo(time);
    cx.raw = f.shown;
    if (changes.length === 0) return;
    shownUntil = shownEnd(time, changes[changes.length - 1], update, feedInterval, f.nextTime());
    replayBroker.paneUpdates(paneId, changes.map((c) => asBar(c.path)), lastShown());
    cx.controller?.setReplayCutoff(time);
    if (changes.length === 1) cx.paintLive(changes[0].bar, changes[0].appended);
    else cx.paintLive(null, true);
  };

  /** Back to live data: the bars are read again and the view goes to the
   *  last bar. */
  const stop = () => {
    gen++;
    const was = active;
    if (feed) cx.raw = feed.full;
    feed = null;
    active = false;
    loading = null;
    shownUntil = null;
    if (was) {
      exitScroll = true;
      cx.setReloadTick((n) => n + 1);
    }
  };

  const exchangeZone = () => cachedSymbolSessions(props.symbol ?? "")?.timeZone ?? "UTC";
  const unregister = registerReplayPane({
    paneId,
    tab: props.tabId ?? "",
    interval,
    unavailable,
    firstAvailable,
    depthOf,
    start: async (pt, upd) => {
      const ok = await start(pt, upd);
      if (ok) {
        replayBroker.paneStarted(paneId, props.symbol ?? "", lastShown());
        // Studies reading other symbols see them up to the replay time too.
        cx.controller?.setReplayCutoff(pt);
      }
      return ok;
    },
    next,
    advanceTo,
    shownUntil: () => shownUntil,
    stop: () => {
      stop();
      replayBroker.paneStopped(paneId);
      cx.controller?.setReplayCutoff(null);
    },
    uid: () => props.chartUid,
    symbol: () => props.symbol ?? "",
    session: () => props.session ?? "RTH",
    dateOnly: () => !timeBased(),
    wallToTime: (d, minutes) =>
      !timeBased()
        ? dateToBarTime(interval(), exchangeZone(), d)
        : wallTimeToUtc(props.timeZone ?? "UTC", d.y, d.m, d.d, Math.floor(minutes / 60), minutes % 60),
    inSession: (sec) => cachedSymbolSessions(props.symbol ?? "")?.spec(props.session ?? "RTH").contains(sec) ?? true,
    timeToWall: (sec) =>
      !timeBased()
        ? barTimeToDate(exchangeZone(), sec)
        : utcToWall(props.timeZone ?? "UTC", sec),
  });
  onCleanup(unregister);
  onCleanup(() => replayBroker.paneStopped(paneId));

  // The focused chart of the shown tab.
  createEffect(() => {
    if (props.active && props.shown !== false) setReplayActivePane(paneId);
  });
  // A style replay does not run on: the chart leaves the replay.
  createEffect(() => {
    if (unavailable() !== null && untrack(() => isPaneInReplay(paneId))) leavePane(paneId);
  });
  // The update interval list follows the chart's interval and data.
  createEffect(() => {
    interval();
    props.symbol;
    bumpReplayEpoch(paneId);
  });

  const replayAfterApply = () => {
    if (isPaneInReplay(paneId)) {
      // New real bars (interval / symbol / session / reload): cut them again
      // at the replay time.
      feed = null;
      replayPaneReloaded(paneId);
      return;
    }
    if (exitScroll && cx.chart) {
      exitScroll = false;
      cx.chart.timeScale().scrollToPosition(Math.max(cx.currentTokens().rightOffset, 0), false);
    }
  };

  const replayOnPrepend = (older: OHLC[]) => {
    if (!feed) return;
    feed.prepend(older);
    cx.raw = feed.shown;
  };

  const replayStatus = createMemo<ReplayLegendStatus>(() => {
    if (!rs.enabled() || unavailable() !== null) return null;
    if (isPaneInReplay(paneId)) return rs.playing() ? "play" : "pause";
    if (rs.selecting()) return "select";
    return null;
  });
  const replayWatermark = createMemo(() => isPaneInReplay(paneId));

  // ── Watermark ─────────────────────────────────────────────────────────────
  const wm = new ReplayWatermarkPrimitive();
  let wmPane: number | null = null;
  createEffect(() => {
    const on = replayWatermark();
    cx.chartReady();
    const pane = cx.mainPane();
    cx.mainPaneEpoch();
    cx.appearance();
    const tokens = cx.currentTokens();
    const lines = cx.watermarkLines();
    if (!cx.chart) return;
    if (wmPane !== null) {
      try { cx.chart.panes()[wmPane]?.detachPrimitive(wm); } catch { /* pane gone */ }
      wmPane = null;
    }
    if (!on) return;
    // The Watermark list's "Replay mode" adds the Replay line; the symbol
    // lines stay as the list sets them.
    const all = tokens.watermarkReplay ? [...lines, { text: translate("Replay"), icon: true }] : lines;
    wm.set(all, tokens.watermarkColor, readFontFamily());
    cx.chart.panes()[pane]?.attachPrimitive(wm);
    wmPane = pane;
  });
  onCleanup(() => {
    if (wmPane !== null) {
      try { cx.chart?.panes()[wmPane]?.detachPrimitive(wm); } catch { /* chart gone */ }
    }
  });

  // ── Bar selection ─────────────────────────────────────────────────────────
  const selectingHere = () => rs.selecting() && unavailable() === null && props.shown !== false;
  /** Hidden crosshair while selecting (the line replaces it). */
  let savedCrosshair: CrosshairMode | null = null;
  createEffect(() => {
    const on = selectingHere();
    cx.chartReady();
    if (!cx.chart) return;
    if (on && savedCrosshair === null) {
      savedCrosshair = cx.chart.options().crosshair.mode;
      cx.chart.applyOptions({ crosshair: { mode: CrosshairMode.Hidden } });
    } else if (!on && savedCrosshair !== null) {
      cx.chart.applyOptions({ crosshair: { mode: savedCrosshair } });
      savedCrosshair = null;
    }
  });

  /** Pointer over this chart while selecting. */
  const [hover, setHover] = createSignal<{ time: number; y: number } | null>(null);
  /** Bumped when the view scrolls / zooms while selecting (line position). */
  const [viewEpoch, setViewEpoch] = createSignal(0);
  createEffect(() => {
    if (!selectingHere()) return;
    cx.chartReady();
    const ts = cx.chart?.timeScale();
    if (!ts) return;
    const bump = () => setViewEpoch((n) => n + 1);
    ts.subscribeVisibleLogicalRangeChange(bump);
    onCleanup(() => ts.unsubscribeVisibleLogicalRangeChange(bump));
  });

  /** The bar under `x` (pane coordinates), clamped to the loaded bars. */
  const barAt = (x: number): number | null => {
    if (!cx.chart || !cx.series || cx.raw.length === 0) return null;
    const ts = cx.chart.timeScale();
    // Over the price axes: the nearest plot edge.
    const px = Math.max(0, Math.min(ts.width() - 1, x - cx.leftAxisWidth()));
    const logical = ts.coordinateToLogical(px);
    if (logical === null) return null;
    const first = ts.timeToIndex(cx.raw[0].time, true);
    const last = ts.timeToIndex(cx.raw[cx.raw.length - 1].time, true);
    if (first === null || last === null) return null;
    const idx = Math.max(first, Math.min(last, Math.round(logical)));
    const d = cx.series.dataByIndex(idx, MismatchDirection.NearestLeft);
    return d ? (d.time as number) : null;
  };

  // ── Caution hint ──────────────────────────────────────────────────────────
  // Reference app: while Bar Replay is on, each chart it covers (the focused
  // one, every shown one in All charts mode) that cannot be replayed shows
  // "Caution! <reason>" at the bottom of its plot. Closed, it stays closed
  // for that reason until the reason changes or replay opens again.
  const CAUTION: Record<string, string> = {
    chartType: "Bar Replay isn't available for this chart type.",
    interval: "Bar Replay isn't available for this time interval.",
    symbol: "Bar Replay isn't available for the current symbol.",
    tooDeep: "The starting point for this chart replay is too far away.",
  };
  const [cautionClosed, setCautionClosed] = createSignal<string | null>(null);
  createEffect(on(rs.enabled, (on) => on && setCautionClosed(null)));
  const cautionReason = createMemo<string | null>(() => {
    if (!rs.enabled() || props.shown === false) return null;
    if (rs.mode() === "ActiveChart" && !props.active) return null;
    const u = unavailable();
    const reason = u ?? (isPaneTooDeep(paneId) ? "tooDeep" : null);
    if (reason === null) return null;
    return cautionClosed() === reason ? null : reason;
  });
  // Back to available: a later problem shows again.
  createEffect(() => {
    if (rs.enabled() && unavailable() === null && !isPaneTooDeep(paneId)) setCautionClosed(null);
  });
  /** Bumped when the plot's size changes (the hint follows its width). */
  const [plotEpoch, setPlotEpoch] = createSignal(0);
  createEffect(() => {
    if (cautionReason() === null) return;
    cx.chartReady();
    const ts = cx.chart?.timeScale();
    if (!ts) return;
    const bump = () => setPlotEpoch((n) => n + 1);
    ts.subscribeSizeChange(bump);
    const ro = new ResizeObserver(bump);
    ro.observe(cx.host);
    onCleanup(() => {
      ts.unsubscribeSizeChange(bump);
      ro.disconnect();
    });
  });
  const CautionHint = () => {
    const geom = createMemo(() => {
      plotEpoch();
      if (!cx.chart || cautionReason() === null) return null;
      const ts = cx.chart.timeScale();
      const left = cx.leftAxisWidth();
      const plot = ts.width();
      const total = cx.host.clientWidth;
      // 95 % of the plot, centred on it; narrow plots: the whole chart less 8 px, no icon.
      const narrow = plot <= 300;
      return {
        left: narrow ? 4 : left + (plot * 0.05) / 2,
        width: narrow ? total - 8 : plot * 0.95,
        bottom: ts.height() + 4,
        narrow,
      };
    });
    return (
      <Show when={geom()}>
        {(g) => (
          <div class="ot-replay-caution" style={{ left: `${g().left}px`, width: `${g().width}px`, bottom: `${g().bottom}px` }}>
            <div class="ot-replay-caution__box" classList={{ "no-icon": g().narrow }} data-name="replay-availability-hint" role="alert">
              <span class="ot-replay-caution__icon" aria-hidden="true">
                {iconNode("glyph-warning-circle-fill-18")}
              </span>
              <span class="ot-replay-caution__text">
                <span class="ot-replay-caution__header">Caution!</span> {CAUTION[cautionReason()!]}
              </span>
              <button type="button" class="ot-replay-caution__close" aria-label="Close" onClick={() => setCautionClosed(cautionReason())}>
                {iconNode("glyph-x-12", { "aria-hidden": "true" })}
              </button>
            </div>
          </div>
        )}
      </Show>
    );
  };

  const ReplaySelectLayer = () => {
    // Line position: the bar under the pointer here, else (All charts) the
    // one under the pointer on another chart.
    const lineTime = () => {
      const h = hover();
      if (h) return h.time;
      return rs.mode() === "AllCharts" ? rs.hoverTime() : null;
    };
    const geom = createMemo(() => {
      const time = lineTime();
      viewEpoch();
      if (time === null || !cx.chart) return null;
      const ts = cx.chart.timeScale();
      const x = ts.timeToCoordinate(time as Time);
      if (x === null) return null;
      const left = cx.leftAxisWidth();
      const plotRight = left + ts.width();
      const axisH = ts.height();
      const h = cx.host.clientHeight - axisH;
      const fmt = cx.chart.options().localization.timeFormatter;
      const label = translateWith("Re: {0}", fmt ? fmt(time as Time) : String(time));
      return { x: left + Math.round(x), plotRight, axisTop: h, axisH, label };
    });
    const dim = () => {
      const bg = cx.studySelectionBg()(0.5);
      return withAlpha(bg, 0.7);
    };
    return (
      <>
      <CautionHint />
      <Show when={selectingHere()}>
        <div
          class="ot-replay-select"
          data-name="replay-select-layer"
          onPointerMove={(e) => {
            const r = cx.paneRoot.getBoundingClientRect();
            const time = barAt(e.clientX - r.left);
            if (time === null) { setHover(null); return; }
            setHover({ time, y: e.clientY - r.top });
            rs.setHoverTime(time);
          }}
          onPointerLeave={() => { setHover(null); rs.setHoverTime(null); }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            const r = cx.paneRoot.getBoundingClientRect();
            const time = barAt(e.clientX - r.left);
            if (time !== null) selectBar(paneId, time);
          }}
          onWheel={(e) => forwardWheel(e, cx.host)}
        >
          <Show when={geom()}>
            {(g) => (
              <>
                <div class="ot-replay-select__dim" style={{ left: `${g().x}px`, width: `${Math.max(0, g().plotRight - g().x)}px`, height: `${g().axisTop}px`, background: dim() }} />
                <div class="ot-replay-select__line" style={{ left: `${g().x - 1}px`, height: `${g().axisTop}px` }} />
                <Show when={hover()}>
                  {(h) => (
                    <svg
                      class="ot-replay-select__scissors"
                      viewBox="0 0 24 24"
                      width="24"
                      height="24"
                      style={{ left: `${g().x - 12}px`, top: `${Math.max(0, Math.min(g().axisTop - 24, h().y - 12))}px` }}
                    >
                      <path d={SCISSORS} transform={SCISSORS_FIT} fill="#0f0f0f" stroke="#fff" stroke-width="12.56" />
                    </svg>
                  )}
                </Show>
                <div class="ot-replay-select__label" style={{ left: `${g().x}px`, top: `${g().axisTop}px`, height: `${g().axisH}px` }}>
                  <span>{g().label}</span>
                </div>
              </>
            )}
          </Show>
        </div>
      </Show>
      </>
    );
  };

  createEffect(() => {
    if (!selectingHere()) setHover(null);
  });

  // The point of the replay is gone: nothing in replay here any more.
  createEffect(() => {
    if (rs.point() === null && active) stop();
  });

  return {
    get replayActive() {
      return active;
    },
    replayAfterApply,
    replayOnPrepend,
    replayStatus,
    replayWatermark,
    ReplaySelectLayer,
  };
}

/** A colour with its alpha multiplied by `a` ("#rrggbb" / "rgb()" / "rgba()"). */
function withAlpha(color: string, a: number): string {
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color.trim());
  if (hex) {
    const n = parseInt(hex[1], 16);
    const base = hex[2] ? parseInt(hex[2], 16) / 255 : 1;
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${base * a})`;
  }
  const m = /^rgba?\(([^)]+)\)$/i.exec(color.trim());
  if (m) {
    const [r, g, b, al] = m[1].split(",").map((s) => Number(s.trim()));
    return `rgba(${r}, ${g}, ${b}, ${(Number.isFinite(al) ? al : 1) * a})`;
  }
  return color;
}

/** Pass a wheel over the selection layer on to the chart canvas under it
 *  (zoom / scroll keep working while a bar is picked). */
export function forwardWheel(e: WheelEvent, host: HTMLElement) {
  const target = document
    .elementsFromPoint(e.clientX, e.clientY)
    .find((el) => host.contains(el) && el instanceof HTMLElement && el.tagName === "TD") ??
    document.elementsFromPoint(e.clientX, e.clientY).find((el) => host.contains(el) && el.tagName === "CANVAS");
  if (!target) return;
  e.preventDefault();
  target.dispatchEvent(new WheelEvent("wheel", e));
}
