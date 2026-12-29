/*
 * Data plugins (#314): the symbols of an enabled data plugin, `<exchange>:<ticker>` with the exchange its manifest
 * names, are served by the plugin instead of the app's own data. The history, symbol and search commands ask `route`
 * first, so the window's datafeed stays as it is: the same commands, the same bars, the same live events.
 *
 * A plugin that serves several exchanges (`exchanges`, #331: one account's market segments) is asked with whole
 * symbols (`NSE:RELIANCE`) instead of bare tickers: the same ticker may trade on several of them.
 *
 * The plugin answers `data.symbolInfo` (description, sessions, tick size, the intervals it serves), `data.bars` and
 * `data.search`; it pushes `data.quote` for the symbols of `data.subscribe`, which become the `chart-aggregate` and
 * `trade-tick` events the gateway's live task sends. Bars are not kept on disk: the plugin's source owns its history.
 * A symbol's recent bars are kept in memory a while (`recent`): the chart, the Details panel, its quote, replay and
 * alerts ask the same history, and each ask costs the plugin's source requests (#347).
 *
 * A plugin may also send ready-made watchlists of its symbols (`data.watchlists`, #381): the index members, the
 * contracts of the month. They are kept here and offered in the Watchlists dialog under the plugin's name.
 * Its scripts too (`data.scripts`, #402): OakScript studies and strategies with their source, listed in the Indicators
 * dialog under the plugin's name and run like the user's own.
 *
 * By file: `route` (which plugin serves a symbol), `info` (what it says of it), `bars` (history and its memos),
 * `search`, `live` (subscriptions and quotes), `ticks`, `lists` (the watchlists and scripts it sends). What only asks
 * a plugin takes the state and the hub; what tells the windows takes the app.
 */
mod bars;
mod info;
pub mod lists;
mod live;
mod route;
mod search;
#[cfg(test)]
mod testing;
mod ticks;

pub use bars::{bars, before, recent, snapshot};
pub use info::{forget_symbols, info, session, ticker_info, PluginSymbolInfoChanged};
pub use lists::{PluginScriptsChanged, PluginWatchlistsChanged};
pub use live::{drop_owner, set_chart, set_level1, set_watchlist, PluginTrade};
pub use route::{exchanges_of, refuse_idle, route, symbol_of_plugin, Route};
pub use search::search;
pub use ticks::{ticks, watch_ticks, PluginTicks, Tick};

use super::outbox::Outbox;
use super::Plugins;
use crate::data::types::Candle;
use bars::{PageKey, Recent, RecentKey};
use info::Info;
use lists::{PluginScript, PluginWatchlist};
use live::{Subscriptions, Traded};
use opentrader_core::plugins::hub::{Hub, HubEvent, PluginError};
use opentrader_core::sync::LockExt;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

const BARS_TIMEOUT: Duration = Duration::from_secs(60);
const INFO_TIMEOUT: Duration = Duration::from_secs(15);
/// The error code of a plugin whose source is busy (rate limited): the window asks again later, waiting longer each time.
const BUSY: i64 = -32005;

