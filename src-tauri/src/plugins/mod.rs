/*
 * Settings > Plugins: the plugins installed on this computer, from the catalog or from a file, and the Plugin API they
 * connect to (`opentrader_core::plugins::hub`, plugins/PROTOCOL.md).
 *
 * A plugin lives in `<app data>/plugins/<id>/` (its package unpacked) and keeps its own files in
 * `<app data>/plugin-data/<id>/`; its state (enabled, token, settings, the files its installation copied elsewhere) in
 * `plugins.json` of the config folder, its password settings in the system's credential store. While at least one
 * plugin is enabled the
 * API listens on 127.0.0.1. An enabled `process` plugin is started (`process`) and started again when it stops; an
 * `external` one runs inside another application and finds the address and its token in the connection file written
 * for it. Packages are installed, updated and removed in `install`.
 */
pub mod broker;
pub mod data;
pub mod events;
pub mod fields;
pub mod install;
mod outbox;
mod package;
mod process;

pub use process::shutdown;

use crate::store::{self, Secret};
use opentrader_core::files;
use opentrader_core::plugins::hub::{Allowed, Hub, HubEvent};
use opentrader_core::plugins::manifest::{self, Capability, Manifest, Runtime, SettingKind};
use opentrader_core::plugins::API_VERSION;
use opentrader_core::sync::LockExt;
use opentrader_plugin_api::methods;
use process::{start_process, stop_process};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;
use tokio::sync::oneshot;

const FILE: &str = "plugins.json";
pub const DEFAULT_PORT: u16 = 47_822;
const LOG_LINES: usize = 300;

#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
struct Config {
    port: u16,
    plugins: BTreeMap<String, PluginConfig>,
    /// The broker plugin the window trades with (Trade > Connect broker).
    active_broker: Option<String>,
    /// Orders may be placed and changed (off by default; plugins/broker.rs).
    trading_enabled: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self { port: DEFAULT_PORT, plugins: BTreeMap::new(), active_broker: None, trading_enabled: false }
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct PluginConfig {
    enabled: bool,
    token: String,
    settings: BTreeMap<String, String>,
    /// The files the installation steps copied outside the plugin's folder (removed with the plugin).
    copied: Vec<String>,
    verified: bool,
    /// A broker plugin's tickers for chart symbols, set by the user ("NASDAQ:AAPL" → "AAPL.US").
    symbol_map: BTreeMap<String, String>,
    /// What the plugin provides that the user turned off (chart data or trading of a plugin that offers both).
    off: Vec<Capability>,
}

/// One installed plugin, as Settings shows it.
#[derive(Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginInfo {
    pub manifest: Manifest,
    /// Its package's signature checked against the app's release key.
    pub verified: bool,
    pub enabled: bool,
    pub connected: bool,
    /// A `process` plugin's program is running.
    pub running: bool,
    /// The version the plugin gave when it connected.
    pub connected_version: Option<String>,
    pub settings: BTreeMap<String, String>,
    pub copied: Vec<String>,
    pub symbol_map: BTreeMap<String, String>,
    /// The password settings that have a value in the credential store (the values never leave the app's backend).
    pub saved_secrets: Vec<String>,
    /// What the user turned off of what the manifest provides.
    pub off: Vec<Capability>,
    /// Runs on this computer.
    pub supported: bool,
    /// The exchanges whose symbols go to it now (another enabled plugin may take one its manifest names too).
    pub serving: Vec<String>,
}

#[derive(Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PluginsStatus {
    pub port: u16,
    pub listening: bool,
    /// Why the API isn't listening (port in use…).
    pub error: Option<String>,
    pub plugins: Vec<PluginInfo>,
}

/// Something changed (installed, enabled, connected…): read `plugins_status` again.
#[derive(Clone, Serialize, Deserialize, specta::Type, Event)]
pub struct PluginsChanged;

/// The user removed a plugin: what the windows keep of it goes too (its watchlists, #423).
#[derive(Clone, Serialize, Deserialize, specta::Type, Event)]
pub struct PluginRemoved {
    pub plugin: String,
}

