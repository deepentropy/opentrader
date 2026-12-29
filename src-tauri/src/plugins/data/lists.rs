//! What a data plugin sends ready-made, each a whole set that replaces the one before: its watchlists
//! (`data.watchlists`, #381) and its scripts (`data.scripts`, #402).
use super::route::symbol_of;
use super::state;
use crate::plugins::installed_manifest;
use opentrader_core::sync::LockExt;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use tauri::AppHandle;
use tauri_specta::Event;

// ── Watchlists (#381) ────────────────────────────────────────────────────────

/// Lists a plugin may send, and items (symbols and section headers) in one list: as many as an uploaded list file.
const MAX_LISTS: usize = 100;
const MAX_LIST_ITEMS: usize = 1000;

/// A ready-made watchlist of a data plugin: its symbols with no section first, then its sections.
#[derive(Clone, Debug, PartialEq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginWatchlist {
    /// The plugin's own id of the list: the same list sent again replaces it.
    pub id: String,
    pub name: String,
    pub symbols: Vec<String>,
    pub sections: Vec<PluginWatchlistSection>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginWatchlistSection {
    pub name: String,
    pub symbols: Vec<String>,
}

/// The watchlists of one data plugin.
#[derive(Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginWatchlists {
    pub plugin: String,
    pub plugin_name: String,
    pub lists: Vec<PluginWatchlist>,
}

/// A plugin sent its watchlists, or a plugin's went away: read `plugin_watchlists` again.
#[derive(Clone, serde::Serialize, Deserialize, specta::Type, tauri_specta::Event)]
pub struct PluginWatchlistsChanged;

#[derive(Deserialize)]
struct SentList {
    #[serde(default)]
    id: Value,
    #[serde(default)]
    name: Value,
    #[serde(default)]
    symbols: Vec<Value>,
    #[serde(default)]
    sections: Vec<SentSection>,
}

#[derive(Deserialize)]
struct SentSection {
    #[serde(default)]
    name: Value,
    #[serde(default)]
    symbols: Vec<Value>,
}

/// A symbol of a plugin's list as the app names it: one of the plugin's own exchanges only. A one-exchange plugin may
/// give bare tickers.
fn own_symbol(exchanges: &HashMap<String, String>, whole: &HashSet<String>, plugin: &str, s: &str) -> Option<String> {
    let s = s.trim();
    match s.split_once(':') {
        Some((exchange, ticker)) => {
            let exchange = exchange.trim().to_ascii_uppercase();
            let ticker = ticker.trim();
            (exchanges.get(&exchange).map(String::as_str) == Some(plugin) && !ticker.is_empty()).then(|| format!("{exchange}:{ticker}"))
        }
        None if s.is_empty() || whole.contains(plugin) => None,
        None => symbol_of(exchanges, whole, plugin, s),
    }
}