#[derive(Default)]
pub struct PluginData {
    /// Exchange → the enabled data plugin that serves it.
    exchanges: Mutex<HashMap<String, String>>,
    /// The plugins asked with whole symbols (they serve several exchanges).
    whole: Mutex<HashSet<String>>,
    /// The exchanges of installed data plugins that serve no data now (off, or their chart data switched off).
    idle: Mutex<HashSet<String>>,
    infos: Mutex<HashMap<String, Arc<Info>>>,
    /// The symbols a plugin said it doesn't know (`UNKNOWN_SYMBOL`): not asked again, nor streamed, until it connects
    /// again. A watchlist of expired contracts would otherwise ask for each of them at every look.
    unknown: Mutex<HashSet<String>>,
    subs: Mutex<Subscriptions>,
    /// The tickers each plugin was last asked to stream.
    streaming: Mutex<HashMap<String, BTreeSet<String>>>,
    recent: Mutex<HashMap<RecentKey, Recent>>,
    /// One read of a series at a time: the asks that come meanwhile wait for it and are answered from it.
    reading: Mutex<HashMap<RecentKey, Arc<tokio::sync::Mutex<()>>>>,
    pages: Mutex<HashMap<PageKey, (Instant, Arc<Vec<Candle>>)>>,
    /// Each symbol's last quote time (UNIX seconds, the feed's clock).
    quoted: Mutex<HashMap<String, f64>>,
    /// Each charted symbol's last quote as its seconds bars read it (#421).
    traded: Mutex<HashMap<String, Traded>>,
    /// The quotes' events waiting for the next flush (#249).
    outbox: Arc<Mutex<Outbox>>,
    /// Chart pane → the plugin symbol it shows on a tick interval (#376).
    tick_charts: Mutex<HashMap<String, String>>,
    /// The tickers each plugin was last asked to stream ticks of.
    tick_streaming: Mutex<HashMap<String, BTreeSet<String>>>,
    /// Each data plugin's watchlists, as it last sent them (kept while it reconnects).
    watchlists: Mutex<BTreeMap<String, Vec<PluginWatchlist>>>,
    /// Each data plugin's scripts, as it last sent them (kept while it reconnects).
    scripts: Mutex<BTreeMap<String, Vec<PluginScript>>>,
}

fn state(app: &AppHandle) -> &PluginData {
    &app.state::<Plugins>().inner().data
}

/// The data plugins' state and the hub they are asked through: what the functions that only ask a plugin take.
pub fn of(app: &AppHandle) -> (&PluginData, &Hub) {
    let plugins = app.state::<Plugins>().inner();
    (&plugins.data, &plugins.hub)
}

/// The enabled data plugins' exchanges (from `plugins::apply`), those of them asked with whole symbols, and the
/// exchanges of the installed data plugins that serve none now.
pub fn set_exchanges(app: &AppHandle, map: HashMap<String, String>, whole: HashSet<String>, idle: HashSet<String>) {
    let s = state(app);
    *s.idle.locked() = idle.into_iter().filter(|e| !map.contains_key(e)).collect();
    *s.exchanges.locked() = map;
    *s.whole.locked() = whole;
    s.infos.locked().clear();
    s.unknown.locked().clear();
    s.recent.locked().clear();
    s.pages.locked().clear();
    // The lists of a plugin that no longer serves data go with it.
    let serving: HashSet<String> = s.exchanges.locked().values().cloned().collect();
    let gone = {
        let mut lists = s.watchlists.locked();
        let before = lists.len();
        lists.retain(|p, _| serving.contains(p));
        lists.len() != before
    };
    if gone {
        let _ = PluginWatchlistsChanged.emit(app);
    }
    let gone = {
        let mut scripts = s.scripts.locked();
        let before = scripts.len();
        scripts.retain(|p, _| serving.contains(p));
        scripts.len() != before
    };
    if gone {
        let _ = PluginScriptsChanged.emit(app);
    }
}

/// Settings > Service > "Clear cache": the plugins' series kept in memory.
pub fn clear_recent(app: &AppHandle) {
    state(app).recent.locked().clear();
    state(app).pages.locked().clear();
    super::events::clear(app);
}

pub fn init(app: &AppHandle) {
    let mut events = app.state::<Plugins>().hub.subscribe();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            match events.recv().await {
                Ok(HubEvent::Disconnected { plugin }) => {
                    forget(&app, &plugin);
                    super::events::forget(&app, &plugin, None);
                    state(&app).streaming.locked().remove(&plugin);
                    state(&app).tick_streaming.locked().remove(&plugin);
                }
                Ok(HubEvent::Notification { plugin, method, params }) if method == "data.quote" => live::on_quote(&app, &plugin, params),
                Ok(HubEvent::Notification { plugin, method, params }) if method == "data.tick" => ticks::on_ticks(&app, &plugin, params),
                Ok(HubEvent::Notification { plugin, method, params }) if method == "data.watchlists" => lists::on_watchlists(&app, &plugin, params),
                Ok(HubEvent::Notification { plugin, method, params }) if method == "data.scripts" => lists::on_scripts(&app, &plugin, params),
                Ok(HubEvent::Notification { plugin, method, params }) if method == "data.eventsChanged" => super::events::on_changed(&app, &plugin, params),
                Ok(HubEvent::Notification { plugin, method, params }) if method == "data.symbolInfoChanged" => info::on_info_changed(&app, &plugin, params),
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(_) => break,
            }
        }
    });
}