/// A plugin asks the user something, or shows a message until it sends `PluginPromptDone` (`plugin.prompt`).
#[derive(Clone, Serialize, Deserialize, specta::Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct PluginPrompt {
    pub plugin: String,
    /// The plugin's name, for the dialog.
    pub plugin_name: String,
    pub id: String,
    pub title: String,
    pub message: String,
    /// "text" or "password": the field of the answer; none for a message alone.
    pub input: Option<String>,
    /// A PNG picture, base64.
    pub image: Option<String>,
}

/// A plugin's short message that goes away by itself (`plugin.toast`).
#[derive(Clone, Serialize, Deserialize, specta::Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct PluginToast {
    pub plugin: String,
    /// The plugin's name, the toast's title.
    pub plugin_name: String,
    /// "info", "warn" or "error".
    pub level: String,
    pub message: String,
    /// Play the notification sound.
    pub sound: bool,
    /// Where it asks to show ("top-right"…), as sent: the window reads it.
    pub position: Option<String>,
}

/// The toast of a `plugin.toast`: none without a message. Unknown levels read as info; a long text is cut, a toast is
/// a short message.
fn plugin_toast(plugin: String, plugin_name: String, params: &serde_json::Value) -> Option<PluginToast> {
    const MAX_CHARS: usize = 300;
    let message = params.get("message").and_then(|v| v.as_str()).map(str::trim).filter(|m| !m.is_empty())?;
    let message = match message.char_indices().nth(MAX_CHARS) {
        Some((cut, _)) => format!("{}…", &message[..cut]),
        None => message.to_string(),
    };
    let level = match params.get("level").and_then(|v| v.as_str()) {
        Some(l @ ("warn" | "error")) => l,
        _ => "info",
    };
    let sound = params.get("sound").and_then(|v| v.as_bool()).unwrap_or(false);
    let position = params.get("position").and_then(|v| v.as_str()).map(str::to_string);
    Some(PluginToast { plugin, plugin_name, level: level.to_string(), message, sound, position })
}

/// The plugin closed its prompt (`plugin.promptDone`).
#[derive(Clone, Serialize, Deserialize, specta::Type, Event)]
pub struct PluginPromptDone {
    pub plugin: String,
    pub id: String,
}

pub struct Plugins {
    pub hub: Hub,
    pub data: data::PluginData,
    pub events: events::PluginEvents,
    pub fields: fields::PluginFields,
    pub broker: broker::PluginBroker,
    config: Mutex<Config>,
    error: Mutex<Option<String>>,
    /// The port the API listens on now.
    listening_on: Mutex<Option<u16>>,
    processes: Mutex<HashMap<String, oneshot::Sender<()>>>,
    running: Mutex<std::collections::HashSet<String>>,
    /// The process id of each running plugin program, to stop it with the processes it started.
    pids: Mutex<HashMap<String, u32>>,
    logs: Mutex<HashMap<String, VecDeque<String>>>,
}

fn plugins_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map(|d| d.join("plugins")).map_err(|e| e.to_string())
}

/// The plugin's own files (`OPENTRADER_PLUGIN_DATA`), kept across updates and removed with the plugin.
fn data_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    app.path().app_data_dir().map(|d| d.join("plugin-data").join(id)).map_err(|e| e.to_string())
}

fn secret(app: &AppHandle, id: &str, key: &str) -> Secret {
    Secret::new(app, format!("plugin:{id}:{key}"))
}

fn read_secret(app: &AppHandle, id: &str, key: &str) -> Option<String> {
    match secret(app, id, key).get() {
        Ok(v) => v,
        Err(e) => {
            log(app, id, format!("Could not read the setting {key} from the credential store: {e}"));
            None
        }
    }
}

fn forget_secret(app: &AppHandle, id: &str, key: &str) -> Result<(), String> {
    secret(app, id, key).forget().map_err(|e| format!("The credential store refused: {e}"))
}