/// `{"watchlists":[{id, name, symbols, sections:[{name, symbols}]}]}` as the app keeps it: lists with an id, each
/// symbol once in its list, section names upper-cased and unique (as the app's), at most `MAX_LISTS` lists of
/// `MAX_LIST_ITEMS` items.
fn parse_watchlists(exchanges: &HashMap<String, String>, whole: &HashSet<String>, plugin: &str, params: &Value) -> Vec<PluginWatchlist> {
    let sent: Vec<SentList> = params.get("watchlists").and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default();
    let text = |v: &Value| v.as_str().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let mut ids = HashSet::new();
    let mut out = Vec::new();
    for l in sent {
        let Some(id) = text(&l.id).filter(|id| id.chars().count() <= 64 && ids.insert(id.clone())) else { continue };
        let name: String = text(&l.name).unwrap_or_else(|| id.clone()).chars().take(100).collect();
        let mut seen = HashSet::new();
        let mut items = 0usize;
        let mut take = |symbols: &[Value], items: &mut usize| -> Vec<String> {
            let mut kept = Vec::new();
            for s in symbols.iter().filter_map(Value::as_str) {
                if *items >= MAX_LIST_ITEMS {
                    break;
                }
                if let Some(sym) = own_symbol(exchanges, whole, plugin, s).filter(|sym| seen.insert(sym.clone())) {
                    kept.push(sym);
                    *items += 1;
                }
            }
            kept
        };
        let symbols = take(&l.symbols, &mut items);
        let mut sections: Vec<PluginWatchlistSection> = Vec::new();
        for sec in l.sections {
            if items >= MAX_LIST_ITEMS {
                break;
            }
            let base = text(&sec.name).unwrap_or_else(|| "SECTION".into()).to_uppercase();
            let mut name = base.clone();
            let mut n = 2;
            while sections.iter().any(|s| s.name == name) {
                name = format!("{base} {n}");
                n += 1;
            }
            items += 1;
            let symbols = take(&sec.symbols, &mut items);
            sections.push(PluginWatchlistSection { name, symbols });
        }
        out.push(PluginWatchlist { id, name, symbols, sections });
        if out.len() >= MAX_LISTS {
            break;
        }
    }
    out
}

/// A data plugin's whole set of watchlists (`data.watchlists`): it replaces the one it sent before. An empty set is
/// kept too: the lists it held are gone.
pub(super) fn on_watchlists(app: &AppHandle, plugin: &str, params: Value) {
    let s = state(app);
    let lists = parse_watchlists(&s.exchanges.locked(), &s.whole.locked(), plugin, &params);
    let changed = {
        let mut all = s.watchlists.locked();
        all.get(plugin) != Some(&lists) && {
            all.insert(plugin.to_string(), lists);
            true
        }
    };
    if changed {
        let _ = PluginWatchlistsChanged.emit(app);
    }
}

/// The data plugins' watchlists, by plugin name.
#[tauri::command]
#[specta::specta]
pub fn plugin_watchlists(app: AppHandle) -> Vec<PluginWatchlists> {
    let all = state(&app).watchlists.locked().clone();
    let mut out: Vec<PluginWatchlists> = all
        .into_iter()
        .map(|(plugin, lists)| {
            let plugin_name = installed_manifest(&app, &plugin).map(|m| m.name).unwrap_or_else(|| plugin.clone());
            PluginWatchlists { plugin, plugin_name, lists }
        })
        .collect();
    out.sort_by_key(|p| p.plugin_name.to_lowercase());
    out
}

// ── Scripts (#402) ───────────────────────────────────────────────────────────

/// Scripts a plugin may send, and the size of one script's source (bytes).
const MAX_SCRIPTS: usize = 50;
const MAX_SCRIPT_BYTES: usize = 512 * 1024;

/// An OakScript study or strategy of a data plugin, with its source.
#[derive(Clone, Debug, PartialEq, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginScript {
    /// The plugin's own id of the script (letters, digits, `.`, `_`, `-`): the same script sent again replaces it.
    pub id: String,
    pub name: String,
    /// "indicator" or "strategy" as the plugin says; none: read from the source.
    pub kind: Option<String>,
    pub source: String,
}

/// The scripts of one data plugin.
#[derive(Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginScripts {
    pub plugin: String,
    pub plugin_name: String,
    pub scripts: Vec<PluginScript>,
}

/// A plugin sent its scripts, or a plugin's went away: read `plugin_scripts` again.
#[derive(Clone, serde::Serialize, Deserialize, specta::Type, tauri_specta::Event)]
pub struct PluginScriptsChanged;

