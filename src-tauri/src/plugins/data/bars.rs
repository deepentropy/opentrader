//! A plugin symbol's bars (`data.bars`): the windows asked, sized by its trading sessions, and what is kept of them
//! in memory (the recent series and the scroll-back pages).
use super::info::{info, symbol_session};
use super::route::Route;
use super::{ask, now, PluginData, BARS_TIMEOUT};
use crate::data::calendar::SessionCalendar;
use crate::data::types::{Candle, Snapshot, Timespan};
use chrono::NaiveDate;
use opentrader_core::error::{Error, Result};
use opentrader_core::plugins::hub::Hub;
use opentrader_core::sync::LockExt;
use opentrader_plugin_api::methods;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Bars asked at most in one request.
const MAX_BARS: u64 = 50_000;
/// A kept series answers without asking the plugin for this long; then only its newest bars are asked again.
const RECENT_FRESH: Duration = Duration::from_secs(10);
/// Series kept at most (the one read longest ago goes first).
const RECENT_KEPT: usize = 32;
/// Trading days asked before the recent window when it holds no bars.
const STAND_IN_DAYS: usize = 5;
/// How long a scroll-back page is kept, and how many at most.
const PAGE_KEPT_FOR: Duration = Duration::from_secs(600);
const PAGES_KEPT: usize = 64;

/// A symbol's series of one bar size: the symbol, the unit and the multiplier.
pub(super) type RecentKey = (String, Timespan, u32);
/// A scroll-back page: the series' key, the time it ends before and its trading days.
pub(super) type PageKey = (String, Timespan, u32, i64, u32);

/// The last `days` trading days of a symbol's bars, as read at `at` (and completed since by newer bars).
pub(super) struct Recent {
    days: u32,
    at: Instant,
    bars: Arc<Vec<Candle>>,
}

/// The trading calendar of a plugin symbol: its days, holidays and hours size the windows asked of the plugin.
async fn calendar(s: &PluginData, hub: &Hub, r: &Route) -> Result<SessionCalendar> {
    Ok(SessionCalendar::new(&symbol_session(&*info(s, hub, r).await?)))
}

/// A resolution the plugin serves, and the bucket it is rebuilt to (seconds, 0 = as served).
fn pick(intervals: &[String], unit: Timespan, mult: u32) -> Option<(String, u64)> {
    let served = |n: u32| {
        let name = match unit {
            Timespan::Second => format!("{n}S"),
            Timespan::Minute => n.to_string(),
            Timespan::Day => "1D".to_string(),
        };
        intervals.iter().any(|i| i.eq_ignore_ascii_case(&name)).then_some(name)
    };
    if unit == Timespan::Day {
        return served(1).map(|n| (n, 0));
    }
    if let Some(n) = served(mult) {
        return Some((n, 0));
    }
    // The largest served size that divides it, rebuilt on the clock grid.
    let step = if unit == Timespan::Second { 1 } else { 60 };
    (1..mult).rev().filter(|d| mult % d == 0).find_map(|d| served(d)).map(|n| (n, mult as u64 * step))
}

fn parse_bars(v: &Value) -> Result<Vec<Candle>> {
    let rows = v.get("bars").and_then(Value::as_array).ok_or_else(|| Error::upstream("The plugin answered no bars"))?;
    let mut bars: Vec<Candle> = rows
        .iter()
        .filter_map(|r| {
            let a = r.as_array()?;
            let n = |i: usize| a.get(i).and_then(Value::as_f64);
            let c = Candle { time: n(0)?, open: n(1)?, high: n(2)?, low: n(3)?, close: n(4)?, volume: n(5).unwrap_or(0.0) };
            [c.time, c.open, c.high, c.low, c.close].iter().all(|x| x.is_finite()).then_some(c)
        })
        .collect();
    bars.sort_by(|a, b| a.time.total_cmp(&b.time));
    bars.dedup_by(|b, a| a.time == b.time);
    Ok(bars)
}

