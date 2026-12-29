/*
 * Listings index — the securities that used a symbol before the one behind it
 * now, and the symbols no longer active.
 *
 * A symbol can be used again by another security years later, and the daily
 * archive as the live source keep every holder under one symbol (DRAM: Dataram
 * Corp until 23/06/2017, Roundhill Memory ETF from 02/04/2026). The gateway
 * splits them by the reference data of each side of the holes in the bars:
 *
 *   GET /history/v1/listings     (app token, gzip, ETag)
 *   {"version":1,"made":"2026-12-15","end":"2026-12-01","listings":{"DRAM":{"bars":3612,"last":…,
 *     "current":"2026-04-02","closed":[["2003-09-10","2017-06-23","Dataram Corp","stock","XNAS"]]}}}
 *
 * `current` is the first session of the symbol's current listing (null when it
 * is no longer active), `closed` the other listings oldest first: first and
 * last session, name, type, exchange (MIC). The chart of a symbol starts at its
 * current listing; each closed listing is a symbol of its own, the ticker
 * followed by `~` and its last session ("DRAM~20170623", see
 * `symbol::closed_ticker`). The file changes once a month: it is kept on disk
 * with its ETag and revalidated at most once a day.
 */
use crate::data::gateway::{self, ApiError, NO_TOKEN};
use crate::data::market_rest::{http, rest_cache_root};
use crate::data::{ticker_case, trading_calendar};
use crate::sync::RwLockExt;
use anyhow::{anyhow, Context, Result};
use chrono::NaiveDate;
use reqwest::header::{AUTHORIZATION, ETAG, IF_NONE_MATCH};
use reqwest::StatusCode;
use serde::Deserialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, Instant};

/// Folder under the market-data cache root ("Clear cache" deletes it).
pub const CACHE_DIR: &str = "listings_v1";
const FILE: &str = "listings.json";

/// A listing of a symbol that is over.
#[derive(Debug, Clone, PartialEq)]
pub struct ClosedListing {
    /// The symbol, as the app names it ("BAC/PB").
    pub ticker: String,
    pub first: NaiveDate,
    pub last: NaiveDate,
    pub name: String,
    /// Security type as in the symbol catalog ("stock", "etf"…), empty when unknown.
    pub kind: String,
    /// Primary exchange (MIC), empty when unknown.
    pub exchange: String,
}

#[derive(Debug, Default)]
struct Entry {
    current: Option<NaiveDate>,
    closed: Vec<ClosedListing>,
}

/// The index, keyed by the source's spelling of the ticker.
#[derive(Debug, Default)]
pub struct Index {
    entries: HashMap<String, Entry>,
    /// Every closed listing, in ticker order then oldest first (the search's order).
    closed: Vec<ClosedListing>,
}

#[derive(Deserialize)]
struct File {
    listings: HashMap<String, FileEntry>,
}

#[derive(Deserialize)]
struct FileEntry {
    current: Option<String>,
    closed: Vec<(String, String, String, String, String)>,
}

fn day(s: &str) -> Option<NaiveDate> {
    NaiveDate::parse_from_str(s, "%Y-%m-%d").ok()
}

impl Index {
    pub fn parse(bytes: &[u8]) -> Option<Index> {
        let file: File = serde_json::from_slice(bytes).ok()?;
        let mut index = Index::default();
        for (source, e) in file.listings {
            let ticker = ticker_case::to_app(&source);
            let closed: Vec<ClosedListing> = e
                .closed
                .into_iter()
                .filter_map(|(first, last, name, kind, exchange)| {
                    Some(ClosedListing { ticker: ticker.clone(), first: day(&first)?, last: day(&last)?, name, kind, exchange })
                })
                .collect();
            index.closed.extend(closed.iter().cloned());
            index.entries.insert(source, Entry { current: e.current.as_deref().and_then(day), closed });
        }
        index.closed.sort_by(|a, b| a.ticker.cmp(&b.ticker).then(a.first.cmp(&b.first)));
        Some(index)
    }

    /// First session of the current listing of `source` (the source's
    /// spelling) when another security used the symbol before it.
    pub fn current_start(&self, source: &str) -> Option<NaiveDate> {
        let e = self.entries.get(source)?;
        if e.closed.is_empty() {
            return None;
        }
        e.current
    }

