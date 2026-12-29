//! What the windows show live of the plugins' symbols: the whole set each plugin streams (`data.subscribe`), and its
//! quotes (`data.quote`) as the events the charts, the watchlists and the alerts read.
use super::route::{route, symbol_of};
use super::ticks::push_tick_subscriptions;
use super::{now, state, PluginData};
use crate::data::types::{Candle, ChartAggregate, ChartQuote, SubscribeMsg, TradeTick};
use crate::plugins::outbox::{Out, Outbox};
use opentrader_core::data::coalesce;
use opentrader_core::host::HostRef;
use opentrader_core::plugins::hub::Hub;
use opentrader_core::sync::LockExt;
use opentrader_plugin_api::methods;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

/// A chart pane shows `symbol` now (None: another symbol, or none). Returns whether a plugin serves it. The symbol is
/// kept either way: a plugin that serves it later streams it then (#409).
pub fn set_chart(s: &PluginData, hub: &Hub, owner: &str, symbol: Option<&str>) -> bool {
    s.subs.locked().apply(SubscribeMsg::SetChart { owner: owner.to_string(), symbol: symbol.map(str::to_string) });
    push_subscriptions(s, hub);
    symbol.is_some_and(|sym| route(s, sym).is_some())
}

/// A window's watchlist symbols (all kept, as a chart's); returns the ones no plugin serves.
pub fn set_watchlist(s: &PluginData, hub: &Hub, owner: &str, symbols: Vec<String>) -> Vec<String> {
    s.subs.locked().apply(SubscribeMsg::SetWatchlist { owner: owner.to_string(), symbols: symbols.clone() });
    push_subscriptions(s, hub);
    symbols.into_iter().filter(|sym| route(s, sym).is_none()).collect()
}

/// A view's level 1 symbols (all kept, as a chart's; none: the view closed); returns the ones no plugin serves.
pub fn set_level1(s: &PluginData, hub: &Hub, owner: &str, symbols: Vec<String>) -> Vec<String> {
    s.subs.locked().apply(SubscribeMsg::SetLevel1 { owner: owner.to_string(), symbols: symbols.clone() });
    push_subscriptions(s, hub);
    symbols.into_iter().filter(|sym| route(s, sym).is_none()).collect()
}

/// A closed window's subscriptions: its watchlist and its panes' slots, and here a slot named as the window itself
/// too (the market stream's `DropOwner` keeps that one).
pub fn drop_owner(s: &PluginData, hub: &Hub, owner: &str) {
    {
        let mut subs = s.subs.locked();
        subs.apply(SubscribeMsg::DropOwner { owner: owner.to_string() });
        subs.apply(SubscribeMsg::SetChart { owner: owner.to_string(), symbol: None });
        subs.apply(SubscribeMsg::SetLevel1 { owner: owner.to_string(), symbols: Vec::new() });
        subs.apply(SubscribeMsg::SetTicks { owner: owner.to_string(), symbol: None });
    }
    push_subscriptions(s, hub);
    push_tick_subscriptions(s, hub);
}

