//! Economic series: the gateway's catalog of US public statistics (downloaded
//! once, then checked hourly, kept on disk with its ETag like the symbol
//! catalog) and one series' observations (`economics/series/<ID>`).
//!
//! An economic series is the symbol `ECONOMICS:<ID>`: one value per
//! observation date (00:00 UTC), drawn as bars whose open, high, low and close
//! are that value.
use super::{get_json, http, rest_cache_root, SymbolSearchResult};
use crate::sync::RwLockExt;
use crate::data::gateway::{self, ApiError};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock, RwLock};
use std::time::{Duration, Instant};
use crate::memo::Memo;

/// Exchange of the economic series symbols.
pub const EXCHANGE: &str = "ECONOMICS";
/// Folder under the cache root ("Clear cache" deletes it).
pub(super) const CACHE_DIR: &str = "economics_catalog";
const FILE: &str = "catalog.json";
const ETAG_FILE: &str = "etag";
const CHECK_EVERY: Duration = Duration::from_secs(3600);
const RETRY_AFTER: Duration = Duration::from_secs(120);
/// Rows answered for one query.
const LIMIT: usize = 300;
/// A series is fetched again after this long (the gateway keeps it 3 h).
const SERIES_TTL: Duration = Duration::from_secs(1800);
/// Rows of the empty query (the popular list).
const POPULAR_LIMIT: usize = 50;
/// The popular list's head, in its order: inflation-protected yield, policy
/// rates, inflation, the central bank balance sheet, breakevens, curve
/// spreads, money supply, unemployment, reverse repo, financial conditions,
/// overnight rates, the Treasury account, diesel price, 10-year yield,
/// reserves, core inflation, retail sales, payrolls, jobless claims. The rest
/// follows in catalog order.
const POPULAR: &[&str] = &[
    "DFII10", "FEDFUNDS", "CPIAUCSL", "DFEDTARU", "WALCL", "T10YIE", "T10Y2Y", "M2SL", "UNRATE", "RRPONTSYD", "NFCI", "SOFR",
    "WTREGEN", "T5YIE", "EFFR", "GASDESW", "DGS10", "T10Y3M", "WRESBAL", "CPILFESL", "IORB", "RSAFS", "PAYEMS", "ICSA", "DGS2",
    "T5YIFR",
];

/// True for an economic series symbol ("ECONOMICS:UNRATE").
pub fn is_economic(exchange: &str) -> bool {
    exchange.eq_ignore_ascii_case(EXCHANGE)
}

/// Description of a series.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct EconomicMeta {
    pub id: String,
    pub name: String,
    /// Frequency code: "D", "W", "BW", "M", "Q", "SA", "A".
    pub freq: String,
    pub units: String,
    pub units_short: String,
    /// "SA", "NSA", "SAAR"…
    pub seasonal: String,
    /// The agency that publishes it.
    pub source: String,
    /// Symbol search category ("GDP", "Labor", "Prices"…; empty when none).
    #[serde(default)]
    pub category: String,
    /// ISO 3166 code of the economy ("US", "DE").
    #[serde(default)]
    pub country: String,
}

/// An economy of the catalog: the Economy tab's country panel.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
pub struct EconomicCountry {
    pub code: String,
    pub name: String,
    /// "North America", "Europe", "Asia"…
    pub region: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct File {
    date: String,
    id: Vec<String>,
    name: Vec<String>,
    freq: Vec<String>,
    units: Vec<String>,
    units_short: Vec<String>,
    seasonal: Vec<String>,
    source: Vec<String>,
    /// Absent from a catalog built before categories.
    #[serde(default)]
    category: Vec<String>,
    /// Absent from a catalog built before the international series (all US).
    #[serde(default)]
    country: Vec<String>,
    #[serde(default)]
    countries: Vec<EconomicCountry>,
}

/// Symbol search filters of the Economy tab (None = all).
#[derive(Default)]
pub struct Filter<'a> {
    pub source: Option<&'a str>,
    pub category: Option<&'a str>,
    pub country: Option<&'a str>,
}

impl Filter<'_> {
    fn keeps(&self, r: &EconomicMeta) -> bool {
        self.source.is_none_or(|s| r.source == s)
            && self.category.is_none_or(|c| r.category == c)
            && self.country.is_none_or(|c| r.country.eq_ignore_ascii_case(c))
    }
}

