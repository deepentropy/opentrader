//! Which data plugin serves a symbol, and how the plugin and the app name it.
use super::{unknown_symbol, PluginData};
use opentrader_core::error::Result;
use opentrader_core::sync::LockExt;
use std::collections::{HashMap, HashSet};

/// A plugin symbol: the plugin, the full symbol and its ticker.
#[derive(Clone, Debug, PartialEq)]
pub struct Route {
    pub plugin: String,
    pub symbol: String,
    pub ticker: String,
}

/// The data plugin serving `symbol`, if any.
pub fn route(s: &PluginData, symbol: &str) -> Option<Route> {
    route_in(&s.exchanges.locked(), &s.whole.locked(), symbol)
}

pub(super) fn route_in(exchanges: &HashMap<String, String>, whole: &HashSet<String>, symbol: &str) -> Option<Route> {
    let (exchange, ticker) = symbol.trim().split_once(':')?;
    let exchange = exchange.to_ascii_uppercase();
    let plugin = exchanges.get(&exchange).cloned()?;
    let symbol = format!("{exchange}:{ticker}");
    let ticker = if whole.contains(&plugin) { symbol.clone() } else { ticker.to_string() };
    Some(Route { plugin, symbol, ticker })
}

/// The symbol of a ticker a plugin names (a quote, a search row): its exchange's for a one-exchange plugin, the
/// whole symbol it gives for one of several exchanges (when that exchange is the plugin's).
pub(super) fn symbol_of(exchanges: &HashMap<String, String>, whole: &HashSet<String>, plugin: &str, ticker: &str) -> Option<String> {
    if whole.contains(plugin) {
        let (exchange, t) = ticker.split_once(':')?;
        let exchange = exchange.to_ascii_uppercase();
        return (exchanges.get(&exchange).map(String::as_str) == Some(plugin) && !t.is_empty()).then(|| format!("{exchange}:{t}"));
    }
    exchanges.iter().find(|(_, p)| *p == plugin).map(|(e, _)| format!("{e}:{ticker}"))
}

/// A symbol of an installed data plugin that serves no data now: unknown, not asked of the app's own source, which
/// can't know it (a broker's `MT5:AMZN.US-24` was asked of the gateway in a loop). The window asks again when the
/// plugins change.
pub fn refuse_idle(s: &PluginData, symbol: &str) -> Result<()> {
    match idle_in(&s.idle.locked(), symbol) {
        true => Err(unknown_symbol(&symbol.trim().to_ascii_uppercase())),
        false => Ok(()),
    }
}

fn idle_in(idle: &HashSet<String>, symbol: &str) -> bool {
    symbol.trim().split_once(':').is_some_and(|(exchange, _)| idle.contains(&exchange.to_ascii_uppercase()))
}

/// The exchanges a data plugin serves.
pub fn exchanges_of(s: &PluginData, plugin: &str) -> Vec<String> {
    let mut out: Vec<String> = s.exchanges.locked().iter().filter(|(_, p)| *p == plugin).map(|(e, _)| e.clone()).collect();
    out.sort();
    out
}

/// The symbol of a ticker a plugin names in a message.
pub fn symbol_of_plugin(s: &PluginData, plugin: &str, ticker: &str) -> Option<String> {
    symbol_of(&s.exchanges.locked(), &s.whole.locked(), plugin, ticker)
}

#[cfg(test)]
mod tests {
    use super::super::testing::maps;
    use super::*;

    #[test]
    fn an_idle_plugins_symbols_are_its_own() {
        let idle = HashSet::from(["MT5".to_string()]);
        assert!(idle_in(&idle, "mt5:AMZN.US-24"));
        assert!(!idle_in(&idle, "NASDAQ:AMZN"));
        assert!(!idle_in(&idle, "AMZN"));
    }

    #[test]
    fn routes_several_exchanges_with_whole_symbols() {
        let (ex, whole) = maps();
        let r = route_in(&ex, &whole, "nse:RELIANCE").unwrap();
        assert_eq!((r.plugin.as_str(), r.symbol.as_str(), r.ticker.as_str()), ("algo", "NSE:RELIANCE", "NSE:RELIANCE"));
        assert_eq!(route_in(&ex, &whole, "BSE:RELIANCE").unwrap().ticker, "BSE:RELIANCE");
        // A one-exchange plugin keeps bare tickers; an exchange no plugin serves stays the app's.
        assert_eq!(route_in(&ex, &whole, "MT5:EURUSD").unwrap().ticker, "EURUSD");
        assert!(route_in(&ex, &whole, "NASDAQ:AAPL").is_none());
    }
}