/// Bars of `bucket` seconds from smaller ones (clock grid).
fn rebuild(bars: Vec<Candle>, bucket: u64) -> Vec<Candle> {
    let mut out: Vec<Candle> = Vec::new();
    for b in bars {
        let t = (b.time as u64 / bucket * bucket) as f64;
        match out.last_mut() {
            Some(last) if last.time == t => {
                last.high = last.high.max(b.high);
                last.low = last.low.min(b.low);
                last.close = b.close;
                last.volume += b.volume;
            }
            _ => out.push(Candle { time: t, ..b }),
        }
    }
    out
}

/// Bars of `unit` × `mult` in [`from`, `to`] (UNIX seconds), at most `count` of them,
/// the newest ones.
pub async fn bars(s: &PluginData, hub: &Hub, r: &Route, unit: Timespan, mult: u32, from: f64, to: f64, count: u64) -> Result<Vec<Candle>> {
    let i = info(s, hub, r).await?;
    let Some((resolution, bucket)) = pick(&i.intervals, unit, mult.max(1)) else {
        return Ok(Vec::new());
    };
    let ask_count = if bucket > 0 { count.saturating_mul(bucket / base_seconds(&resolution).max(1)) } else { count };
    // Older than the source's history: nothing to ask (a scroll-back past it ends there).
    let Some((from, ask_count)) = reachable(i.history.of(unit), from, to, ask_count, base_seconds(&resolution), now()) else {
        return Ok(Vec::new());
    };
    let params = json!({
        "ticker": r.ticker, "resolution": resolution,
        "from": from.max(0.0).floor(), "to": to.floor(), "countBack": ask_count.clamp(1, MAX_BARS),
    });
    let v = ask(hub, r, methods::DATA_BARS, params, BARS_TIMEOUT).await?;
    let mut bars = parse_bars(&v)?;
    bars.retain(|b| b.time >= from && b.time <= to);
    Ok(if bucket > 0 { rebuild(bars, bucket) } else { bars })
}

/// The part of [`from`, `to`] a source `depth` calendar days deep reaches, and at most as many bars of `bar_secs` as
/// fit in it; None when it reaches none of it.
fn reachable(depth: Option<f64>, from: f64, to: f64, count: u64, bar_secs: u64, now: f64) -> Option<(f64, u64)> {
    let from = depth.map_or(from, |d| from.max(now - d * 86_400.0));
    if to < from {
        return None;
    }
    let fit = ((to - from) / bar_secs.max(1) as f64).floor() as u64 + 1;
    Some((from, count.min(fit)))
}

fn base_seconds(resolution: &str) -> u64 {
    let r = resolution.to_ascii_uppercase();
    if let Some(s) = r.strip_suffix('S') {
        s.parse().unwrap_or(1)
    } else if r.ends_with('D') || r.ends_with('W') || r.ends_with('M') {
        86_400
    } else {
        r.parse::<u64>().unwrap_or(1) * 60
    }
}

/// Bars of `unit` × `mult` in one trading day at most: its traded hours, and one more for a bar its open or close cuts
/// (bars on a clock grid of their own).
fn per_day(cal: &SessionCalendar, unit: Timespan, mult: u32) -> u64 {
    if unit == Timespan::Day {
        return 1;
    }
    let bar = unit.bar_seconds(mult);
    (cal.day_minutes() as u64 * 60).div_ceil(bar).saturating_add(1).min(86_400u64.div_ceil(bar))
}

/// From the start of trading day `first` to the end of `last`: its start (UNIX seconds) and the bars it holds at most.
fn window(cal: &SessionCalendar, unit: Timespan, mult: u32, first: NaiveDate, last: NaiveDate) -> (f64, u64) {
    let days = cal.trading_days_in_range(first, last).len().max(1) as u64;
    (cal.day_start(first) as f64, per_day(cal, unit, mult) * days)
}

