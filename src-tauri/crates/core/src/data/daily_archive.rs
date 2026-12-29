/*
 * Daily price archive — the daily bars older than the live history window.
 *
 * The aggregates endpoint serves a rolling window of daily history. The
 * gateway keeps the sessions before it as one file per ticker:
 *
 *   GET /history/v1/daily/<TICKER>      (app token, gzip, ETag)
 *   {"version":1,"ticker":"AAPL","t":[ms…],"o":[…],"h":[…],"l":[…],"c":[…],"v":[…],"n":[…]}
 *
 * Columnar, sessions ascending, `t` = the `t` of a daily aggregate bar (bar
 * start, UNIX milliseconds). 404 = no archive for the ticker.
 *
 * The file is UNADJUSTED and a stored bar never changes, so it is cached on
 * disk as served and split-adjusted on every read: a split executed after the
 * download changes the returned bars without a new download. The file itself
 * changes only when the archive is extended (about once a month), so it is
 * revalidated with its ETag at most once per day.
 */
use crate::data::gateway::{self, ApiError, NO_TOKEN};
use crate::data::market_rest::{self, http, Candle, DayMemo, Split};
use crate::data::trading_calendar;
use anyhow::{anyhow, Context, Result};
use chrono::NaiveDate;
use reqwest::header::{AUTHORIZATION, ETAG, IF_NONE_MATCH};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Arc;

/// Cache folder under the market-data cache root ("Clear cache" deletes it).
pub const CACHE_DIR: &str = "daily_archive_v1";

/// One ticker's archive, as served (unadjusted).
#[derive(Clone, Serialize, Deserialize)]
struct Archive {
    t: Vec<i64>,
    o: Vec<f64>,
    h: Vec<f64>,
    l: Vec<f64>,
    c: Vec<f64>,
    v: Vec<f64>,
}

impl Archive {
    fn is_consistent(&self) -> bool {
        let n = self.t.len();
        [self.o.len(), self.h.len(), self.l.len(), self.c.len(), self.v.len()].iter().all(|&len| len == n)
    }
}

/// The disk copy: the served bars with the ETag they came with.
#[derive(Serialize, Deserialize)]
struct CachedFile {
    etag: Option<String>,
    bars: Archive,
}

/// Per-ticker memo of the archive (`None` = the gateway has none), stamped with
/// the day it was validated.
/// The archives are decades of daily bars: a few hundred kilobytes each.
static ARCHIVES: DayMemo<String, Option<Archive>> = DayMemo::large(300);

/// Full file downloads of this run (a 304 is not one).
#[cfg(test)]
static FULL_DOWNLOADS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// Forget the in-memory archives ("Clear cache").
pub fn clear_memo() {
    ARCHIVES.clear();
}

/// Tickers are case-sensitive and the cache folder may not be: a lower-case
/// letter is written as `_` + its upper case ("BACpB" → "BAC_PB").
fn cache_path(ticker: &str) -> PathBuf {
    let mut name = String::with_capacity(ticker.len() + 4);
    for ch in ticker.chars() {
        if ch.is_ascii_lowercase() {
            name.push('_');
            name.push(ch.to_ascii_uppercase());
        } else if ch.is_ascii_alphanumeric() || ch == '.' {
            name.push(ch);
        } else {
            name.push('-');
        }
    }
    market_rest::rest_cache_root().join(CACHE_DIR).join(format!("{name}.json"))
}

async fn read_disk(ticker: &str) -> Option<CachedFile> {
    let bytes = tokio::fs::read(cache_path(ticker)).await.ok()?;
    let file: CachedFile = serde_json::from_slice(&bytes).ok()?;
    file.bars.is_consistent().then_some(file)
}

async fn write_disk(ticker: &str, file: &CachedFile) {
    let path = cache_path(ticker);
    if let Ok(json) = serde_json::to_vec(file) {
        if let Some(parent) = path.parent() {
            let _ = tokio::fs::create_dir_all(parent).await;
        }
        if tokio::fs::write(&path, &json).await.is_ok() {
            market_rest::written_to_disk(json.len());
        }
    }
}