/// A plugin connected (`plugins::init`, after its settings went out): it streams what is subscribed.
pub fn connected(app: &AppHandle, plugin: &str) {
    forget(app, plugin);
    super::events::forget(app, plugin, None);
    let (s, hub) = of(app);
    s.streaming.locked().remove(plugin);
    s.tick_streaming.locked().remove(plugin);
    live::push_subscriptions(s, hub);
    ticks::push_tick_subscriptions(s, hub);
}

/// Drop the plugin's cached symbol infos (it connected again, maybe as a new version).
fn forget(app: &AppHandle, plugin: &str) {
    let s = state(app);
    let exchanges: Vec<String> = s.exchanges.locked().iter().filter(|(_, p)| *p == plugin).map(|(e, _)| format!("{e}:")).collect();
    s.infos.locked().retain(|sym, _| !exchanges.iter().any(|e| sym.starts_with(e)));
    s.unknown.locked().retain(|sym| !exchanges.iter().any(|e| sym.starts_with(e)));
    s.recent.locked().retain(|(sym, _, _), _| !exchanges.iter().any(|e| sym.starts_with(e)));
    s.pages.locked().retain(|(sym, ..), _| !exchanges.iter().any(|e| sym.starts_with(e)));
    super::fields::forget(app, &exchanges);
}

/// The error of a symbol its plugin doesn't know: final, like the gateway's (the window doesn't retry it).
fn unknown_symbol(symbol: &str) -> String {
    format!("{symbol}: unknown symbol (NOT_FOUND)")
}

/// A plugin's error as the window reads it: a busy source, or a plugin not connected yet (its program still starting
/// with the app, #371), is a failure of the moment, asked again (data/connection.ts).
pub(crate) fn error_text(e: PluginError) -> String {
    match e {
        PluginError::Rpc { code: BUSY, message } => format!("{message} (RATE_LIMITED)"),
        e @ PluginError::NotConnected(_) => format!("{e} (PLUGIN_OFFLINE)"),
        e => e.to_string(),
    }
}

fn now() -> f64 {
    opentrader_core::clock::now()
}

async fn ask(hub: &Hub, r: &Route, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
    hub.request(&r.plugin, method, params, timeout).await.map_err(error_text)
}

#[cfg(test)]
mod tests {
    use super::testing::{info_json, FakeFeed};
    use super::*;
    use crate::data::types::Timespan;
    use serde_json::json;

    fn text<T, E: ToString>(r: Result<T, E>) -> String {
        r.err().expect("an error").to_string()
    }