/// `{"scripts":[{id, name, kind, source}]}` as the app keeps it: scripts with an id it can put in a study's id, each id
/// once, a source of at most `MAX_SCRIPT_BYTES`, at most `MAX_SCRIPTS` scripts.
fn parse_scripts(params: &Value) -> Vec<PluginScript> {
    let sent = params.get("scripts").and_then(Value::as_array).cloned().unwrap_or_default();
    let text = |v: Option<&Value>| v.and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let mut ids = HashSet::new();
    let mut out = Vec::new();
    for s in &sent {
        let Some(id) = text(s.get("id")).filter(|id| {
            id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')) && !ids.contains(id)
        }) else {
            continue;
        };
        let Some(source) = s.get("source").and_then(Value::as_str).filter(|src| !src.trim().is_empty() && src.len() <= MAX_SCRIPT_BYTES) else { continue };
        ids.insert(id.clone());
        let name: String = text(s.get("name")).unwrap_or_else(|| id.clone()).chars().take(100).collect();
        let kind = text(s.get("kind")).filter(|k| k == "indicator" || k == "strategy");
        out.push(PluginScript { id, name, kind, source: source.to_string() });
        if out.len() >= MAX_SCRIPTS {
            break;
        }
    }
    out
}

/// A data plugin's whole set of scripts (`data.scripts`): it replaces the one it sent before. An empty set is kept too:
/// the scripts it held are gone. A plugin that serves no data is not heard.
pub(super) fn on_scripts(app: &AppHandle, plugin: &str, params: Value) {
    let s = state(app);
    if !s.exchanges.locked().values().any(|p| p == plugin) {
        return;
    }
    let scripts = parse_scripts(&params);
    let changed = {
        let mut all = s.scripts.locked();
        all.get(plugin) != Some(&scripts) && {
            all.insert(plugin.to_string(), scripts);
            true
        }
    };
    if changed {
        let _ = PluginScriptsChanged.emit(app);
    }
}

/// The data plugins' scripts, by plugin name.
#[tauri::command]
#[specta::specta]
pub fn plugin_scripts(app: AppHandle) -> Vec<PluginScripts> {
    let all = state(&app).scripts.locked().clone();
    let mut out: Vec<PluginScripts> = all
        .into_iter()
        .map(|(plugin, scripts)| {
            let plugin_name = installed_manifest(&app, &plugin).map(|m| m.name).unwrap_or_else(|| plugin.clone());
            PluginScripts { plugin, plugin_name, scripts }
        })
        .collect();
    out.sort_by_key(|p| p.plugin_name.to_lowercase());
    out
}

#[cfg(test)]
mod tests {
    use super::super::testing::maps;
    use super::*;
    use serde_json::json;

    #[test]
    fn keeps_a_plugins_scripts_with_usable_ids() {
        let big = "x".repeat(super::MAX_SCRIPT_BYTES + 1);
        let scripts = super::parse_scripts(&json!({ "scripts": [
            { "id": "pivot-study", "name": " Pivot ", "kind": "indicator", "source": "indicator(\"P\")" },
            { "id": "pivot-study", "name": "Again", "source": "x" },
            { "id": "a b", "name": "Space", "source": "x" },
            { "id": "a#2", "name": "Hash", "source": "x" },
            { "id": "flow", "kind": "other", "source": "strategy(\"F\")" },
            { "id": "empty", "source": "  " },
            { "id": "big", "source": big },
            { "name": "No id", "source": "x" }
        ] }));
        assert_eq!(scripts.len(), 2);
        assert_eq!((scripts[0].id.as_str(), scripts[0].name.as_str(), scripts[0].kind.as_deref()), ("pivot-study", "Pivot", Some("indicator")));
        assert_eq!((scripts[1].id.as_str(), scripts[1].name.as_str(), scripts[1].kind.as_deref()), ("flow", "flow", None));
        assert!(super::parse_scripts(&json!({ "scripts": "no" })).is_empty());
    }

