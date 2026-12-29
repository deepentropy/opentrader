//! Symbol catalog: every active listing (exchanges + OTC), built by the
//! gateway once per New York day and downloaded by the app at start (then
//! checked hourly) so a search does not cost a request per keystroke.
//!
//! The answer is kept on disk with its ETag (`symbol_catalog/`): the next
//! start reads it at once and only asks the gateway when the copy is from an
//! earlier New York day (an unchanged copy answers 304).
use super::revalidate::KeptFile;
use super::SymbolSearchResult;
use crate::data::{ticker_case, trading_calendar};
use serde::Deserialize;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

/// Folder under the cache root ("Clear cache" deletes it).
pub(super) const CACHE_DIR: &str = "symbol_catalog";
const FILE: &str = "symbols.json";
/// Rows answered for one query (ranked and cut again by the dialog).
const LIMIT: usize = 1000;

/// The gateway's file: one column per field, rows in ticker order.
#[derive(Deserialize)]
struct File {
    date: String,
    ticker: Vec<String>,
    name: Vec<Option<String>>,
    #[serde(rename = "type")]
    kind: Vec<Option<String>>,
    exchange: Vec<Option<String>>,
    market: Vec<Option<String>>,
}

struct Row {
    /// App name of the ticker ("BAC/PB").
    ticker: String,
    name: Option<String>,
    /// Lower-case name, words separated by single spaces (see `normalize`).
    key: String,
    kind: Option<String>,
    exchange: Option<String>,
    market: Option<String>,
}

pub(super) struct Catalog {
    /// New York date the gateway built it for (YYYY-MM-DD).
    date: String,
    rows: Vec<Row>,
}

/// Asked again hourly once the copy held is not today's (New York): the gateway builds one a day.
static CATALOG: KeptFile<Catalog> = KeptFile::new("symbol catalog", "catalog", "catalog", (CACHE_DIR, FILE), Catalog::parse, |c| {
    c.date == trading_calendar::ny_today().format("%Y-%m-%d").to_string()
});
/// True once the start's load is over (the disk copy read and the first
/// download tried), whatever its outcome.
static SETTLED: OnceLock<tokio::sync::watch::Sender<bool>> = OnceLock::new();
/// Longest a search waits for the start's load before it asks the gateway.
const START_WAIT: Duration = Duration::from_secs(10);

fn settled() -> &'static tokio::sync::watch::Sender<bool> {
    SETTLED.get_or_init(|| tokio::sync::watch::channel(false).0)
}

pub(super) fn current() -> Option<Arc<Catalog>> {
    CATALOG.held()
}

/// The catalog, after waiting for the start's load when it is still under way
/// (a first start downloads it while the splash shows): a search typed meanwhile
/// is answered from it rather than from the gateway. `None` when the load failed.
pub(super) async fn loaded() -> Option<Arc<Catalog>> {
    if let Some(c) = current() {
        return Some(c);
    }
    // No load started (`init` not called): nothing to wait for.
    let mut rx = SETTLED.get()?.subscribe();
    let _ =tokio::time::timeout(START_WAIT, rx.wait_for(|done| *done)).await;
    current()
}

/// Lower case, every run of non-alphanumeric characters but `&`, `'` and `.`
/// as one space: "Apple Inc." → "apple inc.", "Bank  of America" → "bank of
/// america".
fn normalize(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars().flat_map(char::to_lowercase) {
        if c.is_alphanumeric() || matches!(c, '&' | '\'' | '.') {
            out.push(c);
        } else if !out.is_empty() && !out.ends_with(' ') {
            out.push(' ');
        }
    }
    out.truncate(out.trim_end().len());
    out
}

impl Catalog {
    fn parse(bytes: &[u8]) -> Option<Catalog> {
        let f: File = serde_json::from_slice(bytes).ok()?;
        let n = f.ticker.len();
        if [f.name.len(), f.kind.len(), f.exchange.len(), f.market.len()].iter().any(|&l| l != n) {
            return None;
        }
        let rows = f
            .ticker
            .into_iter()
            .zip(f.name)
            .zip(f.kind)
            .zip(f.exchange)
            .zip(f.market)
            .filter(|((((t, _), _), _), _)| !t.is_empty())
            .map(|((((t, name), kind), exchange), market)| Row {
                ticker: ticker_case::to_app(&t),
                key: name.as_deref().map(normalize).unwrap_or_default(),
                name,
                kind,
                exchange,
                market,
            })
            .collect();
        Some(Catalog { date: f.date, rows })
    }

