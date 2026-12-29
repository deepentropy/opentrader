//! The themes dataset (`themes`, `themes/<T>`) for the Themes screen: what
//! each listed company sells, as weights on a tree of business groups
//! (category → tag → micro-tag), the weekly price themes, and for one company
//! its business lines and the companies whose prices move with its own.
//!
//! The index is one file of a megabyte and changes when the dataset is
//! rebuilt: it is kept in memory and asked again with its ETag once an hour,
//! so an unchanged index costs an empty answer. A company file is small and
//! kept an hour like the other per-company answers.
use super::{get_json, http};
use crate::data::gateway::{self, ApiError, NO_TOKEN};
use crate::memo::Memo;
use crate::sync::LockExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const TTL: Duration = Duration::from_secs(60 * 60);
const MEMO_MAX: usize = 64;

/// One of the six categories at the top of the tree.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeCategory {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub definition: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeTag {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub definition: String,
    /// The id of its category.
    pub category: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeMicro {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub definition: String,
    /// The id of its tag.
    pub tag: String,
}

/// An end market (who buys), for the `markets` weights of a company.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeMarket {
    pub id: String,
    pub name: String,
}

/// A group of stocks whose prices moved together over the last week's build.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PriceTheme {
    pub id: String,
    pub name: String,
    /// The micro-tags the theme is made of.
    pub micros: Vec<String>,
    /// Average correlation between its stocks.
    #[serde(default)]
    pub avg_corr: Option<f64>,
    /// Its return over 63 sessions, in percent.
    #[serde(default)]
    pub ret63: Option<f64>,
}

/// How a stock came into its price theme: one of its micro-tags is in the
/// theme, or only its price moves with it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum ThemeMembership {
    Micro,
    Attached,
}

/// One company of the index.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeCompanyRow {
    pub ticker: String,
    pub name: String,
    /// Share of the business (0..1) per micro-tag id.
    pub micros: HashMap<String, f64>,
    #[serde(default)]
    pub industry: Option<String>,
    /// The id of its price theme.
    #[serde(default)]
    pub price_theme: Option<String>,
    #[serde(default)]
    pub how: Option<ThemeMembership>,
    /// Free float, millions of shares.
    #[serde(default)]
    pub float: Option<f64>,
    /// Last close.
    #[serde(default)]
    pub price: Option<f64>,
    /// Average traded value over 20 sessions, millions of dollars.
    #[serde(default)]
    pub adv: Option<f64>,
    /// Average daily range over 20 sessions, percent.
    #[serde(default)]
    pub adr: Option<f64>,
    /// Products the latest report flags as new.
    #[serde(default)]
    pub new_products: Vec<String>,
}

/// A company as the file writes it: one or two letters per field (three
/// thousand rows); the window gets them spelled out.
#[derive(Deserialize)]
struct FileRow {
    t: String,
    n: String,
    m: HashMap<String, f64>,
    #[serde(default)]
    ind: Option<String>,
    #[serde(default)]
    pt: Option<String>,
    #[serde(default)]
    how: Option<ThemeMembership>,
    #[serde(default)]
    fl: Option<f64>,
    #[serde(default)]
    px: Option<f64>,
    #[serde(default)]
    adv: Option<f64>,
    #[serde(default)]
    adr: Option<f64>,
    #[serde(default)]
    np: Vec<String>,
}

