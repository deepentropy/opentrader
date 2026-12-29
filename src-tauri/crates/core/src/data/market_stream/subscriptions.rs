//! Owner-keyed desired subscriptions shared by the live transports.
use crate::data::symbol::SymbolRef;
use crate::data::ticker_case;
use std::collections::{HashMap, HashSet};

/// Sent by `commands/realtime.rs` to update what we're subscribed to.
/// The connection task diffs each update against its previous state and
/// emits subscribe / unsubscribe frames accordingly.
///
/// Owner-keyed: every window (and every chart pane within it) declares its
/// own desired state and the transport unions them. The previous single
/// global slot let the last writer win — a second window silently
/// unsubscribed the first's symbols, and in multi-pane layouts only one
/// pane received chart bars.
#[derive(Debug, Clone)]
pub enum SubscribeMsg {
    /// One pane's charted symbol. `owner` = "<window label>:<pane id>";
    /// None clears that pane's slot.
    SetChart { owner: String, symbol: Option<String> },
    /// One window's watchlist-union contribution. `owner` = window label.
    SetWatchlist { owner: String, symbols: Vec<String> },
    /// Window destroyed — drop its watchlist and every chart slot it owned.
    DropOwner { owner: String },
    /// One pane's symbol on a tick interval, or a script's ticks of a symbol: its every trade streams (real-time
    /// only). `owner` as `SetChart`; None clears the slot.
    SetTicks { owner: String, symbol: Option<String> },
    /// The symbols a view shows level 1 of (a Scalping Desk's windows): their bid and ask stream, and they are
    /// quoted like a watchlist's. `owner` as `SetChart` ("<window label>:<key>"); none clears the slot.
    SetLevel1 { owner: String, symbols: Vec<String> },
}

/// Owner-keyed desired-subscription state shared by the REST poller and the
/// WS transport: applies `SubscribeMsg`s and exposes the union views the
/// transports consume. Symbols are full names ("NASDAQ:AAPL"); the vendor
/// subscribes the ticker part and events go back under every full name that
/// subscribed that ticker.
#[derive(Debug, Default)]
pub struct SubscriptionState {
    /// "<window>:<pane>" → charted symbol.
    charts: HashMap<String, String>,
    /// window label → that window's watchlist union.
    watchlists: HashMap<String, HashSet<String>>,
    /// "<window>:<pane>" (or a script's slot) → the symbol whose ticks it shows.
    ticks: HashMap<String, String>,
    ticks_of: HashMap<String, Vec<String>>,
    /// "<window>:<key>" → the symbols it shows level 1 of.
    level1: HashMap<String, HashSet<String>>,
    /// Vendor ticker → the full names whose bid and ask are shown (charts and level 1).
    quotes_of: HashMap<String, Vec<String>>,
    /// Vendor ticker → its full names, charted and in all: read on every
    /// message of the stream.
    charts_of: HashMap<String, Vec<String>>,
    all_of: HashMap<String, Vec<String>>,
}

fn by_ticker(symbols: HashSet<String>) -> HashMap<String, Vec<String>> {
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    for s in symbols {
        out.entry(ticker_of(&s)).or_default().push(s);
    }
    out
}

impl SubscriptionState {
    pub fn apply(&mut self, msg: SubscribeMsg) {
        match msg {
            SubscribeMsg::SetChart { owner, symbol } => match symbol {
                Some(s) => {
                    self.charts.insert(owner, s);
                }
                None => {
                    self.charts.remove(&owner);
                }
            },
            SubscribeMsg::SetWatchlist { owner, symbols } => {
                if symbols.is_empty() {
                    self.watchlists.remove(&owner);
                } else {
                    self.watchlists.insert(owner, symbols.into_iter().collect());
                }
            }
            SubscribeMsg::DropOwner { owner } => {
                self.watchlists.remove(&owner);
                let prefix = format!("{owner}:");
                self.charts.retain(|k, _| !k.starts_with(&prefix));
                self.ticks.retain(|k, _| !k.starts_with(&prefix));
                self.level1.retain(|k, _| !k.starts_with(&prefix));
            }
            SubscribeMsg::SetLevel1 { owner, symbols } => {
                if symbols.is_empty() {
                    self.level1.remove(&owner);
                } else {
                    self.level1.insert(owner, symbols.into_iter().collect());
                }
            }
            SubscribeMsg::SetTicks { owner, symbol } => match symbol {
                Some(s) => {
                    self.ticks.insert(owner, s);
                }
                None => {
                    self.ticks.remove(&owner);
                }
            },
        }
        self.ticks_of = by_ticker(self.tick_symbols());
        self.charts_of = by_ticker(self.chart_symbols());
        self.all_of = by_ticker(self.all_symbols());
        let mut quoted = self.chart_symbols();
        quoted.extend(self.level1_symbols());
        self.quotes_of = by_ticker(quoted);
    }