/// The manifest's password settings.
fn secret_keys(m: &Manifest) -> Vec<String> {
    m.settings.iter().filter(|f| f.kind == SettingKind::Password).map(|f| f.key.clone()).collect()
}

fn new_token() -> Result<String, String> {
    let mut bytes = [0u8; 24];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// The installed plugins' manifests (a folder whose manifest no longer reads is skipped).
fn installed(app: &AppHandle) -> Vec<Manifest> {
    let Ok(dir) = plugins_dir(app) else { return Vec::new() };
    let Ok(entries) = std::fs::read_dir(&dir) else { return Vec::new() };
    let mut list: Vec<Manifest> = entries
        .flatten()
        .filter(|e| !e.file_name().to_string_lossy().starts_with('.'))
        .filter_map(|e| std::fs::read(e.path().join(manifest::FILE)).ok())
        .filter_map(|bytes| Manifest::parse(&bytes).ok())
        .collect();
    list.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    list
}

pub fn installed_manifest(app: &AppHandle, id: &str) -> Option<Manifest> {
    installed(app).into_iter().find(|m| m.id == id)
}

/// What the plugin provides and the user left on.
fn in_use(m: &Manifest, off: &[Capability]) -> Vec<Capability> {
    m.provides.iter().copied().filter(|c| !off.contains(c)).collect()
}

/// The plugin provides `c` and the user left it on.
pub fn uses(app: &AppHandle, m: &Manifest, c: Capability) -> bool {
    let off = app.state::<Plugins>().config.locked().plugins.get(&m.id).map(|p| p.off.clone()).unwrap_or_default();
    in_use(m, &off).contains(&c)
}

fn log(app: &AppHandle, id: &str, line: impl Into<String>) {
    let state = app.state::<Plugins>();
    let mut logs = state.logs.locked();
    let ring = logs.entry(id.to_string()).or_default();
    ring.push_back(format!("{} {}", chrono::Local::now().format("%H:%M:%S"), line.into()));
    while ring.len() > LOG_LINES {
        ring.pop_front();
    }
}

fn changed(app: &AppHandle) {
    let _ = PluginsChanged.emit(app);
    broker::changed(app);
}

fn status(app: &AppHandle) -> PluginsStatus {
    let state = app.state::<Plugins>();
    let config = state.config.locked().clone();
    let running = state.running.locked().clone();
    let plugins = installed(app)
        .into_iter()
        .map(|m| {
            let c = config.plugins.get(&m.id).cloned().unwrap_or_default();
            let hello = state.hub.connected(&m.id);
            let saved_secrets = secret_keys(&m).into_iter().filter(|k| read_secret(app, &m.id, k).is_some()).collect();
            PluginInfo {
                saved_secrets,
                off: c.off.clone(),
                verified: c.verified,
                enabled: c.enabled,
                connected: hello.is_some(),
                running: running.contains(&m.id),
                connected_version: hello.map(|h| h.version).filter(|v| !v.is_empty()),
                settings: c.settings,
                copied: c.copied,
                symbol_map: c.symbol_map,
                supported: m.supported_here(),
                serving: data::exchanges_of(&state.data, &m.id),
                manifest: m,
            }
        })
        .collect();
    let error = state.error.locked().clone();
    PluginsStatus { port: config.port, listening: state.hub.listening(), error, plugins }
}

pub fn init(app: &AppHandle) {
    app.manage(Plugins {
        hub: Hub::new(),
        data: Default::default(),
        events: Default::default(),
        fields: Default::default(),
        broker: Default::default(),
        config: Mutex::new(store::config(app, FILE)),
        error: Mutex::new(None),
        listening_on: Mutex::new(None),
        processes: Mutex::new(HashMap::new()),
        pids: Mutex::new(HashMap::new()),
        running: Mutex::new(Default::default()),
        logs: Mutex::new(HashMap::new()),
    });
    let mut events = app.state::<Plugins>().hub.subscribe();
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            match events.recv().await {
                Ok(HubEvent::Connected { plugin, hello }) => {
                    log(&handle, &plugin, format!("Connected (version {}, API {})", hello.version, hello.api));
                    // The settings go first: a plugin may only know its symbols once it has them (#371: the
                    // OpenAlgo plugin dropped a watchlist subscription that came before its exchanges). The
                    // subscriptions follow from this same task, so they reach the plugin in this order.
                    configure(&handle, &plugin);
                    clock_to(&handle, &plugin);
                    data::connected(&handle, &plugin);
                    broker::connected(&handle, &plugin);
                    changed(&handle);
                }
                Ok(HubEvent::Disconnected { plugin }) => {
                    log(&handle, &plugin, "Disconnected");
                    changed(&handle);
                }
                Ok(HubEvent::Notification { plugin, method, params }) if method == methods::PLUGIN_PROMPT => {
                    let text = |k: &str| params.get(k).and_then(|v| v.as_str()).map(str::to_string);
                    let Some(id) = text("id") else { continue };
                    let plugin_name = installed_manifest(&handle, &plugin).map(|m| m.name).unwrap_or_else(|| plugin.clone());
                    let _ = PluginPrompt {
                        input: text("input").filter(|i| i == "text" || i == "password"),
                        title: text("title").unwrap_or_default(),
                        message: text("message").unwrap_or_default(),
                        image: text("image"),
                        plugin,
                        plugin_name,
                        id,
                    }
                    .emit(&handle);
                }
                Ok(HubEvent::Notification { plugin, method, params }) if method == methods::PLUGIN_PROMPT_DONE => {
                    if let Some(id) = params.get("id").and_then(|v| v.as_str()) {
                        let _ = PluginPromptDone { plugin, id: id.to_string() }.emit(&handle);
                    }
                }
                Ok(HubEvent::Notification { plugin, method, params }) if method == methods::PLUGIN_TOAST => {
                    let plugin_name = installed_manifest(&handle, &plugin).map(|m| m.name).unwrap_or_else(|| plugin.clone());
                    match plugin_toast(plugin.clone(), plugin_name, &params) {
                        Some(t) => {
                            log(&handle, &plugin, format!("[toast {}] {}", t.level, t.message));
                            let _ = t.emit(&handle);
                        }
                        None => log(&handle, &plugin, "[error] plugin.toast: no message"),
                    }
                }
                Ok(HubEvent::Notification { method, params, .. }) if method == methods::DATA_SERVER_TIME => {
                    // A plugin's server time (Plugin API 12): the clock takes it when the gateway gave none.
                    if let Some(ms) = params.get("time").and_then(|v| v.as_f64()) {
                        opentrader_core::clock::observe(ms, opentrader_core::clock::Source::Plugin);
                    }
                }
                Ok(HubEvent::Notification { plugin, method, params }) if method == methods::LOG => {
                    let level = params.get("level").and_then(|v| v.as_str()).unwrap_or("info");
                    let message = params.get("message").and_then(|v| v.as_str()).unwrap_or_default();
                    log(&handle, &plugin, format!("[{level}] {message}"));
                }
                Ok(_) => {}
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(_) => break,
            }
        }
    });
    data::init(app);
    broker::init(app);
    apply(app);
}

