//! What a plugin says of a symbol (`data.symbolInfo`): kept until the plugin connects again or says it changed.
use super::live::push_subscriptions;
use super::route::{exchanges_of, symbol_of_plugin, Route};
use super::{ask, unknown_symbol, PluginData, INFO_TIMEOUT};
use crate::data::session::{Subsession, SymbolSession};
use crate::data::types::{TickerInfo, Timespan};
use opentrader_core::error::{Error, Result};
use opentrader_core::plugins::hub::Hub;
use opentrader_core::sync::LockExt;
use opentrader_plugin_api::methods;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use tauri::AppHandle;
use tauri_specta::Event;

/// What the plugin says of a symbol (`data.symbolInfo`).
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    #[serde(default)]
    pub description: String,
    /// `syminfo.type`: forex, crypto, stock, index, futures, cfd, fund, bond…
    #[serde(default, rename = "type")]
    pub kind: String,
    #[serde(default)]
    pub currency: Option<String>,
    pub timezone: String,
    /// Regular session, in the datafeed session grammar ("24x7", "0930-1600", "1700-1700:23456").
    pub session: String,
    /// The whole traded day when it is wider than `session`.
    #[serde(default)]
    pub extended: Option<String>,
    #[serde(default)]
    pub holidays: String,
    pub pricescale: u32,
    #[serde(default = "one")]
    pub minmov: u32,
    /// The resolutions served: "1", "5", "60" (minutes), "1D", "1W", "1M", "15S" (seconds).
    #[serde(default)]
    pub intervals: Vec<String>,
    /// "HHMM" in `timezone` where intraday bars of every size start their clock grid, when they ignore the session
    /// opens (a broker terminal: 5-minute bars at 01:00 when trading opens at 01:01).
    #[serde(default)]
    pub bar_origin: Option<String>,
    /// Money one unit makes per price point: a future counted in contracts gives its multiplier.
    #[serde(default)]
    pub point_value: Option<f64>,
    /// How far back, in calendar days, the source serves each family of bars: the app asks nothing older.
    #[serde(default)]
    pub history: HistoryDepth,
    /// The symbol's extra series (#383): `<SYMBOL>_<NAME>` symbols served by the plugin, as the open interest of a
    /// future is `<SYMBOL>_OI`. Their own info is this one's.
    #[serde(default)]
    pub series: Vec<SeriesDecl>,
    /// Values of the instrument shown with it (#383): circuit limits, price bands. `[{"name":…, "value":…}]`.
    #[serde(default)]
    pub fields: Vec<Value>,
    /// The plugin's ticker the symbol trades as: a continuous future's contract. None: its own.
    #[serde(default)]
    pub trade_ticker: Option<String>,
    /// What scripts read of the instrument (`syminfo.*`, Plugin API 10): the root of a future, its last trading day
    /// (`YYYY-MM-DD`), ISIN, base currency, the country it trades in, a company's sector and industry, the unit of
    /// the volume.
    #[serde(default)]
    pub root: Option<String>,
    #[serde(default)]
    pub expiration: Option<String>,
    #[serde(default)]
    pub isin: Option<String>,
    #[serde(default)]
    pub base_currency: Option<String>,
    #[serde(default)]
    pub country: Option<String>,
    #[serde(default)]
    pub sector: Option<String>,
    #[serde(default)]
    pub industry: Option<String>,
    #[serde(default)]
    pub volume_type: Option<String>,
}

/// An extra series of a symbol (`series` of `data.symbolInfo`): its name alone (`"OI"`), or with what differs from
/// the symbol's own info.
#[derive(Clone, Debug, Deserialize)]
#[serde(untagged)]
pub enum SeriesDecl {
    Name(String),
    Full {
        name: String,
        #[serde(default)]
        description: Option<String>,
        #[serde(default)]
        intervals: Option<Vec<String>>,
        #[serde(default)]
        pricescale: Option<u32>,
    },
}

