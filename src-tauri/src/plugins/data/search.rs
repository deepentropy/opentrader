//! The connected data plugins' symbols in the symbol search (`data.search`).
use super::route::symbol_of;
use super::{PluginData, INFO_TIMEOUT};
use crate::data::types::SymbolSearchResult;
use opentrader_core::plugins::hub::Hub;
use opentrader_core::sync::LockExt;
use opentrader_plugin_api::methods;
use serde::Deserialize;
use serde_json::json;
use std::collections::{BTreeSet, HashMap, HashSet};

#[derive(Deserialize)]
struct FoundSymbol {
    ticker: String,
    #[serde(default)]
    description: String,
    #[serde(default, rename = "type")]
    kind: String,
}

/// The connected data plugins' symbols matching `query`, as search rows (`exchange` = the symbol's).
pub async fn search(s: &PluginData, hub: &Hub, query: &str) -> Vec<SymbolSearchResult> {
    // "MT5:EUR" asks the plugin of that exchange for "EUR" (and no other plugin).
    let (only, query) = match query.split_once(':') {
        Some((ex, rest)) => (Some(ex.trim().to_ascii_uppercase()), rest.trim()),
        None => (None, query),
    };
    let (exchanges, whole) = {
        let exchanges = s.exchanges.locked().clone();
        let whole = s.whole.locked().clone();
        (exchanges, whole)
    };
    // Each plugin once, even when it serves several exchanges.
    let plugins: BTreeSet<String> =
        exchanges.iter().filter(|(e, _)| only.as_ref().is_none_or(|o| o == *e)).map(|(_, p)| p.clone()).collect();
    let asks = plugins.into_iter().filter(|p| hub.connected(p).is_some()).map(|plugin| {
        let hub = hub.clone();
        let query = query.to_string();
        let (exchanges, whole, only) = (exchanges.clone(), whole.clone(), only.clone());
        async move {
            let v = hub.request(&plugin, methods::DATA_SEARCH, json!({ "query": query }), INFO_TIMEOUT).await.ok()?;
            let found: Vec<FoundSymbol> = serde_json::from_value(v.get("symbols")?.clone()).ok()?;
            Some(found_rows(&exchanges, &whole, &plugin, only.as_deref(), found))
        }
    });
    futures_util::future::join_all(asks).await.into_iter().flatten().flatten().collect()
}

/// A plugin's search answer as rows: the symbols of its exchanges (of `only`, when the query names one), 50 at most.
fn found_rows(
    exchanges: &HashMap<String, String>,
    whole: &HashSet<String>,
    plugin: &str,
    only: Option<&str>,
    found: Vec<FoundSymbol>,
) -> Vec<SymbolSearchResult> {
    found
        .into_iter()
        .filter_map(|f| {
            let symbol = symbol_of(exchanges, whole, plugin, &f.ticker)?;
            let (exchange, ticker) = symbol.split_once(':')?;
            if only.is_some_and(|o| o != exchange) {
                return None;
            }
            Some(SymbolSearchResult {
                ticker: ticker.to_string(),
                name: Some(f.description).filter(|d| !d.is_empty()),
                market: Some(market_of(&f.kind).to_string()),
                locale: None,
                exchange: Some(exchange.to_string()),
                // The plugin's own type: the row's label (cfd, forex, fund…).
                r#type: Some(f.kind.clone()).filter(|k| !k.is_empty()),
                closed: None,
            })
        })
        .take(50)
        .collect()
}

/// The search tab of a symbol type.
/// The search tab of a plugin's symbol type (the frontend's market buckets). A type the protocol doesn't list is no
/// stock: shown under All only (#385). No type at all, as plugins sent before types: a stock.
fn market_of(kind: &str) -> &'static str {
    match kind {
        "" | "stock" | "fund" | "bond" => "stocks",
        "forex" => "fx",
        "crypto" => "crypto",
        "index" => "indices",
        "futures" | "cfd" | "commodity" => "futures",
        "option" => "options",
        _ => "other",
    }
}

#[cfg(test)]
mod tests {
    use super::super::testing::maps;
    use super::*;

    #[test]
    fn a_symbol_type_picks_its_search_tab() {
        assert_eq!(market_of("option"), "options");
        assert_eq!(market_of("cfd"), "futures");
        assert_eq!(market_of("fund"), "stocks");
        assert_eq!(market_of(""), "stocks");
        // Not a stock: listed under All only (#385).
        assert_eq!(market_of("sgb"), "other");
    }

    #[test]
    fn names_quotes_and_search_rows_by_their_exchange() {
        let (ex, whole) = maps();
        assert_eq!(symbol_of(&ex, &whole, "algo", "BSE:RELIANCE").as_deref(), Some("BSE:RELIANCE"));
        assert_eq!(symbol_of(&ex, &whole, "algo", "RELIANCE"), None);
        assert_eq!(symbol_of(&ex, &whole, "algo", "MT5:EURUSD"), None);
        assert_eq!(symbol_of(&ex, &whole, "mt5", "EURUSD").as_deref(), Some("MT5:EURUSD"));
        let found = |t: &str| FoundSymbol { ticker: t.into(), description: String::new(), kind: "stock".into() };
        let rows = found_rows(&ex, &whole, "algo", None, vec![found("NSE:RELIANCE"), found("BSE:RELIANCE"), found("X:Y")]);
        assert_eq!(rows.iter().map(|r| format!("{}:{}", r.exchange.as_deref().unwrap(), r.ticker)).collect::<Vec<_>>(), vec!["NSE:RELIANCE", "BSE:RELIANCE"]);
        let only = found_rows(&ex, &whole, "algo", Some("BSE"), vec![found("NSE:RELIANCE"), found("BSE:RELIANCE")]);
        assert_eq!(only.len(), 1);
    }

    #[test]
    fn the_fixtures_matches_read() {
        use opentrader_plugin_api::fixtures::{answered, case, cases, fixture};
        let f = fixture("data.search");
        for a in cases(&f).iter().filter_map(answered) {
            let found: Vec<FoundSymbol> = serde_json::from_value(a["symbols"].clone()).unwrap();
            assert_eq!(found.len(), a["symbols"].as_array().unwrap().len());
        }
        let found: Vec<FoundSymbol> = serde_json::from_value(answered(case(&f, "matches")).unwrap()["symbols"].clone()).unwrap();
        assert_eq!((found[0].ticker.as_str(), found[0].description.as_str(), found[0].kind.as_str()), ("EURUSD", "Euro vs US Dollar", "forex"));
    }
}