/// Tell each plugin the whole set of its tickers to stream, when it changed (`data.subscribe`).
pub(super) fn push_subscriptions(s: &PluginData, hub: &Hub) {
    let wanted: HashSet<String> = s.subs.locked().all_symbols();
    let mut per_plugin: HashMap<String, BTreeSet<String>> = HashMap::new();
    for p in s.exchanges.locked().values() {
        per_plugin.entry(p.clone()).or_default();
    }
    let unknown = s.unknown.locked().clone();
    for sym in wanted {
        if let Some(r) = route(s, &sym).filter(|r| !unknown.contains(&r.symbol)) {
            per_plugin.entry(r.plugin).or_default().insert(r.ticker);
        }
    }
    for (plugin, tickers) in per_plugin {
        if hub.connected(&plugin).is_none() || s.streaming.locked().get(&plugin) == Some(&tickers) {
            continue;
        }
        if hub.notify(&plugin, methods::DATA_SUBSCRIBE, json!({ "tickers": tickers })).is_ok() {
            s.streaming.locked().insert(plugin, tickers);
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Quote {
    ticker: String,
    /// None in a quote of fields alone (#383).
    #[serde(default)]
    price: Option<f64>,
    #[serde(default)]
    prev_close: Option<f64>,
    /// The forming minute bar, [time, open, high, low, close, volume].
    #[serde(default)]
    minute: Option<[f64; 6]>,
    /// The forming daily bar.
    #[serde(default)]
    day: Option<[f64; 6]>,
    /// UNIX seconds of the quote.
    #[serde(default)]
    time: Option<f64>,
    /// Instrument values that changed (#383): `[{"name":…, "value":…}]`.
    #[serde(default)]
    fields: Vec<Value>,
    /// The best bid and ask, and their sizes (Plugin API 11): the chart's bid and ask lines.
    #[serde(default)]
    bid: Option<f64>,
    #[serde(default)]
    ask: Option<f64>,
    #[serde(default)]
    bid_size: Option<f64>,
    #[serde(default)]
    ask_size: Option<f64>,
}

fn candle(a: [f64; 6]) -> Candle {
    Candle { time: a[0], open: a[1], high: a[2], low: a[3], close: a[4], volume: a[5] }
}

/// A plugin's live quote becomes the events the chart, the watchlist and the alerts read.
pub(super) fn on_quote(app: &AppHandle, plugin: &str, params: Value) {
    let Ok(q) = serde_json::from_value::<Quote>(params) else { return };
    let s = state(app);
    let symbol = symbol_of(&s.exchanges.locked(), &s.whole.locked(), plugin, &q.ticker);
    let Some(symbol) = symbol else { return };
    if !q.fields.is_empty() {
        crate::plugins::fields::on_quote(app, &symbol, &q.fields);
    }
    let Some(price) = q.price.filter(|p| p.is_finite()) else { return };
    let minute = q.minute.map(candle);
    let time = q.time.unwrap_or_else(now);
    s.quoted.locked().insert(symbol.clone(), time);
    // Only the charts read the bar: a watchlist's symbols sent it to every chart of every window on each quote.
    let charted = charted(s, &symbol);
    let price_of = |v: Option<f64>| v.filter(|p| p.is_finite() && *p > 0.0);
    let (bid, ask) = (price_of(q.bid), price_of(q.ask));
    let trade = charted.then(|| {
        let running = minute.as_ref().map(|m| (m.time, m.volume)).or(q.day.map(|d| (d[0], d[5])));
        let mut traded = s.traded.locked();
        let volume = traded_since(traded.get(&symbol), time, running);
        traded.insert(symbol.clone(), Traded { time, bar: running });
        PluginTrade { symbol: symbol.clone(), time, price, open: price, high: price, low: price, volume }
    });
    let prev = q.prev_close.filter(|p| *p != 0.0);
    let tick = TradeTick {
        symbol: symbol.clone(),
        price: price,
        change: prev.map(|p| price - p),
        change_percent: prev.map(|p| (price - p) / p * 100.0),
        ext_change_percent: None,
        volume: q.day.map(|d| d[5]),
        source: Some("live".into()),
        trade_price: Some(price),
        trade_time: minute.as_ref().map(|m| m.time),
        trade_high: minute.as_ref().map(|m| m.high),
        trade_low: minute.as_ref().map(|m| m.low),
        day_high: q.day.map(|d| d[2]),
        day_low: q.day.map(|d| d[3]),
    };
    {
        let outbox = s.outbox.clone();
        let mut o = outbox.locked();
        if let Some(m) = minute.as_ref().filter(|_| charted) {
            let day = q.day.map(|d| Candle { time, ..candle(d) });
            let bar = ChartAggregate { symbol: symbol.clone(), time: m.time, open: m.open, high: m.high, low: m.low, close: m.close, volume: m.volume, day };
            if let Some(closed) = o.bar(bar) {
                emit(app, closed);
            }
        }
        if (bid.is_some() || ask.is_some()) && (charted || level1(s, &symbol)) {
            o.quote(ChartQuote { symbol: symbol.clone(), time: time * 1000.0, bid, ask, bid_size: q.bid_size, ask_size: q.ask_size, bid_exchange: None, ask_exchange: None });
        }
        if let Some(t) = trade {
            o.trade(t);
        }
        o.tick(tick);
        if !o.scheduled {
            o.scheduled = true;
            drop(o);
            schedule_flush(app.clone(), outbox);
        }
    }
    // The desktop alert engine reads the quotes the host gets.
    if let Some(host) = app.try_state::<HostRef>() {
        host.on_quote(&symbol, price, minute.as_ref());
    }
}

fn emit(app: &AppHandle, out: Out) {
    let _ = match out {
        Out::Bar(b) => b.emit(app),
        Out::Quote(q) => q.emit(app),
        Out::Trade(t) => t.emit(app),
        Out::Tick(t) => t.emit(app),
    };
}

/// Send what the outbox holds every flush, until it is empty.
fn schedule_flush(app: AppHandle, outbox: Arc<Mutex<Outbox>>) {
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(coalesce::FRAME).await;
            let (out, done) = {
                let mut o = outbox.locked();
                let out = o.take(Instant::now());
                // Empty now: the next quote schedules another flush.
                o.scheduled = !o.is_empty();
                (out, !o.scheduled)
            };
            for x in out {
                emit(&app, x);
            }
            if done {
                return;
            }
        }
    });
}