/// The last `days` trading days of `unit` bars. A series read a moment ago answers at once; an older one asks only
/// the bars from its last one on; one read over fewer days, or none, asks the whole window. The asks of a series that
/// come while it is read wait for it.
pub async fn recent(s: &PluginData, hub: &Hub, r: &Route, unit: Timespan, mult: u32, days: u32) -> Result<Vec<Candle>> {
    let key: RecentKey = (r.symbol.clone(), unit, mult.max(1));
    let gate = s.reading.locked().entry(key.clone()).or_default().clone();
    let read = {
        let _turn = gate.lock().await;
        read_recent(s, hub, r, &key, unit, mult, days).await
    };
    drop(gate);
    let mut reading = s.reading.locked();
    if reading.get(&key).is_some_and(|g| Arc::strong_count(g) == 1) {
        reading.remove(&key);
    }
    read
}

async fn read_recent(s: &PluginData, hub: &Hub, r: &Route, key: &RecentKey, unit: Timespan, mult: u32, days: u32) -> Result<Vec<Candle>> {
    let to = now();
    // As the app's own history: the last `days` trading days before today, and today's bars.
    let cal = calendar(s, hub, r).await?;
    let today = cal.window_end();
    let first = cal.last_trading_days(days.max(1) as usize).first().copied().unwrap_or(today);
    let (from, count) = window(&cal, unit, mult, first, today);
    let kept = s.recent.locked().get(key).filter(|k| k.days >= days && !k.bars.is_empty()).map(|k| (k.at, k.days, k.bars.clone()));
    let series = match kept {
        Some((at, _, series)) if at.elapsed() < RECENT_FRESH => series,
        Some((_, kept_days, series)) => {
            let last = series[series.len() - 1].time;
            let newer_count = ((to - last) / unit.bar_seconds(mult) as f64).ceil().max(0.0) as u64 + 1;
            let newer = bars(s, hub, r, unit, mult, last, to, newer_count).await?;
            // The plugin gave the newest of them only (#473): bars are missing after the last one kept, so the window is
            // read again.
            if newer.first().is_some_and(|b| b.time > last) && newer.len() as u64 + 1 < newer_count {
                let fresh = bars(s, hub, r, unit, mult, from, to, count).await?;
                keep(s, key, days, fresh)
            } else {
                keep(s, key, kept_days, with_newer(&series, newer))
            }
        }
        None => {
            let mut fresh = bars(s, hub, r, unit, mult, from, to, count).await?;
            // No bars in the last sessions the calendar knows of (a holiday the plugin does not list): the newest bars
            // of the week before stand in for them, as a chart opened that day shows the last session (#429).
            if fresh.is_empty() && unit != Timespan::Day {
                let earlier = cal.trading_days_before(first - chrono::Duration::days(1), STAND_IN_DAYS).first().copied();
                if let Some(earlier) = earlier {
                    fresh = bars(s, hub, r, unit, mult, cal.day_start(earlier) as f64, to, count).await?;
                }
            }
            keep(s, key, days, fresh)
        }
    };
    Ok(window_of(&series, from, count))
}

fn keep(s: &PluginData, key: &RecentKey, days: u32, bars: Vec<Candle>) -> Arc<Vec<Candle>> {
    let bars = Arc::new(bars);
    let mut recent = s.recent.locked();
    recent.insert(key.clone(), Recent { days, at: Instant::now(), bars: bars.clone() });
    if recent.len() > RECENT_KEPT {
        if let Some(oldest) = recent.iter().min_by_key(|(_, k)| k.at).map(|(key, _)| key.clone()) {
            recent.remove(&oldest);
        }
    }
    bars
}

/// A series completed by the bars read since: they replace the ones from their first time on (the last bar moved).
fn with_newer(bars: &[Candle], newer: Vec<Candle>) -> Vec<Candle> {
    let Some(first) = newer.first().map(|b| b.time) else {
        return bars.to_vec();
    };
    let mut out: Vec<Candle> = bars.iter().filter(|b| b.time < first).cloned().collect();
    out.extend(newer);
    out
}