    /// The closed listing of `source` that ended on `last`.
    pub fn closed(&self, source: &str, last: NaiveDate) -> Option<&ClosedListing> {
        self.entries.get(source)?.closed.iter().find(|c| c.last == last)
    }

    /// Closed listings whose ticker starts with `ticker_q` (upper case, the
    /// app's spelling), then those whose name has a word starting with
    /// `name_q` (lower case), at most `limit`; `kind` keeps one security type.
    pub fn search(&self, ticker_q: &str, name_q: &str, kind: Option<&str>, limit: usize) -> Vec<&ClosedListing> {
        let kind_ok = |c: &ClosedListing| kind.is_none_or(|k| k.is_empty() || c.kind == k);
        let mut out: Vec<&ClosedListing> = Vec::new();
        if !ticker_q.is_empty() {
            let from = self.closed.partition_point(|c| c.ticker.as_str() < ticker_q);
            out.extend(self.closed[from..].iter().take_while(|c| c.ticker.starts_with(ticker_q)).filter(|c| kind_ok(c)).take(limit));
        }
        if name_q.chars().count() >= 2 && out.len() < limit {
            let room = limit - out.len();
            out.extend(
                self.closed
                    .iter()
                    .filter(|c| kind_ok(c) && (ticker_q.is_empty() || !c.ticker.starts_with(ticker_q)))
                    .filter(|c| c.name.to_lowercase().split(|ch: char| !ch.is_alphanumeric()).any(|w| w.starts_with(name_q)))
                    .take(room),
            );
        }
        out
    }
}

/// The index held in memory: the New York day it was validated, and after a
/// failed download the time to ask again (the copy held meanwhile is the last
/// one read, else the disk copy, else none).
struct Held {
    day: NaiveDate,
    index: Option<Arc<Index>>,
    retry_at: Option<Instant>,
}

static INDEX: OnceLock<RwLock<Option<Held>>> = OnceLock::new();
/// One load at a time: the first chart, search and quote of a start all ask.
static LOADING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
/// Wait before asking again after a failed download.
const RETRY_AFTER: Duration = Duration::from_secs(120);

fn slot() -> &'static RwLock<Option<Held>> {
    INDEX.get_or_init(|| RwLock::new(None))
}

/// Forget the index in memory ("Clear cache").
pub fn clear_memo() {
    *slot().write_locked() = None;
}

fn dir() -> PathBuf {
    rest_cache_root().join(CACHE_DIR)
}

/// The index of the day: from memory, else revalidated against the gateway (a
/// 304 keeps the disk copy). After a failed request the copy read before (or
/// the disk copy) is used for [`RETRY_AFTER`]. `None` when there is no index
/// (none published yet, or no copy while the gateway cannot be reached): each
/// symbol is then taken as one listing.
pub async fn index() -> Option<Arc<Index>> {
    let today = trading_calendar::ny_today();
    let held = || -> Option<Option<Arc<Index>>> {
        let g = slot().read_locked();
        let h = g.as_ref()?;
        (h.day == today && h.retry_at.is_none_or(|at| Instant::now() < at)).then(|| h.index.clone())
    };
    if let Some(i) = held() {
        return i;
    }
    let _one = LOADING.lock().await;
    if let Some(i) = held() {
        return i;
    }
    let (index, retry_at) = match fetch().await {
        Ok(index) => (index.map(Arc::new), None),
        Err(e) => {
            eprintln!("[listings] {e:#}; using the copy at hand");
            let before = slot().read_locked().as_ref().and_then(|h| h.index.clone());
            let index = match before {
                Some(i) => Some(i),
                None => tokio::fs::read(dir().join(FILE)).await.ok().and_then(|b| Index::parse(&b)).map(Arc::new),
            };
            (index, Some(Instant::now() + RETRY_AFTER))
        }
    };
    *slot().write_locked() = Some(Held { day: today, index: index.clone(), retry_at });
    index
}