/// Send the plugin its settings and what it is used for (`plugin.configure`).
fn configure(app: &AppHandle, id: &str) {
    let state = app.state::<Plugins>();
    let (settings, off) = state.config.locked().plugins.get(id).map(|c| (c.settings.clone(), c.off.clone())).unwrap_or_default();
    let defaults: BTreeMap<String, String> = installed_manifest(app, id)
        .map(|m| m.settings.into_iter().filter_map(|f| f.default.map(|d| (f.key, d))).collect())
        .unwrap_or_default();
    let mut all = defaults;
    all.extend(settings);
    for key in installed_manifest(app, id).map(|m| secret_keys(&m)).unwrap_or_default() {
        let value = read_secret(app, id, &key).unwrap_or_default();
        all.insert(key, value);
    }
    let provides = installed_manifest(app, id).map(|m| in_use(&m, &off)).unwrap_or_default();
    let _ = state.hub.notify(id, methods::PLUGIN_CONFIGURE, serde_json::json!({ "settings": all, "provides": provides }));
}

/// The app's server clock for a plugin (`plugin.clock`, Plugin API 12): a plugin that stamps its quotes with the
/// computer's clock adds `offset` to stay with the server.
fn clock_to(app: &AppHandle, id: &str) {
    let state = app.state::<Plugins>();
    if state.hub.connected(id).is_none_or(|h| h.api < 12) {
        return;
    }
    let r = opentrader_core::clock::reading();
    let params = serde_json::json!({ "time": r.now.round(), "offset": r.offset.round(), "source": r.source });
    let _ = state.hub.notify(id, methods::PLUGIN_CLOCK, params);
}

