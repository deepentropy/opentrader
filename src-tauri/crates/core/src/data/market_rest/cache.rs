//! Disk cache of the aggregate bars: one file per closed session, the
//! no-trade sentinels, the legacy roots and "Clear cache".
use super::corporate_actions::{DIVIDENDS, SPLITS};
use super::prior_close::PRIOR_CLOSES;
use super::reference::{LISTING_DATES, TICKER_CHANGES};
use super::Candle;
use crate::data::{ticker_case, trading_calendar};
use chrono::NaiveDate;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::OnceLock;

// ── REST-aggregate disk cache (closed sessions only) ─────────────────────
//
// The REST aggregate path (minute fast path + second bars + scroll-back) was
// the one market-data route with no caching: every intraday/second symbol or
// interval switch re-hit the network. We now persist *closed* sessions per
// (ticker, timespan, mult, date) under `<cache_dir>/opentrader/rest_aggs/…`
// and only ever re-fetch the live tail.
//
// Glitch-safety rests on one rule: a session strictly before today's (UTC) date
// is immutable, so it is cached indefinitely; today's session is mutable
// (forming bars, late/corrected prints) and is ALWAYS fetched fresh, never
// persisted. The cached (days < today) and live (days >= today) segments are
// stitched on a half-open day boundary, so no bar is duplicated or dropped.
//
// Split-adjustment is handled by folding the ticker's latest executed-split
// date into the cache namespace (see `split_epoch`): `adjusted=true` rescales
// ALL historical bars when a split executes, so a fresh split changes the epoch
// and transparently invalidates every prior cached session.
//
// The epoch also holds the revision of the corrections of the ticker's bars
// (`corrected` of the splits answer), so a corrected session is read again.
//
// A ticker's pre-split epoch directory is reclaimed by `prune_stale_epochs` the
// next time its splits are resolved (once per ticker per day).
//
// No-trade sessions (sparse/illiquid tickers, halts) are persisted as empty
// sentinel files so they count as cache hits rather than forcing a full-range
// refetch every load (see `persist_closed_days`).
//
// Known limitation (fast-follow — see the feasibility assessment):
//  • Truncation: a cold range exceeding the 50k base-unit cap of one request
//    (`truncated`) drops its oldest days (order=desc keeps the most recent), which therefore never cache
//    — and their no-trade days can't be sentineled (can't prove they're empty
//    rather than dropped), so a truncated range stays on the cold path.

/// Cache root folder. `rest_aggs` (before 29/09/2026) detected truncation
/// from `resultsCount`, so the days cut from a truncated multi-minute range
/// were cached as empty no-trade days and the cut oldest day as a full day:
/// scroll-back and time sync stopped there ("history exhausted"). It also
/// keyed days by UTC date (see `bar_date`); `rest_aggs_v2` (dev builds of
/// 29-30/09/2026) still did. The new root drops those files; the old roots
/// are deleted once per run.
pub(super) const REST_CACHE_DIR: &str = "rest_aggs_v3";
const LEGACY_REST_CACHE_DIRS: &[&str] = &["rest_aggs", "rest_aggs_v2"];

pub(crate) fn rest_cache_root() -> PathBuf {
    crate::data::cache_root()
}

/// Market-data folders under the cache root that "Clear cache" deletes: the
/// REST aggregate cache, its legacy roots, the older per-day caches and the
/// daily archive files, the listings index and the symbol catalog. The
/// root itself is never deleted (on Windows it is also the install folder).
const CLEARABLE_CACHE_DIRS: &[&str] =
    &[REST_CACHE_DIR, "rest_aggs", "rest_aggs_v2", "day_aggs", "day_ticker", "minute_aggs", crate::data::daily_archive::CACHE_DIR, crate::data::listings::CACHE_DIR, super::catalog::CACHE_DIR, super::economics::CACHE_DIR];

/// Settings > Service > "Clear cache": delete the market-data disk cache and
/// forget the in-memory splits, dividends and prior-close memos. Bars are
/// fetched again on the next load.
pub async fn clear_market_data_cache() -> crate::error::Result<()> {
    let root = rest_cache_root();
    for dir in CLEARABLE_CACHE_DIRS {
        let path = root.join(dir);
        if tokio::fs::try_exists(&path).await.unwrap_or(false) {
            tokio::fs::remove_dir_all(&path).await.map_err(|e| crate::error::Error::io(format!("{}: {e}", path.display())))?;
        }
    }
    SPLITS.clear();
    DIVIDENDS.clear();
    LISTING_DATES.clear();
    TICKER_CHANGES.clear();
    if let Some(m) = PRIOR_CLOSES.get() {
        *m.lock().await = None;
    }
    Ok(())
}