impl SeriesDecl {
    fn name(&self) -> &str {
        match self {
            SeriesDecl::Name(n) | SeriesDecl::Full { name: n, .. } => n.trim(),
        }
    }
}

/// The description of a series named alone: open interest is the one the reference names.
fn series_description(name: &str) -> String {
    if name.eq_ignore_ascii_case("OI") { "Open Interest".into() } else { name.to_string() }
}

/// The base symbol and the series name of `<SYMBOL>_<NAME>` (a name of letters and digits).
fn split_series(r: &Route) -> Option<(Route, String)> {
    let (base_ticker, name) = r.ticker.rsplit_once('_')?;
    let (base_symbol, _) = r.symbol.rsplit_once('_')?;
    let ok = !base_ticker.is_empty() && !base_ticker.ends_with(':') && (1..=32).contains(&name.len()) && name.bytes().all(|b| b.is_ascii_alphanumeric());
    ok.then(|| (Route { plugin: r.plugin.clone(), symbol: base_symbol.to_string(), ticker: base_ticker.to_string() }, name.to_string()))
}

/// The info of `base`'s series `name` when `base` lists it: the same sessions, time zone, currency and tick (the
/// reference's open interest symbols keep their future's), the series' own description, intervals and scale.
fn series_info(base: &Info, base_ticker: &str, name: &str) -> Option<Info> {
    let decl = base.series.iter().find(|s| s.name().eq_ignore_ascii_case(name))?;
    let bare = base_ticker.rsplit_once(':').map_or(base_ticker, |(_, t)| t);
    let (description, intervals, pricescale) = match decl {
        SeriesDecl::Name(n) => (series_description(n.trim()), None, None),
        SeriesDecl::Full { name, description, intervals, pricescale } => (
            description.clone().filter(|d| !d.trim().is_empty()).unwrap_or_else(|| series_description(name.trim())),
            intervals.clone().filter(|i| !i.is_empty()),
            pricescale.filter(|p| *p > 0),
        ),
    };
    Some(Info {
        description: format!("{bare} {description}"),
        intervals: intervals.unwrap_or_else(|| base.intervals.iter().filter(|i| !i.eq_ignore_ascii_case("1T")).cloned().collect()),
        pricescale: pricescale.unwrap_or(base.pricescale),
        minmov: if pricescale.is_some() { 1 } else { base.minmov },
        point_value: None,
        series: Vec::new(),
        fields: Vec::new(),
        ..base.clone()
    })
}

/// Calendar days of history per family of bars (`history` of `data.symbolInfo`); none = as far as the asks go.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct HistoryDepth {
    #[serde(default)]
    pub second: Option<f64>,
    #[serde(default)]
    pub minute: Option<f64>,
    #[serde(default)]
    pub day: Option<f64>,
}

impl HistoryDepth {
    /// The depth of a unit's bars (weeks and months are built from days).
    pub(super) fn of(&self, unit: Timespan) -> Option<f64> {
        match unit {
            Timespan::Second => self.second,
            Timespan::Minute => self.minute,
            Timespan::Day => self.day,
        }
        .filter(|d| d.is_finite() && *d > 0.0)
    }
}

fn one() -> u32 {
    1
}