/// Tell the connected plugins that the server clock moved.
pub fn tell_clock(app: &AppHandle) {
    let ids: Vec<String> = app.state::<Plugins>().config.locked().plugins.keys().cloned().collect();
    for id in ids {
        clock_to(app, &id);
    }
}

/// Make the running state follow the config: the plugins allowed in, the API listening or not, the connection files,
/// the plugin programs.
fn apply(app: &AppHandle) {
    let state = app.state::<Plugins>();
    let config = state.config.locked().clone();
    let manifests = installed(app);
    let enabled: Vec<&Manifest> = manifests
        .iter()
        .filter(|m| m.supported_here() && config.plugins.get(&m.id).is_some_and(|c| c.enabled && !c.token.is_empty()))
        .collect();
    // The exchanges of the enabled data plugins: their symbols go to them (`data::route`).
    let off = |id: &str| config.plugins.get(id).map(|p| p.off.clone()).unwrap_or_default();
    let feeds: Vec<&&Manifest> = enabled.iter().filter(|m| in_use(m, &off(&m.id)).contains(&Capability::Datafeed)).collect();
    data::set_exchanges(
        app,
        feeds.iter().flat_map(|m| m.data_exchanges().into_iter().map(|e| (e, m.id.clone()))).collect(),
        feeds.iter().filter(|m| m.whole_symbols()).map(|m| m.id.clone()).collect(),
        manifests.iter().filter(|m| m.provides.contains(&Capability::Datafeed)).flat_map(|m| m.data_exchanges()).collect(),
    );
    state.hub.set_allowed(
        enabled
            .iter()
            .map(|m| Allowed { id: m.id.clone(), token: config.plugins[&m.id].token.clone(), provides: in_use(m, &off(&m.id)) })
            .collect(),
    );
    if enabled.is_empty() {
        state.hub.stop();
        *state.listening_on.locked() = None;
        *state.error.locked() = None;
    } else if *state.listening_on.locked() != Some(config.port) || !state.hub.listening() {
        match state.hub.listen(config.port) {
            Ok(port) => {
                *state.listening_on.locked() = Some(port);
                *state.error.locked() = None;
            }
            Err(e) => {
                *state.listening_on.locked() = None;
                *state.error.locked() = Some(e);
            }
        }
    }
    let listening = *state.listening_on.locked();
    for m in &manifests {
        let on = enabled.iter().any(|e| e.id == m.id) && listening.is_some();
        match &m.runtime {
            Runtime::External { connection_file: Some(t) } => {
                let Some(path) = manifest::expand(t) else { continue };
                match (on, listening) {
                    (true, Some(port)) => {
                        let body = serde_json::json!({
                            "plugin": m.id, "host": "127.0.0.1", "port": port,
                            "token": config.plugins[&m.id].token, "api": API_VERSION,
                        });
                        if let Err(e) = files::save_json(&path, &body) {
                            log(app, &m.id, format!("Could not write {}: {e}", path.display()));
                        }
                    }
                    _ => {
                        let _ = std::fs::remove_file(&path);
                    }
                }
            }
            Runtime::External { connection_file: None } => {}
            Runtime::Process { entry, args } => {
                let has = state.processes.locked().contains_key(&m.id);
                if on && !has {
                    start_process(app, m, entry, args, listening.unwrap_or(config.port), &config.plugins[&m.id].token);
                } else if !on && has {
                    stop_process(app, &m.id);
                }
            }
        }
    }
    // Programs of plugins removed meanwhile.
    let gone: Vec<String> =
        state.processes.locked().keys().filter(|id| !manifests.iter().any(|m| &m.id == *id)).cloned().collect();
    for id in gone {
        stop_process(app, &id);
    }
    changed(app);
}

