//! Reference data: company info, listing date, symbol history, logos and the
//! list of active tickers.
use super::{get_bytes, get_json, get_raw, seg, DayMemo, TICKER_MEMO_CAP};
use crate::screener::progress::{read_body, Download};
use crate::data::gateway::{ApiError, ErrorCode, BASE, MARKET};
use anyhow::{anyhow, Context, Result};
use chrono::NaiveDate;
use percent_encoding::{percent_decode_str, utf8_percent_encode, NON_ALPHANUMERIC};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::Arc;

// ── Ticker details (`tickers/<T>`) ───────────────────────────────────────

/// Company reference info for the WatchlistDetail panel. All optional —
/// the frontend renders an em-dash for any missing field.
#[derive(Serialize, specta::Type, Default)]
#[serde(rename_all = "camelCase")]
pub struct TickerInfo {
    pub ticker: String,
    pub name: Option<String>,
    pub exchange: Option<String>,
    pub industry: Option<String>,
    pub sector: Option<String>,
    pub currency: Option<String>,
    pub description: Option<String>,
    pub homepage_url: Option<String>,
    pub total_employees: Option<f64>,
    pub market_cap: Option<f64>,
    pub figi: Option<String>,
    /// Symbol type as scripts read it (`syminfo.type`): "stock", "fund", "dr",
    /// "warrant"; None when the security type has no measured equivalent.
    pub symbol_type: Option<String>,
    /// Security type as served ("stock", "preferred", "etf", "adr", …), for the
    /// Symbol info dialog's Type ("Fund ETF").
    pub security_type: Option<String>,
    /// Ticker logo (square icon), wrapped in the `ticker-icon` custom scheme
    /// so the webview can use it as an <img src> without ever seeing the
    /// gateway token — the backend attaches the token when it serves the bytes.
    pub icon_url: Option<String>,
    /// Shares outstanding of the share class (scripts' `syminfo.shares_outstanding_total`).
    pub shares_outstanding: Option<f64>,
    /// What a data plugin says of its instrument for scripts' `syminfo.*` (Plugin API 10): the root of a future
    /// ("NIFTY"), its ISIN, base currency ("EUR" of EURUSD), the two-letter code of the country it trades in, the
    /// contract a continuous future stands for, its last trading day (`YYYY-MM-DD`) and the unit of its volume
    /// ("base", "quote", "tick", "n/a").
    pub root: Option<String>,
    pub isin: Option<String>,
    pub base_currency: Option<String>,
    pub country: Option<String>,
    pub current_contract: Option<String>,
    pub expiration: Option<String>,
    pub volume_type: Option<String>,
    /// Last session (`YYYY-MM-DD`) of a closed listing of a symbol
    /// ("DRAM~20170623", data/listings.rs); none for a listed symbol.
    pub closed: Option<String>,
}

/// A `tickers/<T>` answer. Missing values are `null`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DetailsAnswer {
    #[serde(default)]
    name: Option<String>,
    /// Security type (`stock`, `preferred`, `adr`, `etf`, … `other`).
    #[serde(default, rename = "type")]
    kind: Option<String>,
    /// Primary exchange, an ISO-10383 MIC ("XNAS").
    #[serde(default)]
    exchange: Option<String>,
    #[serde(default)]
    currency: Option<String>,
    #[serde(default)]
    industry: Option<String>,
    /// SIC division of the ticker ("Manufacturing"); null without a SIC code.
    #[serde(default)]
    sector: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    homepage: Option<String>,
    #[serde(default)]
    employees: Option<f64>,
    #[serde(default)]
    market_cap: Option<f64>,
    #[serde(default)]
    figi: Option<String>,
    #[serde(default)]
    shares_outstanding: Option<f64>,
    #[serde(default)]
    list_date: Option<String>,
    /// `<gateway>/market/v1/logos/<T>`, or null.
    #[serde(default)]
    logo: Option<String>,
}

