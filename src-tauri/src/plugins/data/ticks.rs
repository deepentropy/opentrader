//! Tick charts (#376): a plugin symbol's past ticks (`data.ticks`) and its live ones (`data.watchTicks`, `data.tick`).
use super::info::{info, Info};
use super::route::{route, symbol_of, Route};
use super::{ask, now, state, PluginData, BARS_TIMEOUT};
use crate::data::types::SubscribeMsg;
use opentrader_core::error::Result;
use opentrader_core::plugins::hub::Hub;
use opentrader_core::sync::LockExt;
use opentrader_plugin_api::methods;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use tauri::AppHandle;
use tauri_specta::Event;

/// One trade or quote of a symbol: tick charts build their bars from these (the same as the app's own live ticks).
pub use opentrader_core::data::market_stream::Tick;

/// The live ticks of a charted plugin symbol (`data.tick`), in the order they came.
#[derive(Clone, serde::Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct PluginTicks {
    pub symbol: String,
    pub ticks: Vec<Tick>,
}

/// `[[timeMs, price, volume], …]` as a plugin sends them: valid rows only, oldest first. Rows out of order are sorted;
/// ticks of the same millisecond keep their order.
fn parse_ticks(v: &Value) -> Vec<Tick> {
    let mut ticks: Vec<Tick> = v
        .as_array()
        .map(|rows| {
            rows.iter()
                .filter_map(|r| {
                    let a = r.as_array()?;
                    let n = |i: usize| a.get(i).and_then(Value::as_f64);
                    let t = Tick { time_ms: n(0)?, price: n(1)?, volume: n(2).unwrap_or(0.0) };
                    (t.time_ms.is_finite() && t.price.is_finite() && t.price > 0.0 && t.volume.is_finite()).then_some(t)
                })
                .collect()
        })
        .unwrap_or_default();
    ticks.sort_by(|a, b| a.time_ms.total_cmp(&b.time_ms));
    ticks
}

/// Whether a plugin symbol has ticks: its plugin lists "1T" in its intervals.
fn serves_ticks(i: &Info) -> bool {
    i.intervals.iter().any(|s| s.trim().eq_ignore_ascii_case("1T"))
}

/// The newest `count` ticks of a plugin symbol before `before_ms` (none: up to now), oldest first; with `from_ms`, the
/// first `count` ticks from then on (Bar Replay, #377). Empty when its plugin has no ticks.
pub async fn ticks(s: &PluginData, hub: &Hub, r: &Route, before_ms: Option<f64>, from_ms: Option<f64>, count: u32) -> Result<Vec<Tick>> {
    let i = info(s, hub, r).await?;
    if !serves_ticks(&i) {
        return Ok(Vec::new());
    }
    let to = before_ms.unwrap_or_else(|| (now() * 1000.0).ceil() + 1.0);
    let mut params = json!({ "ticker": r.ticker, "to": to.floor(), "countBack": count });
    if let Some(from) = from_ms {
        params["from"] = json!(from.floor());
    }
    let v = ask(hub, r, methods::DATA_TICKS, params, BARS_TIMEOUT).await?;
    let mut ticks = parse_ticks(v.get("ticks").unwrap_or(&Value::Null));
    ticks.retain(|t| t.time_ms < to && from_ms.is_none_or(|f| t.time_ms >= f.floor()));
    if from_ms.is_some() {
        ticks.truncate(count as usize);
    }
    Ok(ticks)
}

/// A chart pane (`owner`) shows `symbol` on a tick interval (None: no tick chart): its plugin streams its ticks
/// (`data.tick`). Returns whether a plugin serves the symbol.
pub fn watch_ticks(s: &PluginData, hub: &Hub, owner: &str, symbol: Option<&str>) -> bool {
    s.subs.locked().apply(SubscribeMsg::SetTicks { owner: owner.to_string(), symbol: symbol.map(str::to_string) });
    push_tick_subscriptions(s, hub);
    symbol.is_some_and(|sym| route(s, sym).is_some())
}

/// Tell each plugin the whole set of its tickers whose ticks a chart shows, when it changed (`data.watchTicks`).
pub(super) fn push_tick_subscriptions(s: &PluginData, hub: &Hub) {
    let wanted = s.subs.locked().tick_symbols();
    let mut per_plugin: HashMap<String, BTreeSet<String>> = HashMap::new();
    for p in s.exchanges.locked().values() {
        per_plugin.entry(p.clone()).or_default();
    }
    for sym in wanted {
        if let Some(r) = route(s, &sym) {
            per_plugin.entry(r.plugin).or_default().insert(r.ticker);
        }
    }
    for (plugin, tickers) in per_plugin {
        if hub.connected(&plugin).is_none() || s.tick_streaming.locked().get(&plugin) == Some(&tickers) {
            continue;
        }
        if hub.notify(&plugin, methods::DATA_WATCH_TICKS, json!({ "tickers": tickers })).is_ok() {
            s.tick_streaming.locked().insert(plugin, tickers);
        }
    }
}

/// A plugin's live ticks for the charts of a tick interval.
pub(super) fn on_ticks(app: &AppHandle, plugin: &str, params: Value) {
    let Some(ticker) = params.get("ticker").and_then(Value::as_str) else { return };
    let symbol = {
        let s = state(app);
        symbol_of(&s.exchanges.locked(), &s.whole.locked(), plugin, ticker)
    };
    let Some(symbol) = symbol else { return };
    let ticks = parse_ticks(params.get("ticks").unwrap_or(&Value::Null));
    if !ticks.is_empty() {
        let _ = PluginTicks { symbol, ticks }.emit(app);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn parses_ticks_in_time_order() {
        let v = serde_json::json!([[2000.0, 1.5, 1.0], [1000.0, 1.4], [1500.0, -1.0, 1.0], ["x", 1.0, 1.0], [1000.0, 1.45, 2.0]]);
        let t = super::parse_ticks(&v);
        assert_eq!(t.iter().map(|t| (t.time_ms, t.price, t.volume)).collect::<Vec<_>>(), vec![(1000.0, 1.4, 0.0), (1000.0, 1.45, 2.0), (2000.0, 1.5, 1.0)]);
    }

    #[test]
    fn the_fixtures_ticks_read() {
        use opentrader_plugin_api::fixtures::{answered, case, fixture, sent};
        let asked = answered(case(&fixture("data.ticks"), "the newest before a time")).unwrap();
        let pushed = sent(case(&fixture("data.tick"), "new ticks"));
        let read = |v: &serde_json::Value| super::parse_ticks(&v["ticks"]).iter().map(|t| (t.time_ms, t.price, t.volume)).collect::<Vec<_>>();
        assert_eq!(read(&asked), vec![(1730600100015.0, 1.08113, 1.0), (1730600100230.0, 1.08115, 1.0)]);
        assert_eq!(read(&pushed), vec![(1730600123500.0, 1.08116, 1.0), (1730600123512.0, 1.08117, 1.0)]);
    }
}