pub async fn info(s: &PluginData, hub: &Hub, r: &Route) -> Result<Arc<Info>> {
    if let Some(i) = s.infos.locked().get(&r.symbol) {
        return Ok(i.clone());
    }
    if s.unknown.locked().contains(&r.symbol) {
        return Err(unknown_symbol(&r.symbol));
    }
    // An extra series its symbol lists (`NFO:NIFTY26NOVFUT_OI`): its info is the symbol's, the plugin serves its bars.
    if let Some((base, name)) = split_series(r) {
        if let Ok(b) = Box::pin(info(s, hub, &base)).await {
            if let Some(i) = series_info(&b, &base.ticker, &name) {
                let i = Arc::new(i);
                s.infos.locked().insert(r.symbol.clone(), i.clone());
                return Ok(i);
            }
        }
    }
    let v = match ask(hub, r, methods::DATA_SYMBOL_INFO, json!({ "ticker": r.ticker }), INFO_TIMEOUT).await {
        Ok(v) => v,
        // The plugin's "unknown symbol" answer.
        Err(Error::NotFound(_)) => {
            s.unknown.locked().insert(r.symbol.clone());
            // Streamed no more.
            push_subscriptions(s, hub);
            return Err(unknown_symbol(&r.symbol));
        }
        Err(e) => return Err(e),
    };
    let info: Info = serde_json::from_value(v).map_err(|e| Error::upstream(format!("{}: bad symbol info ({e})", r.symbol)))?;
    if info.pricescale == 0 {
        return Err(Error::upstream(format!("{}: bad symbol info (pricescale 0)", r.symbol)));
    }
    if info.bar_origin.as_deref().is_some_and(|o| origin_minutes(o).is_none()) {
        return Err(Error::upstream(format!("{}: bad symbol info (barOrigin is not HHMM)", r.symbol)));
    }
    let info = Arc::new(info);
    s.infos.locked().insert(r.symbol.clone(), info.clone());
    Ok(info)
}

pub async fn session(s: &PluginData, hub: &Hub, r: &Route) -> Result<SymbolSession> {
    Ok(symbol_session(&*info(s, hub, r).await?))
}

pub(super) fn symbol_session(i: &Info) -> SymbolSession {
    let mut subsessions = vec![Subsession::new("regular", "Regular Trading Hours", &i.session)];
    if let Some(ext) = i.extended.as_ref().filter(|e| **e != i.session) {
        subsessions.push(Subsession::new("extended", "Extended Trading Hours", ext));
    }
    SymbolSession {
        timezone: i.timezone.clone(),
        session: i.session.clone(),
        subsessions,
        holidays: i.holidays.clone(),
        corrections: String::new(),
        pricescale: i.pricescale,
        minmov: i.minmov.max(1),
        variable_tick_size: String::new(),
        intervals: i.intervals.clone(),
        bar_origin: i.bar_origin.as_deref().and_then(origin_minutes),
        point_value: i.point_value.filter(|v| v.is_finite() && *v > 0.0),
    }
}

/// Minutes after midnight of an "HHMM" time of day.
fn origin_minutes(hhmm: &str) -> Option<u32> {
    if hhmm.len() != 4 || !hhmm.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let (h, m) = (hhmm[..2].parse::<u32>().ok()?, hhmm[2..].parse::<u32>().ok()?);
    (h < 24 && m < 60).then_some(h * 60 + m)
}

pub async fn ticker_info(s: &PluginData, hub: &Hub, r: &Route) -> Result<TickerInfo> {
    Ok(ticker_info_of(r, &*info(s, hub, r).await?))
}

/// The reference data of a plugin's symbol, from what it says of it.
fn ticker_info_of(r: &Route, i: &Info) -> TickerInfo {
    let exchange = r.symbol.split(':').next().unwrap_or_default().to_string();
    let text = |v: &Option<String>| v.as_deref().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
    // The contract a continuous future stands for is the ticker it trades as, without an exchange.
    let current_contract = (i.kind == "futures")
        .then(|| text(&i.trade_ticker))
        .flatten()
        .map(|t| t.rsplit(':').next().unwrap_or_default().to_string());
    TickerInfo {
        ticker: r.ticker.clone(),
        name: Some(i.description.clone()).filter(|d| !d.is_empty()),
        exchange: Some(exchange),
        industry: text(&i.industry),
        sector: text(&i.sector),
        currency: i.currency.clone(),
        symbol_type: Some(i.kind.clone()).filter(|k| !k.is_empty()),
        security_type: Some(i.kind.clone()).filter(|k| !k.is_empty()),
        root: text(&i.root),
        isin: text(&i.isin),
        base_currency: text(&i.base_currency),
        country: text(&i.country).map(|c| c.to_uppercase()),
        current_contract,
        expiration: text(&i.expiration).filter(|d| chrono::NaiveDate::parse_from_str(d, "%Y-%m-%d").is_ok()),
        volume_type: text(&i.volume_type),
        ..Default::default()
    }
}