/// The newest `count` bars of a series from `from` on; none from then on, the newest `count` (the sessions before
/// stand in for days without bars).
fn window_of(bars: &[Candle], from: f64, count: u64) -> Vec<Candle> {
    let newest = bars.len().saturating_sub(count as usize);
    let after = bars.partition_point(|b| b.time < from);
    let start = if after < bars.len() { after.max(newest) } else { newest };
    bars[start..].to_vec()
}

/// Bars strictly before `before_sec`, over `span_days` trading days. Pages are past bars: one read a while ago answers
/// the same page again (a chart loaded again asks the page it asked before).
pub async fn before(s: &PluginData, hub: &Hub, r: &Route, unit: Timespan, mult: u32, before_sec: f64, span_days: u32) -> Result<Vec<Candle>> {
    let key: PageKey = (r.symbol.clone(), unit, mult.max(1), before_sec as i64, span_days);
    let kept = s.pages.locked().get(&key).filter(|(at, _)| at.elapsed() < PAGE_KEPT_FOR).map(|(_, bars)| bars.clone());
    if let Some(bars) = kept {
        return Ok(bars.to_vec());
    }
    let to = before_sec - 1.0;
    let cal = calendar(s, hub, r).await?;
    let Some(last) = cal.date_of(to as i64) else {
        return Ok(Vec::new());
    };
    // The day of an intraday page's end is mostly after it (the chart's oldest bar opened it): one day more.
    let n = span_days.max(1) as usize + usize::from(unit != Timespan::Day);
    let first = cal.trading_days_before(last, n).first().copied().unwrap_or(last);
    let (from, count) = window(&cal, unit, mult, first, last);
    let page = bars(s, hub, r, unit, mult, from, to, count).await?;
    let mut pages = s.pages.locked();
    pages.retain(|_, (at, _)| at.elapsed() < PAGE_KEPT_FOR);
    if pages.len() >= PAGES_KEPT {
        if let Some(oldest) = pages.iter().min_by_key(|(_, (at, _))| *at).map(|(key, _)| key.clone()) {
            pages.remove(&oldest);
        }
    }
    pages.insert(key, (Instant::now(), Arc::new(page.clone())));
    Ok(page)
}

/// The quote panel's numbers, from the last two daily bars.
pub async fn snapshot(s: &PluginData, hub: &Hub, r: &Route) -> Result<Snapshot> {
    let daily = recent(s, hub, r, Timespan::Day, 1, 10).await?;
    let last = daily.last().ok_or_else(|| Error::not_found(format!("{}: no bars", r.symbol)))?;
    let prev = daily.len().checked_sub(2).map(|i| daily[i].close).unwrap_or(last.open);
    let change = last.close - prev;
    Ok(Snapshot {
        ticker: r.ticker.clone(),
        last: last.close,
        change,
        change_percent: if prev != 0.0 { change / prev * 100.0 } else { 0.0 },
        day_high: last.high,
        day_low: last.low,
        day_volume: last.volume,
        ext_change_percent: None,
        source: "live".into(),
        // The feed's time, as its quotes: the details panel compares them (#356).
        updated_ms: s.quoted.locked().get(&r.symbol).copied().unwrap_or_else(now) * 1000.0,
    })
}

#[cfg(test)]
mod tests {
    use super::super::info::{HistoryDepth, Info};
    use super::super::route::route;
    use super::super::testing::{info_json, iv, FakeFeed};
    use super::*;

    /// A feed whose `data.bars` answers the three minutes up to the one asked `to`, each closing at the number of the
    /// ask (1, 2…).
    async fn minute_feed() -> FakeFeed {
        let asks = std::sync::atomic::AtomicU32::new(0);
        FakeFeed::connect(move |method, params| match method {
            "data.symbolInfo" => Ok(info_json()),
            _ => {
                let close = asks.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                let last = (params["to"].as_f64().unwrap() / 60.0).floor() * 60.0;
                Ok(json!({ "bars": [[last - 120.0, 1, 1, 1, close, 10], [last - 60.0, 1, 1, 1, close, 10], [last, 1, 1, 1, close, 10]] }))
            }
        })
        .await
    }