    /// The error texts of the data plugins' functions as the window gets them: it reads the code in brackets
    /// (data/connection.ts, data/unknown-symbols.ts) and shows the rest.
    #[tokio::test]
    async fn the_window_gets_these_error_texts() {
        let feed = FakeFeed::connect(|method, params| match (method, params["ticker"].as_str().unwrap_or_default()) {
            ("data.symbolInfo", "GONE") => Err((-32004, "No such symbol")),
            ("data.symbolInfo", "ODD") => Ok(json!({ "session": "24x7" })),
            ("data.symbolInfo", _) => Ok(info_json()),
            ("data.bars", "BUSY") => Err((-32005, "Too many requests")),
            ("data.bars", "EXPIRED") => Err((-32004, "Contract expired")),
            ("data.bars", "BROKEN") => Err((-32000, "No data")),
            ("data.bars", "ODD2") => Ok(json!({})),
            ("data.ticks", _) => Err((-32005, "Slow down")),
            _ => Ok(json!({ "bars": [] })),
        })
        .await;
        let (s, hub) = (&feed.data, &feed.hub);
        let of = |symbol: &str| route(s, symbol).unwrap();
        let (from, to) = (0.0, 1_000.0);

        // A symbol its plugin doesn't know, or of a plugin that serves no data now: final.
        let gone = "FX:GONE: unknown symbol (NOT_FOUND)";
        assert_eq!(text(info(s, hub, &of("FX:GONE")).await), gone);
        assert_eq!(text(session(s, hub, &of("FX:GONE")).await), gone);
        assert_eq!(text(ticker_info(s, hub, &of("FX:GONE")).await), gone);
        assert_eq!(text(recent(s, hub, &of("FX:GONE"), Timespan::Day, 1, 5).await), gone);
        assert_eq!(text(before(s, hub, &of("FX:GONE"), Timespan::Day, 1, to, 5).await), gone);
        assert_eq!(text(snapshot(s, hub, &of("FX:GONE")).await), gone);
        assert_eq!(text(ticks(s, hub, &of("FX:GONE"), None, None, 10).await), gone);
        s.idle.locked().insert("MT5".into());
        assert_eq!(text(refuse_idle(s, " mt5:amzn.us ")), "MT5:AMZN.US: unknown symbol (NOT_FOUND)");
        assert!(refuse_idle(s, "NASDAQ:AMZN").is_ok());

        // An info that doesn't read.
        assert_eq!(text(info(s, hub, &of("FX:ODD")).await), "FX:ODD: bad symbol info (missing field `timezone`)");

        // A busy source and a plugin not connected are asked again; the plugin's other errors are shown as it wrote them.
        let bars_of = |symbol: &'static str| async move { text(bars(s, hub, &of(symbol), Timespan::Minute, 1, from, to, 10).await) };
        assert_eq!(bars_of("FX:BUSY").await, "Too many requests (RATE_LIMITED)");
        assert_eq!(text(recent(s, hub, &of("FX:BUSY"), Timespan::Minute, 1, 1).await), "Too many requests (RATE_LIMITED)");
        assert_eq!(text(before(s, hub, &of("FX:BUSY"), Timespan::Minute, 1, 1_795_089_600.0, 1).await), "Too many requests (RATE_LIMITED)");
        assert_eq!(text(ticks(s, hub, &of("FX:EURUSD"), None, None, 10).await), "Slow down (RATE_LIMITED)");
        assert_eq!(bars_of("FX:EXPIRED").await, "Contract expired");
        assert_eq!(bars_of("FX:BROKEN").await, "No data");
        assert_eq!(text(info(s, hub, &of("OFF:EURUSD")).await), "The plugin away is not connected (PLUGIN_OFFLINE)");
        assert_eq!(bars_of("OFF:EURUSD").await, "The plugin away is not connected (PLUGIN_OFFLINE)");
        s.exchanges.locked().insert("NONE".into(), "nobody".into());
        assert_eq!(text(info(s, hub, &of("NONE:EURUSD")).await), "The plugin does not provide data.symbolInfo");

        // An answer without bars, and a quote of a symbol that has none.
        assert_eq!(bars_of("FX:ODD2").await, "The plugin answered no bars");
        assert_eq!(text(snapshot(s, hub, &of("FX:EMPTY")).await), "FX:EMPTY: no bars");
    }

    #[test]
    fn a_busy_source_is_asked_again() {
        assert_eq!(error_text(PluginError::Rpc { code: BUSY, message: "Too many requests".into() }), "Too many requests (RATE_LIMITED)");
        assert_eq!(error_text(PluginError::Rpc { code: -32000, message: "No data".into() }), "No data");
    }

    #[test]
    fn a_plugin_not_connected_yet_is_asked_again() {
        assert_eq!(error_text(PluginError::NotConnected("feed".into())), "The plugin feed is not connected (PLUGIN_OFFLINE)");
        assert_eq!(error_text(PluginError::Timeout), "The plugin did not answer in time");
    }
}
