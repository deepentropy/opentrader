/*
 * History — daily / minute / second candles for `symbol`. All bar data
 * is fetched through the injected `DataProvider` (the provider-agnostic seam);
 * the generic parts — trading-calendar date math, the daily memo, and the
 * scroll-back `before_sec` → range conversion — stay here, independent of vendor.
 * Windows are counted in the symbol's own trading calendar and exchange dates
 * (`SessionCalendar`, from the provider's symbol session).
 * For the gateway provider a cold load is a single HTTP request and warm loads
 * read its per-session disk cache.
 */
use crate::data::gateway;
use crate::data::provider::capabilities::BarFamily;
use crate::data::provider::{entitlements, Provider};
use crate::data::market_rest::split_day;
use crate::data::symbol::SymbolRef;
use crate::data::calendar::SessionCalendar;
use crate::data::types::{Candle, Timespan};
use crate::error::{Error, Result};
use crate::memo::Memo;
use chrono::{Duration, NaiveDate};
use std::sync::Arc;

mod adjustments;
mod archive_join;
mod closed;
mod listing;
mod span;
mod symbol_chain;

use adjustments::with_dividends;
use archive_join::joined_daily;
use span::Span;
use symbol_chain::chained_aggs;

/// Process-memory cache of assembled daily series. The Tauri backend process
/// outlives a front-end reload (Ctrl+R), so a ticker loaded once this session
/// re-displays instantly instead of re-reading ~1254 per-day cache files from
/// disk. Keyed by (full symbol, days); rebuilt once per UTC day so new
/// closed bars and today's bar are picked up — today's still-forming bar is
/// corrected live by the poller, so a slightly stale snapshot here is harmless —
/// and when the day's splits enter the prices (`split_day`).
/// The series is split-adjusted; the dividend adjustment is applied on a copy.
/// One series is up to 30 years of daily bars (a few hundred kilobytes).
static DAILY_MEM: Memo<(String, u32), (NaiveDate, NaiveDate), Arc<Vec<Candle>>> = Memo::large(300);

/// Daily sessions the dividend factors are computed from: the window of the
/// daily chart, so the series is the memoised one.
const DIVIDEND_BASIS_DAYS: u32 = 7560;

/// Settings > Service > "Clear cache": the market-data disk cache and the
/// in-memory series and memos.
pub async fn clear_cache() -> Result<()> {
    DAILY_MEM.clear();
    crate::data::daily_archive::clear_memo();
    crate::data::listings::clear_memo();
    crate::data::market_rest::clear_market_data_cache().await
}

/// The symbol's trading calendar (its session: weekdays, holidays, zone).
async fn calendar_of(provider: &Provider, sym: &SymbolRef) -> Result<SessionCalendar> {
    let session = provider.symbol_session(sym).await?;
    Ok(SessionCalendar::new(&session))
}

/// Clamp `[from, to]` to the key's oldest available bar for `family` (probed
/// entitlement). `None` when the whole window is older than that floor, so
/// nothing is fetched. Asking for days before the floor returns no bars, and
/// the REST cache would then store them as empty no-trade days.
async fn clamp_to_floor(
    family: BarFamily,
    from: NaiveDate,
    to: NaiveDate,
) -> Option<(NaiveDate, NaiveDate)> {
    let floor = entitlements::history_floor(family).await;
    let from = floor.map_or(from, |f| from.max(f));
    (from <= to).then_some((from, to))
}

/// An economic series ("ECONOMICS:<ID>"): its observations as daily bars
/// (open = high = low = close = the value, no volume).
fn economic(sym: &SymbolRef) -> bool {
    crate::data::market_rest::economics::is_economic(&sym.exchange)
}

async fn economic_bars(sym: &SymbolRef) -> Result<Vec<Candle>> {
    let s = crate::data::market_rest::economics::fetch_series(&sym.ticker).await?;
    Ok(s.time
        .iter()
        .zip(&s.value)
        .map(|(&time, &v)| Candle { time, open: v, high: v, low: v, close: v, volume: 0.0 })
        .collect())
}