async fn fetch_details(ticker: &str) -> Result<DetailsAnswer, ApiError> {
    get_json("ticker details", &format!("tickers/{}", seg(ticker)), &[]).await
}

/// Per-ticker, per-day memo of the listing date (`None` = the reference data
/// has none).
pub(super) static LISTING_DATES: DayMemo<String, Option<NaiveDate>> = DayMemo::new(TICKER_MEMO_CAP);

/// Date the current listing of `ticker` started, from its reference data.
/// `None` when unknown (also for a ticker the reference data does not
/// know); the error of a failed lookup (not memoised then).
pub async fn listing_date(ticker: &str) -> Result<Option<NaiveDate>, ApiError> {
    let today = crate::clock::utc().date_naive();
    if let Some(date) = LISTING_DATES.get(ticker, |as_of| *as_of == today) {
        return Ok(*date);
    }
    let date = match fetch_details(ticker).await {
        Ok(details) => details.list_date.and_then(|d| NaiveDate::parse_from_str(&d, "%Y-%m-%d").ok()),
        Err(e) if e.code == ErrorCode::NotFound => None,
        Err(e) => return Err(e),
    };
    LISTING_DATES.insert(ticker.to_string(), today, Arc::new(date));
    Ok(date)
}

/// A `tickers/<T>/renames` answer (newest first).
#[derive(Deserialize)]
struct RenamesAnswer {
    #[serde(default)]
    renames: Vec<RenameRow>,
}

#[derive(Deserialize)]
struct RenameRow {
    #[serde(default)]
    date: Option<String>,
    #[serde(default)]
    ticker: Option<String>,
}

/// Per-ticker, per-day memo of the symbol history.
pub(super) static TICKER_CHANGES: DayMemo<String, Vec<(NaiveDate, String)>> = DayMemo::new(TICKER_MEMO_CAP);

/// Symbols of the company now behind `ticker`, each with the date it took it
/// (newest first, the symbols in the source's spelling). Empty when the
/// reference data has no history for it (`NOT_FOUND`); the error of a failed
/// lookup (not memoised then).
pub async fn ticker_changes(ticker: &str) -> Result<Arc<Vec<(NaiveDate, String)>>, ApiError> {
    let today = crate::clock::utc().date_naive();
    if let Some(changes) = TICKER_CHANGES.get(ticker, |as_of| *as_of == today) {
        return Ok(changes);
    }
    #[cfg(debug_assertions)]
    if crate::data::gateway::test_outage("OPENTRADER_TEST_SYMBOL_HISTORY_DOWN_SECS") {
        return Err(ApiError::transport("symbol history", "request failed: test outage"));
    }
    let answer: Result<RenamesAnswer, ApiError> =
        get_json("symbol history", &format!("tickers/{}/renames", seg(ticker)), &[]).await;
    let changes = match answer {
        Ok(a) => {
            // A step without its date or symbol cannot be placed: dropped.
            let mut rows: Vec<(NaiveDate, String)> = a
                .renames
                .into_iter()
                .filter_map(|e| Some((NaiveDate::parse_from_str(e.date.as_deref()?, "%Y-%m-%d").ok()?, e.ticker?)))
                .collect();
            rows.sort_by_key(|r| std::cmp::Reverse(r.0));
            rows
        }
        Err(e) if e.code == ErrorCode::NotFound => Vec::new(),
        Err(e) => {
            eprintln!("[market_rest] {e}");
            return Err(e);
        }
    };
    let changes = Arc::new(changes);
    TICKER_CHANGES.insert(ticker.to_string(), today, changes.clone());
    Ok(changes)
}

/// Script symbol type (`syminfo.type`) of a security type, as the reference
/// app names the same securities: common and preferred shares are stocks;
/// ETFs, ETVs and closed-end funds are funds; ADRs are depositary
/// receipts. Units are left out: the reference names a SPAC unit a fund and a
/// partnership unit a stock.
pub fn script_symbol_type(kind: &str) -> Option<&'static str> {
    match kind {
        "stock" | "preferred" => Some("stock"),
        "etf" | "etv" | "fund" => Some("fund"),
        "adr" => Some("dr"),
        "warrant" => Some("warrant"),
        _ => None,
    }
}