/// The served index (`Ok(None)` when none is published yet).
async fn fetch() -> Result<Option<Index>> {
    let token = gateway::data_token().await.context(NO_TOKEN)?;
    let (file, etag_file) = (dir().join(FILE), dir().join("etag"));
    let disk = tokio::fs::read(&file).await.ok();
    let mut req = http().get(format!("{}/history/v1/listings", gateway::origin())).header(AUTHORIZATION, format!("Bearer {token}"));
    if disk.is_some() {
        if let Ok(etag) = tokio::fs::read_to_string(&etag_file).await {
            req = req.header(IF_NONE_MATCH, etag.trim());
        }
    }
    let resp = req
        .send()
        .await
        .map_err(|e| ApiError::transport("listings", format!("request failed: {}", e.without_url())))?;
    match resp.status() {
        StatusCode::NOT_FOUND => Ok(None),
        StatusCode::NOT_MODIFIED => {
            let bytes = disk.ok_or_else(|| anyhow!("listings: 304 without a cached file"))?;
            Index::parse(&bytes).map(Some).ok_or_else(|| anyhow!("listings: cached file unreadable"))
        }
        status if status.is_success() => {
            let etag = resp.headers().get(ETAG).and_then(|v| v.to_str().ok()).map(str::to_string);
            let bytes = resp.bytes().await.context("listings: read response")?;
            let index = Index::parse(&bytes).ok_or_else(|| anyhow!("listings: unreadable file"))?;
            let _ = tokio::fs::create_dir_all(dir()).await;
            let _ = tokio::fs::write(&file, &bytes).await;
            if let Some(etag) = etag {
                let _ = tokio::fs::write(&etag_file, etag).await;
            }
            Ok(Some(index))
        }
        status => Err(ApiError::from_answer("listings", status, None, &resp.bytes().await.unwrap_or_default()).into()),
    }
}

/// First session of the current listing of `source` when another security
/// used the symbol before it (see [`Index::current_start`]).
pub async fn current_start(source: &str) -> Option<NaiveDate> {
    index().await?.current_start(source)
}