/// A charted plugin symbol's quote as a trade (#421): the price and the volume traded since its previous quote, which
/// the forming bar of a seconds chart takes in. A plugin's minute bars cannot form them, and its quotes are as frequent
/// as its price changes.
#[derive(Clone, serde::Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct PluginTrade {
    pub symbol: String,
    /// UNIX seconds of the quote.
    pub time: f64,
    /// The last price; `open`, `high` and `low`: the first, highest and lowest of the quotes it joins (one second's,
    /// sent together: `outbox`).
    pub price: f64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub volume: f64,
}

/// A symbol's last quote as `traded_since` reads it: its time, and its forming bar's start and running volume.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Traded {
    time: f64,
    bar: Option<(f64, f64)>,
}

/// A quote of the forming bar `bar` (start, running volume: the minute's, else the day's) at `time`: the volume traded
/// since the previous quote `last`. Within one bar, the volume it gained; in the next bar, that bar's volume so far.
/// Nothing after no quote, or one over a minute before: a quote's whole bar is not one moment's trades (the history poll
/// gives the bars their volume).
fn traded_since(last: Option<&Traded>, time: f64, bar: Option<(f64, f64)>) -> f64 {
    let (Some(last), Some((start, volume))) = (last, bar) else { return 0.0 };
    let Some((last_start, last_volume)) = last.bar else { return 0.0 };
    if !(volume.is_finite() && time - last.time <= 60.0) {
        return 0.0;
    }
    if start == last_start {
        (volume - last_volume).max(0.0)
    } else if start > last_start {
        volume.max(0.0)
    } else {
        0.0
    }
}

/// Whether a chart, a compared symbol or a script's other symbol shows `symbol` (`set_chart`).
fn charted(s: &PluginData, symbol: &str) -> bool {
    s.subs.locked().chart_slots().any(|s| s.eq_ignore_ascii_case(symbol))
}

/// Whether a view shows level 1 of `symbol` (`set_level1`).
fn level1(s: &PluginData, symbol: &str) -> bool {
    s.subs.locked().level1_slots().any(|s| s.eq_ignore_ascii_case(symbol))
}

#[cfg(test)]
mod tests {
    use super::super::testing::FakeFeed;
    use super::super::watch_ticks;
    use super::{charted, drop_owner, level1, set_chart, set_level1, set_watchlist};
    use serde_json::{json, Value};
    use std::time::Duration;