struct Catalog {
    date: String,
    rows: Vec<EconomicMeta>,
    countries: Vec<EconomicCountry>,
    /// Lower-case names, for the word-start search.
    keys: Vec<String>,
    by_id: HashMap<String, usize>,
}

static CATALOG: OnceLock<RwLock<Option<Arc<Catalog>>>> = OnceLock::new();

fn slot() -> &'static RwLock<Option<Arc<Catalog>>> {
    CATALOG.get_or_init(|| RwLock::new(None))
}

fn current() -> Option<Arc<Catalog>> {
    slot().read_locked().clone()
}

fn dir() -> PathBuf {
    rest_cache_root().join(CACHE_DIR)
}

fn normalize(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars().flat_map(char::to_lowercase) {
        if c.is_alphanumeric() || matches!(c, '&' | '\'' | '.' | '%') {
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
        let n = f.id.len();
        if [f.name.len(), f.freq.len(), f.units.len(), f.units_short.len(), f.seasonal.len(), f.source.len()]
            .iter()
            .any(|&l| l != n)
            || !(f.category.is_empty() || f.category.len() == n)
            || !(f.country.is_empty() || f.country.len() == n)
        {
            return None;
        }
        let rows: Vec<EconomicMeta> = (0..n)
            .map(|i| EconomicMeta {
                id: f.id[i].clone(),
                name: f.name[i].clone(),
                freq: f.freq[i].clone(),
                units: f.units[i].clone(),
                units_short: f.units_short[i].clone(),
                seasonal: f.seasonal[i].clone(),
                source: f.source[i].clone(),
                category: f.category.get(i).cloned().unwrap_or_default(),
                country: f.country.get(i).cloned().unwrap_or_else(|| "US".into()),
            })
            .collect();
        let countries = if f.countries.is_empty() {
            vec![EconomicCountry { code: "US".into(), name: "USA".into(), region: "North America".into() }]
        } else {
            f.countries
        };
        let keys = rows.iter().map(|r| normalize(&r.name)).collect();
        let by_id = rows.iter().enumerate().map(|(i, r)| (r.id.clone(), i)).collect();
        Some(Catalog { date: f.date, rows, countries, keys, by_id })
    }

    /// Series ids starting with the query first (catalog order: most popular
    /// first), then names holding it at the start of a word.
    /// An empty query: the popular list ([`POPULAR`] first, then catalog
    /// order). Only the rows the filter keeps.
    fn search(&self, query: &str, filter: &Filter) -> Vec<&EconomicMeta> {
        let id_q = query.trim().to_uppercase();
        let name_q = normalize(query);
        let mut out: Vec<&EconomicMeta> = Vec::new();
        if id_q.is_empty() && name_q.is_empty() {
            let head: Vec<usize> = POPULAR.iter().filter_map(|id| self.by_id.get(*id).copied()).collect();
            return head
                .iter()
                .map(|&i| &self.rows[i])
                .chain(self.rows.iter().enumerate().filter(|(i, _)| !head.contains(i)).map(|(_, r)| r))
                .filter(|r| filter.keeps(r))
                .take(POPULAR_LIMIT)
                .collect();
        }
        if !id_q.is_empty() {
            // Exact id first.
            if let Some(&i) = self.by_id.get(&id_q) {
                if filter.keeps(&self.rows[i]) {
                    out.push(&self.rows[i]);
                }
            }
            out.extend(self.rows.iter().filter(|r| r.id != id_q && r.id.starts_with(&id_q) && filter.keeps(r)).take(LIMIT));
        }
        if !name_q.is_empty() && out.len() < LIMIT {
            for (r, key) in self.rows.iter().zip(&self.keys) {
                if out.len() >= LIMIT {
                    break;
                }
                if (r.id.starts_with(&id_q) && !id_q.is_empty()) || !filter.keeps(r) {
                    continue;
                }
                if word_start(key, &name_q) {
                    out.push(r);
                }
            }
        }
        out
    }
}

fn word_start(key: &str, q: &str) -> bool {
    let mut from = 0;
    while let Some(i) = key[from..].find(q).map(|i| i + from) {
        if i == 0 || key[..i].ends_with(' ') {
            return true;
        }
        from = i + key[i..].chars().next().map_or(1, char::len_utf8);
    }
    false
}

/// Short name of a source agency, as symbol search rows show it ("BLS",
/// "FRB St. Louis"); the full name when it has no short one.
pub fn source_short(source: &str) -> String {
    let short = match source {
        "U.S. Bureau of Labor Statistics" => "BLS",
        "U.S. Census Bureau" => "USCB",
        "U.S. Bureau of Economic Analysis" => "BEA",
        "Board of Governors of the Federal Reserve System (US)" => "Federal Reserve",
        "U.S. Federal Housing Finance Agency" => "FHFA",
        "U.S. Energy Information Administration" => "UEIA",
        "Federal Deposit Insurance Corporation" => "FDIC",
        "U.S. Department of Labor" => "DOL",
        "U.S. Bureau of Transportation Statistics" => "BTS",
        "U.S. Employment and Training Administration" => "ETA",
        "U.S. Department of the Treasury"
        | "U.S. Department of the Treasury. Fiscal Service"
        | "U.S. Department of the Treasury. Internal Revenue Service" => "USDT",
        "U.S. Office of Management and Budget" => "OMB",
        "U.S. Congressional Budget Office" => "CBO",
        "U.S. Federal Highway Administration" => "FHWA",
        "Council of Economic Advisers (US)" => "CEA",
        _ => {
            return match source.strip_prefix("Federal Reserve Bank of ") {
                Some(city) => format!("FRB {city}"),
                None => source.to_string(),
            }
        }
    };
    short.to_string()
}

/// Multiplier of a series' unit ("Billions of Dollars" → 1e9); 1 for a unit
/// without a multiplier word.
pub fn unit_multiplier(units: &str) -> f64 {
    let first = units.split([' ', ',']).next().unwrap_or("");
    match first {
        "Thousands" => 1e3,
        "Millions" => 1e6,
        "Billions" => 1e9,
        "Trillions" => 1e12,
        _ => 1.0,
    }
}

/// The search rows of the series matching `query` (symbol search, Economy).
pub fn search(query: &str) -> Vec<SymbolSearchResult> {
    search_filtered(query, &Filter::default())
}

/// [`search`] within a source agency and / or a category.
pub fn search_filtered(query: &str, filter: &Filter) -> Vec<SymbolSearchResult> {
    let Some(c) = current() else { return Vec::new() };
    c.search(query, filter)
        .into_iter()
        .map(|r| SymbolSearchResult {
            ticker: r.id.clone(),
            name: Some(r.name.clone()),
            market: Some("economy".into()),
            locale: Some(r.country.to_lowercase()),
            exchange: Some(source_short(&r.source)),
            r#type: Some("economic".into()),
            closed: None,
        })
        .collect()
}

/// The source agencies of the catalog, most series first (the Sources filter).
pub fn sources() -> Vec<String> {
    let Some(c) = current() else { return Vec::new() };
    let mut count: HashMap<&str, usize> = HashMap::new();
    for r in &c.rows {
        *count.entry(r.source.as_str()).or_default() += 1;
    }
    let mut v: Vec<(&str, usize)> = count.into_iter().filter(|(s, _)| !s.is_empty()).collect();
    v.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(b.0)));
    v.into_iter().map(|(s, _)| s.to_string()).collect()
}