    #[tokio::test]
    async fn a_recent_series_is_read_once_then_only_from_its_last_bar_on() {
        let feed = minute_feed().await;
        let (s, hub) = (&feed.data, &feed.hub);
        let r = route(s, "FX:EURUSD").unwrap();
        let first = recent(s, hub, &r, Timespan::Minute, 1, 1).await.unwrap();
        assert_eq!(first.iter().map(|b| b.close).collect::<Vec<_>>(), vec![1.0, 1.0, 1.0]);
        // Read a moment ago: the next ask, of the same days or fewer, is answered from it.
        assert_eq!(recent(s, hub, &r, Timespan::Minute, 1, 1).await.unwrap().len(), 3);
        assert_eq!((feed.got("data.symbolInfo").len(), feed.got("data.bars").len()), (1, 1));

        // Older than that: only the bars from its last one on are asked, and replace it.
        let key: RecentKey = ("FX:EURUSD".into(), Timespan::Minute, 1);
        s.recent.locked().get_mut(&key).unwrap().at = Instant::now().checked_sub(RECENT_FRESH).unwrap();
        let again = recent(s, hub, &r, Timespan::Minute, 1, 1).await.unwrap();
        let asked = feed.got("data.bars");
        assert_eq!(asked.len(), 2);
        assert_eq!(asked[1]["from"].as_f64(), Some(first[2].time));
        assert!(asked[1]["countBack"].as_u64().unwrap() <= 3, "a few bars, not the whole window: {}", asked[1]);
        assert_eq!(again[..2].iter().map(|b| (b.time, b.close)).collect::<Vec<_>>(), vec![(first[0].time, 1.0), (first[1].time, 1.0)]);
        assert_eq!(again.last().unwrap().close, 2.0);

        // More days than the series kept: the whole window is read again.
        recent(s, hub, &r, Timespan::Minute, 1, 3).await.unwrap();
        assert_eq!(feed.got("data.bars").len(), 3);
    }

    #[tokio::test]
    async fn a_series_is_read_again_when_only_its_newest_bars_came() {
        let feed = minute_feed().await;
        let (s, hub) = (&feed.data, &feed.hub);
        let r = route(s, "FX:EURUSD").unwrap();
        recent(s, hub, &r, Timespan::Minute, 1, 1).await.unwrap();
        // The series is an hour old: the plugin answers the last three minutes of it.
        let key: RecentKey = ("FX:EURUSD".into(), Timespan::Minute, 1);
        {
            let mut kept = s.recent.locked();
            let k = kept.get_mut(&key).unwrap();
            k.at = Instant::now().checked_sub(RECENT_FRESH).unwrap();
            k.bars = Arc::new(k.bars.iter().map(|b| Candle { time: b.time - 3600.0, ..b.clone() }).collect());
        }
        let again = recent(s, hub, &r, Timespan::Minute, 1, 1).await.unwrap();
        assert_eq!(feed.got("data.bars").len(), 3);
        assert_eq!(again.iter().map(|b| b.close).collect::<Vec<_>>(), vec![3.0, 3.0, 3.0], "no bars from before the hole");
    }

    #[tokio::test]
    async fn a_scroll_back_page_is_read_once_and_ends_before_the_time_asked() {
        let feed = minute_feed().await;
        let (s, hub) = (&feed.data, &feed.hub);
        let r = route(s, "FX:EURUSD").unwrap();
        // 19/11/2026 12:00 UTC.
        let before_sec = 1_795_089_600.0;
        let page = before(s, hub, &r, Timespan::Minute, 1, before_sec, 2).await.unwrap();
        assert_eq!(page.iter().map(|b| b.time).collect::<Vec<_>>(), vec![before_sec - 180.0, before_sec - 120.0, before_sec - 60.0]);
        let asked = feed.got("data.bars");
        // Two trading days and the day the page ends in, from that day's start.
        assert_eq!((asked[0]["from"].as_f64(), asked[0]["to"].as_f64()), (Some(before_sec - 43_200.0 - 2.0 * 86_400.0), Some(before_sec - 1.0)));
        assert_eq!(before(s, hub, &r, Timespan::Minute, 1, before_sec, 2).await.unwrap().len(), 3);
        assert_eq!(feed.got("data.bars").len(), 1);
        // Another page is another read.
        before(s, hub, &r, Timespan::Minute, 1, before_sec - 180.0, 2).await.unwrap();
        assert_eq!(feed.got("data.bars").len(), 2);
    }