/// A symbol with daily bars only: an economic series, a closed listing
/// (history/closed.rs).
fn daily_only(sym: &SymbolRef) -> bool {
    economic(sym) || sym.closed().is_some()
}

/// The error of an intraday request on a symbol with daily or coarser data.
pub const DAILY_ONLY: &str = "Intervals less than D are not supported for this symbol";

/// Midnight UTC of a date, as seconds.
fn midnight(d: NaiveDate) -> Option<f64> {
    d.and_hms_opt(0, 0, 0).map(|dt| dt.and_utc().timestamp() as f64)
}

/// The UTC date of a time in seconds (the date itself for [`midnight`]).
fn day_of(sec: f64) -> Option<NaiveDate> {
    chrono::DateTime::from_timestamp(sec as i64, 0).map(|dt| dt.date_naive())
}

/// The split-adjusted daily series of `sym` over its last `days` sessions
/// (see [`joined_daily`]), memoised for the day.
async fn daily_series(provider: &Provider, cal: &SessionCalendar, sym: &SymbolRef, days: u32) -> Result<Arc<Vec<Candle>>> {
    Ok(daily_series_read(provider, cal, sym, days).await?.0)
}

/// [`daily_series`] and whether a part older than the recent series is
/// missing because the server could not be reached.
async fn daily_series_read(
    provider: &Provider,
    cal: &SessionCalendar,
    sym: &SymbolRef,
    days: u32,
) -> Result<(Arc<Vec<Candle>>, bool)> {
    let to = cal.window_end();

    // Instant path: same (ticker, days) already assembled today.
    let as_of = (to, split_day());
    if let Some(series) = DAILY_MEM.get(&(sym.full(), days), |s| *s == as_of) {
        return Ok((series, false));
    }

    let dates = cal.last_trading_days(days.max(1) as usize);
    let wanted_from = *dates.first().unwrap_or(&to);
    let Some((from, to)) = clamp_to_floor(BarFamily::Day, wanted_from, to).await else {
        return Err(no_data("daily", sym, days));
    };

    let joined = joined_daily(provider, cal, sym, wanted_from, from, to, true).await?;
    if joined.bars.is_empty() {
        return Err(no_data("daily", sym, days));
    }
    let bars = Arc::new(joined.bars);
    if joined.complete {
        DAILY_MEM.insert((sym.full(), days), as_of, bars.clone());
    }
    Ok((bars, joined.partial))
}

/// The bars of a history load. `partial`: a part of the company's history
/// (the daily archive, an earlier symbol, a symbol used in between) could not
/// be read because the server could not be reached; the app reads the series
/// again to complete it.
#[derive(serde::Serialize, specta::Type)]
pub struct History {
    pub bars: Vec<Candle>,
    pub partial: bool,
}

/// The error of a scroll-back page whose symbol history could not be read:
/// a transient one, so the page is asked again (a page kept with a gap would
/// never be completed, the next page starts before it).
fn page_without_symbol_history() -> Error {
    gateway::ApiError::transport("symbol history", "lookup failed").into()
}

fn no_data(family: &str, sym: &SymbolRef, days: u32) -> Error {
    Error::not_found(format!("no {family} data for {sym} in last {days} days"))
}

fn invalid_before(before_sec: f64) -> Error {
    Error::invalid(format!("invalid before_sec: {before_sec}"))
}