/// A plugin reloaded its reference data (`data.symbolInfoChanged`, #400): `{"tickers":[…]}` names the symbols whose
/// info changed; without it, all of them did. Their infos and "unknown symbol" answers are dropped, then the windows
/// forget theirs and ask again.
pub(super) fn on_info_changed(app: &AppHandle, plugin: &str, params: Value) {
    let (s, hub) = super::of(app);
    let exchanges = exchanges_of(s, plugin);
    if exchanges.is_empty() {
        return;
    }
    let mut symbols: Option<Vec<String>> = params
        .get("tickers")
        .and_then(Value::as_array)
        .map(|t| t.iter().filter_map(Value::as_str).filter_map(|t| symbol_of_plugin(s, plugin, t)).collect());
    let prefixes: Vec<String> = exchanges.iter().map(|e| format!("{e}:")).collect();
    s.infos.locked().retain(|sym, _| {
        let changed = info_changed(sym, &prefixes, symbols.as_deref());
        // The windows forget the extra series of a symbol named too.
        if let Some(list) = symbols.as_mut().filter(|l| changed && !l.contains(sym)) {
            list.push(sym.clone());
        }
        !changed
    });
    s.unknown.locked().retain(|sym| !info_changed(sym, &prefixes, symbols.as_deref()));
    // A symbol unknown until now is streamed again.
    push_subscriptions(s, hub);
    let _ = PluginSymbolInfoChanged { exchanges, symbols }.emit(app);
}

/// All of a plugin's symbols are asked again, as after its `data.symbolInfoChanged` `{}`: its settings changed.
pub fn forget_symbols(app: &AppHandle, plugin: &str) {
    on_info_changed(app, plugin, Value::Object(Default::default()));
}

/// Whether `symbol`'s info changed: it is one of `symbols` or an extra series of one (`NFO:NIFTY26NOVFUT_OI`), or,
/// without a list, it is of the plugin's exchanges (`prefixes`, `"NSE:"`).
fn info_changed(symbol: &str, prefixes: &[String], symbols: Option<&[String]>) -> bool {
    match symbols {
        Some(list) => list.iter().any(|s| symbol == s || symbol.strip_prefix(s.as_str()).is_some_and(|rest| rest.starts_with('_'))),
        None => prefixes.iter().any(|p| symbol.starts_with(p)),
    }
}

/// A plugin changed the info of some of its symbols (`symbols`), or of all those of its `exchanges` (`symbols` null):
/// the windows forget what they kept of them and ask again.
#[derive(Clone, serde::Serialize, Deserialize, specta::Type, tauri_specta::Event)]
pub struct PluginSymbolInfoChanged {
    pub exchanges: Vec<String>,
    pub symbols: Option<Vec<String>>,
}

#[cfg(test)]
mod tests {
    use opentrader_plugin_api::fixtures::{answered, case, cases, fixture};
    use super::super::route::{route, route_in};
    use super::super::testing::{info_json, iv, maps, FakeFeed};
    use super::*;