    #[test]
    fn picks_a_served_interval_or_a_divisor() {
        let served = iv(&["1", "5", "15", "60", "1D"]);
        assert_eq!(pick(&served, Timespan::Minute, 5), Some(("5".into(), 0)));
        assert_eq!(pick(&served, Timespan::Minute, 45), Some(("15".into(), 2700)));
        assert_eq!(pick(&served, Timespan::Minute, 7), Some(("1".into(), 420)));
        assert_eq!(pick(&served, Timespan::Day, 1), Some(("1D".into(), 0)));
        assert_eq!(pick(&served, Timespan::Second, 5), None);
        assert_eq!(pick(&iv(&["1S"]), Timespan::Second, 10), Some(("1S".into(), 10)));
        // Hours only (#332): the chart asks the served size itself and builds 2 and 4 hours from it; nothing under it.
        let hours = iv(&["60", "1D"]);
        assert_eq!(pick(&hours, Timespan::Minute, 60), Some(("60".into(), 0)));
        assert_eq!(pick(&hours, Timespan::Minute, 240), Some(("60".into(), 14_400)));
        assert_eq!(pick(&hours, Timespan::Minute, 30), None);
    }

    #[test]
    fn rebuilds_bars_on_the_clock_grid() {
        let b = |t: f64, o: f64, h: f64, l: f64, c: f64| Candle { time: t, open: o, high: h, low: l, close: c, volume: 1.0 };
        let out = rebuild(vec![b(0.0, 1.0, 2.0, 0.5, 1.5), b(60.0, 1.5, 3.0, 1.0, 2.0), b(120.0, 2.0, 2.5, 1.8, 2.2)], 120);
        assert_eq!(out.len(), 2);
        assert_eq!((out[0].open, out[0].high, out[0].low, out[0].close, out[0].volume), (1.0, 3.0, 0.5, 2.0, 2.0));
        assert_eq!(out[1].time, 120.0);
    }

    #[test]
    fn asks_only_what_the_source_history_reaches() {
        let day = 86_400.0;
        let now = 1000.0 * day;
        // 30 years asked of a source a year deep: the last year, a year of daily bars at most.
        assert_eq!(reachable(Some(365.0), now - 10_000.0 * day, now, 7560, 86_400, now), Some((now - 365.0 * day, 366)));
        // A scroll-back page older than it: nothing to ask.
        assert_eq!(reachable(Some(365.0), now - 500.0 * day, now - 400.0 * day, 100, 86_400, now), None);
        // No depth: the window as asked, the count kept when it fits.
        assert_eq!(reachable(None, now - 10.0 * day, now, 2880, 300, now), Some((now - 10.0 * day, 2880)));
        let depth = HistoryDepth { second: None, minute: Some(30.0), day: Some(0.0) };
        assert_eq!((depth.of(Timespan::Minute), depth.of(Timespan::Day), depth.of(Timespan::Second)), (Some(30.0), None, None));
    }

    fn cal(tz: &str, session: &str, extended: Option<&str>, holidays: &str) -> SessionCalendar {
        let i: Info = serde_json::from_value(json!({
            "timezone": tz, "session": session, "extended": extended, "holidays": holidays, "pricescale": 100,
        }))
        .unwrap();
        SessionCalendar::new(&symbol_session(&i))
    }