/// The economies of the catalog, in its order (the US first).
pub fn countries() -> Vec<EconomicCountry> {
    current().map(|c| c.countries.clone()).unwrap_or_default()
}

/// Description of a catalogued series (None when the catalog is not loaded or
/// does not hold it).
pub fn meta(id: &str) -> Option<EconomicMeta> {
    let c = current()?;
    c.by_id.get(&id.to_uppercase()).map(|&i| c.rows[i].clone())
}

fn install(c: Catalog) {
    *slot().write_locked() = Some(Arc::new(c));
}

/// Read the disk copy, then keep the catalog current in the background.
pub fn init() {
    crate::rt::spawn(async {
        if let Ok(bytes) = tokio::fs::read(dir().join(FILE)).await {
            if let Some(c) = Catalog::parse(&bytes) {
                install(c);
            }
        }
        loop {
            let wait = match refresh().await {
                Ok(()) => CHECK_EVERY,
                Err(e) => {
                    eprintln!("[economics] {e}");
                    RETRY_AFTER
                }
            };
            tokio::time::sleep(wait).await;
        }
    });
}

async fn refresh() -> Result<(), String> {
    let token = gateway::data_token().await.ok_or(gateway::NO_TOKEN)?;
    let etag = match current() {
        Some(_) => tokio::fs::read_to_string(dir().join(ETAG_FILE)).await.ok(),
        None => None,
    };
    let mut req = http().get(format!("{}/economics/catalog", gateway::market())).bearer_auth(token);
    if let Some(etag) = etag.as_deref().map(str::trim).filter(|e| !e.is_empty()) {
        req = req.header(reqwest::header::IF_NONE_MATCH, etag);
    }
    let resp = req.send().await.map_err(|e| format!("request failed: {}", e.without_url()))?;
    let status = resp.status();
    if status == reqwest::StatusCode::NOT_MODIFIED {
        return Ok(());
    }
    if !status.is_success() {
        return Err(format!("answer {status}"));
    }
    let etag = resp.headers().get(reqwest::header::ETAG).and_then(|v| v.to_str().ok()).map(str::to_string);
    let bytes = resp.bytes().await.map_err(|e| format!("read failed: {}", e.without_url()))?;
    let c = Catalog::parse(&bytes).ok_or("unreadable catalog")?;
    let _ = tokio::fs::create_dir_all(dir()).await;
    let _ = tokio::fs::write(dir().join(FILE), &bytes).await;
    match etag {
        Some(e) => {
            let _ = tokio::fs::write(dir().join(ETAG_FILE), e).await;
        }
        None => {
            let _ = tokio::fs::remove_file(dir().join(ETAG_FILE)).await;
        }
    }
    let _ = &c.date;
    install(c);
    Ok(())
}