    /// Every symbol a view shows level 1 of.
    pub fn level1_symbols(&self) -> HashSet<String> {
        self.level1.values().flatten().cloned().collect()
    }

    /// Vendor tickers of the level 1 symbols.
    pub fn level1_tickers(&self) -> HashSet<String> {
        self.level1.values().flatten().map(|s| ticker_of(s)).collect()
    }

    /// Full names whose bid and ask are shown (charts and level 1), of the vendor ticker `ticker`.
    pub fn quote_symbols_for(&self, ticker: &str) -> &[String] {
        self.quotes_of.get(ticker).map_or(&[], Vec::as_slice)
    }

    /// A view shows level 1 or ticks: what a delayed session streams besides the charts' bars.
    pub fn has_level1(&self) -> bool {
        !self.level1.is_empty() || !self.ticks.is_empty()
    }

    /// The charted symbol of every pane, one per slot: for a reader that compares them its own way.
    pub fn chart_slots(&self) -> impl Iterator<Item = &str> {
        self.charts.values().map(String::as_str)
    }

    /// The level 1 symbols of every view, one per view that shows it.
    pub fn level1_slots(&self) -> impl Iterator<Item = &str> {
        self.level1.values().flatten().map(String::as_str)
    }

    /// Every symbol whose ticks a slot shows.
    pub fn tick_symbols(&self) -> HashSet<String> {
        self.ticks.values().cloned().collect()
    }

    /// Every currently-charted symbol (any window, any pane), deduped.
    pub fn chart_symbols(&self) -> HashSet<String> {
        self.charts.values().cloned().collect()
    }

    /// Union of every window's watchlist contribution.
    pub fn watch_union(&self) -> HashSet<String> {
        self.watchlists.values().flatten().cloned().collect()
    }

    /// Everything worth polling: watch union + charted symbols + level 1 symbols.
    pub fn all_symbols(&self) -> HashSet<String> {
        let mut out = self.watch_union();
        out.extend(self.chart_symbols());
        out.extend(self.level1_symbols());
        out
    }

    /// TRUE when any pane in any window charts `sym` (gates ChartAggregate emission).
    pub fn is_chart_symbol(&self, sym: &str) -> bool {
        self.charts.values().any(|s| s == sym)
    }

    /// Vendor tickers of the charted symbols.
    pub fn chart_tickers(&self) -> HashSet<String> {
        self.charts_of.keys().cloned().collect()
    }

    /// Vendor tickers of everything subscribed.
    pub fn all_tickers(&self) -> HashSet<String> {
        self.all_of.keys().cloned().collect()
    }

    /// Vendor tickers whose ticks are shown.
    pub fn tick_tickers(&self) -> HashSet<String> {
        self.ticks_of.keys().cloned().collect()
    }

    /// Full names whose ticks are shown, of the vendor ticker `ticker`.
    pub fn tick_symbols_for(&self, ticker: &str) -> &[String] {
        self.ticks_of.get(ticker).map_or(&[], Vec::as_slice)
    }

    /// Charted full names whose vendor ticker is `ticker`.
    pub fn chart_symbols_for(&self, ticker: &str) -> &[String] {
        self.charts_of.get(ticker).map_or(&[], Vec::as_slice)
    }