    #[tokio::test]
    async fn a_symbols_info_is_asked_once_and_an_unknown_symbol_not_again() {
        let feed = FakeFeed::connect(|_, params| match params["ticker"].as_str() {
            Some("EURUSD") => Ok(info_json()),
            Some("ZERO") => Ok(json!({ "timezone": "UTC", "session": "24x7", "pricescale": 0 })),
            Some("LATE") => Ok(json!({ "timezone": "UTC", "session": "24x7", "pricescale": 100, "barOrigin": "25:00" })),
            _ => Err((opentrader_core::plugins::hub::UNKNOWN_SYMBOL, "No such symbol")),
        })
        .await;
        let (s, hub) = (&feed.data, &feed.hub);
        let of = |symbol: &str| route(s, symbol).unwrap();
        assert_eq!(info(s, hub, &of("fx:EURUSD")).await.unwrap().description, "Euro");
        // Kept: the same symbol, and the extra series it lists, ask nothing more.
        assert_eq!(info(s, hub, &of("FX:EURUSD")).await.unwrap().pricescale, 100_000);
        assert_eq!(info(s, hub, &of("FX:EURUSD_OI")).await.unwrap().description, "EURUSD Open Interest");
        assert_eq!(feed.got("data.symbolInfo"), vec![json!({ "ticker": "EURUSD" })]);

        // A symbol the plugin doesn't know is final for the window, and is not asked again.
        for _ in 0..2 {
            assert_eq!(info(s, hub, &of("FX:GONE")).await.unwrap_err().to_string(), "FX:GONE: unknown symbol (NOT_FOUND)");
        }
        assert_eq!(feed.got("data.symbolInfo").len(), 2);

        // An info the app can't use is refused, and asked again the next time.
        assert_eq!(info(s, hub, &of("FX:ZERO")).await.unwrap_err().to_string(), "FX:ZERO: bad symbol info (pricescale 0)");
        assert_eq!(info(s, hub, &of("FX:LATE")).await.unwrap_err().to_string(), "FX:LATE: bad symbol info (barOrigin is not HHMM)");
        assert!(info(s, hub, &of("FX:ZERO")).await.is_err());
        assert_eq!(feed.got("data.symbolInfo").len(), 5);
    }

    #[test]
    fn gives_scripts_the_instrument_fields_of_plugin_api_10() {
        use serde_json::json;
        let info: super::Info = serde_json::from_value(json!({
            "description": "NIFTY continuous", "type": "futures", "currency": "INR", "timezone": "Asia/Kolkata",
            "session": "0915-1530", "pricescale": 20, "tradeTicker": "NFO:NIFTY26DECFUT", "root": " NIFTY ",
            "expiration": "2026-12-29", "country": "in", "isin": "", "volumeType": "n/a"
        }))
        .unwrap();
        let r = super::Route { plugin: "p".into(), symbol: "NFO:NIFTY1!".into(), ticker: "NIFTY1!".into() };
        let t = super::ticker_info_of(&r, &info);
        assert_eq!(t.root.as_deref(), Some("NIFTY"));
        assert_eq!(t.current_contract.as_deref(), Some("NIFTY26DECFUT"));
        assert_eq!(t.expiration.as_deref(), Some("2026-12-29"));
        assert_eq!(t.country.as_deref(), Some("IN"));
        assert_eq!(t.isin, None);
        assert_eq!(t.volume_type.as_deref(), Some("n/a"));
        // A stock's trade ticker is no contract; a date that is not one is dropped.
        let stock: super::Info = serde_json::from_value(json!({
            "description": "Reliance", "type": "stock", "timezone": "Asia/Kolkata", "session": "0915-1530",
            "pricescale": 20, "tradeTicker": "RELIANCE-EQ", "expiration": "soon"
        }))
        .unwrap();
        let t = super::ticker_info_of(&r, &stock);
        assert_eq!((t.current_contract, t.expiration), (None, None));
    }

    #[test]
    fn info_changed_covers_the_named_symbols_and_their_series_or_the_plugins_exchanges() {
        let prefixes = ["NSE:".to_string(), "NFO:".to_string()];
        let list = ["NFO:NIFTY26NOVFUT".to_string()];
        let changed = |s: &str, l: Option<&[String]>| super::info_changed(s, &prefixes, l);
        assert!(changed("NFO:NIFTY26NOVFUT", Some(&list)));
        assert!(changed("NFO:NIFTY26NOVFUT_OI", Some(&list)));
        assert!(!changed("NFO:NIFTY26NOVFUT2", Some(&list)));
        assert!(!changed("NSE:RELIANCE", Some(&list)));
        assert!(changed("NSE:RELIANCE", None));
        assert!(!changed("NASDAQ:AAPL", None));
    }