    /// Ticker prefix matches first (ticker order), then names holding the
    /// query at the start of one of their words: "apple" finds Apple Inc. but
    /// not Pineapple, "bank of" finds Bank of America. Names that start with
    /// the query come before the others. `type_filter` keeps one security
    /// type ("stock", "etf"…).
    pub(super) fn search(&self, query: &str, type_filter: Option<&str>) -> Vec<SymbolSearchResult> {
        let ticker_q = query.trim().to_uppercase();
        let ticker_q = ticker_q.trim_end_matches('/');
        let name_q = normalize(query);
        let kind_ok = |r: &Row| type_filter.is_none_or(|t| t.is_empty() || r.kind.as_deref() == Some(t));
        let mut out: Vec<&Row> = Vec::new();
        if !ticker_q.is_empty() {
            out.extend(self.rows.iter().filter(|r| kind_ok(r) && r.ticker.starts_with(ticker_q)).take(LIMIT));
        }
        if !name_q.is_empty() && out.len() < LIMIT {
            let mut first = Vec::new();
            let mut later = Vec::new();
            for r in &self.rows {
                if !kind_ok(r) || r.ticker.starts_with(ticker_q) && !ticker_q.is_empty() {
                    continue;
                }
                match word_start(&r.key, &name_q) {
                    Some(0) => first.push(r),
                    Some(_) => later.push(r),
                    None => {}
                }
            }
            let room = LIMIT - out.len();
            out.extend(first.into_iter().chain(later).take(room));
        }
        out.into_iter()
            .map(|r| SymbolSearchResult {
                ticker: r.ticker.clone(),
                name: r.name.clone(),
                market: r.market.clone(),
                locale: Some("us".into()),
                exchange: r.exchange.clone(),
                r#type: r.kind.clone(),
                closed: None,
            })
            .collect()
    }
}

/// Byte offset of the first place `q` starts a word of `key`.
fn word_start(key: &str, q: &str) -> Option<usize> {
    let mut from = 0;
    while let Some(i) = key[from..].find(q).map(|i| i + from) {
        if i == 0 || key[..i].ends_with(' ') {
            return Some(i);
        }
        from = i + key[i..].chars().next().map_or(1, char::len_utf8);
    }
    None
}