/// The archive of `ticker`, from the memo, else revalidated against the
/// gateway (a 304 keeps the disk copy). `Ok(None)` when the gateway has no
/// archive for it. A failed request falls back to the disk copy when there is
/// one and is not memoised, so the next load asks again.
async fn load(ticker: &str) -> Result<Arc<Option<Archive>>> {
    let today = trading_calendar::ny_today();
    if let Some(archive) = ARCHIVES.get(ticker, |as_of| *as_of == today) {
        return Ok(archive);
    }
    let token = gateway::data_token().await.context(NO_TOKEN)?;
    let disk = read_disk(ticker).await;

    let mut req = http()
        .get(format!("{}/history/v1/daily/{ticker}", gateway::origin()))
        .header(AUTHORIZATION, format!("Bearer {token}"));
    if let Some(etag) = disk.as_ref().and_then(|f| f.etag.as_deref()) {
        req = req.header(IF_NONE_MATCH, etag);
    }
    let fetched: Result<Option<Archive>> = async {
        #[cfg(debug_assertions)]
        if gateway::test_outage("OPENTRADER_TEST_ARCHIVE_DOWN_SECS") {
            return Err(ApiError::transport("daily archive", "request failed: test outage").into());
        }
        // Transport and server errors keep their gateway code, so a load that
        // could not reach the server is asked again by the app.
        let resp = req
            .send()
            .await
            .map_err(|e| ApiError::transport("daily archive", format!("request failed: {}", e.without_url())))?;
        match resp.status() {
            StatusCode::NOT_FOUND => Ok(None),
            StatusCode::NOT_MODIFIED => disk
                .as_ref()
                .map(|f| Some(f.bars.clone()))
                .ok_or_else(|| anyhow!("daily archive: 304 without a cached file")),
            status if status.is_success() => {
                #[cfg(test)]
                FULL_DOWNLOADS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let etag = resp.headers().get(ETAG).and_then(|v| v.to_str().ok()).map(str::to_string);
                let bars: Archive = resp.json().await.context("daily archive: parse response json")?;
                if !bars.is_consistent() {
                    return Err(anyhow!("daily archive: columns of different lengths"));
                }
                let file = CachedFile { etag, bars };
                write_disk(ticker, &file).await;
                Ok(Some(file.bars))
            }
            status => Err(ApiError::from_answer("daily archive", status, None, &resp.bytes().await.unwrap_or_default()).into()),
        }
    }
    .await;

    match fetched {
        Ok(archive) => {
            let archive = Arc::new(archive);
            ARCHIVES.insert(ticker.to_string(), today, archive.clone());
            Ok(archive)
        }
        Err(e) => match disk {
            Some(file) => {
                eprintln!("[daily_archive] {ticker}: {e:#}; serving the cached file");
                Ok(Arc::new(Some(file.bars)))
            }
            None => Err(e),
        },
    }
}

/// Price factor of a bar of session `date`: the product of
/// `split_from / split_to` over every split executed after it. Prices are
/// multiplied by it and volume divided, which is the scale of the adjusted
/// aggregate bars.
fn split_factor(splits: &[Split], date: NaiveDate) -> f64 {
    splits
        .iter()
        .filter(|s| s.execution_date > date && s.from > 0.0 && s.to > 0.0)
        .map(|s| s.from / s.to)
        .product()
}

/// Archive bars as candles (oldest first), split-adjusted when `splits` is
/// given. Pure (no I/O).
fn to_candles(archive: &Archive, splits: Option<&[Split]>) -> Vec<Candle> {
    (0..archive.t.len())
        .map(|i| {
            let time = archive.t[i] / 1000;
            let factor = match (splits, trading_calendar::ny_date(time)) {
                (Some(splits), Some(date)) => split_factor(splits, date),
                _ => 1.0,
            };
            Candle {
                time: time as f64,
                open: archive.o[i] * factor,
                high: archive.h[i] * factor,
                low: archive.l[i] * factor,
                close: archive.c[i] * factor,
                volume: archive.v[i] / factor,
            }
        })
        .collect()
}