pub async fn fetch_ticker_info(ticker: &str) -> Result<TickerInfo> {
    let r = fetch_details(ticker).await?;
    Ok(TickerInfo {
        ticker: ticker.to_string(),
        name: r.name,
        exchange: r.exchange,
        industry: r.industry,
        sector: r.sector,
        currency: r.currency.map(|c| c.to_uppercase()),
        description: r.description,
        homepage_url: r.homepage,
        total_employees: r.employees,
        market_cap: r.market_cap,
        figi: r.figi,
        symbol_type: r.kind.as_deref().and_then(script_symbol_type).map(str::to_string),
        security_type: r.kind.clone(),
        icon_url: r.logo.map(|u| icon_proxy_url(&u)),
        shares_outstanding: r.shares_outstanding,
        ..Default::default()
    })
}

/// Start of the icon URLs when the host serves them itself (the web server's
/// route); unset, the desktop `ticker-icon` scheme.
static ICON_PROXY_BASE: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// Serve the icons under `base` (the encoded logo URL follows it). First call wins.
pub fn set_icon_proxy_base(base: String) {
    let _ = ICON_PROXY_BASE.set(base);
}

/// Wrap a bare logo URL (gateway host) in the `ticker-icon` custom scheme so
/// the gateway token never reaches the webview DOM. The scheme handler (see
/// `fetch_icon`) decodes the path, attaches the token, and streams the image back.
///
/// Windows/Android serve custom schemes over `http://<scheme>.localhost`; every
/// other platform uses the real `<scheme>://` form. We build whichever matches
/// the host this backend runs on, so the frontend can use the value verbatim.
fn icon_proxy_url(bare_url: &str) -> String {
    let encoded = utf8_percent_encode(bare_url, NON_ALPHANUMERIC).to_string();
    if let Some(base) = ICON_PROXY_BASE.get() {
        format!("{base}{encoded}")
    } else if cfg!(windows) {
        format!("http://ticker-icon.localhost/{encoded}")
    } else {
        format!("ticker-icon://localhost/{encoded}")
    }
}

/// Serve a ticker logo for the `ticker-icon` scheme handler. `encoded` is the
/// percent-encoded bare URL taken from the request path; we decode it, ask the
/// gateway with the token, and return the raw bytes plus the content-type.
/// Restricted to the logo addresses of the gateway's market API (see
/// [`is_logo_path`]) so the handler can't be coerced into an open proxy that
/// attaches the token to an arbitrary origin or to another route.
pub async fn fetch_icon(encoded: &str) -> Result<(Vec<u8>, String)> {
    let bare = percent_decode_str(encoded)
        .decode_utf8()
        .context("ticker-icon: path is not valid percent-encoded UTF-8")?;
    // With the trailing slash, so a look-alike host (`<gw>.evil.com`) fails.
    let Some(path) = bare.strip_prefix(&format!("{MARKET}/")).filter(|p| is_logo_path(p)) else {
        return Err(anyhow!("ticker-icon: refusing a URL that is not a logo of the gateway ({BASE})"));
    };
    Ok(get_bytes("ticker logo", path).await?)
}

/// `logos/<T>`, the only form the gateway writes (`DetailsAnswer::logo`): one segment that starts with a letter or a
/// digit, then letters, digits, `.` and `-` (`BRK.B`, `BCpC`), as the gateway checks a ticker.
fn is_logo_path(path: &str) -> bool {
    path.strip_prefix("logos/").is_some_and(|t| {
        t.starts_with(|c: char| c.is_ascii_alphanumeric()) && t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
    })
}

// ── Ticker list (`tickers`, paginated) ───────────────────────────────────