/// Read the disk copy, then keep the catalog current in the background.
pub fn init() {
    settled();
    crate::rt::spawn(CATALOG.keep_current(|| {
        settled().send_replace(true);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn catalog() -> Catalog {
        let json = serde_json::json!({
            "version": 1, "date": "2026-10-16", "count": 7,
            "ticker": ["AAPL", "APLE", "BAC", "BACpB", "MSFT", "PNPL", "SBIN"],
            "name": ["Apple Inc.", "Apple Hospitality REIT, Inc.", "Bank of America Corporation",
                     "Bank of America Corp Pfd B", "Microsoft Corporation", "Maui Land & Pineapple", "State Bank of India"],
            "type": ["stock", "stock", "stock", "preferred", "stock", "stock", "stock"],
            "exchange": ["XNAS", "XNYS", "XNYS", "XNYS", "XNAS", null, null],
            "market": ["stocks", "stocks", "stocks", "stocks", "stocks", "otc", "otc"],
            "currency": ["USD", "USD", "USD", "USD", "USD", "USD", "USD"],
        });
        Catalog::parse(json.to_string().as_bytes()).unwrap()
    }

    fn tickers(r: Vec<SymbolSearchResult>) -> Vec<String> {
        r.into_iter().map(|r| r.ticker).collect()
    }

    #[test]
    fn ticker_prefix_then_name_word_start() {
        let c = catalog();
        assert_eq!(tickers(c.search("apple", None)), ["AAPL", "APLE"]);
        assert_eq!(tickers(c.search("pine", None)), ["PNPL"]);
        assert_eq!(tickers(c.search("bank of", None)), ["BAC", "BAC/PB", "SBIN"]);
        assert_eq!(tickers(c.search("ba", None)), ["BAC", "BAC/PB", "SBIN"]);
        assert_eq!(tickers(c.search("ms", None)), ["MSFT"]);
        assert_eq!(tickers(c.search("micro", None)), ["MSFT"]);
        assert!(c.search("zzz", None).is_empty());
    }

    #[test]
    fn app_ticker_names_and_type_filter() {
        let c = catalog();
        assert_eq!(tickers(c.search("BAC/", None)), ["BAC", "BAC/PB"]);
        assert_eq!(tickers(c.search("bac/p", None)), ["BAC/PB"]);
        assert_eq!(tickers(c.search("bank", Some("preferred"))), ["BAC/PB"]);
        assert_eq!(tickers(c.search("bank", Some(""))).len(), 3);
    }

    #[test]
    fn normalize_and_word_start() {
        assert_eq!(normalize("  Bank  of, America "), "bank of america");
        assert_eq!(word_start("maui land & pineapple", "apple"), None);
        assert_eq!(word_start("apple hospitality", "apple"), Some(0));
        assert_eq!(word_start("state bank of india", "bank of"), Some(6));
    }

    #[test]
    fn rejects_ragged_columns() {
        assert!(Catalog::parse(br#"{"date":"d","ticker":["A"],"name":[],"type":[],"exchange":[],"market":[]}"#).is_none());
    }

    /// What `refresh` does with each answer of the gateway (a local listener stands for it).
    #[tokio::test]
    async fn refresh_takes_a_new_file_and_keeps_the_copy_otherwise() {
        use crate::data::test_gateway::{Answer, FakeGateway};
        let file = |date: &str, ticker: &str| {
            serde_json::json!({"date": date, "ticker": [ticker], "name": ["A company"], "type": ["stock"], "exchange": ["XNAS"], "market": ["stocks"]})
                .to_string()
        };
        let refresh = || CATALOG.refresh();
        let today = trading_calendar::ny_today().format("%Y-%m-%d").to_string();
        let gw = FakeGateway::start(vec![
            Answer::status(404),
            Answer::status(500),
            Answer::ok("not a catalog"),
            Answer::ok(file("2001-01-02", "AAA")).etag("\"v1\""),
            Answer::status(304),
            Answer::ok(file("2001-01-03", "BBB")),
            Answer::status(500),
            Answer::ok(file(&today, "CCC")).etag("\"v3\""),
        ])
        .await;
        let disk = gw.cache().join(CACHE_DIR);
        let held = || current().map(|c| (c.date.clone(), c.rows[0].ticker.clone()));
        gw.run(async {
            // Nothing held: no such file, a failing gateway and an unreadable file are errors and leave nothing.
            for _ in 0..3 {
                assert!(refresh().await.is_err());
                assert!(held().is_none());
                assert!(!disk.join(FILE).exists());
            }
            // A file: held, and kept on disk as served with its ETag.
            refresh().await.unwrap();
            assert_eq!(held(), Some(("2001-01-02".into(), "AAA".into())));
            assert_eq!(std::fs::read_to_string(disk.join(FILE)).unwrap(), file("2001-01-02", "AAA"));
            assert_eq!(std::fs::read_to_string(disk.join("etag")).unwrap(), "\"v1\"");
            // Not modified: the copy stays.
            refresh().await.unwrap();
            assert_eq!(held(), Some(("2001-01-02".into(), "AAA".into())));
            // A file without an ETag: the ETag of the one it replaces is dropped.
            refresh().await.unwrap();
            assert_eq!(held(), Some(("2001-01-03".into(), "BBB".into())));
            assert_eq!(std::fs::read_to_string(disk.join(FILE)).unwrap(), file("2001-01-03", "BBB"));
            assert!(!disk.join("etag").exists());
            // A failure: an error, and the copy stays.
            assert!(refresh().await.is_err());
            assert_eq!(held(), Some(("2001-01-03".into(), "BBB".into())));
            // Today's file is not asked again.
            refresh().await.unwrap();
            assert_eq!(held(), Some((today.clone(), "CCC".into())));
            refresh().await.unwrap();
        })
        .await;
        forget();
        let asked = gw.asked();
        assert_eq!(asked.len(), 8);
        assert!(asked.iter().all(|a| a.path == "/market/v1/catalog" && a.header("authorization") == Some("Bearer test-token")));
        // The ETag goes with a request only while a copy is held and has one.
        let etags: Vec<Option<&str>> = asked.iter().map(|a| a.header("if-none-match")).collect();
        assert_eq!(etags, [None, None, None, None, Some("\"v1\""), Some("\"v1\""), None, None]);
    }

    /// Leave no catalog held for the other tests.
    fn forget() {
        CATALOG.forget();
    }
}
