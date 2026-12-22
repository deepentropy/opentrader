/*
 * The server's `Host` and its clients. Every event the core emits goes to a
 * broadcast channel; each client's WebSocket task forwards the ones it wants:
 * the bars and quotes of the symbols it subscribed, the screener updates while
 * it has a screener panel open, and everything else.
 */
use opentrader_core::host::Host;
use opentrader_core::sync::LockExt;
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;

/// Request header naming the calling client (browser tab).
pub const CLIENT_HEADER: &str = "x-opentrader-client";

/// Events kept for a slow client before it misses some.
const EVENT_BUFFER: usize = 1024;

/// A client id: 1-64 of `[A-Za-z0-9_-]` (it becomes a subscription owner).
pub fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Longest name a client may give a chart pane or a screener panel: the app's hold an id, a symbol or a formula and
/// an interval.
const MAX_NAME: usize = 512;
/// Longest symbol a client may stream ("NASDAQ:AAPL").
const MAX_SYMBOL: usize = 64;
/// Screener panels one client may hold open: one per tab showing one, and the few that read it in the background.
const MAX_SCREENER_OWNERS: usize = 64;

/// A pane or panel name short enough to be kept.
pub fn valid_name(name: &str) -> bool {
    name.len() <= MAX_NAME
}

/// A symbol short enough to be kept.
pub fn valid_symbol(symbol: &str) -> bool {
    symbol.len() <= MAX_SYMBOL
}

/// One event, serialized once for every client.
pub struct Outgoing {
    pub name: &'static str,
    /// The one client it is for; `None` = every client that wants it.
    pub to: Option<String>,
    /// The payload's `symbol`, for the per-symbol events.
    pub symbol: Option<String>,
    /// `{"event": name, "payload": ...}`.
    pub text: String,
}

pub struct ServerHost {
    tx: broadcast::Sender<Arc<Outgoing>>,
}

impl ServerHost {
    pub fn new() -> Self {
        Self { tx: broadcast::channel(EVENT_BUFFER).0 }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Arc<Outgoing>> {
        self.tx.subscribe()
    }
}

impl ServerHost {
    fn send(&self, to: Option<String>, name: &'static str, payload: serde_json::Value) {
        let symbol = payload.get("symbol").and_then(|s| s.as_str()).map(str::to_string);
        let text = serde_json::json!({ "event": name, "payload": payload }).to_string();
        // No receiver = no client connected.
        let _ = self.tx.send(Arc::new(Outgoing { name, to, symbol, text }));
    }
}

impl Host for ServerHost {
    fn emit_value(&self, name: &'static str, payload: serde_json::Value) {
        self.send(None, name, payload);
    }

    /// Owners are "<client>" or "<client>:<pane>".
    fn emit_value_to(&self, owner: &str, name: &'static str, payload: serde_json::Value) {
        let client = owner.split(':').next().unwrap_or(owner).to_string();
        self.send(Some(client), name, payload);
    }
}

/// What one client subscribed.
#[derive(Default)]
pub struct Subs {
    /// Pane id → charted symbol.
    pub charts: HashMap<String, String>,
    pub watchlist: HashSet<String>,
    /// Screener owners it opened (already prefixed with the client id).
    pub screener_owners: HashSet<String>,
    /// Open WebSockets of the client (a reload can overlap the old one).
    sockets: usize,
}

impl Subs {
    /// Keep a screener panel the client opened; false when it holds too many.
    pub fn add_screener_owner(&mut self, owner: &str) -> bool {
        if self.screener_owners.len() >= MAX_SCREENER_OWNERS && !self.screener_owners.contains(owner) {
            return false;
        }
        self.screener_owners.insert(owner.to_string());
        true
    }

    /// Whether the client `client`, with these subscriptions, gets `ev`.
    pub fn wants(&self, client: &str, ev: &Outgoing) -> bool {
        if ev.to.as_deref().is_some_and(|to| to != client) {
            return false;
        }
        match ev.name {
            "chart-aggregate" | "second-aggregate" | "chart-trade" | "trade-tick" => ev
                .symbol
                .as_ref()
                .is_some_and(|s| self.watchlist.contains(s) || self.charts.values().any(|c| c == s)),
            "screener-update" => !self.screener_owners.is_empty(),
            _ => true,
        }
    }
}

#[derive(Default)]
pub struct Clients {
    map: Mutex<HashMap<String, Arc<Mutex<Subs>>>>,
}

impl Clients {
    /// A new client (not connected yet) when `max` are connected already (0 = no cap).
    pub fn over_cap(&self, id: &str, max: usize) -> bool {
        let map = self.map.locked();
        max > 0 && !map.contains_key(id) && map.len() >= max
    }

    /// Symbols streamed for every client (charts and watchlists), without the
    /// ones of `except` (the client about to change its own).
    pub fn live_symbols(&self, except: &str) -> HashSet<String> {
        let map = self.map.locked();
        let mut out = HashSet::new();
        for (id, subs) in map.iter() {
            if id == except {
                continue;
            }
            let s = subs.locked();
            out.extend(s.charts.values().cloned());
            out.extend(s.watchlist.iter().cloned());
        }
        out
    }

    /// The subscriptions of a client with an open WebSocket. Subscribing needs
    /// one: its close is what releases them.
    pub fn connected(&self, id: &str) -> Option<Arc<Mutex<Subs>>> {
        self.map.locked().get(id).filter(|s| s.locked().sockets > 0).cloned()
    }

    /// A WebSocket of the client opened.
    pub fn connect(&self, id: &str) -> Arc<Mutex<Subs>> {
        let subs = self.map.locked().entry(id.to_string()).or_default().clone();
        subs.locked().sockets += 1;
        subs
    }

    /// A WebSocket of the client closed. When it was the last one the client
    /// is forgotten and its subscriptions are returned for cleanup.
    pub fn disconnect(&self, id: &str, subs: &Arc<Mutex<Subs>>) -> Option<Subs> {
        let mut map = self.map.locked();
        let mut s = subs.locked();
        s.sockets = s.sockets.saturating_sub(1);
        if s.sockets > 0 {
            return None;
        }
        map.remove(id);
        Some(std::mem::take(&mut *s))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_and_symbols_of_the_app_are_kept_and_endless_ones_are_not() {
        for name in ["0", "main:screener", "themes:3f2b", "watchlist:metrics", "0:cmp:abc", "1:sym:NASDAQ:AAPL/NASDAQ:MSFT|15|RTH~1"] {
            assert!(valid_name(name), "{name}");
        }
        assert!(!valid_name(&"x".repeat(100_000)));
        for symbol in ["AAPL", "NASDAQ:AAPL", "NYSE:BRK.B", "X:BTCUSD"] {
            assert!(valid_symbol(symbol), "{symbol}");
        }
        assert!(!valid_symbol(&"X".repeat(100_000)));
    }

    #[test]
    fn a_client_holds_a_bounded_number_of_screener_panels() {
        let mut subs = Subs::default();
        for i in 0..MAX_SCREENER_OWNERS {
            assert!(subs.add_screener_owner(&format!("c/{i}")));
        }
        assert!(!subs.add_screener_owner("c/one more"));
        // One it holds already is opened again (a panel shown again).
        assert!(subs.add_screener_owner("c/0"));
        subs.screener_owners.remove("c/0");
        assert!(subs.add_screener_owner("c/one more"));
        assert_eq!(subs.screener_owners.len(), MAX_SCREENER_OWNERS);
    }
}