    /// The last `method` message the plugin got, once it is `want` (its messages come through a socket).
    async fn last(f: &FakeFeed, method: &str, want: Value) -> Value {
        for _ in 0..400 {
            if f.got(method).last() == Some(&want) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        f.got(method).last().cloned().unwrap_or(Value::Null)
    }

    /// A closed window takes its watchlist and its panes' slots (charts, level 1, tick charts), and a slot named as
    /// the window itself: the market stream's own bookkeeping keeps that one.
    #[tokio::test]
    async fn a_closed_window_takes_its_slots_and_the_one_named_as_it() {
        let f = FakeFeed::connect(|_, _| Ok(json!({}))).await;
        let (s, hub) = (&f.data, &f.hub);
        assert!(set_chart(s, hub, "main:1", Some("FX:A")));
        set_chart(s, hub, "main", Some("FX:B"));
        set_chart(s, hub, "main-2:1", Some("FX:C"));
        // A symbol no plugin serves is kept, and told so.
        assert!(!set_chart(s, hub, "main-2:2", Some("NASDAQ:AAPL")));
        assert_eq!(set_watchlist(s, hub, "main", vec!["FX:D".into(), "NYSE:IBM".into()]), vec!["NYSE:IBM".to_string()]);
        set_watchlist(s, hub, "main-2", vec!["FX:E".into()]);
        set_level1(s, hub, "main:desk", vec!["FX:F".into()]);
        set_level1(s, hub, "main", vec!["FX:G".into()]);
        set_level1(s, hub, "main-2:desk", vec!["FX:H".into()]);
        watch_ticks(s, hub, "main:1", Some("FX:A"));
        watch_ticks(s, hub, "main", Some("FX:B"));
        watch_ticks(s, hub, "main-2:1", Some("FX:C"));
        let all = json!({ "tickers": ["A", "B", "C", "D", "E", "F", "G", "H"] });
        assert_eq!(last(&f, "data.subscribe", all.clone()).await, all);
        let ticks = json!({ "tickers": ["A", "B", "C"] });
        assert_eq!(last(&f, "data.watchTicks", ticks.clone()).await, ticks);
        // A symbol is charted whatever its case.
        assert!(charted(s, "fx:a") && charted(s, "FX:B") && level1(s, "fx:g"));

        drop_owner(s, hub, "main");
        let left = json!({ "tickers": ["C", "E", "H"] });
        assert_eq!(last(&f, "data.subscribe", left.clone()).await, left);
        let ticks = json!({ "tickers": ["C"] });
        assert_eq!(last(&f, "data.watchTicks", ticks.clone()).await, ticks);
        assert!(!charted(s, "FX:A") && !charted(s, "FX:B") && charted(s, "FX:C") && charted(s, "NASDAQ:AAPL"));
        assert!(!level1(s, "FX:F") && !level1(s, "FX:G") && level1(s, "FX:H"));

        // A cleared slot, an emptied level 1 view and an emptied watchlist leave the set.
        set_chart(s, hub, "main-2:1", None);
        set_level1(s, hub, "main-2:desk", vec![]);
        set_watchlist(s, hub, "main-2", vec![]);
        watch_ticks(s, hub, "main-2:1", None);
        let none = json!({ "tickers": [] });
        assert_eq!(last(&f, "data.subscribe", none.clone()).await, none);
        assert_eq!(last(&f, "data.watchTicks", none.clone()).await, none);
    }

    #[test]
    fn a_quote_trades_the_volume_its_bar_gained_since_the_one_before() {
        use super::{traded_since, Traded};
        let at = |time: f64, start: f64, volume: f64| Traded { time, bar: Some((start, volume)) };
        // The first quote of a charted symbol: its bar's volume is older trades.
        assert_eq!(traded_since(None, 10.0, Some((0.0, 500.0))), 0.0);
        // Same minute: what it gained.
        assert_eq!(traded_since(Some(&at(10.0, 0.0, 500.0)), 11.0, Some((0.0, 650.0))), 150.0);
        // Next minute: its volume so far.
        assert_eq!(traded_since(Some(&at(59.0, 0.0, 650.0)), 61.0, Some((60.0, 40.0))), 40.0);
        // A quote a while after the one before, a bar older, or no bar: nothing.
        assert_eq!(traded_since(Some(&at(0.0, 0.0, 650.0)), 125.0, Some((120.0, 40.0))), 0.0);
        assert_eq!(traded_since(Some(&at(61.0, 60.0, 40.0)), 62.0, Some((0.0, 700.0))), 0.0);
        assert_eq!(traded_since(Some(&at(10.0, 0.0, 500.0)), 11.0, None), 0.0);
        // A volume that went down (a corrected bar) is no trade.
        assert_eq!(traded_since(Some(&at(10.0, 0.0, 500.0)), 11.0, Some((0.0, 450.0))), 0.0);
    }

    #[test]
    fn the_fixtures_quotes_read() {
        use opentrader_plugin_api::fixtures::{case, fixture, sent};
        let f = fixture("data.quote");
        let quote = |name: &str| serde_json::from_value::<super::Quote>(sent(case(&f, name))).unwrap();
        let q = quote("price and bars");
        assert_eq!((q.ticker.as_str(), q.price, q.prev_close, q.time), ("EURUSD", Some(1.08115), Some(1.079), Some(1730600123.0)));
        assert_eq!((q.minute.map(|m| m[5]), q.day.map(|d| d[0])), (Some(12.0), Some(1730592000.0)));
        let q = quote("bid and ask");
        assert_eq!((q.bid, q.ask, q.bid_size, q.ask_size, q.minute), (Some(1.0811), Some(1.08118), Some(2500000.0), Some(1000000.0), None));
        let q = quote("fields alone");
        assert_eq!((q.price, q.fields.len()), (None, 2));
        assert_eq!(quote("as the Interactive Brokers plugin sends it").day.map(|d| d[5]), Some(530.0));
    }
}
