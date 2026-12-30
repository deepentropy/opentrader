/*
 * Datafeed live bars — what the live stream sends (minute aggregates,
 * 1-second bars, trades, a data plugin's quotes) made the bar of a resolution
 * that takes it. The subscription that feeds them is subscribeBars in
 * ./datafeed, the front door, which re-exports these.
 */
import type { ChartAggregate, ChartTrade, PluginTrade, SecondAggregate } from "./datafeed-live";
import { localDay, localToUtc, cachedSymbolSessions, type SessionId, type SessionSpec, type SymbolSessions } from "./session";
import { periodStart } from "./bars/chart-aggregate";
import { SECOND_INTERVALS, dailyFamily, minuteConfig, pluginBuilds, symbolMinutes } from "./datafeed-resolutions";
import { sessionBaseMinutes, sessionBucketStart } from "./datafeed-session-bars";

export type LiveBar = {
  /** Bucket start (UNIX seconds) for the resolution. */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  /** Daily-bar stamp of the tick's trading day (daily family only). For
   *  1W/1M the tick's `volume` covers TODAY only, not the forming bucket's
   *  cumulative — this lets the consumer reset its per-day volume baseline
   *  when the day advances (see ChartView's applyLiveBar). */
  dayTime?: number;
  /** Start of the minute the tick is in (minute family only): in a bar of several minutes the tick's `volume` covers
   *  that MINUTE only, which the consumer puts on top of the minutes before (#475). */
  minuteTime?: number;
  /** `volume` covers only part of the bucket (a 1-second stream bar inside a
   *  5S…45S bucket): the consumer ADDS it to the bucket instead of replacing. */
  volumeIsIncrement?: boolean;
};

/** Daily-bar stamp of the trading day `timeSec` belongs to: local midnight
 *  of that day in the symbol's exchange time zone, the timestamp convention
 *  of the provider's daily bars (verified on the current provider: US daily
 *  bars stamp 04:00/05:00 UTC = 00:00 New York). The day is the one of the extended
 *  session in progress at `timeSec`, else of the last one that closed. */
function dailyBarStamp(spec: SessionSpec, timeSec: number): number {
  const day = spec.currentOrPrevious(timeSec)?.day ?? localDay(spec.timeZone, timeSec);
  return localToUtc(spec.timeZone, day, 0);
}

/** Bucket a raw per-minute aggregate tick into a bar for `resolution`. Returns
 *  null when the resolution does not take live bar updates (the second family:
 *  a minute aggregate cannot honestly form sub-minute bars — seconds take the
 *  1-second stream, see {@link bucketSecondBar}, plus the REST tail refetch in
 *  ChartView), so the caller skips it. The returned
 *  bar carries the *tick's* OHLC at the bucket boundary; the caller merges it
 *  into / appends it onto the loaded series. */
export function bucketLiveTick(
  resolution: string,
  tick: ChartAggregate,
  session: SessionId = "ETH",
): LiveBar | null {
  // Daily family (1D/1W/1M): the poller rides today's full-session day bar
  // along on the tick, so the update is exact (open/high/low cover the whole
  // session even when the app attached mid-day — a warm daily history load
  // deliberately skips today's forming bar and this fills it). Bucketed to
  // the daily-bar stamp, then to the week/month key for 1W/1M.
  // Session-independent, like the historical daily path (no RTH variant).
  // Sessions resolve before the first bars of a symbol: none yet means no
  // loaded series to update.
  const sessions = cachedSymbolSessions(tick.symbol);
  if (!sessions) return null;
  // An interval its data plugin can't build has no bars to update.
  if (!pluginBuilds(sessions, resolution)) return null;
  const dailyCfg = dailyFamily(resolution);
  if (dailyCfg) {
    // Day-bar only: pre-market snapshots carry no day bar yet (today's daily
    // candle shows only once the regular session trades), and the minute bar
    // would fabricate one from pre-market prices.
    const src = tick.day;
    if (!src) return null;
    // A day-only tick (no minute bar in the snapshot) stamps time=0; fall back
    // to the day bar's own update stamp for the trading-day derivation.
    const dayTime = dailyBarStamp(sessions.extended, tick.time > 0 ? tick.time : src.time);
    return {
      time: dailyCfg.aggregate ? periodStart(dayTime, dailyCfg.aggregate, sessions.regular) : dayTime,
      open: src.open,
      high: src.high,
      low: src.low,
      close: src.close,
      volume: src.volume,
      dayTime,
    };
  }
  // Day-only fallback ticks (time=0) carry day OHLC, not a minute bar — they
  // must never form an intraday bucket.
  if (tick.time <= 0) return null;
  const time = minuteBucket(sessions, resolution, tick.time, session);
  if (time === null) return null;
  return {
    time,
    open: tick.open,
    high: tick.high,
    low: tick.low,
    close: tick.close,
    volume: tick.volume,
    minuteTime: tick.time,
  };
}