impl From<FileRow> for ThemeCompanyRow {
    fn from(r: FileRow) -> Self {
        Self {
            ticker: r.t,
            name: r.n,
            micros: r.m,
            industry: r.ind,
            price_theme: r.pt,
            how: r.how,
            float: r.fl,
            price: r.px,
            adv: r.adv,
            adr: r.adr,
            new_products: r.np,
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FileIndex {
    asof: String,
    price_themes_asof: String,
    categories: Vec<ThemeCategory>,
    tags: Vec<ThemeTag>,
    micros: Vec<ThemeMicro>,
    markets: Vec<ThemeMarket>,
    price_themes: Vec<PriceTheme>,
    companies: Vec<FileRow>,
}

impl From<FileIndex> for ThemesIndex {
    fn from(f: FileIndex) -> Self {
        Self {
            asof: f.asof,
            price_themes_asof: f.price_themes_asof,
            categories: f.categories,
            tags: f.tags,
            micros: f.micros,
            markets: f.markets,
            price_themes: f.price_themes,
            companies: f.companies.into_iter().map(Into::into).collect(),
        }
    }
}

/// The tree, the price themes and every company's weights.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemesIndex {
    /// Day of the last prices (YYYY-MM-DD).
    pub asof: String,
    /// Week of the price themes (YYYY-MM-DD).
    pub price_themes_asof: String,
    pub categories: Vec<ThemeCategory>,
    pub tags: Vec<ThemeTag>,
    pub micros: Vec<ThemeMicro>,
    pub markets: Vec<ThemeMarket>,
    pub price_themes: Vec<PriceTheme>,
    pub companies: Vec<ThemeCompanyRow>,
}

/// The annual or quarterly report the weights were read from.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeReport {
    pub accession: String,
    pub period_end: String,
    /// The day the report became public.
    pub available: String,
}

/// One line of business and the micro-tag it was placed in.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeLine {
    pub label: String,
    /// Share of the business (0..1).
    pub share: f64,
    pub micro: String,
    #[serde(default)]
    pub placed_because: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeProduct {
    pub name: String,
    /// `pipeline`, `commercial_early`, `scaling`… as the report was read.
    pub stage: String,
    #[serde(default)]
    pub market: Option<String>,
}

/// The weights an earlier report gave.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeWeights {
    pub available: String,
    pub period_end: String,
    pub micros: HashMap<String, f64>,
}

/// The company in its price theme: its correlation with the theme, and with
/// the closest other theme.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemePriceLink {
    pub id: String,
    pub how: ThemeMembership,
    #[serde(default)]
    pub corr_own: Option<f64>,
    #[serde(default)]
    pub best_other: Option<String>,
    #[serde(default)]
    pub corr_best_other: Option<f64>,
}

/// The companies whose prices move with this one's, closest first, as
/// (ticker, correlation of the returns the market and styles do not explain).
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
pub struct ThemeMoves {
    /// Over 126 sessions (six months).
    #[serde(default, rename = "126")]
    pub sessions126: Vec<(String, f64)>,
    /// Over 504 sessions (two years).
    #[serde(default, rename = "504")]
    pub sessions504: Vec<(String, f64)>,
}

/// One company in full.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ThemeCompany {
    pub ticker: String,
    pub name: String,
    #[serde(default)]
    pub sector: String,
    #[serde(default)]
    pub industry: String,
    #[serde(default)]
    pub description: String,
    pub report: ThemeReport,
    /// Share of the business per end-market id.
    #[serde(default)]
    pub markets: HashMap<String, f64>,
    /// Largest first.
    #[serde(default)]
    pub lines: Vec<ThemeLine>,
    #[serde(default)]
    pub products: Vec<ThemeProduct>,
    /// Oldest first.
    #[serde(default)]
    pub history: Vec<ThemeWeights>,
    #[serde(default)]
    pub price_theme: Option<ThemePriceLink>,
    #[serde(default)]
    pub moves: ThemeMoves,
}

struct Kept {
    index: Arc<ThemesIndex>,
    etag: Option<String>,
    checked: Instant,
}

static KEPT: Mutex<Option<Kept>> = Mutex::new(None);