/// One active US ticker from the reference list (exchange listings and the OTC market).
#[derive(Deserialize, Serialize, Clone)]
pub struct RefTicker {
    pub ticker: String,
    #[serde(default, deserialize_with = "null_as_empty")]
    pub name: String,
    /// Security type: stock, preferred, adr, etf, etn, etv, fund, warrant,
    /// right, unit, index, bond, structured, other.
    #[serde(default, rename = "type", deserialize_with = "null_as_empty")]
    pub kind: String,
    /// Listing exchange as the reference names it (NASDAQ, NYSE, AMEX, CBOE, OTC), from the primary exchange's MIC
    /// (`exchange_code`).
    #[serde(default, deserialize_with = "null_as_empty")]
    pub exchange: String,
    #[serde(default, deserialize_with = "null_as_empty")]
    pub currency: String,
    /// "stocks" (exchange listings) or "otc".
    #[serde(default, deserialize_with = "null_as_empty")]
    pub market: String,
    /// An OTC listing that is its company's primary one (the gateway's rule); None for an exchange listing.
    #[serde(default)]
    pub primary: Option<bool>,
}

impl RefTicker {
    /// "secondary" for an OTC listing that is not its company's primary one (the screener's "Primary listing" leaves
    /// it out, as the reference does), else "primary". Exchange listings are told apart by their type instead.
    pub fn listing(&self) -> &'static str {
        if self.market == "otc" && self.primary != Some(true) {
            "secondary"
        } else {
            "primary"
        }
    }
}

/// The listing exchange as the reference's screener names it (measured 26/11/2026: NASDAQ, NYSE, AMEX for NYSE Arca
/// and NYSE American, CBOE for Cboe BZX, OTC for the OTC market), from the primary exchange's MIC.
fn exchange_code(mic: &str, market: &str) -> String {
    if market == "otc" {
        return "OTC".into();
    }
    match mic {
        "XNAS" | "XNGS" | "XNCM" | "XNMS" => "NASDAQ",
        "XNYS" => "NYSE",
        "ARCX" | "XASE" => "AMEX",
        "BATS" | "BATY" | "EDGX" | "EDGA" => "CBOE",
        "IEXG" => "IEX",
        other => other,
    }
    .into()
}

/// A missing text of the list reads empty (the screener shows no value).
fn null_as_empty<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(Option::<String>::deserialize(d)?.unwrap_or_default())
}

#[derive(Deserialize)]
struct TickerPage {
    #[serde(default)]
    tickers: Vec<RefTicker>,
    /// Cursor of the next page; null on the last.
    #[serde(default)]
    next: Option<String>,
}

/// Every active ticker of the US exchange listings and of the OTC market (~13 and ~18 pages of 1000): for each, the
/// first page, then `cursor=<next>` alone until `next` is null.
pub async fn fetch_reference_tickers() -> Result<Vec<RefTicker>> {
    fetch_reference_tickers_counted(None).await
}

/// The same, counting the bytes of its pages on `d` (the number of pages is not known before the last).
pub async fn fetch_reference_tickers_counted(d: Option<&Download>) -> Result<Vec<RefTicker>> {
    let mut out = Vec::new();
    for market in ["stocks", "otc"] {
        let mut query = vec![("limit", "1000".to_string()), ("market", market.to_string())];
        let mut done = false;
        for _page in 0..40 {
            let body = read_body(get_raw("ticker list", "tickers", &query).await?, d, "ticker list").await?;
            let page: TickerPage = serde_json::from_slice(&body).context("ticker list: unreadable answer")?;
            out.extend(page.tickers.into_iter().filter(|r| !r.ticker.is_empty()).map(shape_ref));
            if market == "otc" {
                // A few tickers are in both lists (CFR, ET, SUN on 26/11/2026): the exchange listing is the one.
                let mut seen = HashSet::new();
                out.retain(|r| seen.insert(r.ticker.clone()));
            }
            match page.next {
                Some(next) if !next.is_empty() => query = vec![("cursor", next)],
                _ => {
                    done = true;
                    break;
                }
            }
        }
        if !done {
            return Err(anyhow!("ticker list: too many pages"));
        }
    }
    Ok(out)
}