/// One series: its description and observations (Unix seconds at 00:00 UTC,
/// value; missing values left out).
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct EconomicSeries {
    pub meta: EconomicMeta,
    pub time: Vec<f64>,
    pub value: Vec<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SeriesAnswer {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    freq: String,
    #[serde(default)]
    units: String,
    #[serde(default)]
    units_short: String,
    #[serde(default)]
    seasonal: String,
    #[serde(default)]
    source: String,
    #[serde(default)]
    category: String,
    /// Absent from a gateway before the international series (all US).
    #[serde(default)]
    country: String,
    #[serde(default)]
    t: Vec<Option<f64>>,
    #[serde(default)]
    v: Vec<Option<f64>>,
}

/// Series fetched within `SERIES_TTL`; a daily one can hold 26,000 observations (400 KB), so a server keeps fewer.
static SERIES_MEMO: Memo<String, Instant, Arc<EconomicSeries>> = Memo::large(300);

/// The observations of series `id`.
pub async fn fetch_series(id: &str) -> Result<Arc<EconomicSeries>, ApiError> {
    let key = id.to_uppercase();
    if let Some(s) = SERIES_MEMO.get(&key, |at| at.elapsed() < SERIES_TTL) {
        return Ok(s);
    }
    let a: SeriesAnswer = get_json("economic series", &format!("economics/series/{}", super::seg(&key)), &[]).await?;
    // Values in full units (a series in billions of dollars charts as dollars).
    let scale = unit_multiplier(&a.units);
    let mut time = Vec::with_capacity(a.t.len());
    let mut value = Vec::with_capacity(a.v.len());
    for (t, v) in a.t.iter().zip(&a.v) {
        if let (Some(t), Some(v)) = (t, v) {
            if t.is_finite() && v.is_finite() {
                time.push((t / 1000.0).floor());
                value.push(if scale == 1.0 { *v } else { (v * scale * 100.0).round() / 100.0 });
            }
        }
    }
    let s = Arc::new(EconomicSeries {
        meta: EconomicMeta {
            id: a.id,
            name: a.name,
            freq: a.freq,
            units: a.units,
            units_short: a.units_short,
            seasonal: a.seasonal,
            source: a.source,
            category: a.category,
            country: if a.country.is_empty() { "US".into() } else { a.country },
        },
        time,
        value,
    });
    SERIES_MEMO.insert(key, Instant::now(), s.clone());
    Ok(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn catalog_json() -> Vec<u8> {
        let json = serde_json::json!({
            "version": 1, "date": "2026-10-20", "count": 4,
            "id": ["UNRATE", "GDP", "UNRATENSA", "CPIAUCSL"],
            "name": ["Unemployment Rate", "Gross Domestic Product", "Unemployment Rate", "Consumer Price Index for All Urban Consumers: All Items"],
            "freq": ["M", "Q", "M", "M"], "units": ["Percent", "Billions of Dollars", "Percent", "Index 1982-1984=100"],
            "unitsShort": ["%", "Bil. of $", "%", "Index 1982-1984=100"], "seasonal": ["SA", "SAAR", "NSA", "SA"],
            "source": ["U.S. Bureau of Labor Statistics", "U.S. Bureau of Economic Analysis", "U.S. Bureau of Labor Statistics", "U.S. Bureau of Labor Statistics"],
            "start": ["1948-01-01", "1947-01-01", "1948-01-01", "1947-01-01"], "end": ["2026-09-01", "2026-04-01", "2026-09-01", "2026-09-01"],
        });
        json.to_string().into_bytes()
    }

    fn catalog() -> Catalog {
        Catalog::parse(&catalog_json()).unwrap()
    }

    #[test]
    fn exact_id_then_id_prefix_then_name_word_start() {
        let c = catalog();
        let ids = |q: &str| c.search(q, &Filter::default()).into_iter().map(|r| r.id.clone()).collect::<Vec<_>>();
        assert_eq!(ids("unrate"), ["UNRATE", "UNRATENSA"]);
        assert_eq!(ids("unemployment"), ["UNRATE", "UNRATENSA"]);
        assert_eq!(ids("gdp"), ["GDP"]);
        assert_eq!(ids("price index"), ["CPIAUCSL"]);
        assert!(ids("zzz").is_empty());
    }

    #[test]
    fn filters_by_source_and_category() {
        let mut json: serde_json::Value = serde_json::from_slice(&catalog_json()).unwrap();
        json["category"] = serde_json::json!(["Labor", "GDP", "Labor", "Prices"]);
        let c = Catalog::parse(json.to_string().as_bytes()).unwrap();
        let ids = |q: &str, f: Filter| c.search(q, &f).into_iter().map(|r| r.id.clone()).collect::<Vec<_>>();
        assert_eq!(ids("", Filter { source: None, category: Some("Labor"), country: None }), ["UNRATE", "UNRATENSA"]);
        assert_eq!(ids("", Filter { source: Some("U.S. Bureau of Economic Analysis"), category: None, country: None }), ["GDP"]);
        assert!(ids("unrate", Filter { source: None, category: Some("Prices"), country: None }).is_empty());
        // A catalog without categories still loads.
        assert_eq!(catalog().rows[0].category, "");
    }

    #[test]
    fn filters_by_country_and_lists_the_economies() {
        let mut json: serde_json::Value = serde_json::from_slice(&catalog_json()).unwrap();
        json["country"] = serde_json::json!(["US", "US", "DE", "US"]);
        json["countries"] = serde_json::json!([{ "code": "US", "name": "USA", "region": "North America" }, { "code": "DE", "name": "Germany", "region": "Europe" }]);
        let c = Catalog::parse(json.to_string().as_bytes()).unwrap();
        let ids = |f: Filter| c.search("", &f).into_iter().map(|r| r.id.clone()).collect::<Vec<_>>();
        assert_eq!(ids(Filter { country: Some("DE"), ..Filter::default() }), [c.rows[2].id.clone()]);
        assert_eq!(c.countries.iter().map(|x| x.code.as_str()).collect::<Vec<_>>(), ["US", "DE"]);
        // A catalog without countries: its series are US ones.
        assert_eq!(catalog().rows[0].country, "US");
        assert_eq!(catalog().countries.len(), 1);
    }

    #[test]
    fn empty_query_lists_popular_series_first() {
        let mut json: serde_json::Value = serde_json::from_slice(&catalog_json()).unwrap();
        json["category"] = serde_json::json!(["Labor", "GDP", "Labor", "Prices"]);
        let c = Catalog::parse(json.to_string().as_bytes()).unwrap();
        let ids = |f: Filter| c.search("", &f).into_iter().map(|r| r.id.clone()).collect::<Vec<_>>();
        // CPIAUCSL and UNRATE are popular (in that order), then catalog order.
        assert_eq!(ids(Filter::default()), ["CPIAUCSL", "UNRATE", "GDP", "UNRATENSA"]);
        assert_eq!(ids(Filter { source: None, category: Some("Labor"), country: None }), ["UNRATE", "UNRATENSA"]);
    }

    #[test]
    fn unit_multipliers() {
        assert_eq!(unit_multiplier("Billions of Dollars"), 1e9);
        assert_eq!(unit_multiplier("Thousands of Persons"), 1e3);
        assert_eq!(unit_multiplier("Millions of Chained 2017 Dollars"), 1e6);
        assert_eq!(unit_multiplier("Percent"), 1.0);
        assert_eq!(unit_multiplier("Index 1982-1984=100"), 1.0);
    }

    #[test]
    fn source_short_names() {
        assert_eq!(source_short("U.S. Bureau of Labor Statistics"), "BLS");
        assert_eq!(source_short("Board of Governors of the Federal Reserve System (US)"), "Federal Reserve");
        assert_eq!(source_short("Federal Reserve Bank of St. Louis"), "FRB St. Louis");
        assert_eq!(source_short("U.S. Department of Housing and Urban Development"), "U.S. Department of Housing and Urban Development");
    }

    #[test]
    fn rejects_ragged_columns() {
        assert!(Catalog::parse(br#"{"date":"d","id":["A"],"name":[],"freq":[],"units":[],"unitsShort":[],"seasonal":[],"source":[]}"#).is_none());
    }

    /// What `refresh` does with each answer of the gateway (a local listener stands for it).
    #[tokio::test]
    async fn refresh_takes_a_new_file_and_keeps_the_copy_otherwise() {
        use crate::data::test_gateway::{Answer, FakeGateway};
        let file = |date: &str, id: &str| {
            serde_json::json!({"date": date, "id": [id], "name": ["A series"], "freq": ["M"], "units": ["Percent"], "unitsShort": ["%"],
                "seasonal": ["SA"], "source": ["An agency"]})
            .to_string()
        };
        let gw = FakeGateway::start(vec![
            Answer::status(404),
            Answer::status(500),
            Answer::ok("not a catalog"),
            Answer::ok(file("2001-01-02", "AAA")).etag("\"v1\""),
            Answer::status(304),
            Answer::ok(file("2001-01-03", "BBB")),
            Answer::status(500),
        ])
        .await;
        let disk = gw.cache().join(CACHE_DIR);
        let held = || current().map(|c| (c.date.clone(), c.rows[0].id.clone()));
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
            assert_eq!(std::fs::read_to_string(disk.join(ETAG_FILE)).unwrap(), "\"v1\"");
            // Not modified: the copy stays.
            refresh().await.unwrap();
            assert_eq!(held(), Some(("2001-01-02".into(), "AAA".into())));
            // A file without an ETag: the ETag of the one it replaces is dropped.
            refresh().await.unwrap();
            assert_eq!(held(), Some(("2001-01-03".into(), "BBB".into())));
            assert_eq!(std::fs::read_to_string(disk.join(FILE)).unwrap(), file("2001-01-03", "BBB"));
            assert!(!disk.join(ETAG_FILE).exists());
            // A failure: an error, and the copy stays.
            assert!(refresh().await.is_err());
            assert_eq!(held(), Some(("2001-01-03".into(), "BBB".into())));
        })
        .await;
        forget();
        let asked = gw.asked();
        assert_eq!(asked.len(), 7);
        assert!(asked.iter().all(|a| a.path == "/market/v1/economics/catalog" && a.header("authorization") == Some("Bearer test-token")));
        // The ETag goes with a request only while a copy is held and has one.
        let etags: Vec<Option<&str>> = asked.iter().map(|a| a.header("if-none-match")).collect();
        assert_eq!(etags, [None, None, None, None, Some("\"v1\""), Some("\"v1\""), None]);
    }

    /// Leave no catalog held for the other tests.
    fn forget() {
        *slot().write_locked() = None;
    }
}