/// The index. Past an hour it is asked again with the ETag of the copy in
/// memory; when the gateway cannot be reached that copy still answers.
pub async fn fetch_themes_index() -> Result<Arc<ThemesIndex>, ApiError> {
    let kept = KEPT.locked().as_ref().map(|k| (k.index.clone(), k.etag.clone(), k.checked));
    if let Some((index, _, checked)) = &kept {
        if checked.elapsed() < TTL {
            return Ok(index.clone());
        }
    }
    let etag = kept.as_ref().and_then(|(_, etag, _)| etag.clone());
    match ask_index(etag.as_deref()).await {
        Ok(Some((index, etag))) => {
            let index = Arc::new(index);
            *KEPT.locked() = Some(Kept {
                index: index.clone(),
                etag,
                checked: Instant::now(),
            });
            Ok(index)
        }
        Ok(None) => {
            let (index, _, _) = kept.ok_or_else(|| ApiError::transport(WHAT, "not modified, but nothing is kept"))?;
            if let Some(k) = KEPT.locked().as_mut() {
                k.checked = Instant::now();
            }
            Ok(index)
        }
        Err(e) => match kept {
            Some((index, _, _)) => {
                eprintln!("[themes] {e}");
                Ok(index)
            }
            None => Err(e),
        },
    }
}

const WHAT: &str = "themes";

/// The index and its ETag, or nothing when `etag` is still the served one.
async fn ask_index(etag: Option<&str>) -> Result<Option<(ThemesIndex, Option<String>)>, ApiError> {
    let token = gateway::data_token().await.ok_or_else(|| ApiError::transport(WHAT, NO_TOKEN))?;
    let mut req = http().get(format!("{}/themes", gateway::market())).bearer_auth(token);
    if let Some(etag) = etag {
        req = req.header(reqwest::header::IF_NONE_MATCH, etag);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| ApiError::transport(WHAT, format!("request failed: {}", e.without_url())))?;
    let status = resp.status();
    if status == reqwest::StatusCode::NOT_MODIFIED {
        return Ok(None);
    }
    if !status.is_success() {
        let body = resp.bytes().await.unwrap_or_default();
        return Err(ApiError::from_answer(WHAT, status, None, &body));
    }
    let etag = resp
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| ApiError::transport(WHAT, format!("read failed: {}", e.without_url())))?;
    let index: FileIndex = serde_json::from_slice(&bytes).map_err(|e| ApiError::transport(WHAT, format!("unreadable answer: {e}")))?;
    Ok(Some((index.into(), etag)))
}

