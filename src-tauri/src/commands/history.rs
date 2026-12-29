/*
 * History commands — daily / minute / second candles for `symbol`. The
 * assembly (trading-calendar date math, memos, scroll-back windows) lives in
 * `opentrader_core::history`; these hand it the injected provider.
 */
use crate::data::provider::Provider;
use crate::data::types::{Candle, Timespan};
use crate::plugins::data as plugin;
use opentrader_core::history::{self, History};
use tauri::{AppHandle, State};

/// Settings > Service > "Clear cache": the market-data disk cache and the
/// in-memory series and memos (the data plugins' too).
#[tauri::command]
#[specta::specta]
pub async fn clear_cache(app: AppHandle) -> Result<(), String> {
    plugin::clear_recent(&app);
    Ok(history::clear_cache().await?)
}

/// Daily candles of `symbol` over its last `days` sessions. Prices are always
/// split-adjusted; `adjusted` adjusts them for dividends too (here and in
/// every history command below).
#[tauri::command]
#[specta::specta]
pub async fn get_daily_history(
    app: AppHandle,
    provider: State<'_, Provider>,
    symbol: String,
    days: u32,
    adjusted: bool,
) -> Result<History, String> {
    // A data plugin's symbol (plugins/data), here and in the commands below.
    let (feed, hub) = plugin::of(&app);
    if let Some(r) = plugin::route(feed, &symbol) {
        return Ok(History { bars: plugin::recent(feed, hub, &r, Timespan::Day, 1, days).await?, partial: false });
    }
    plugin::refuse_idle(feed, &symbol)?;
    Ok(history::get_daily_history(&provider, symbol, days, adjusted).await?)
}

/// Fetch minute candles for `symbol` over the last `days` trading days,
/// optionally aggregating to a coarser `interval_min` bucket
/// (5, 15, 30, 60, 120, 240). `interval_min <= 1` returns raw 1-minute candles.
/// The gateway buckets server-side, so one REST call returns this ticker's bars
/// split-adjusted; closed sessions are served from the per-session disk cache.
#[tauri::command]
#[specta::specta]
pub async fn get_minute_history(
    app: AppHandle,
    provider: State<'_, Provider>,
    symbol: String,
    days: u32,
    interval_min: u32,
    adjusted: bool,
) -> Result<History, String> {
    let (feed, hub) = plugin::of(&app);
    if let Some(r) = plugin::route(feed, &symbol) {
        return Ok(History { bars: plugin::recent(feed, hub, &r, Timespan::Minute, interval_min.max(1), days).await?, partial: false });
    }
    plugin::refuse_idle(feed, &symbol)?;
    Ok(history::get_minute_history(&provider, symbol, days, interval_min, adjusted).await?)
}

/// Fetch second-granularity bars for `symbol` over the trailing `days`
/// calendar days, bucketed to `mult`-second candles via the gateway's REST
/// aggregates endpoint. Used for the sub-minute interval rows (1S / 5S /
/// 10S / …) where no per-ticker flat file exists.
#[tauri::command]
#[specta::specta]
pub async fn get_second_history(
    app: AppHandle,
    provider: State<'_, Provider>,
    symbol: String,
    mult: u32,
    days: u32,
    adjusted: bool,
) -> Result<History, String> {
    let (feed, hub) = plugin::of(&app);
    if let Some(r) = plugin::route(feed, &symbol) {
        return Ok(History { bars: plugin::recent(feed, hub, &r, Timespan::Second, mult, days).await?, partial: false });
    }
    plugin::refuse_idle(feed, &symbol)?;
    Ok(history::get_second_history(&provider, symbol, mult, days, adjusted).await?)
}

/// The newest `count` ticks of `symbol` before `before_ms` (none: up to now), oldest first; with `from_ms`, the first
/// `count` from then on (Bar Replay). A data plugin's symbol asks its plugin (#376); the app's own data has them for a
/// real-time account; the others are given only the last ones, 15 minutes late (a range is refused).
#[tauri::command]
#[specta::specta]
pub async fn get_ticks(app: AppHandle, symbol: String, before_ms: Option<f64>, from_ms: Option<f64>, count: u32) -> Result<Vec<plugin::Tick>, String> {
    let count = count.clamp(1, MAX_TICKS);
    let (feed, hub) = plugin::of(&app);
    if let Some(r) = plugin::route(feed, &symbol) {
        return Ok(plugin::ticks(feed, hub, &r, before_ms, from_ms, count).await?);
    }
    plugin::refuse_idle(feed, &symbol)?;
    opentrader_core::data::market_rest::fetch_ticks(&symbol, before_ms, from_ms, count).await.map_err(|e| e.to_string())
}