    #[test]
    fn an_extra_series_takes_its_symbols_info() {
        let (ex, whole) = maps();
        let r = route_in(&ex, &whole, "NFO:NIFTY26NOVFUT_OI").unwrap();
        let (base, name) = split_series(&r).unwrap();
        assert_eq!((base.symbol.as_str(), base.ticker.as_str(), name.as_str()), ("NFO:NIFTY26NOVFUT", "NFO:NIFTY26NOVFUT", "OI"));
        assert!(split_series(&route_in(&ex, &whole, "NFO:_OI").unwrap()).is_none());
        assert!(split_series(&route_in(&ex, &whole, "NFO:A_B-C").unwrap()).is_none());
        let base: Info = serde_json::from_value(json!({
            "description": "NIFTY NOV FUT", "type": "futures", "currency": "INR", "timezone": "Asia/Kolkata", "session": "0915-1530",
            "pricescale": 20, "minmov": 1, "intervals": ["1", "5", "1D", "1T"], "pointValue": 65,
            "series": ["OI", {"name": "UC", "description": "Upper circuit", "intervals": ["1D"], "pricescale": 100}],
            "fields": [{"name": "Upper circuit", "value": 1}],
        }))
        .unwrap();
        let oi = series_info(&base, "NFO:NIFTY26NOVFUT", "oi").unwrap();
        assert_eq!(oi.description, "NIFTY26NOVFUT Open Interest");
        assert_eq!((oi.kind.as_str(), oi.timezone.as_str(), oi.currency.as_deref(), oi.pricescale), ("futures", "Asia/Kolkata", Some("INR"), 20));
        // Ticks are the symbol's own; the series has no point value, nor series or fields of its own.
        assert_eq!(oi.intervals, iv(&["1", "5", "1D"]));
        assert!(oi.point_value.is_none() && oi.series.is_empty() && oi.fields.is_empty());
        let uc = series_info(&base, "NFO:NIFTY26NOVFUT", "UC").unwrap();
        assert_eq!((uc.description.as_str(), uc.intervals.clone(), uc.pricescale), ("NIFTY26NOVFUT Upper circuit", iv(&["1D"]), 100));
        assert!(series_info(&base, "NFO:NIFTY26NOVFUT", "VOLX").is_none());
    }

    #[test]
    fn bar_origin_is_a_time_of_day() {
        assert_eq!(origin_minutes("1700"), Some(1020));
        assert_eq!(origin_minutes("0000"), Some(0));
        assert_eq!(origin_minutes("2400"), None);
        assert_eq!(origin_minutes("17:00"), None);
        assert_eq!(origin_minutes("930"), None);
    }

    #[test]
    fn the_fixtures_symbol_infos_read() {
        let f = fixture("data.symbolInfo");
        let info = |name: &str| serde_json::from_value::<Info>(answered(case(&f, name)).unwrap()).unwrap();
        for a in cases(&f).iter().filter_map(answered) {
            serde_json::from_value::<Info>(a).unwrap();
        }
        let least = info("the least");
        assert_eq!((least.minmov, least.intervals.len(), least.point_value), (1, 0, None));
        let future = info("a future with every optional field");
        assert_eq!((future.trade_ticker.as_deref(), future.series.len(), future.fields.len(), future.history.minute), (Some("NIFTY26NOVFUT"), 2, 2, Some(30.0)));
        assert_eq!((future.bar_origin.as_deref(), future.point_value, future.volume_type.as_deref()), (Some("0915"), Some(65.0), Some("base")));
        let stock = info("a stock as the Interactive Brokers plugin answers");
        assert_eq!((stock.kind.as_str(), stock.extended.as_deref(), stock.history.minute, stock.history.day), ("stock", Some("0400-2000"), Some(365.0), None));
    }
}