fn update_plugin(app: &AppHandle, id: &str, f: impl FnOnce(&mut PluginConfig)) -> Result<(), String> {
    let state = app.state::<Plugins>();
    let config = {
        let mut c = state.config.locked();
        f(c.plugins.entry(id.to_string()).or_default());
        c.clone()
    };
    store::save_config(app, FILE, &config)
}

#[tauri::command]
#[specta::specta]
pub fn plugins_status(app: AppHandle) -> PluginsStatus {
    status(&app)
}

/// The API's port (1024–65535); listens there now when a plugin is enabled. External plugins read the new port from
/// their connection file when they connect again.
#[tauri::command]
#[specta::specta]
pub fn plugins_set_port(app: AppHandle, port: u16) -> Result<PluginsStatus, String> {
    if port < 1024 {
        return Err("Use a port from 1024 to 65535".into());
    }
    let state = app.state::<Plugins>();
    let config = {
        let mut c = state.config.locked();
        c.port = port;
        c.clone()
    };
    store::save_config(&app, FILE, &config)?;
    // Programs started with the old address start again with the new one.
    let ids: Vec<String> = state.processes.locked().keys().cloned().collect();
    for id in &ids {
        stop_process(&app, id);
    }
    apply(&app);
    Ok(status(&app))
}

#[tauri::command]
#[specta::specta]
pub fn plugin_set_enabled(app: AppHandle, id: String, enabled: bool) -> Result<PluginsStatus, String> {
    installed_manifest(&app, &id).ok_or_else(|| format!("{id} is not installed"))?;
    update_plugin(&app, &id, |p| p.enabled = enabled)?;
    log(&app, &id, if enabled { "Enabled" } else { "Disabled" });
    apply(&app);
    Ok(status(&app))
}

/// The plugin's settings (its manifest's fields); a connected plugin gets them at once. A password setting goes to
/// the credential store; left empty, the saved one is kept.
#[tauri::command]
#[specta::specta]
pub fn plugin_set_settings(app: AppHandle, id: String, settings: BTreeMap<String, String>) -> Result<PluginsStatus, String> {
    let m = installed_manifest(&app, &id).ok_or_else(|| format!("{id} is not installed"))?;
    let secrets = secret_keys(&m);
    let mut plain = BTreeMap::new();
    for (k, v) in settings.into_iter().filter(|(k, _)| m.settings.iter().any(|f| &f.key == k)) {
        if !secrets.contains(&k) {
            plain.insert(k, v);
        } else if !v.is_empty() {
            secret(&app, &id, &k).set(&v).map_err(|e| format!("The credential store refused the password: {e}"))?;
        }
    }
    update_plugin(&app, &id, |p| p.settings = plain)?;
    configure(&app, &id);
    // Its symbols may be others now, or known at last (#423: a key entered after start): asked again.
    data::forget_symbols(&app, &id);
    Ok(status(&app))
}