    /// Subscribed full names (charts + watchlists) whose vendor ticker is `ticker`.
    pub fn symbols_for(&self, ticker: &str) -> &[String] {
        self.all_of.get(ticker).map_or(&[], Vec::as_slice)
    }
}

/// Vendor ticker of a full name ("NASDAQ:AAPL" → "AAPL", "NYSE:BAC/PB" →
/// "BACpB": the vendor's spelling, see `ticker_case`).
pub fn ticker_of(symbol: &str) -> String {
    ticker_case::to_source(&SymbolRef::parse(symbol).ticker)
}


#[cfg(test)]
mod subscription_state_tests {
    use super::*;

    fn set_chart(s: &mut SubscriptionState, owner: &str, sym: Option<&str>) {
        s.apply(SubscribeMsg::SetChart {
            owner: owner.into(),
            symbol: sym.map(Into::into),
        });
    }
    fn set_watch(s: &mut SubscriptionState, owner: &str, syms: &[&str]) {
        s.apply(SubscribeMsg::SetWatchlist {
            owner: owner.into(),
            symbols: syms.iter().map(|x| x.to_string()).collect(),
        });
    }

    #[test]
    fn windows_merge_instead_of_clobbering() {
        let mut s = SubscriptionState::default();
        set_watch(&mut s, "main", &["AAPL", "TSLA"]);
        set_watch(&mut s, "chart-x", &["NVDA"]);
        let union = s.watch_union();
        assert!(union.contains("AAPL") && union.contains("TSLA") && union.contains("NVDA"));
        // Replacing one window's set leaves the other's intact.
        set_watch(&mut s, "chart-x", &["AMD"]);
        let union = s.watch_union();
        assert!(union.contains("AAPL") && union.contains("AMD") && !union.contains("NVDA"));
    }

    #[test]
    fn panes_hold_independent_chart_slots() {
        let mut s = SubscriptionState::default();
        set_chart(&mut s, "main:1", Some("AAPL"));
        set_chart(&mut s, "main:2", Some("TSLA"));
        assert!(s.is_chart_symbol("AAPL") && s.is_chart_symbol("TSLA"));
        // One pane clearing its slot must not silence the sibling.
        set_chart(&mut s, "main:1", None);
        assert!(!s.is_chart_symbol("AAPL") && s.is_chart_symbol("TSLA"));
        assert!(s.all_symbols().contains("TSLA"));
    }

    #[test]
    fn drop_owner_clears_window_and_its_panes_only() {
        let mut s = SubscriptionState::default();
        set_watch(&mut s, "main", &["AAPL"]);
        set_watch(&mut s, "chart-x", &["NVDA"]);
        set_chart(&mut s, "main:1", Some("SPY"));
        set_chart(&mut s, "chart-x:1", Some("QQQ"));
        set_chart(&mut s, "chart-x:2", Some("IWM"));
        s.apply(SubscribeMsg::DropOwner {
            owner: "chart-x".into(),
        });
        assert!(!s.watch_union().contains("NVDA"));
        assert!(!s.is_chart_symbol("QQQ") && !s.is_chart_symbol("IWM"));
        assert!(s.watch_union().contains("AAPL") && s.is_chart_symbol("SPY"));
        // A label that PREFIXES another must not over-match ("chart" vs "chart-x").
        set_chart(&mut s, "chart:9", Some("DIA"));
        s.apply(SubscribeMsg::DropOwner { owner: "char".into() });
        assert!(s.is_chart_symbol("DIA"));
        // A slot named as the window itself is not one of its panes: it stays (the data plugins' side drops it).
        set_chart(&mut s, "main", Some("GLD"));
        s.apply(SubscribeMsg::SetTicks { owner: "main".into(), symbol: Some("GLD".into()) });
        s.apply(SubscribeMsg::SetLevel1 { owner: "main".into(), symbols: vec!["SLV".into()] });
        s.apply(SubscribeMsg::DropOwner { owner: "main".into() });
        assert!(s.is_chart_symbol("GLD") && !s.is_chart_symbol("SPY") && !s.watch_union().contains("AAPL"));
        assert!(s.tick_tickers().contains("GLD") && s.level1_tickers().contains("SLV"));
    }