/// Delete the legacy cache roots in the background, once per process.
pub(super) fn remove_legacy_cache_once() {
    static DONE: OnceLock<()> = OnceLock::new();
    DONE.get_or_init(|| {
        tokio::spawn(async {
            for dir in LEGACY_REST_CACHE_DIRS {
                let _ = tokio::fs::remove_dir_all(rest_cache_root().join(dir)).await;
            }
        });
    });
}

/// Companies whose folder was shared with another one's preferred share by the versions up to 0.6.14, which named the
/// folders in upper case (the source's TPC and TpC; symbol list of 22/12/2026): their sessions may be the other's, so
/// they are read again once under a new name.
const ONCE_SHARED: [&str; 3] = ["BCPC", "INNPF", "TPC"];

/// Cache folder of a ticker in the source's spelling. A lower-case letter is a share class (`ticker_case`) and reads
/// as in the app with `_` for the slash ("TpC" is `T_PC`, "TPC" is another company), so that two tickers keep two
/// folders on a file system that ignores case too. Any other ticker is its own name.
pub(super) fn ticker_folder(ticker: &str) -> String {
    let name = ticker_case::to_app(ticker).replace('/', "_");
    if ONCE_SHARED.contains(&name.as_str()) {
        format!("{name}_2")
    } else {
        name
    }
}

fn rest_cache_path(
    ticker: &str,
    epoch: &str,
    timespan: &str,
    mult: u32,
    date: NaiveDate,
) -> PathBuf {
    rest_cache_root()
        .join(REST_CACHE_DIR)
        .join(ticker_folder(ticker))
        .join(epoch)
        .join(format!("{timespan}{mult}"))
        .join(format!("{}.json", date.format("%Y-%m-%d")))
}

pub(super) async fn read_day_cache(
    ticker: &str,
    epoch: &str,
    timespan: &str,
    mult: u32,
    date: NaiveDate,
) -> Option<Vec<Candle>> {
    let path = rest_cache_path(ticker, epoch, timespan, mult, date);
    let bytes = tokio::fs::read(&path).await.ok()?;
    serde_json::from_slice::<Vec<Candle>>(&bytes).ok()
}

async fn write_day_cache(
    ticker: &str,
    epoch: &str,
    timespan: &str,
    mult: u32,
    date: NaiveDate,
    bars: &[Candle],
) {
    let path = rest_cache_path(ticker, epoch, timespan, mult, date);
    if let Ok(json) = serde_json::to_vec(bars) {
        if let Some(parent) = path.parent() {
            let _ = tokio::fs::create_dir_all(parent).await;
        }
        if tokio::fs::write(&path, &json).await.is_ok() {
            super::disk::written(json.len());
        }
    }
}

/// Session (New York) date of a bar (its bucket start is unix seconds): the
/// cache key of a day. The UTC date split a winter session (its 19:00-20:00
/// post-market is 00:00-01:00 UTC next day), so a range ending on day D wrote a
/// "D+1" file holding only those bars, which could replace D+1's full file.
fn bar_date(bar: &Candle) -> Option<NaiveDate> {
    trading_calendar::ny_date(bar.time as i64)
}

/// The *closed* days of an oldest-first ranged response, each with its bars, then the no-trade closed days with none
/// (sentinels, so they read as cache hits instead of forcing a full-range refetch every load). Bars are sorted
/// ascending, so same-date bars are contiguous; days dated today or later are left out (the live tail is never
/// cached). A truncated response cuts its oldest returned day part way (only the newest minutes of it came back), so
/// that day is left out too: caching it would serve the partial day as complete. Pure (no I/O).
pub(super) fn closed_day_slices(
    bars: &[Candle],
    from: NaiveDate,
    to: NaiveDate,
    truncated: bool,
    today: NaiveDate,
) -> Vec<(NaiveDate, Vec<Candle>)> {
    let partial = if truncated { bars.first().and_then(bar_date) } else { None };
    let mut out = Vec::new();
    let mut i = 0;
    while i < bars.len() {
        let Some(d) = bar_date(&bars[i]) else {
            i += 1;
            continue;
        };
        let mut j = i + 1;
        while j < bars.len() && bar_date(&bars[j]) == Some(d) {
            j += 1;
        }
        if d < today && Some(d) != partial {
            out.push((d, bars[i..j].to_vec()));
        }
        i = j;
    }
    out.extend(empty_sentinel_days(bars, from, to, truncated, today).into_iter().map(|d| (d, Vec::new())));
    out
}