/** Start of the minute-family bar of `resolution` that takes `timeSec`; null for another family, or a time outside
 *  the chosen session (RTH: pre/post), which has no bar to extend. */
function minuteBucket(sessions: SymbolSessions, resolution: string, timeSec: number, session: SessionId): number | null {
  const intra = minuteConfig(resolution);
  if (!intra) return null;
  const spec = sessions.spec(session);
  const iv = spec.at(timeSec);
  if (!iv) return null;
  const bucketSecs = intra.mins * 60;
  // Re-aggregated sizes (1H regular hours, 2H and 4H) take the history's
  // buckets (sessionBucketStart); the others keep the provider's clock grid,
  // which already breaks at the open; a source's own grid (barOrigin) is kept too.
  const base = sessionBaseMinutes(spec, intra.mins, symbolMinutes(sessions), sessions.barOrigin !== null);
  return sessions.barOrigin !== null
    ? sessions.barGridStart(timeSec, bucketSecs)
    : base !== null
      ? sessionBucketStart(spec, iv, timeSec, bucketSecs, base)
      : Math.floor(timeSec / bucketSecs) * bucketSecs;
}

/** Bucket a subscriber's streamed trades into a bar for `resolution`: minute bars take their price and add their
 *  volume; daily, weekly and monthly bars take the price of the regular session's (their volume is the polled day
 *  bar's). Null for the second family (the 1-second stream) and outside the chosen session. */
export function bucketTrade(resolution: string, trade: ChartTrade, session: SessionId = "ETH"): LiveBar | null {
  const sessions = cachedSymbolSessions(trade.symbol);
  if (!sessions || !pluginBuilds(sessions, resolution)) return null;
  const prices = { open: trade.price, high: trade.high, low: trade.low, close: trade.price, volumeIsIncrement: true };
  const dailyCfg = dailyFamily(resolution);
  if (dailyCfg) {
    if (!trade.regular) return null;
    const dayTime = dailyBarStamp(sessions.extended, trade.time);
    return { time: dailyCfg.aggregate ? periodStart(dayTime, dailyCfg.aggregate, sessions.regular) : dayTime, ...prices, volume: 0, dayTime };
  }
  const time = minuteBucket(sessions, resolution, trade.time, session);
  return time === null ? null : { time, ...prices, volume: trade.volume, minuteTime: Math.floor(trade.time / 60) * 60 };
}

/** Bucket a 1-second stream bar into a bar for a second-family `resolution`
 *  (1S…45S). Null for any other family (minute / daily charts stay on the
 *  per-minute aggregates) and outside the chosen session. For buckets
 *  wider than one second the bar carries `volumeIsIncrement`. */
export function bucketSecondBar(
  resolution: string,
  bar: SecondAggregate,
  session: SessionId = "ETH",
): LiveBar | null {
  const second = SECOND_INTERVALS[resolution];
  if (!second) return null;
  const sessions = cachedSymbolSessions(bar.symbol);
  if (!sessions || !sessions.spec(session).contains(bar.time)) return null;
  return {
    time: Math.floor(bar.time / second.mult) * second.mult,
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
    volumeIsIncrement: second.mult > 1,
  };
}

/** Bucket a data plugin's quote, taken as a trade, into a bar for a second-family `resolution` (#421): the plugin's
 *  minute bars cannot form these. The bar takes its price and adds its volume. Null for any other family (the
 *  plugin's minute and daily bars update those), an interval the plugin can't build, and outside the chosen session. */
export function bucketPluginTrade(resolution: string, trade: PluginTrade, session: SessionId = "ETH"): LiveBar | null {
  const second = SECOND_INTERVALS[resolution];
  if (!second) return null;
  const sessions = cachedSymbolSessions(trade.symbol);
  if (!sessions || !pluginBuilds(sessions, resolution) || !sessions.spec(session).contains(trade.time)) return null;
  return {
    time: Math.floor(trade.time / second.mult) * second.mult,
    // The quotes of one second sent together: the first, highest, lowest and last of them.
    open: trade.open,
    high: trade.high,
    low: trade.low,
    close: trade.price,
    volume: trade.volume,
    volumeIsIncrement: true,
  };
}