/// The closed listing of `source` that ended on `last`.
pub async fn closed(source: &str, last: NaiveDate) -> Option<ClosedListing> {
    index().await?.closed(source, last).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    const FILE: &str = r#"{"version":1,"made":"2026-12-15","end":"2026-12-01","listings":{
        "DRAM":{"bars":3612,"last":1796101200000,"current":"2026-04-02","closed":[["2003-09-10","2017-06-23","Dataram Corp","stock","XNAS"]]},
        "DWAC":{"bars":700,"last":1711339200000,"current":null,"closed":[["2016-09-21","2018-04-04","Elkhorn Commodity Rotation Strategy ETF","etf","XNAS"],
            ["2021-09-30","2024-03-25","Digital World Acquisition Corp. Class A Common Stock","stock","XNAS"]]},
        "TLF":{"bars":5000,"last":1796101200000,"current":"2003-09-10","closed":[]},
        "BACpB":{"bars":10,"last":1,"current":null,"closed":[["2010-01-04","2012-05-01","Bank of America Corp Pfd B","preferred","XNYS"]]}}}"#;

    fn d(y: i32, m: u32, dd: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(y, m, dd).unwrap()
    }

    #[test]
    fn current_start_only_after_another_security() {
        let i = Index::parse(FILE.as_bytes()).unwrap();
        assert_eq!(i.current_start("DRAM"), Some(d(2026, 4, 2)));
        // Holes between the same company: no cut; a closed symbol: no current listing.
        assert_eq!(i.current_start("TLF"), None);
        assert_eq!(i.current_start("DWAC"), None);
        assert_eq!(i.current_start("AAPL"), None);
    }

    #[test]
    fn closed_listing_by_its_last_session() {
        let i = Index::parse(FILE.as_bytes()).unwrap();
        let c = i.closed("DRAM", d(2017, 6, 23)).unwrap();
        assert_eq!((c.ticker.as_str(), c.first, c.name.as_str(), c.kind.as_str()), ("DRAM", d(2003, 9, 10), "Dataram Corp", "stock"));
        assert!(i.closed("DRAM", d(2017, 6, 22)).is_none());
        // App spelling of a share class.
        assert_eq!(i.closed("BACpB", d(2012, 5, 1)).unwrap().ticker, "BAC/PB");
    }

    #[test]
    fn search_by_ticker_then_name() {
        let i = Index::parse(FILE.as_bytes()).unwrap();
        let t = |v: Vec<&ClosedListing>| v.iter().map(|c| format!("{}@{}", c.ticker, c.last)).collect::<Vec<_>>();
        assert_eq!(t(i.search("D", "d", None, 10)), ["DRAM@2017-06-23", "DWAC@2018-04-04", "DWAC@2024-03-25"]);
        assert_eq!(t(i.search("DW", "dw", Some("stock"), 10)), ["DWAC@2024-03-25"]);
        assert_eq!(t(i.search("DATARAM", "dataram", None, 10)), ["DRAM@2017-06-23"]);
        assert_eq!(t(i.search("BAC/P", "bac/p", None, 10)), ["BAC/PB@2012-05-01"]);
        // A one-letter query matches tickers only.
        assert!(i.search("Q", "q", None, 10).is_empty());
    }

    /// What one request for the index gives for each answer of the gateway (a local listener stands for it), and
    /// what `index` holds after it.
    #[tokio::test]
    async fn index_through_each_answer_of_the_gateway() {
        use crate::data::test_gateway::{Answer, FakeGateway};
        let other = FILE.replace("DRAM", "DRAN");
        let gw = FakeGateway::start(vec![
            Answer::status(404),
            Answer::status(500),
            Answer::status(304),
            Answer::ok("not an index"),
            Answer::ok(FILE).etag("\"l1\""),
            Answer::status(304),
            Answer::ok(other.clone()).etag("\"l2\""),
            Answer::status(500),
            Answer::status(404),
        ])
        .await;
        let disk = gw.cache().join(CACHE_DIR);
        gw.run(async {
            // None published yet.
            assert!(fetch().await.unwrap().is_none());
            assert_eq!(fetch().await.unwrap_err().to_string(), "listings: internal server error (HTTP 500)");
            // "Not modified" without a copy to keep, and a file that cannot be read.
            assert_eq!(fetch().await.unwrap_err().to_string(), "listings: 304 without a cached file");
            assert_eq!(fetch().await.unwrap_err().to_string(), "listings: unreadable file");
            assert!(!disk.join(super::FILE).exists());
            // A file: kept on disk as served with its ETag.
            assert!(fetch().await.unwrap().unwrap().current_start("DRAM").is_some());
            assert_eq!(std::fs::read_to_string(disk.join(super::FILE)).unwrap(), FILE);
            assert_eq!(std::fs::read_to_string(disk.join("etag")).unwrap(), "\"l1\"");
            // Not modified: the disk copy.
            assert!(fetch().await.unwrap().unwrap().current_start("DRAM").is_some());
            // A new file replaces it.
            let new = fetch().await.unwrap().unwrap();
            assert!(new.current_start("DRAM").is_none() && new.current_start("DRAN").is_some());
            assert_eq!(std::fs::read_to_string(disk.join(super::FILE)).unwrap(), other);
            assert_eq!(std::fs::read_to_string(disk.join("etag")).unwrap(), "\"l2\"");

            // A failing gateway: the disk copy, and no other request for a while.
            clear_memo();
            assert!(index().await.unwrap().current_start("DRAN").is_some());
            assert!(index().await.unwrap().current_start("DRAN").is_some());
            assert_eq!(gw.asked().len(), 8);
            // None published: no index, for the day.
            clear_memo();
            assert!(index().await.is_none());
            assert!(index().await.is_none());
            assert_eq!(gw.asked().len(), 9);
        })
        .await;
        clear_memo();
        let asked = gw.asked();
        assert!(asked.iter().all(|a| a.path == "/history/v1/listings" && a.header("authorization") == Some("Bearer test-token")));
        // The ETag goes with a request once a copy is on disk.
        let etags: Vec<Option<&str>> = asked.iter().map(|a| a.header("if-none-match")).collect();
        assert_eq!(etags, [None, None, None, None, None, Some("\"l1\""), Some("\"l1\""), Some("\"l2\""), Some("\"l2\"")]);
    }
}