/// Daily candles of `symbol` over its last `days` sessions. Prices are always
/// split-adjusted; `adjusted` adjusts them for dividends too (here and in
/// every history command below).
pub async fn get_daily_history(
    provider: &Provider,
    symbol: String,
    days: u32,
    adjusted: bool,
) -> Result<History> {
    let sym = SymbolRef::parse(&symbol);
    if economic(&sym) {
        return Ok(History { bars: economic_bars(&sym).await?, partial: false });
    }
    if sym.closed().is_some() {
        // The whole listing at once (no scroll-back), without dividends (the
        // symbol's dividend list is the current security's).
        let key = (sym.full(), 0);
        let as_of = (crate::data::trading_calendar::ny_today(), split_day());
        if let Some(bars) = DAILY_MEM.get(&key, |s| *s == as_of) {
            return Ok(History { bars: (*bars).clone(), partial: false });
        }
        let bars = closed::closed_daily(provider, &sym).await?;
        DAILY_MEM.insert(key, as_of, Arc::new(bars.clone()));
        return Ok(History { bars, partial: false });
    }
    let cal = calendar_of(provider, &sym).await?;
    let (bars, partial) = daily_series_read(provider, &cal, &sym, days).await?;
    let bars = with_dividends(provider, &cal, &sym, (*bars).clone(), adjusted).await?;
    Ok(History { bars, partial })
}

/// Fetch minute candles for `symbol` over the last `days` trading days,
/// optionally aggregating to a coarser `interval_min` bucket
/// (5, 15, 30, 60, 120, 240). `interval_min <= 1` returns raw 1-minute candles.
/// The gateway buckets server-side, so one REST call returns this ticker's bars
/// split-adjusted; closed sessions are served from the per-session disk cache.
pub async fn get_minute_history(
    provider: &Provider,
    symbol: String,
    days: u32,
    interval_min: u32,
    adjusted: bool,
) -> Result<History> {
    let sym = SymbolRef::parse(&symbol);
    if daily_only(&sym) {
        return Err(Error::invalid(DAILY_ONLY));
    }
    let cal = calendar_of(provider, &sym).await?;
    let (from, to) = recent_window(&cal, cal.window_end(), days);
    let Some((from, to)) = clamp_to_floor(BarFamily::Minute, from, to).await else {
        return Err(no_data("minute", &sym, days));
    };

    let (bars, partial) = chained_aggs(provider, &cal, &sym, Span::Minute(interval_min.max(1)), from, to, true, true).await?;
    if bars.is_empty() {
        return Err(no_data("minute", &sym, days));
    }
    let bars = with_dividends(provider, &cal, &sym, bars, adjusted).await?;
    Ok(History { bars, partial })
}

/// Fetch second-granularity bars for `symbol` over the last `days` trading
/// days and today, bucketed to `mult`-second candles via the gateway's REST
/// aggregates endpoint. Used for the sub-minute interval rows (1S / 5S /
/// 10S / …) where no per-ticker flat file exists.
pub async fn get_second_history(
    provider: &Provider,
    symbol: String,
    mult: u32,
    days: u32,
    adjusted: bool,
) -> Result<History> {
    let sym = SymbolRef::parse(&symbol);
    if daily_only(&sym) {
        return Err(Error::invalid(DAILY_ONLY));
    }
    let cal = calendar_of(provider, &sym).await?;
    // Trading days, not calendar days: a 1S/5S chart opened before the first
    // bars of a Monday or of the day after a holiday shows the last session.
    let (from, to) = recent_window(&cal, cal.window_end(), days);
    let Some((from, to)) = clamp_to_floor(BarFamily::Second, from, to).await else {
        return Ok(History { bars: Vec::new(), partial: false });
    };
    let (bars, partial) = chained_aggs(provider, &cal, &sym, Span::Second(mult), from, to, true, true).await?;
    let bars = with_dividends(provider, &cal, &sym, bars, adjusted).await?;
    Ok(History { bars, partial })
}

/// Live-tail refresh for the seconds frames: `mult`-second bars strictly newer
/// than `since_sec` (UNIX seconds). The 30s refresh loop calls this instead of
/// refetching the whole 1-3 day window; the caller merges the overlap through
/// its live-bar path and falls back to a full refetch when the tail doesn't
/// overlap the loaded series.
pub async fn get_second_history_tail(
    provider: &Provider,
    symbol: String,
    mult: u32,
    since_sec: f64,
    adjusted: bool,
) -> Result<Vec<Candle>> {
    let sym = SymbolRef::parse(&symbol);
    if daily_only(&sym) {
        return Ok(Vec::new());
    }
    let bars = provider.second_tail(&sym, mult, since_sec, true).await?;
    if !adjusted || bars.is_empty() {
        return Ok(bars);
    }
    let cal = calendar_of(provider, &sym).await?;
    with_dividends(provider, &cal, &sym, bars, true).await
}

