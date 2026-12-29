/*
 * Realtime subscription commands — Feature 9.
 *
 * Both commands push messages onto the live-data task's mpsc channel (the
 * `WsHandle` the active provider spawned into app state); the task diffs against
 * its previous state to emit the minimal subscribe / unsubscribe frames. The
 * frontend just declares its desired state — which provider/transport backs the
 * handle (REST poll vs WebSocket) is invisible here. The symbol clean-up is
 * shared with the web server (`opentrader_core::commands`).
 */
use crate::data::types::{MarketTier, SubscribeMsg, WsHandle};
use opentrader_core::commands as core;
use tauri::State;

/// Chart slots are owner-keyed "<window label>:<pane id>" so multi-pane
/// layouts and detached windows each hold their own charted symbol; the
/// live task unions them (see SubscriptionState). `pane` is the caller's
/// pane identity within its window.
#[tauri::command]
#[specta::specta]
pub async fn set_chart_subscription(
    app: tauri::AppHandle,
    live: State<'_, WsHandle>,
    window: tauri::Window,
    pane: String,
    symbol: Option<String>,
) -> Result<(), String> {
    let owner = core::chart_owner(window.label(), &pane);
    // A data plugin's symbol streams from its plugin; the app's own live task drops the slot.
    let (feed, hub) = crate::plugins::data::of(&app);
    let symbol = if crate::plugins::data::set_chart(feed, hub, &owner, symbol.as_deref()) { None } else { symbol };
    Ok(core::subscribe(&live, SubscribeMsg::SetChart { owner, symbol: core::live_symbol(symbol) }).await?)
}

/// A pane (or a script's slot) shows `symbol` on a tick interval (None: no tick chart). A data plugin's symbol streams
/// from its plugin (`data.tick`); the app's own one from the stream's `ticks` channel, on a real-time session.
#[tauri::command]
#[specta::specta]
pub async fn watch_ticks(
    app: tauri::AppHandle,
    live: State<'_, WsHandle>,
    window: tauri::Window,
    pane: String,
    symbol: Option<String>,
) -> Result<(), String> {
    let owner = core::chart_owner(window.label(), &pane);
    let (feed, hub) = crate::plugins::data::of(&app);
    let symbol = if crate::plugins::data::watch_ticks(feed, hub, &owner, symbol.as_deref()) { None } else { symbol };
    Ok(core::subscribe(&live, SubscribeMsg::SetTicks { owner, symbol: core::live_symbol(symbol) }).await?)
}

/// A view (`key`, within its window) shows level 1 of `symbols` (none: it closed): their bid and ask stream, next to
/// the quotes a watchlist's symbols get. A data plugin's symbols stream from their plugin.
#[tauri::command]
#[specta::specta]
pub async fn set_level1_subscription(
    app: tauri::AppHandle,
    live: State<'_, WsHandle>,
    window: tauri::Window,
    key: String,
    symbols: Vec<String>,
) -> Result<(), String> {
    let owner = core::chart_owner(window.label(), &key);
    let (feed, hub) = crate::plugins::data::of(&app);
    let symbols = crate::plugins::data::set_level1(feed, hub, &owner, symbols);
    Ok(core::subscribe(&live, SubscribeMsg::SetLevel1 { owner, symbols: core::live_symbols(symbols) }).await?)
}

/// Watchlist contributions are keyed by the calling window's label — every
/// window declares its own union and the live task merges them, so a second
/// window can no longer clobber the first's subscription.
#[tauri::command]
#[specta::specta]
pub async fn set_watchlist_subscription(
    app: tauri::AppHandle,
    live: State<'_, WsHandle>,
    window: tauri::Window,
    symbols: Vec<String>,
) -> Result<(), String> {
    let owner = window.label().to_string();
    let (feed, hub) = crate::plugins::data::of(&app);
    let symbols = crate::plugins::data::set_watchlist(feed, hub, &owner, symbols);
    Ok(core::subscribe(&live, SubscribeMsg::SetWatchlist { owner, symbols: core::live_symbols(symbols) }).await?)
}

/// The subscribed account's pass (#252) from the frontend, or none (signed out,
/// free plan). `exp`: its expiry, UNIX seconds. Market calls and the stream
/// use it from now on (`data::pass`).
#[tauri::command]
#[specta::specta]
pub fn market_pass_set(pass: Option<String>, exp: Option<f64>) {
    crate::data::pass::set(pass.zip(exp).map(|(token, exp)| crate::data::pass::Pass { token, exp: exp as i64 }));
}

/// Take the account's real-time session back on this device after another one
/// took it ("signed in elsewhere"): that device goes back to delayed data.
#[tauri::command]
#[specta::specta]
pub fn market_pass_resume() {
    crate::data::pass::set_elsewhere(false);
}

/// The live stream's tier now. `market-tier` tells its changes only: a window opened after the real-time session came
/// up (a second window) reads it here, or it would show delayed data while the first shows live.
#[tauri::command]
#[specta::specta]
pub fn market_tier_now() -> MarketTier {
    let (tier, reason) = crate::data::pass::snapshot().tier();
    MarketTier { tier: tier.into(), reason: reason.map(str::to_string) }
}