/// Ticks asked at most in one request.
const MAX_TICKS: u32 = 100_000;

/// Live-tail refresh for the seconds frames: `mult`-second bars strictly newer
/// than `since_sec` (UNIX seconds). The 30s refresh loop calls this instead of
/// refetching the whole 1-3 day window; the caller merges the overlap through
/// its live-bar path and falls back to a full refetch when the tail doesn't
/// overlap the loaded series.
#[tauri::command]
#[specta::specta]
pub async fn get_second_history_tail(
    app: AppHandle,
    provider: State<'_, Provider>,
    symbol: String,
    mult: u32,
    since_sec: f64,
    adjusted: bool,
) -> Result<Vec<Candle>, String> {
    let (feed, hub) = plugin::of(&app);
    if let Some(r) = plugin::route(feed, &symbol) {
        let to = opentrader_core::clock::now();
        return Ok(plugin::bars(feed, hub, &r, Timespan::Second, mult, since_sec + 1.0, to, 5_000).await?);
    }
    plugin::refuse_idle(feed, &symbol)?;
    Ok(history::get_second_history_tail(&provider, symbol, mult, since_sec, adjusted).await?)
}

/// Scroll-back pager for the REST-sourced frames (seconds + minutes): one older
/// window of `mult`-`timespan` bars strictly before `before_sec` (the time, in
/// seconds, of the chart's oldest loaded bar). `span_days` sizes the window (in
/// TRADING days — see {@link aggregates_before_window}); `fetch_*_aggs` already
/// sort desc + cap at 50k base units, so the page ends at `before_sec` and the
/// caller pages further back by passing the new oldest time. Returns `[]` when no
/// older bars exist (the renderer reads that as exhausted).
#[tauri::command]
#[specta::specta]
pub async fn get_aggregates_before(
    app: AppHandle,
    provider: State<'_, Provider>,
    symbol: String,
    timespan: Timespan,
    mult: u32,
    // Seconds since epoch. `f64` (not i64) because specta forbids exporting
    // 64-bit ints to TypeScript, and it matches `Candle.time`'s type anyway.
    before_sec: f64,
    span_days: u32,
    adjusted: bool,
) -> Result<Vec<Candle>, String> {
    let (feed, hub) = plugin::of(&app);
    if let Some(r) = plugin::route(feed, &symbol) {
        return Ok(plugin::before(feed, hub, &r, timespan, mult, before_sec, span_days).await?);
    }
    plugin::refuse_idle(feed, &symbol)?;
    Ok(history::get_aggregates_before(&provider, symbol, timespan, mult, before_sec, span_days, adjusted).await?)
}

/// Scroll-back pager for the daily family (1D/1W/1M): older daily candles
/// strictly before `before_sec`, from the same REST daily source as the initial
/// load (so 1W/1M re-aggregate against a single consistent source). The frontend
/// keeps the underlying daily bars and re-aggregates. Returns `[]` when exhausted
/// (e.g. past the key's history floor, see `clamp_to_floor`).
#[tauri::command]
#[specta::specta]
pub async fn get_daily_history_before(
    app: AppHandle,
    provider: State<'_, Provider>,
    symbol: String,
    // Seconds since epoch as `f64` — see `get_aggregates_before`.
    before_sec: f64,
    span_days: u32,
    adjusted: bool,
) -> Result<Vec<Candle>, String> {
    let (feed, hub) = plugin::of(&app);
    if let Some(r) = plugin::route(feed, &symbol) {
        return Ok(plugin::before(feed, hub, &r, Timespan::Day, 1, before_sec, span_days).await?);
    }
    plugin::refuse_idle(feed, &symbol)?;
    Ok(history::get_daily_history_before(&provider, symbol, before_sec, span_days, adjusted).await?)
}