/// Persist each closed day of a ranged response in its own file (minute and second bars).
#[allow(clippy::too_many_arguments)]
pub(super) async fn persist_closed_days(
    ticker: &str,
    epoch: &str,
    timespan: &str,
    mult: u32,
    bars: &[Candle],
    from: NaiveDate,
    to: NaiveDate,
    truncated: bool,
    today: NaiveDate,
) {
    for (d, day) in closed_day_slices(bars, from, to, truncated, today) {
        write_day_cache(ticker, epoch, timespan, mult, d, &day).await;
    }
}

// ── Daily bars: one file per ticker ──────────────────────────────────────
//
// A daily series since 2003 is ~5,900 sessions: one file per session meant ~5,900 files per symbol, all opened at
// once on every chart load, and on the web server (one cache for every visitor, a 4 GB disk) a few hundred symbols
// filled the disk and stalled it (22/12/2026). Daily bars are kept as one file per ticker, epoch and basis instead,
// holding every closed session; it is rewritten whole when sessions are added (about once a day per symbol).

/// The closed sessions of a daily series, by date ("2026-12-21" → its bars, none for a no-trade session).
type PackedDays = std::collections::BTreeMap<String, Vec<Candle>>;

fn packed_path(ticker: &str, epoch: &str, timespan: &str, mult: u32) -> PathBuf {
    rest_cache_root()
        .join(REST_CACHE_DIR)
        .join(ticker_folder(ticker))
        .join(epoch)
        .join(format!("{timespan}{mult}.json"))
}

/// Every closed session cached for the series, by date (empty when none is).
pub(super) async fn read_packed_days(ticker: &str, epoch: &str, timespan: &str, mult: u32) -> PackedDays {
    let Ok(bytes) = tokio::fs::read(packed_path(ticker, epoch, timespan, mult)).await else {
        return PackedDays::new();
    };
    serde_json::from_slice(&bytes).unwrap_or_default()
}

/// Add the closed days of a ranged response to the series' file. Written to a temporary file then renamed, so a
/// reader never sees half a file; two loads of one symbol at once both write and the last one stays (the other's
/// days are fetched again next time). The per-session folder of earlier versions is deleted.
#[allow(clippy::too_many_arguments)]
pub(super) async fn persist_packed_days(
    ticker: &str,
    epoch: &str,
    timespan: &str,
    mult: u32,
    bars: &[Candle],
    from: NaiveDate,
    to: NaiveDate,
    truncated: bool,
    today: NaiveDate,
) {
    let slices = closed_day_slices(bars, from, to, truncated, today);
    if slices.is_empty() {
        return;
    }
    let mut days = read_packed_days(ticker, epoch, timespan, mult).await;
    for (d, day) in slices {
        days.insert(d.to_string(), day);
    }
    let path = packed_path(ticker, epoch, timespan, mult);
    let Ok(json) = serde_json::to_vec(&days) else {
        return;
    };
    if let Some(parent) = path.parent() {
        let _ = tokio::fs::create_dir_all(parent).await;
        let _ = tokio::fs::remove_dir_all(parent.join(format!("{timespan}{mult}"))).await;
    }
    let tmp = path.with_extension(format!("json.{}", std::process::id()));
    if tokio::fs::write(&tmp, &json).await.is_ok() && tokio::fs::rename(&tmp, &path).await.is_err() {
        let _ = tokio::fs::remove_file(&tmp).await;
    }
    super::disk::written(json.len());
}

/// Closed trading days in `[from, to]` that returned no bars and can be safely
/// cached as empty sentinels. The floor is the lowest date provably inside the
/// response: `from` when the response wasn't truncated, else the oldest returned
/// bar — truncation drops the OLDEST days (bars are asked newest first), so earlier
/// no-bar days are ambiguous (dropped vs no-trade) and are left unpersisted. An
/// empty response anchors nothing, so it yields no sentinels. Pure (no I/O).
pub(super) fn empty_sentinel_days(
    bars: &[Candle],
    from: NaiveDate,
    to: NaiveDate,
    truncated: bool,
    today: NaiveDate,
) -> Vec<NaiveDate> {
    let present: HashSet<NaiveDate> = bars.iter().filter_map(bar_date).collect();
    let Some(oldest) = present.iter().min().copied() else {
        return Vec::new();
    };
    let floor = if truncated { oldest } else { from };
    trading_calendar::trading_days_in_range(floor, to)
        .into_iter()
        .filter(|&d| d < today && !present.contains(&d))
        .collect()
}