    #[test]
    fn sizes_windows_by_the_trading_sessions() {
        let d = |y, m, day| NaiveDate::from_ymd_opt(y, m, day).unwrap();
        // NSE (#363): 375 minutes a day, a holiday on Friday 20/11/2026: Monday 16 to Monday 23 is 5 trading days.
        let nse = cal("Asia/Kolkata", "0915-1530", None, "20261120");
        assert_eq!(per_day(&nse, Timespan::Minute, 1), 376);
        assert_eq!(per_day(&nse, Timespan::Minute, 5), 76);
        assert_eq!(per_day(&nse, Timespan::Second, 15), 1501);
        assert_eq!(per_day(&nse, Timespan::Day, 1), 1);
        let (from, count) = window(&nse, Timespan::Minute, 1, d(2026, 11, 16), d(2026, 11, 23));
        assert_eq!((from as i64, count), (d(2026, 11, 16).and_hms_opt(0, 0, 0).unwrap().and_utc().timestamp() - 19_800, 376 * 5));
        // Extended hours count; around the clock keeps whole days.
        assert_eq!(per_day(&cal("America/New_York", "0930-1600", Some("0400-2000"), ""), Timespan::Minute, 1), 961);
        let crypto = cal("UTC", "24x7", None, "");
        assert_eq!(per_day(&crypto, Timespan::Minute, 1), 1440);
        assert_eq!(per_day(&crypto, Timespan::Minute, 7), 206);
        assert_eq!(window(&crypto, Timespan::Day, 1, d(2026, 11, 1), d(2026, 11, 30)).1, 30);
    }

    fn c(t: f64, close: f64) -> Candle {
        Candle { time: t, open: close, high: close, low: close, close, volume: 1.0 }
    }

    #[test]
    fn completes_a_kept_series_with_the_newer_bars() {
        let kept = vec![c(1.0, 1.0), c(2.0, 2.0), c(3.0, 3.0)];
        // The last bar moved and a new one opened.
        let out = with_newer(&kept, vec![c(3.0, 3.5), c(4.0, 4.0)]);
        assert_eq!(out.iter().map(|b| (b.time, b.close)).collect::<Vec<_>>(), vec![(1.0, 1.0), (2.0, 2.0), (3.0, 3.5), (4.0, 4.0)]);
        assert_eq!(with_newer(&kept, Vec::new()).len(), 3);
    }

    #[test]
    fn answers_a_shorter_window_from_a_kept_series() {
        let kept: Vec<Candle> = (1..=10).map(|t| c(t as f64, t as f64)).collect();
        assert_eq!(window_of(&kept, 7.0, 100).iter().map(|b| b.time).collect::<Vec<_>>(), vec![7.0, 8.0, 9.0, 10.0]);
        assert_eq!(window_of(&kept, 0.0, 2).iter().map(|b| b.time).collect::<Vec<_>>(), vec![9.0, 10.0]);
        // Nothing from `from` on: the newest bars stand in (a holiday the plugin does not list, #429).
        assert_eq!(window_of(&kept, 50.0, 2).iter().map(|b| b.time).collect::<Vec<_>>(), vec![9.0, 10.0]);
    }

    #[test]
    fn parses_bars_sorted_and_without_duplicates() {
        let v = json!({ "bars": [[120, 1, 2, 0.5, 1.5, 10], [60, 1, 1, 1, 1], [120, 9, 9, 9, 9, 9], ["x"]] });
        let bars = parse_bars(&v).unwrap();
        assert_eq!(bars.iter().map(|b| b.time).collect::<Vec<_>>(), vec![60.0, 120.0]);
        assert_eq!(bars[0].volume, 0.0);
    }

    #[test]
    fn the_fixtures_bars_read() {
        use opentrader_plugin_api::fixtures::{answered, case, fixture};
        let f = fixture("data.bars");
        let bars = |name: &str| parse_bars(&answered(case(&f, name)).unwrap()).unwrap();
        let b = bars("bars with volume");
        assert_eq!((b.len(), b[0].time, b[0].close, b[1].volume), (2, 1730000100.0, 1.0811, 275.0));
        assert_eq!(bars("bars without volume")[0].volume, 0.0);
        assert!(bars("the start of the history").is_empty());
    }
}