/// Turn chart data or trading of a plugin that provides both on or off. One stays on: disable the plugin instead.
#[tauri::command]
#[specta::specta]
pub fn plugin_set_capability(app: AppHandle, id: String, capability: Capability, on: bool) -> Result<PluginsStatus, String> {
    let m = installed_manifest(&app, &id).ok_or_else(|| format!("{id} is not installed"))?;
    let state = app.state::<Plugins>();
    let mut off = state.config.locked().plugins.get(&id).map(|p| p.off.clone()).unwrap_or_default();
    off.retain(|c| *c != capability);
    if !on {
        off.push(capability);
    }
    if in_use(&m, &off).is_empty() {
        return Err("Keep chart data or trading on, or disable the plugin".into());
    }
    update_plugin(&app, &id, |p| p.off = off)?;
    log(&app, &id, format!("{capability:?} {}", if on { "on" } else { "off" }));
    apply(&app);
    // As on connection: the settings first, then what the app subscribes to (only to what is on).
    configure(&app, &id);
    if on {
        data::connected(&app, &id);
        broker::connected(&app, &id);
    }
    Ok(status(&app))
}

/// Forget a saved password setting.
#[tauri::command]
#[specta::specta]
pub fn plugin_forget_secret(app: AppHandle, id: String, key: String) -> Result<PluginsStatus, String> {
    forget_secret(&app, &id, &key)?;
    configure(&app, &id);
    data::forget_symbols(&app, &id);
    Ok(status(&app))
}

/// The user's answer to a plugin's prompt; None: they cancelled.
#[tauri::command]
#[specta::specta]
pub fn plugin_prompt_answer(app: AppHandle, plugin: String, id: String, value: Option<String>) {
    let _ = app.state::<Plugins>().hub.notify(&plugin, methods::PLUGIN_PROMPT_ANSWER, serde_json::json!({ "id": id, "value": value }));
}

/// A new token: the plugin is disconnected and must connect with the new one (its connection file is rewritten).
#[tauri::command]
#[specta::specta]
pub fn plugin_new_token(app: AppHandle, id: String) -> Result<PluginsStatus, String> {
    let token = new_token()?;
    update_plugin(&app, &id, |p| p.token = token)?;
    stop_process(&app, &id);
    apply(&app);
    Ok(status(&app))
}

#[tauri::command]
#[specta::specta]
pub fn plugin_logs(app: AppHandle, id: String) -> Vec<String> {
    app.state::<Plugins>().logs.locked().get(&id).map(|r| r.iter().cloned().collect()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::plugin_toast;
    use serde_json::json;

    fn toast(params: serde_json::Value) -> Option<super::PluginToast> {
        plugin_toast("p".into(), "P".into(), &params)
    }

    #[test]
    fn toast_reads_level_message_and_sound() {
        let t = toast(json!({"level":"error","message":" Halted ","sound":true})).unwrap();
        assert_eq!((t.level.as_str(), t.message.as_str(), t.sound, t.plugin_name.as_str()), ("error", "Halted", true, "P"));
        let t = toast(json!({"level":"loud","message":"x"})).unwrap();
        assert_eq!((t.level.as_str(), t.sound, t.position), ("info", false, None));
        assert_eq!(toast(json!({"message":"x","position":"top-right"})).unwrap().position.as_deref(), Some("top-right"));
    }

    #[test]
    fn toast_needs_a_message_and_cuts_a_long_one() {
        assert!(toast(json!({"level":"info"})).is_none());
        assert!(toast(json!({"message":"   "})).is_none());
        let t = toast(json!({"message":"é".repeat(400)})).unwrap();
        assert_eq!(t.message.chars().count(), 301);
        assert!(t.message.ends_with('…'));
    }

    #[test]
    fn the_fixtures_toasts_read() {
        use opentrader_plugin_api::fixtures::{case, fixture, sent};
        let f = fixture("plugin.toast");
        let t = toast(sent(case(&f, "whole"))).unwrap();
        assert_eq!((t.level.as_str(), t.message.as_str(), t.sound, t.position.as_deref()), ("info", "Instrument list reloaded", false, Some("top-right")));
        let t = toast(sent(case(&f, "level, message and sound"))).unwrap();
        assert_eq!((t.level.as_str(), t.sound, t.position), ("error", true, None));
        let t = toast(sent(case(&f, "message alone"))).unwrap();
        assert_eq!((t.level.as_str(), t.message.as_str(), t.sound), ("info", "Logged in", false));
    }
}