    /// Full names subscribe their vendor ticker; events map back to every
    /// full name of that ticker.
    #[test]
    fn full_names_map_to_tickers_and_back() {
        let mut s = SubscriptionState::default();
        set_chart(&mut s, "main:1", Some("NASDAQ:INTC"));
        set_chart(&mut s, "main:2", Some("BOATS:INTC"));
        set_watch(&mut s, "main", &["NYSE:IBM", "NASDAQ:INTC"]);
        assert_eq!(s.chart_tickers(), HashSet::from(["INTC".to_string()]));
        let mut charts = s.chart_symbols_for("INTC").to_vec();
        charts.sort();
        assert_eq!(charts, vec!["BOATS:INTC", "NASDAQ:INTC"]);
        assert_eq!(s.symbols_for("IBM"), vec!["NYSE:IBM"]);
        assert!(s.chart_symbols_for("IBM").is_empty());
    }

    #[test]
    fn tick_slots_map_to_tickers_and_leave_with_their_window() {
        let mut s = SubscriptionState::default();
        s.apply(SubscribeMsg::SetTicks { owner: "main:1".into(), symbol: Some("NASDAQ:AAPL".into()) });
        s.apply(SubscribeMsg::SetTicks { owner: "chart-x:1".into(), symbol: Some("NYSE:IBM".into()) });
        assert_eq!(s.tick_symbols_for("AAPL"), vec!["NASDAQ:AAPL"]);
        assert!(!s.is_chart_symbol("NASDAQ:AAPL"), "ticks are not a chart slot");
        s.apply(SubscribeMsg::DropOwner { owner: "chart-x".into() });
        assert_eq!(s.tick_tickers(), HashSet::from(["AAPL".to_string()]));
        s.apply(SubscribeMsg::SetTicks { owner: "main:1".into(), symbol: None });
        assert!(s.tick_tickers().is_empty());
    }

    #[test]
    fn level1_symbols_are_quoted_and_leave_with_their_window() {
        let mut s = SubscriptionState::default();
        set_chart(&mut s, "main:1", Some("NASDAQ:AAPL"));
        s.apply(SubscribeMsg::SetLevel1 { owner: "main:desk".into(), symbols: vec!["NYSE:IBM".into(), "NASDAQ:AAPL".into()] });
        s.apply(SubscribeMsg::SetLevel1 { owner: "chart-x:desk".into(), symbols: vec!["NASDAQ:MSFT".into()] });
        assert_eq!(s.level1_tickers(), HashSet::from(["IBM".to_string(), "AAPL".to_string(), "MSFT".to_string()]));
        // Quoted like a watchlist's symbols, and their bid and ask go to the views.
        assert!(s.all_tickers().contains("IBM") && s.has_level1());
        assert_eq!(s.quote_symbols_for("IBM"), vec!["NYSE:IBM"]);
        assert_eq!(s.quote_symbols_for("AAPL"), vec!["NASDAQ:AAPL"], "a charted level 1 symbol is quoted once");
        assert!(!s.is_chart_symbol("NYSE:IBM"), "level 1 is not a chart slot");
        s.apply(SubscribeMsg::DropOwner { owner: "chart-x".into() });
        assert!(!s.level1_tickers().contains("MSFT"));
        s.apply(SubscribeMsg::SetLevel1 { owner: "main:desk".into(), symbols: vec![] });
        assert!(!s.has_level1() && s.quote_symbols_for("IBM").is_empty());
        assert_eq!(s.quote_symbols_for("AAPL"), vec!["NASDAQ:AAPL"], "the chart keeps its quote");
    }

    #[test]
    fn empty_watchlist_removes_the_owner_entry() {
        let mut s = SubscriptionState::default();
        set_watch(&mut s, "main", &["AAPL"]);
        set_watch(&mut s, "main", &[]);
        assert!(s.watch_union().is_empty());
        assert!(s.all_symbols().is_empty());
    }
}