/// Every archived daily bar of `ticker`, oldest first: split-adjusted when
/// `adjusted`, as stored otherwise. Empty when the gateway has no archive for
/// the ticker. An error when the archive or (for adjusted bars) the split list
/// could not be read, so the caller never joins bars on the wrong scale.
pub async fn daily_bars(ticker: &str, adjusted: bool) -> Result<Vec<Candle>> {
    let archive = load(ticker).await?;
    let Some(archive) = archive.as_ref() else {
        return Ok(Vec::new());
    };
    if !adjusted {
        return Ok(to_candles(archive, None));
    }
    let splits = market_rest::fetch_splits_cached(ticker)
        .await
        .ok_or_else(|| anyhow!("daily archive: no split list for {ticker}"))?;
    Ok(to_candles(archive, Some(&splits)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn date(y: i32, m: u32, d: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, d).unwrap()
    }

    fn split(y: i32, m: u32, d: u32, from: f64, to: f64) -> Split {
        Split { execution_date: date(y, m, d), from, to }
    }

    /// AAPL: 2:1 on 28/02/2005, 7:1 on 09/06/2014, 4:1 on 31/08/2020 (and older
    /// splits, which no archived bar precedes).
    fn aapl_splits() -> Vec<Split> {
        vec![
            split(2020, 8, 31, 1.0, 4.0),
            split(2014, 6, 9, 1.0, 7.0),
            split(2005, 2, 28, 1.0, 2.0),
            split(2000, 6, 21, 1.0, 2.0),
        ]
    }

    #[test]
    fn factor_counts_only_later_splits() {
        let splits = aapl_splits();
        assert!((split_factor(&splits, date(2003, 9, 10)) - 1.0 / 56.0).abs() < 1e-12);
        // The execution day itself already trades on the new scale.
        assert!((split_factor(&splits, date(2005, 2, 28)) - 1.0 / 28.0).abs() < 1e-12);
        assert!((split_factor(&splits, date(2005, 2, 25)) - 1.0 / 56.0).abs() < 1e-12);
        assert!((split_factor(&splits, date(2020, 8, 28)) - 0.25).abs() < 1e-12);
        assert_eq!(split_factor(&splits, date(2020, 8, 31)), 1.0);
        assert_eq!(split_factor(&[], date(2003, 9, 10)), 1.0);
    }

    #[test]
    fn first_archived_bar_is_scaled_like_the_adjusted_series() {
        // 10/09/2003 (midnight New York = 04:00 UTC): close 22.18, volume 3,957,751.
        let archive = Archive {
            t: vec![1_063_166_400_000],
            o: vec![22.25],
            h: vec![22.79],
            l: vec![22.1],
            c: vec![22.18],
            v: vec![3_957_751.0],
        };
        let adjusted = to_candles(&archive, Some(&aapl_splits()));
        assert_eq!(adjusted[0].time, 1_063_166_400.0);
        assert!((adjusted[0].close - 0.3961).abs() < 5e-5);
        assert_eq!(adjusted[0].volume.round(), 221_634_056.0);
        let raw = to_candles(&archive, None);
        assert_eq!((raw[0].close, raw[0].volume), (22.18, 3_957_751.0));
    }

    /// A split executed after the archive file was cached (network): the
    /// displayed archive bars follow the new split list, from the memo and
    /// again after a restart (memo dropped), without a new download of the
    /// file. Run with:
    ///   cargo test --lib split_after_cache_live -- --nocapture --ignored
    #[tokio::test]
    #[ignore = "hits the gateway; run explicitly"]
    async fn split_after_cache_live() {
        use std::sync::atomic::Ordering;
        let ticker = "AAPL";
        let before = daily_bars(ticker, true).await.unwrap();
        let file = cache_path(ticker);
        let written = std::fs::metadata(&file).unwrap().modified().unwrap();
        let downloads = FULL_DOWNLOADS.load(Ordering::SeqCst);

        // A 2:1 split executed yesterday, on top of the real list.
        let mut splits: Vec<Split> = market_rest::fetch_splits_cached(ticker).await.unwrap().to_vec();
        let yesterday = trading_calendar::ny_today() - chrono::Duration::days(1);
        splits.insert(0, Split { execution_date: yesterday, from: 1.0, to: 2.0 });
        market_rest::set_splits_for_test(ticker, splits).await;

        let after = daily_bars(ticker, true).await.unwrap();
        clear_memo(); // an app restart: the disk copy is revalidated (304)
        let restarted = daily_bars(ticker, true).await.unwrap();
        let raw = daily_bars(ticker, false).await.unwrap();
        eprintln!(
            "first bar close {:.4} volume {:.0} -> {:.4} / {:.0} (after restart {:.4}), raw {:.2}; full downloads during the test: {}",
            before[0].close, before[0].volume, after[0].close, after[0].volume, restarted[0].close, raw[0].close,
            FULL_DOWNLOADS.load(Ordering::SeqCst) - downloads,
        );
        assert_eq!(before.len(), after.len());
        for (b, a) in before.iter().zip(&after) {
            assert!((a.close - b.close / 2.0).abs() < 1e-9 && (a.volume - b.volume * 2.0).abs() < 1e-3);
        }
        assert!((restarted[0].close - after[0].close).abs() < 1e-12);
        assert_eq!(raw[0].close, 22.18);
        assert_eq!(FULL_DOWNLOADS.load(Ordering::SeqCst), downloads, "the file was downloaded again");
        assert_eq!(std::fs::metadata(&file).unwrap().modified().unwrap(), written, "the cached file was rewritten");
    }

    #[test]
    fn reverse_split_raises_older_prices() {
        // 1:10 reverse split: 10 old shares become 1.
        let splits = vec![split(2024, 5, 1, 10.0, 1.0)];
        assert_eq!(split_factor(&splits, date(2024, 4, 30)), 10.0);
    }

    #[test]
    fn cache_file_names_keep_case_apart() {
        let name = |t: &str| cache_path(t).file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(name("AAPL"), "AAPL.json");
        assert_eq!(name("BACpB"), "BAC_PB.json");
        assert_eq!(name("BRK.A"), "BRK.A.json");
        assert_ne!(name("BACpB"), name("BACPB"));
    }

    /// What a load does with each answer of the gateway (a local listener stands for it).
    #[tokio::test]
    async fn load_through_each_answer_of_the_gateway() {
        use crate::data::test_gateway::{Answer, FakeGateway};
        let bars = |close: f64| format!(r#"{{"version":1,"ticker":"T","t":[1063166400000],"o":[1.0],"h":[2.0],"l":[0.5],"c":[{close:?}],"v":[10.0],"n":[3]}}"#);
        let gw = FakeGateway::start(vec![
            Answer::status(404),
            Answer::status(500),
            Answer::status(304),
            Answer::ok(r#"{"t":[1,2],"o":[1.0],"h":[1.0],"l":[1.0],"c":[1.0],"v":[1.0]}"#),
            Answer::ok("not an archive"),
            Answer::ok(bars(1.5)).etag("\"a1\""),
            Answer::status(304),
            Answer::status(500),
            Answer::ok(bars(2.5)),
        ])
        .await;
        let close = |a: Arc<Option<Archive>>| a.as_ref().as_ref().map(|a| a.c[0]);
        async fn failure(ticker: &str) -> String {
            load(ticker).await.err().map(|e| e.to_string()).unwrap_or_default()
        }
        gw.run(async {
            // No archive for the ticker: remembered for the day.
            assert!(load("OTNONE").await.unwrap().is_none());
            assert!(load("OTNONE").await.unwrap().is_none());
            assert_eq!(gw.asked().len(), 1);
            // Failures without a copy on disk: the error, and nothing is remembered.
            assert_eq!(failure("OTFAIL").await, "daily archive: internal server error (HTTP 500)");
            assert_eq!(failure("OTFAIL").await, "daily archive: 304 without a cached file");
            assert_eq!(failure("OTFAIL").await, "daily archive: columns of different lengths");
            assert_eq!(failure("OTFAIL").await, "daily archive: parse response json");
            assert!(!cache_path("OTFAIL").exists());
            // A file: remembered, and kept on disk with its ETag.
            assert_eq!(close(load("OTBARS").await.unwrap()), Some(1.5));
            assert_eq!(close(load("OTBARS").await.unwrap()), Some(1.5));
            assert_eq!(gw.asked().len(), 6);
            let on_disk: serde_json::Value = serde_json::from_slice(&std::fs::read(cache_path("OTBARS")).unwrap()).unwrap();
            assert_eq!(on_disk, serde_json::json!({"etag": "\"a1\"", "bars": {"t": [1063166400000i64], "o": [1.0], "h": [2.0], "l": [0.5], "c": [1.5], "v": [10.0]}}));
            // The next day (the memory dropped): not modified, the disk copy.
            clear_memo();
            assert_eq!(close(load("OTBARS").await.unwrap()), Some(1.5));
            // A failing gateway: the disk copy, and asked again at the next load.
            clear_memo();
            assert_eq!(close(load("OTBARS").await.unwrap()), Some(1.5));
            assert_eq!(close(load("OTBARS").await.unwrap()), Some(2.5));
            assert_eq!(gw.asked().len(), 9);
            let on_disk: serde_json::Value = serde_json::from_slice(&std::fs::read(cache_path("OTBARS")).unwrap()).unwrap();
            assert_eq!((on_disk["etag"].clone(), on_disk["bars"]["c"][0].as_f64()), (serde_json::Value::Null, Some(2.5)));
        })
        .await;
        clear_memo();
        let asked = gw.asked();
        assert!(asked.iter().all(|a| a.header("authorization") == Some("Bearer test-token")));
        let paths: Vec<&str> = asked.iter().map(|a| a.path.as_str()).collect();
        assert_eq!(paths[0], "/history/v1/daily/OTNONE");
        assert!(paths[1..5].iter().all(|p| *p == "/history/v1/daily/OTFAIL") && paths[5..].iter().all(|p| *p == "/history/v1/daily/OTBARS"));
        // The ETag of the disk copy goes with the request.
        let etags: Vec<Option<&str>> = asked.iter().map(|a| a.header("if-none-match")).collect();
        assert_eq!(etags, [None, None, None, None, None, None, Some("\"a1\""), Some("\"a1\""), Some("\"a1\"")]);
    }
}