/// One company (`ticker` as the index spells it).
pub async fn fetch_theme_company(ticker: &str) -> Result<ThemeCompany, ApiError> {
    static MEMO: Memo<String, Instant, ThemeCompany> = Memo::new(MEMO_MAX);
    if let Some(c) = MEMO.get(ticker, |at| at.elapsed() < TTL) {
        return Ok(c);
    }
    let c: ThemeCompany = get_json(WHAT, &format!("themes/{}", super::seg(ticker)), &[]).await?;
    MEMO.insert(ticker.to_string(), Instant::now(), c.clone());
    Ok(c)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_index() {
        let file: FileIndex = serde_json::from_value(serde_json::json!({
            "version": 1, "asof": "2026-12-02", "priceThemesAsof": "2026-11-27",
            "categories": [{"id": "c1", "name": "Tech runners", "definition": "…"}],
            "tags": [{"id": "t012", "name": "Quantum computing", "definition": "…", "category": "c1"}],
            "micros": [{"id": "m0678", "name": "Quantum computers", "definition": "…", "tag": "t012"}],
            "markets": [{"id": "enterprise_it", "name": "Enterprise IT"}],
            "priceThemes": [{"id": "P0980", "name": "Quantum", "micros": ["m0678"], "avgCorr": 0.71, "ret63": -12.4}],
            "companies": [
                {"t": "IONQ", "n": "IonQ, Inc.", "m": {"m0678": 0.9076}, "ind": "Computer Hardware", "pt": "P0980", "how": "micro",
                 "fl": 429.31, "px": 28.79, "adv": 671.7, "adr": 9.36, "np": ["Quantum sensing products"]},
                {"t": "ABC", "n": "A B C", "m": {"m0678": 1.0}},
            ],
        }))
        .unwrap();
        let index = ThemesIndex::from(file);
        assert_eq!(index.price_themes[0].avg_corr, Some(0.71));
        let ionq = &index.companies[0];
        assert_eq!((ionq.ticker.as_str(), ionq.micros["m0678"], ionq.float), ("IONQ", 0.9076, Some(429.31)));
        assert_eq!((ionq.price_theme.as_deref(), ionq.how), (Some("P0980"), Some(ThemeMembership::Micro)));
        assert_eq!(ionq.new_products, ["Quantum sensing products"]);
        let bare = &index.companies[1];
        assert_eq!((bare.price_theme.as_deref(), bare.price, bare.new_products.len()), (None, None, 0));
        // The window reads the spelled-out names.
        let sent = serde_json::to_value(ionq).unwrap();
        assert_eq!(
            (sent["ticker"].as_str(), sent["priceTheme"].as_str(), sent["newProducts"][0].as_str()),
            (Some("IONQ"), Some("P0980"), Some("Quantum sensing products"))
        );
    }

    #[test]
    fn reads_a_company() {
        let c: ThemeCompany = serde_json::from_value(serde_json::json!({
            "version": 1, "ticker": "IONQ", "name": "IonQ, Inc.", "sector": "Technology", "industry": "Computer Hardware",
            "description": "Quantum computers.",
            "report": {"accession": "0001824920-26-000012", "periodEnd": "2025-12-31", "available": "2026-02-26"},
            "markets": {"unspecified": 0.9076, "enterprise_it": 0.0924},
            "lines": [{"label": "quantum computing hardware systems", "share": 0.538, "micro": "m0678", "placedBecause": "sells the machines"}],
            "products": [{"name": "Quantum sensing products", "stage": "pipeline"}],
            "history": [{"available": "2025-02-26", "periodEnd": "2024-12-31", "micros": {"m0678": 1.0}}],
            "priceTheme": {"id": "P0980", "how": "micro", "corrOwn": 0.83, "bestOther": "P0978", "corrBestOther": 0.51},
            "moves": {"126": [["RGTI", 0.84], ["QBTS", 0.77]]},
        }))
        .unwrap();
        assert_eq!(c.lines[0].placed_because.as_deref(), Some("sells the machines"));
        assert_eq!(c.products[0].market, None);
        assert_eq!(
            c.price_theme.as_ref().map(|p| (p.how, p.corr_own)),
            Some((ThemeMembership::Micro, Some(0.83)))
        );
        assert_eq!(c.moves.sessions126, [("RGTI".to_string(), 0.84), ("QBTS".to_string(), 0.77)]);
        assert!(c.moves.sessions504.is_empty());
        // A company in no price theme.
        let none: ThemeCompany = serde_json::from_value(serde_json::json!({
            "version": 1, "ticker": "ABC", "name": "A B C", "sector": "", "industry": "", "description": "",
            "report": {"accession": "x", "periodEnd": "2025-12-31", "available": "2026-02-26"},
            "markets": {}, "lines": [], "products": [], "history": [], "priceTheme": null, "moves": {},
        }))
        .unwrap();
        assert!(none.price_theme.is_none());
    }

    fn index_json(asof: &str) -> String {
        serde_json::json!({"version": 1, "asof": asof, "priceThemesAsof": "2026-11-27", "categories": [], "tags": [], "micros": [],
            "markets": [], "priceThemes": [], "companies": []})
        .to_string()
    }

    /// What one request for the index gives for each answer of the gateway (a local listener stands for it).
    #[tokio::test]
    async fn ask_index_reads_each_answer() {
        use crate::data::test_gateway::{Answer, FakeGateway};
        let gw = FakeGateway::start(vec![
            Answer::ok(index_json("2026-12-01")).etag("\"t1\""),
            Answer::ok(index_json("2026-12-02")),
            Answer::status(304),
            Answer::status(404),
            Answer::error(404, r#"{"code":"NOT_FOUND","error":"no themes yet","ref":"r1"}"#),
            Answer::status(500),
            Answer::ok("not an index"),
        ])
        .await;
        gw.run(async {
            let (index, etag) = ask_index(None).await.unwrap().unwrap();
            assert_eq!((index.asof.as_str(), etag.as_deref()), ("2026-12-01", Some("\"t1\"")));
            let (index, etag) = ask_index(Some("\"t1\"")).await.unwrap().unwrap();
            assert_eq!((index.asof.as_str(), etag), ("2026-12-02", None));
            assert!(ask_index(Some("\"t1\"")).await.unwrap().is_none());
            assert_eq!(ask_index(None).await.unwrap_err().to_string(), "themes: not found (HTTP 404)");
            assert_eq!(ask_index(None).await.unwrap_err().to_string(), "themes: no themes yet (NOT_FOUND, ref r1)");
            assert_eq!(ask_index(None).await.unwrap_err().to_string(), "themes: internal server error (HTTP 500)");
            let unreadable = ask_index(None).await.unwrap_err().to_string();
            assert!(unreadable.starts_with("themes: unreadable answer: "), "{unreadable}");
        })
        .await;
        let asked = gw.asked();
        assert!(asked.iter().all(|a| a.path == "/market/v1/themes" && a.header("authorization") == Some("Bearer test-token")));
        let etags: Vec<Option<&str>> = asked.iter().map(|a| a.header("if-none-match")).collect();
        assert_eq!(etags, [None, Some("\"t1\""), Some("\"t1\""), None, None, None, None]);
    }

    /// The index held in memory through the answers of the gateway: asked again past an hour with its ETag, and
    /// the copy answers when the gateway does not.
    #[tokio::test]
    async fn index_is_kept_an_hour_and_outlives_a_failing_gateway() {
        use crate::data::test_gateway::{Answer, FakeGateway};
        // The copy held as if it was checked more than an hour ago. False when the clock cannot go back that far
        // (it starts with the machine on some systems).
        let age = || match Instant::now().checked_sub(TTL + Duration::from_secs(1)) {
            Some(past) => {
                KEPT.locked().as_mut().unwrap().checked = past;
                true
            }
            None => false,
        };
        let gw = FakeGateway::start(vec![
            Answer::status(500),
            Answer::ok(index_json("2026-12-01")).etag("\"t1\""),
            Answer::status(304),
            Answer::status(500),
            Answer::status(404),
            Answer::ok(index_json("2026-12-02")).etag("\"t2\""),
        ])
        .await;
        gw.run(async {
            // Nothing kept: the failure is the answer.
            assert_eq!(fetch_themes_index().await.unwrap_err().to_string(), "themes: internal server error (HTTP 500)");
            let first = fetch_themes_index().await.unwrap();
            assert_eq!(first.asof, "2026-12-01");
            // Within the hour: not asked.
            assert!(Arc::ptr_eq(&fetch_themes_index().await.unwrap(), &first));
            assert_eq!(gw.asked().len(), 2);
            if !age() {
                eprintln!("the clock started less than an hour ago: the rest is skipped");
                return;
            }
            // Not modified: the copy, for another hour.
            assert!(Arc::ptr_eq(&fetch_themes_index().await.unwrap(), &first));
            assert!(Arc::ptr_eq(&fetch_themes_index().await.unwrap(), &first));
            assert_eq!(gw.asked().len(), 3);
            // A failing gateway, then one without the file: the copy, and asked again at the next call.
            age();
            assert!(Arc::ptr_eq(&fetch_themes_index().await.unwrap(), &first));
            assert!(Arc::ptr_eq(&fetch_themes_index().await.unwrap(), &first));
            assert_eq!(gw.asked().len(), 5);
            // A new file replaces the copy.
            assert_eq!(fetch_themes_index().await.unwrap().asof, "2026-12-02");
            assert_eq!(gw.asked().len(), 6);
            let etags: Vec<Option<String>> = gw.asked().iter().map(|a| a.header("if-none-match").map(str::to_string)).collect();
            let t1 = Some("\"t1\"".to_string());
            assert_eq!(etags, [None, None, t1.clone(), t1.clone(), t1.clone(), t1]);
        })
        .await;
        *KEPT.locked() = None;
    }
}