    #[test]
    fn keeps_a_plugins_watchlists_to_its_own_symbols() {
        let (ex, whole) = maps();
        let params = json!({ "watchlists": [
            { "id": "nifty", "name": " NIFTY 50 ", "symbols": ["NSE:RELIANCE", "nse:TCS", "NASDAQ:AAPL", "RELIANCE", "NSE:RELIANCE"],
              "sections": [{ "name": "banks", "symbols": ["NSE:HDFCBANK", "NSE:TCS"] }, { "name": "Banks", "symbols": ["BSE:SBIN"] }, { "symbols": [] }] },
            { "id": "nifty", "name": "Twice" },
            { "name": "No id" },
            { "id": "fut", "symbols": ["NFO:NIFTY26NOVFUT"] },
        ]});
        let lists = parse_watchlists(&ex, &whole, "algo", &params);
        assert_eq!(lists.len(), 2);
        assert_eq!((lists[0].id.as_str(), lists[0].name.as_str()), ("nifty", "NIFTY 50"));
        assert_eq!(lists[0].symbols, vec!["NSE:RELIANCE", "NSE:TCS"]);
        let sections: Vec<(&str, Vec<&str>)> =
            lists[0].sections.iter().map(|s| (s.name.as_str(), s.symbols.iter().map(String::as_str).collect())).collect();
        assert_eq!(sections, vec![("BANKS", vec!["NSE:HDFCBANK"]), ("BANKS 2", vec!["BSE:SBIN"]), ("SECTION", vec![])]);
        // No name: the id.
        assert_eq!(lists[1].name, "fut");
        // A one-exchange plugin may give bare tickers.
        let mt5 = parse_watchlists(&ex, &whole, "mt5", &json!({ "watchlists": [{ "id": "fx", "name": "FX", "symbols": ["EURUSD", "MT5:GBPUSD", "NSE:TCS"] }] }));
        assert_eq!(mt5[0].symbols, vec!["MT5:EURUSD", "MT5:GBPUSD"]);
    }

    #[test]
    fn caps_the_items_of_a_plugin_watchlist() {
        let (ex, whole) = maps();
        let many: Vec<String> = (0..1500).map(|i| format!("NSE:S{i}")).collect();
        let params = json!({ "watchlists": [{ "id": "all", "name": "All", "symbols": many, "sections": [{ "name": "MORE", "symbols": ["NSE:X"] }] }] });
        let lists = parse_watchlists(&ex, &whole, "algo", &params);
        assert_eq!(lists[0].symbols.len(), MAX_LIST_ITEMS);
        assert!(lists[0].sections.is_empty());
        assert!(parse_watchlists(&ex, &whole, "algo", &json!({ "watchlists": "no" })).is_empty());
    }

    #[test]
    fn the_fixtures_watchlists_and_scripts_read() {
        use opentrader_plugin_api::fixtures::{case, fixture, sent};
        let (ex, whole) = maps();
        let lists = parse_watchlists(&ex, &whole, "algo", &sent(case(&fixture("data.watchlists"), "lists with sections")));
        assert_eq!(lists.iter().map(|l| (l.id.as_str(), l.name.as_str(), l.symbols.len())).collect::<Vec<_>>(), [("nifty50", "NIFTY 50", 2), ("nifty-fut", "NIFTY futures", 2)]);
        assert_eq!((lists[0].sections[0].name.as_str(), &lists[0].sections[0].symbols), ("BANKS", &vec!["NSE:HDFCBANK".to_string(), "NSE:ICICIBANK".to_string()]));
        let f = fixture("data.scripts");
        let scripts = parse_scripts(&sent(case(&f, "a study and a strategy")));
        assert_eq!(scripts.iter().map(|s| (s.id.as_str(), s.name.as_str(), s.kind.as_deref())).collect::<Vec<_>>(), [("pivot-study", "Pivot levels", Some("indicator")), ("flow", "Flow", Some("strategy"))]);
        let bare = parse_scripts(&sent(case(&f, "id and source alone")));
        assert_eq!((bare[0].name.as_str(), bare[0].kind.as_deref(), bare[0].source.as_str()), ("flow", None, "strategy(\"Flow\");\n"));
    }
}