/// A list row as the screener shows it: currency in capitals, the exchange as the reference names it.
fn shape_ref(mut r: RefTicker) -> RefTicker {
    r.currency = r.currency.to_uppercase();
    r.exchange = exchange_code(&r.exchange, &r.market);
    r
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn script_types_follow_the_security_type() {
        assert_eq!(script_symbol_type("stock"), Some("stock"));
        assert_eq!(script_symbol_type("preferred"), Some("stock"));
        assert_eq!(script_symbol_type("etv"), Some("fund"));
        assert_eq!(script_symbol_type("adr"), Some("dr"));
        assert_eq!(script_symbol_type("unit"), None);
        assert_eq!(script_symbol_type("other"), None);
    }

    #[test]
    fn list_rows_read_null_as_empty() {
        let page: TickerPage = serde_json::from_str(
            r#"{"tickers":[{"ticker":"A","name":null,"type":"stock","exchange":"XNYS","currency":"usd","market":"stocks","locale":"us","active":true}],"next":null}"#,
        )
        .unwrap();
        let r = &page.tickers[0];
        assert_eq!((r.name.as_str(), r.kind.as_str(), r.exchange.as_str()), ("", "stock", "XNYS"));
        assert!(page.next.is_none());
    }

    #[test]
    fn list_rows_take_the_reference_exchange_names_and_listing() {
        let page: TickerPage = serde_json::from_str(
            r#"{"tickers":[
                {"ticker":"SPY","type":"etf","exchange":"ARCX","currency":"usd","market":"stocks","primary":null},
                {"ticker":"AABB","type":"stock","exchange":"OTC Link","currency":"usd","market":"otc","primary":true},
                {"ticker":"NSRGF","type":"stock","exchange":"OTC Link","currency":"usd","market":"otc","primary":false},
                {"ticker":"AAPL","type":"stock","exchange":"XNAS","currency":"usd","market":"stocks"}],"next":null}"#,
        )
        .unwrap();
        let rows: Vec<RefTicker> = page.tickers.into_iter().map(shape_ref).collect();
        let got: Vec<(&str, &str, &str)> = rows.iter().map(|r| (r.ticker.as_str(), r.exchange.as_str(), r.listing())).collect();
        assert_eq!(got, [("SPY", "AMEX", "primary"), ("AABB", "OTC", "primary"), ("NSRGF", "OTC", "secondary"), ("AAPL", "NASDAQ", "primary")]);
        assert_eq!(rows[0].currency, "USD");
    }

    #[tokio::test]
    async fn icon_urls_outside_the_market_api_are_refused() {
        let enc = |u: &str| utf8_percent_encode(u, NON_ALPHANUMERIC).to_string();
        assert!(fetch_icon(&enc("https://example.com/logo.png")).await.is_err());
        assert!(fetch_icon(&enc(&format!("{BASE}.evil.com/market/v1/logos/AAPL"))).await.is_err());
        assert!(fetch_icon(&enc(&format!("{BASE}/history/v1/daily/AAPL"))).await.is_err());
    }

    #[test]
    fn only_a_logo_address_is_served() {
        for t in ["AAPL", "BRK.B", "BCpC", "BF-B", "T", "ABC.WS", "0700.HK"] {
            assert!(is_logo_path(&format!("logos/{t}")), "{t}");
        }
        for p in ["", "logos", "logos/", "logos/..", "logos/.", "logos/AAPL/..", "logos/../bars/AAPL", "logos/%2e%2e", "logos/AAPL?kind=logo", "logos/AAPL#x", "logos/A\\B", "bars/AAPL", "../../history/v1/daily/AAPL"] {
            assert!(!is_logo_path(p), "{p}");
        }
    }
}