/// The `[from, to]` calendar window a scroll-back page should fetch, given the
/// oldest loaded bar's date (`to`) and how many sessions back to reach.
///
/// `span_days` counts TRADING days, not calendar days. The naive `to - span_days`
/// (calendar) is wrong at every weekend/holiday boundary: the oldest loaded bar
/// usually sits at a session OPEN, so the only same-day bars older than it are
/// premarket — which the caller's RTH filter then drops. The page therefore has
/// to reach the PRIOR session to return anything, and for the sub-minute frames
/// (`span_days` = 1 for 1S/5S, 2 for 10S/15S) a calendar-day window can't span a
/// weekend, so it comes back empty and the renderer latches "history exhausted".
/// Walking the trading calendar guarantees at least one prior session is in the
/// window. `+1` because `trading_days_before` includes `to` itself.
fn aggregates_before_window(cal: &SessionCalendar, to: NaiveDate, span_days: u32) -> (NaiveDate, NaiveDate) {
    let span = span_days.max(1) as usize;
    let from = *cal.trading_days_before(to, span + 1)
        .first()
        .unwrap_or(&to);
    (from, to)
}

/// The dates of a recent intraday window ending on `end` (today): the last
/// `days` trading days before it, and `end` itself (its bars so far). Weekends
/// and holidays are jumped, so the window always holds `days` past sessions.
fn recent_window(cal: &SessionCalendar, end: NaiveDate, days: u32) -> (NaiveDate, NaiveDate) {
    let from = *cal.trading_days_before(end - Duration::days(1), days.max(1) as usize).first().unwrap_or(&end);
    (from, end)
}

/// Scroll-back pager for the REST-sourced frames (seconds + minutes): one older
/// window of `mult`-`timespan` bars strictly before `before_sec` (the time, in
/// seconds, of the chart's oldest loaded bar). `span_days` sizes the window (in
/// TRADING days — see {@link aggregates_before_window}); `fetch_*_aggs` already
/// sort desc + cap at 50k base units, so the page ends at `before_sec` and the
/// caller pages further back by passing the new oldest time. Returns `[]` when no
/// older bars exist (the renderer reads that as exhausted).
pub async fn get_aggregates_before(
    provider: &Provider,
    symbol: String,
    timespan: Timespan,
    mult: u32,
    // Seconds since epoch. `f64` (not i64) because specta forbids exporting
    // 64-bit ints to TypeScript, and it matches `Candle.time`'s type anyway.
    before_sec: f64,
    span_days: u32,
    adjusted: bool,
) -> Result<Vec<Candle>> {
    let sym = SymbolRef::parse(&symbol);
    if daily_only(&sym) {
        return Ok(Vec::new());
    }
    let cal = calendar_of(provider, &sym).await?;
    // The exchange date of the oldest loaded bar.
    let to = cal
        .date_of(before_sec as i64 - 1)
        .ok_or_else(|| invalid_before(before_sec))?;
    let (from, to) = aggregates_before_window(&cal, to, span_days);
    let family = match timespan {
        Timespan::Second => BarFamily::Second,
        Timespan::Minute | Timespan::Day => BarFamily::Minute,
    };
    // Older than the key's history floor: exhausted, no request.
    let Some((from, to)) = clamp_to_floor(family, from, to).await else {
        return Ok(Vec::new());
    };

    let span = match timespan {
        Timespan::Second => Span::Second(mult),
        Timespan::Minute => Span::MinuteChunked(mult),
        Timespan::Day => return Err(Error::invalid(format!("unsupported timespan for aggregates-before: {}", timespan.as_str()))),
    };
    let (bars, partial) = chained_aggs(provider, &cal, &sym, span, from, to, true, false).await?;
    if partial {
        return Err(page_without_symbol_history());
    }

    // The day-rounded `to` can echo the boundary bar; keep strictly-older bars.
    let bars = bars.into_iter().filter(|b| b.time < before_sec).collect();
    with_dividends(provider, &cal, &sym, bars, adjusted).await
}

/// What is left of a scroll-back window answered in part: the `before_sec` and
/// `span_days` of the next call of [`get_aggregates_before`].
#[derive(Debug, PartialEq, Clone, Copy)]
pub struct Rest {
    pub before_sec: i64,
    pub span_days: u32,
}

/// The window of `span_days` before `before_sec`, when only its newest `days`
/// are asked for (the web server bounds one answer): what is left of it. None
/// when they reach the start of the history.
pub async fn rest_of_window(
    provider: &Provider,
    symbol: &str,
    timespan: Timespan,
    before_sec: f64,
    span_days: u32,
    days: u32,
) -> Result<Option<Rest>> {
    let sym = SymbolRef::parse(symbol);
    if daily_only(&sym) {
        return Ok(None);
    }
    let cal = calendar_of(provider, &sym).await?;
    let floor = entitlements::history_floor(if timespan == Timespan::Second { BarFamily::Second } else { BarFamily::Minute }).await;
    Ok(rest_after(&cal, floor, before_sec, span_days, days))
}

fn rest_after(cal: &SessionCalendar, floor: Option<NaiveDate>, before_sec: f64, span_days: u32, days: u32) -> Option<Rest> {
    // The dates of the answer (see `aggregates_before_window`): the one it ends on and `days` sessions.
    let to = cal.date_of(before_sec as i64 - 1)?;
    let dates = cal.trading_days_before(to, days as usize + 1);
    let first = *dates.first()?;
    if dates.len() <= days as usize || floor.is_some_and(|f| first <= f) {
        return None;
    }
    // The next call counts the session it ends on too.
    Some(Rest { before_sec: cal.midnight(first)?, span_days: span_days.saturating_sub(days + 1).max(1) })
}

/// Scroll-back pager for the daily family (1D/1W/1M): older daily candles
/// strictly before `before_sec`, from the same REST daily source as the initial
/// load (so 1W/1M re-aggregate against a single consistent source). The frontend
/// keeps the underlying daily bars and re-aggregates. Returns `[]` when exhausted
/// (e.g. past the key's history floor, see `clamp_to_floor`).
pub async fn get_daily_history_before(
    provider: &Provider,
    symbol: String,
    // Seconds since epoch as `f64` — see `get_aggregates_before`.
    before_sec: f64,
    span_days: u32,
    adjusted: bool,
) -> Result<Vec<Candle>> {
    let sym = SymbolRef::parse(&symbol);
    // An economic series is loaded whole.
    if daily_only(&sym) {
        return Ok(Vec::new());
    }
    let cal = calendar_of(provider, &sym).await?;
    let end = cal
        .date_of(before_sec as i64 - 1)
        .ok_or_else(|| invalid_before(before_sec))?;
    let dates = cal.trading_days_before(end, span_days.max(1) as usize);
    let Some(&from) = dates.first() else {
        return Ok(Vec::new());
    };
    // Older than the key's history floor: exhausted, no request.
    let Some((from, end)) = clamp_to_floor(BarFamily::Day, from, end).await else {
        return Ok(Vec::new());
    };

    // Unlike the initial load, a scroll-back page never errors the UI: an empty
    // result (no older data, or past the plan's history floor) is reported as
    // Ok([]) so the renderer latches "history exhausted" and stops paging.
    // Same series as the initial load: the days before the company took the
    // symbol are read under its earlier symbol.
    let (bars, partial) = chained_aggs(provider, &cal, &sym, Span::Day, from, end, true, false).await?;
    if partial {
        return Err(page_without_symbol_history());
    }
    let bars = bars.into_iter().filter(|b| b.time < before_sec).collect();
    with_dividends(provider, &cal, &sym, bars, adjusted).await
}

#[cfg(test)]
mod tests;
