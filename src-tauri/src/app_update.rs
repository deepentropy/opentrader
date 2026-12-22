/*
 * In-app update, after the reference desktop app's AutoUpdateService (capture and
 * rules: .tmp/app-update/doc).
 *
 *  - Check at startup, then every hour (the reference app's appinstaller HoursBetweenUpdateChecks
 *    = 1), and again when Settings > About opens. On Linux, only a copy installed from
 *    one of our packages (AppImage, .deb, .rpm): the reference app skips Linux, where its store
 *    updates it, but ours comes from the releases page and would never hear of a new version.
 *  - A found update is downloaded silently (signature checked by the updater
 *    plugin). The user is told only when it is ready to install. The download
 *    is also kept on disk, so a later launch does not download it again (its
 *    signature is checked again before use).
 *  - Install on request ("Relaunch to update"): every window first writes its
 *    pending settings, then the settings store and the window session go to
 *    disk, then the installer runs and starts the new version.
 *  - Install on a normal quit when an update is ready, without starting the app
 *    again (the reference app relaunches only when the user asked for it).
 *  - The installer runs silently (`installMode: quiet`, per-user install: no
 *    window, no elevation). User data lives outside the install folder
 *    (%APPDATA%\<identifier>), so the installer never touches it.
 *  - A copy installed from the MSI package is installed for every user of the
 *    computer: its update needs admin rights, which a silent install cannot ask
 *    for (msiexec fails, the app has already closed, #443). Its installer shows
 *    its progress and the admin prompt (`configure`), and it installs only when
 *    the user asks: not on quit nor when idle, where the prompt would wait with
 *    the app gone.
 *  - A .deb or .rpm copy is installed for the whole computer too: its update runs
 *    `rpm -U` / `dpkg -i` behind the system's password prompt (pkexec), so it
 *    also installs only when the user asks (`install_package`). An AppImage
 *    replaces its own file, with no prompt, like the Windows per-user install.
 *  - The version being installed is written down before the installer runs; a
 *    next launch still on an older version tells the user the install did not
 *    take (`installFailed`). An install that fails with the app still open says
 *    so at once.
 *  - Not in the reference app, for an app left open for days: a ready update
 *    installs by itself (and the app starts again) once nobody has used the
 *    app for `IDLE_BEFORE_INSTALL` and the update has waited
 *    `READY_BEFORE_IDLE_INSTALL` with no alert on. When the gateway no longer
 *    serves this version (`gateway::update_required`: the market data has
 *    stopped), only the idle time holds it back; every window shows it
 *    (`updateRequired`) and a check starts at once.
 *
 * One state for the whole app; windows follow it through `AppUpdateStatus`.
 */
use std::collections::HashSet;
use opentrader_core::sync::LockExt;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_store::StoreExt;
use tauri_plugin_updater::{Update, Updater, UpdaterExt};
use tauri_specta::Event;

/// The reference app's statuses (`system-requirements-unmet` is macOS-only in the reference app and has no
/// source here).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum UpdateState {
    UpToDate,
    Checking,
    Downloading,
    ReadyToInstall,
    Installing,
    Error,
}

/// Current update state, sent to every window on each change.
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateStatus {
    pub state: UpdateState,
    /// The new version while downloading / ready / installing.
    pub version: Option<String>,
    /// The gateway no longer serves this version: market data has stopped
    /// until the app is updated.
    pub update_required: bool,
    /// The gateway disabled this copy (gateway#16): its code (install id) to
    /// quote to support. Market data has stopped.
    pub disabled: Option<String>,
    /// Why the last check or download failed (state `error`).
    pub error: Option<UpdateError>,
    /// The version the last install was to put in place, when this launch is
    /// still an older one: the install did not take. Until the user dismisses
    /// it or installs again.
    pub install_failed: Option<String>,
}

/// What stopped the update, told apart for the user (Settings > About) with the
/// error itself for a bug report (#399).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateError {
    pub reason: UpdateFailure,
    pub detail: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "kebab-case")]
pub enum UpdateFailure {
    /// The proxy of Settings > Network refused or could not be used.
    Proxy,
    /// No connection to the update server.
    Connection,
    /// The update server did not answer in time.
    Timeout,
    /// The update server answered without a usable release.
    Server,
    Other,
}

impl UpdateError {
    fn other(detail: impl Into<String>) -> Self {
        Self { reason: UpdateFailure::Other, detail: detail.into() }
    }

    fn from_updater(e: &tauri_plugin_updater::Error, through_proxy: bool) -> Self {
        use tauri_plugin_updater::Error as E;
        let reason = match e {
            // A connection error with a proxy set: the proxy is what the app reached (or failed to).
            E::Reqwest(r) if through_proxy && (r.is_builder() || r.is_connect()) => UpdateFailure::Proxy,
            E::Reqwest(r) if r.is_timeout() => UpdateFailure::Timeout,
            E::Reqwest(r) if r.is_status() || r.is_decode() => UpdateFailure::Server,
            E::Reqwest(_) | E::Network(_) => UpdateFailure::Connection,
            E::ReleaseNotFound | E::Serialization(_) | E::TargetNotFound(_) | E::TargetsNotFound(_) => UpdateFailure::Server,
            _ => UpdateFailure::Other,
        };
        // The chain names the actual cause ("unknown proxy scheme", "connection refused").
        let mut detail = e.to_string();
        let mut source = std::error::Error::source(e);
        while let Some(s) = source {
            let text = s.to_string();
            if !detail.contains(&text) {
                detail = format!("{detail}: {text}");
            }
            source = s.source();
        }
        Self { reason, detail }
    }
}

/// Sent to every window right before the app exits (an update installs, or
/// Exit in the main menu): write pending settings now, then call
/// `app_settings_flushed`.
#[derive(Clone, Debug, Serialize, Deserialize, specta::Type, Event)]
pub struct BeforeExit {
    /// The version about to install; None when the app just quits.
    pub update: Option<String>,
}

#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BuildInfo {
    pub version: String,
    /// `YYYY-MM-DD` (UTC).
    pub build_date: String,
    /// This copy updates itself (Settings > About shows the update status).
    pub updates: bool,
}

pub struct AppUpdate {
    status: Mutex<AppUpdateStatus>,
    /// The downloaded, verified update.
    ready: Mutex<Option<(Update, Vec<u8>)>>,
    flushed: Mutex<HashSet<String>>,
    flushed_notify: tokio::sync::Notify,
    /// The ready version and since when it waits.
    ready_since: Mutex<Option<(String, Instant)>>,
    /// Last use of the app (any window, see `app_user_active`).
    last_active: Mutex<Instant>,
    /// An alert is on (`app_set_alerts_active`).
    alerts_active: AtomicBool,
    required: AtomicBool,
    /// The code of this copy once the gateway disabled it.
    disabled: Mutex<Option<String>>,
    /// See `AppUpdateStatus::install_failed`.
    install_failed: Mutex<Option<String>>,
    /// An AppImage was replaced: start it once this process has quit (`relaunch_appimage`).
    relaunch: AtomicBool,
}

impl Default for AppUpdate {
    fn default() -> Self {
        Self {
            status: Mutex::new(AppUpdateStatus { state: UpdateState::UpToDate, version: None, update_required: false, disabled: None, error: None, install_failed: None }),
            ready: Mutex::new(None),
            flushed: Mutex::new(HashSet::new()),
            flushed_notify: tokio::sync::Notify::new(),
            ready_since: Mutex::new(None),
            last_active: Mutex::new(Instant::now()),
            alerts_active: AtomicBool::new(false),
            required: AtomicBool::new(false),
            disabled: Mutex::new(None),
            install_failed: Mutex::new(None),
            relaunch: AtomicBool::new(false),
        }
    }
}

const CHECK_EVERY: Duration = Duration::from_secs(60 * 60);
/// Nobody used the app for this long: a ready update may install by itself.
const IDLE_BEFORE_INSTALL: Duration = Duration::from_secs(2 * 60 * 60);
/// How long a ready update waits for the user before installing when idle.
const READY_BEFORE_IDLE_INSTALL: Duration = Duration::from_secs(3 * 24 * 60 * 60);
/// How often the idle install looks.
const IDLE_CHECK_EVERY: Duration = Duration::from_secs(5 * 60);
/// Longest wait for the windows to write their settings before installing.
const FLUSH_TIMEOUT: Duration = Duration::from_secs(3);
/// Longest wait for the connection to the update server.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
/// Longest wait for the next bytes of an answer or a download: a stalled connection fails instead of holding every
/// later check. Not a limit on the whole download, which can take as long as a slow line needs.
const STALL_TIMEOUT: Duration = Duration::from_secs(90);
/// The settings store file (src/data/kv.ts STORE_FILE).
const STORE_FILE: &str = "opentrader.json";

/// Release builds. A dev build checks only with `OPENTRADER_DEV_UPDATE=1`
/// (the reference app's forceDevUpdate).
fn enabled() -> bool {
    updates_itself() && (!cfg!(debug_assertions) || std::env::var_os("OPENTRADER_DEV_UPDATE").is_some())
}

/// Windows and macOS; on Linux a copy from one of our packages. Any other Linux
/// binary (built from source, copied out) is left alone: the updater would
/// write the AppImage over it.
fn updates_itself() -> bool {
    use tauri::utils::config::BundleType;
    !cfg!(target_os = "linux")
        || matches!(tauri::utils::platform::bundle_type(), Some(BundleType::AppImage | BundleType::Deb | BundleType::Rpm))
}

/// This copy was installed from the MSI package (the bundler marks the binary).
fn msi_copy() -> bool {
    matches!(tauri::utils::platform::bundle_type(), Some(tauri::utils::config::BundleType::Msi))
}

/// The update asks for admin rights (MSI, .deb, .rpm): it installs only when the
/// user asks, not on quit nor when idle, where the prompt would wait with the app gone.
fn asks_admin() -> bool {
    use tauri::utils::config::BundleType;
    matches!(tauri::utils::platform::bundle_type(), Some(BundleType::Msi | BundleType::Deb | BundleType::Rpm))
}

/// Before the app is built: an MSI copy's installer shows its progress and asks
/// for admin rights (`passive`) instead of failing silently (#443).
pub fn configure<R: tauri::Runtime>(context: &mut tauri::Context<R>) {
    if !msi_copy() {
        return;
    }
    if let Some(updater) = context.config_mut().plugins.0.get_mut("updater") {
        show_installer(updater);
    }
}

/// The updater config's Windows installer shows its progress and the admin prompt.
fn show_installer(updater: &mut serde_json::Value) {
    let windows = updater.as_object_mut().map(|u| u.entry("windows").or_insert_with(|| serde_json::json!({})));
    if let Some(serde_json::Value::Object(windows)) = windows {
        windows.insert("installMode".into(), "passive".into());
    }
}

/// The version an install is putting in place, written right before the
/// installer runs and read back at the next launch.
fn install_marker(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_local_data_dir().ok().map(|d| d.join("update-installing"))
}

fn mark_installing(app: &AppHandle, version: &str) {
    if let Some(path) = install_marker(app) {
        if let Err(e) = std::fs::create_dir_all(path.parent().unwrap_or(&path)).and_then(|_| std::fs::write(&path, version)) {
            eprintln!("[app-update] write install marker: {e}");
        }
    }
}

fn unmark_installing(app: &AppHandle) {
    if let Some(path) = install_marker(app) {
        let _ = std::fs::remove_file(path);
    }
}

/// The version the last install was to put in place, when this launch is still older (the marker goes).
fn take_failed_install(app: &AppHandle) -> Option<String> {
    let path = install_marker(app)?;
    let marked = std::fs::read_to_string(&path).ok()?;
    let _ = std::fs::remove_file(&path);
    install_did_not_take(marked.trim(), &app.package_info().version).then(|| marked.trim().to_string())
}

/// An install of `marked` left the app on `running`: an older version (a newer one installed by hand is fine).
fn install_did_not_take(marked: &str, running: &semver::Version) -> bool {
    semver::Version::parse(marked).is_ok_and(|v| v > *running)
}

/// The updater's HTTP client, for the check and the download: it gives up on a connection that says nothing for `stall`.
fn without_stalls(client: reqwest_updater::ClientBuilder, stall: Duration) -> reqwest_updater::ClientBuilder {
    client.connect_timeout(CONNECT_TIMEOUT).read_timeout(stall)
}

fn updater(app: &AppHandle) -> Result<Updater, UpdateError> {
    #[allow(unused_mut)]
    let mut builder = app.updater_builder();
    // Dev builds may point at a local latest.json (the reference app's dev-app-update.yml).
    #[cfg(debug_assertions)]
    if let Ok(url) = std::env::var("OPENTRADER_UPDATE_ENDPOINT") {
        let url = url.parse().map_err(|e| UpdateError::other(format!("OPENTRADER_UPDATE_ENDPOINT: {e}")))?;
        builder = builder.endpoints(vec![url]).map_err(|e| UpdateError::other(e.to_string()))?;
    }
    if let Some(proxy) = opentrader_core::net::proxy_url() {
        builder = builder.proxy(proxy);
    }
    builder = builder.configure_client(|client| without_stalls(client, STALL_TIMEOUT));
    builder.build().map_err(|e| UpdateError::other(e.to_string()))
}

fn set_status(app: &AppHandle, state: UpdateState, version: Option<String>) {
    set_status_with(app, state, version, None);
}

fn set_status_with(app: &AppHandle, state: UpdateState, version: Option<String>, error: Option<UpdateError>) {
    let update = app.state::<AppUpdate>();
    let status = AppUpdateStatus {
        state,
        version,
        update_required: update.required.load(Ordering::Relaxed),
        disabled: update.disabled.locked().clone(),
        error,
        install_failed: update.install_failed.locked().clone(),
    };
    *update.status.locked() = status.clone();
    let _ = status.emit(app);
}

/// Start the check loop and the idle install (setup).
pub fn init(app: &AppHandle) {
    let update = AppUpdate::default();
    if let Some(version) = take_failed_install(app) {
        eprintln!("[app-update] the install of {version} did not take");
        *update.install_failed.locked() = Some(version.clone());
        update.status.locked().install_failed = Some(version);
    }
    app.manage(update);
    // The gateway disabling this copy (or serving it again): every window says so.
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut disabled = opentrader_core::data::install_token::disabled();
        loop {
            let code = disabled.borrow_and_update().clone();
            let update = handle.state::<AppUpdate>();
            *update.disabled.locked() = code.clone();
            let status = {
                let mut st = update.status.locked();
                st.disabled = code;
                st.clone()
            };
            let _ = status.emit(&handle);
            if disabled.changed().await.is_err() {
                return;
            }
        }
    });
    // The gateway refusing this version: every window shows it, a check starts at once.
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut required = opentrader_core::data::gateway::update_required();
        if required.wait_for(|r| *r).await.is_err() {
            return;
        }
        let update = handle.state::<AppUpdate>();
        update.required.store(true, Ordering::Relaxed);
        let status = {
            let mut st = update.status.locked();
            st.update_required = true;
            st.clone()
        };
        let _ = status.emit(&handle);
        if enabled() {
            check(&handle);
        }
    });
    if !enabled() {
        return;
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(CHECK_EVERY);
        loop {
            tick.tick().await;
            check(&handle);
        }
    });
    if asks_admin() {
        return;
    }
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut tick = tokio::time::interval(IDLE_CHECK_EVERY);
        loop {
            tick.tick().await;
            if idle_install_due(&handle.state::<AppUpdate>(), Instant::now()) {
                eprintln!("[app-update] installing while the app is idle");
                if let Err(e) = install_now(&handle).await {
                    eprintln!("[app-update] idle install: {e}");
                }
            }
        }
    });
}

/// A ready update installs by itself now: nobody used the app for
/// `IDLE_BEFORE_INSTALL`, and the update waited `READY_BEFORE_IDLE_INSTALL`
/// with no alert on, or this version is no longer served.
fn idle_install_due(update: &AppUpdate, now: Instant) -> bool {
    if update.status.locked().state != UpdateState::ReadyToInstall {
        return false;
    }
    if now.saturating_duration_since(*update.last_active.locked()) < IDLE_BEFORE_INSTALL {
        return false;
    }
    if update.required.load(Ordering::Relaxed) {
        return true;
    }
    let waited = update.ready_since.locked().as_ref().map(|(_, since)| now.saturating_duration_since(*since));
    waited.is_some_and(|w| w >= READY_BEFORE_IDLE_INSTALL) && !update.alerts_active.load(Ordering::Relaxed)
}

/// Start a check unless one is running or an install started (the reference app runs it only
/// from up-to-date, ready-to-install or error).
fn check(app: &AppHandle) {
    let update = app.state::<AppUpdate>();
    let prev = {
        let mut st = update.status.locked();
        if !matches!(st.state, UpdateState::UpToDate | UpdateState::ReadyToInstall | UpdateState::Error) {
            return;
        }
        let prev = st.clone();
        st.state = UpdateState::Checking;
        prev
    };
    let _ = AppUpdateStatus { state: UpdateState::Checking, error: None, ..prev }.emit(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = check_and_download(&app).await {
            eprintln!("[app-update] {:?}: {}", e.reason, e.detail);
            let ready = app.state::<AppUpdate>().ready.locked().as_ref().map(|(u, _)| u.version.clone());
            let (state, version, error) = after_failure(ready, e);
            set_status_with(&app, state, version, error);
        }
    });
}

/// The state after a failed check or download: an update downloaded before (`ready`: its version) can still be
/// installed, on request, on quit or when idle; the next check tries again.
fn after_failure(ready: Option<String>, error: UpdateError) -> (UpdateState, Option<String>, Option<UpdateError>) {
    match ready {
        Some(version) => (UpdateState::ReadyToInstall, Some(version), None),
        None => (UpdateState::Error, None, Some(error)),
    }
}

async fn check_and_download(app: &AppHandle) -> Result<(), UpdateError> {
    let through_proxy = opentrader_core::net::proxy_url().is_some();
    let found = updater(app)?.check().await.map_err(|e| UpdateError::from_updater(&e, through_proxy))?;
    let state = app.state::<AppUpdate>();
    let Some(update) = found else {
        *state.ready.locked() = None;
        clear_saved(app);
        set_status(app, UpdateState::UpToDate, None);
        return Ok(());
    };
    let version = update.version.clone();
    let have = state.ready.locked().as_ref().is_some_and(|(u, _)| u.version == version);
    if !have {
        let bytes = match load_saved(app, &update) {
            Some(bytes) => bytes,
            None => {
                set_status(app, UpdateState::Downloading, Some(version.clone()));
                let bytes = update.download(|_, _| {}, || {}).await.map_err(|e| {
                    let mut e = UpdateError::from_updater(&e, through_proxy);
                    e.detail = format!("download {version}: {}", e.detail);
                    e
                })?;
                keep_download(app, &update, &bytes);
                bytes
            }
        };
        *state.ready.locked() = Some((update, bytes));
    }
    {
        let mut since = state.ready_since.locked();
        if since.as_ref().is_none_or(|(v, _)| *v != version) {
            *since = Some((version.clone(), Instant::now()));
        }
    }
    set_status(app, UpdateState::ReadyToInstall, Some(version));
    Ok(())
}

/// Folder of the kept download: `<version>.bin` (the installer) and
/// `<version>.sig` (its signature as published).
fn saved_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_local_data_dir().ok().map(|d| d.join("updates"))
}

/// Remove the kept download (none is needed: up to date, or a newer one replaces it).
fn clear_saved(app: &AppHandle) {
    if let Some(dir) = saved_dir(app) {
        let _ = std::fs::remove_dir_all(dir);
    }
}

/// Keep the verified download of `update` for the next launches.
fn keep_download(app: &AppHandle, update: &Update, bytes: &[u8]) {
    let Some(dir) = saved_dir(app) else {
        return;
    };
    clear_saved(app);
    let kept = std::fs::create_dir_all(&dir)
        .and_then(|_| std::fs::write(dir.join(format!("{}.bin", update.version)), bytes))
        .and_then(|_| std::fs::write(dir.join(format!("{}.sig", update.version)), &update.signature));
    if let Err(e) = kept {
        eprintln!("[app-update] keep download {}: {e}", update.version);
        clear_saved(app);
    }
}

/// The kept download of `update` when it is the one published (same
/// signature) and its signature still checks against the app's public key.
fn load_saved(app: &AppHandle, update: &Update) -> Option<Vec<u8>> {
    let dir = saved_dir(app)?;
    let signature = std::fs::read_to_string(dir.join(format!("{}.sig", update.version))).ok()?;
    if signature.trim() != update.signature.trim() {
        return None;
    }
    let bytes = std::fs::read(dir.join(format!("{}.bin", update.version))).ok()?;
    match verify(app, &bytes, &signature) {
        Ok(()) => Some(bytes),
        Err(e) => {
            eprintln!("[app-update] kept download {} rejected: {e}", update.version);
            clear_saved(app);
            None
        }
    }
}

/// Check `bytes` against `signature` (base64 minisign signature, as in the
/// release's latest.json) with the updater public key of tauri.conf.json.
/// Plugin packages are signed with the same key (plugins).
pub(crate) fn verify(app: &AppHandle, bytes: &[u8], signature: &str) -> Result<(), String> {
    let b64 = |s: &str| {
        base64::engine::general_purpose::STANDARD
            .decode(s.trim())
            .map_err(|e| e.to_string())
            .and_then(|v| String::from_utf8(v).map_err(|e| e.to_string()))
    };
    let pubkey = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("pubkey"))
        .and_then(|k| k.as_str())
        .ok_or("no updater public key")?;
    let key = minisign_verify::PublicKey::decode(&b64(pubkey)?).map_err(|e| e.to_string())?;
    let signature = minisign_verify::Signature::decode(&b64(signature)?).map_err(|e| e.to_string())?;
    key.verify(bytes, &signature, true).map_err(|e| e.to_string())
}

/// The app is quitting (all windows closed): install a ready update now,
/// without starting the app again. Windows: the installer runs and this
/// process exits.
pub fn on_exit(app: &AppHandle) {
    // An install that asks for admin rights: not after the app is gone.
    if asks_admin() {
        return;
    }
    let Some(state) = app.try_state::<AppUpdate>() else {
        return;
    };
    let ready = {
        let mut st = state.status.locked();
        if st.state != UpdateState::ReadyToInstall {
            return;
        }
        let ready = state.ready.locked().take();
        if ready.is_some() {
            st.state = UpdateState::Installing;
        }
        ready
    };
    let Some((update, bytes)) = ready else {
        return;
    };
    if let Some(store) = app.get_store(STORE_FILE) {
        if let Err(e) = store.save() {
            eprintln!("[app-update] store save failed: {e}");
        }
    }
    let version = update.version.clone();
    mark_installing(app, &version);
    if let Err(e) = update.restart_after_install(false).install(&bytes) {
        eprintln!("[app-update] install {version} on quit: {e}");
        unmark_installing(app);
    }
}

#[tauri::command]
#[specta::specta]
pub fn app_update_status(state: State<'_, AppUpdate>) -> AppUpdateStatus {
    state.status.locked().clone()
}

/// Check now (Settings > About opened).
#[tauri::command]
#[specta::specta]
pub fn app_update_check(app: AppHandle) {
    if enabled() {
        check(&app);
    }
}

/// The user used the app (any window; sent at most once a minute).
#[tauri::command]
#[specta::specta]
pub fn app_user_active(state: State<'_, AppUpdate>) {
    *state.last_active.locked() = Instant::now();
}

/// Whether an alert is on: a ready update then waits for the user (unless
/// this version is no longer served).
#[tauri::command]
#[specta::specta]
pub fn app_set_alerts_active(active: bool, state: State<'_, AppUpdate>) {
    state.alerts_active.store(active, Ordering::Relaxed);
}

/// The user closed the "could not be installed" notice.
#[tauri::command]
#[specta::specta]
pub fn app_update_dismiss_install_failure(app: AppHandle) {
    let update = app.state::<AppUpdate>();
    *update.install_failed.locked() = None;
    let status = {
        let mut st = update.status.locked();
        st.install_failed = None;
        st.clone()
    };
    let _ = status.emit(&app);
}

/// A window has written its pending settings (answer to BeforeExit).
#[tauri::command]
#[specta::specta]
pub fn app_settings_flushed(window: tauri::WebviewWindow, state: State<'_, AppUpdate>) {
    state.flushed.locked().insert(window.label().to_string());
    state.flushed_notify.notify_waiters();
}

/// "Relaunch to update": save everything, install, restart. On Windows the
/// installer closes this process and starts the new version itself.
#[tauri::command]
#[specta::specta]
pub async fn app_update_install(app: AppHandle) -> Result<(), String> {
    install_now(&app).await
}

/// Before the app exits: every window writes its pending settings (up to
/// FLUSH_TIMEOUT), then the settings store and the window session go to disk.
pub async fn save_before_exit(app: &AppHandle, update: Option<String>) {
    let state = app.state::<AppUpdate>();
    let windows: HashSet<String> = app.webview_windows().into_keys().collect();
    state.flushed.locked().clear();
    let _ = BeforeExit { update }.emit(app);
    let all_flushed = async {
        loop {
            let notified = state.flushed_notify.notified();
            if windows.is_subset(&state.flushed.locked()) {
                return;
            }
            notified.await;
        }
    };
    if tokio::time::timeout(FLUSH_TIMEOUT, all_flushed).await.is_err() {
        eprintln!("[app] not every window confirmed its settings write; exiting anyway");
    }
    if let Some(store) = app.get_store(STORE_FILE) {
        if let Err(e) = store.save() {
            eprintln!("[app] store save failed: {e}");
        }
    }
    crate::window_session::save(app);
}

/// Save everything, install the ready update, start the new version.
async fn install_now(app: &AppHandle) -> Result<(), String> {
    let app = app.clone();
    let state = app.state::<AppUpdate>();
    let (update, bytes) = {
        let mut st = state.status.locked();
        if st.state != UpdateState::ReadyToInstall {
            return Err("no update is ready to install".into());
        }
        let Some(ready) = state.ready.locked().take() else {
            return Err("no update is ready to install".into());
        };
        st.state = UpdateState::Installing;
        ready
    };
    let version = update.version.clone();
    // Installing again: the notice of the last attempt goes.
    *state.install_failed.locked() = None;
    let required = state.required.load(Ordering::Relaxed);
    let disabled = state.disabled.locked().clone();
    let _ = AppUpdateStatus { state: UpdateState::Installing, version: Some(version.clone()), update_required: required, disabled, error: None, install_failed: None }.emit(&app);

    // 1-2. Every window's pending settings, the settings store and the window session to disk.
    save_before_exit(&app, Some(version.clone())).await;

    // 3. Install. Windows: runs the installer and exits. macOS: replaces the app bundle.
    // Linux: replaces the AppImage, or waits for the password prompt of `rpm -U` / `dpkg -i`
    // (off the async threads).
    mark_installing(&app, &version);
    let (update, bytes, installed) = tauri::async_runtime::spawn_blocking(move || {
        let installed = install(&update, &bytes);
        (update, bytes, installed)
    })
    .await
    .map_err(|e| e.to_string())?;
    if let Err(e) = installed {
        unmark_installing(&app);
        *state.ready.locked() = Some((update, bytes));
        let failed = match e {
            // The user closed the password prompt: the update stays ready, nothing to report.
            InstallError::Dismissed => None,
            InstallError::Failed(e) => {
                eprintln!("[app-update] install {version}: {e}");
                *state.install_failed.locked() = Some(version.clone());
                Some(e)
            }
        };
        set_status(&app, UpdateState::ReadyToInstall, Some(version));
        return failed.map_or(Ok(()), Err);
    }
    if std::env::var_os("APPIMAGE").is_some() {
        state.relaunch.store(true, Ordering::Relaxed);
        app.exit(0);
        return Ok(());
    }
    app.restart();
}

#[derive(Debug, PartialEq, Eq)]
enum InstallError {
    /// The user closed the password prompt.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))]
    Dismissed,
    Failed(String),
}

fn install(update: &Update, bytes: &[u8]) -> Result<(), InstallError> {
    #[cfg(target_os = "linux")]
    if let Some(package) = tauri::utils::platform::bundle_type().as_ref().and_then(package_install) {
        return install_package(package, bytes);
    }
    update.install(bytes).map_err(|e| InstallError::Failed(e.to_string()))
}

/// The file extension of a system package and the command that installs it.
///
/// `--nosignature`: rpm 6 (Fedora) refuses a package without an OpenPGP signature of a key the
/// computer knows, which ours has not. The download was checked against the app's own key (`verify`).
#[cfg(target_os = "linux")]
fn package_install(bundle: &tauri::utils::config::BundleType) -> Option<(&'static str, &'static [&'static str])> {
    use tauri::utils::config::BundleType;
    match bundle {
        BundleType::Rpm => Some(("rpm", &["rpm", "-U", "--nosignature"])),
        BundleType::Deb => Some(("deb", &["dpkg", "-i"])),
        _ => None,
    }
}

/// Install a .deb or .rpm behind the system's password prompt. Not the updater plugin's install: when
/// the package manager fails or the user closes the prompt, it asks for the password again in a box of its own.
#[cfg(target_os = "linux")]
fn install_package((extension, command): (&str, &[&str]), bytes: &[u8]) -> Result<(), InstallError> {
    let failed = |e: std::io::Error| InstallError::Failed(e.to_string());
    let dir = tempfile::Builder::new().prefix("opentrader-update-").tempdir().map_err(failed)?;
    let package = dir.path().join(format!("OpenTrader.{extension}"));
    std::fs::write(&package, bytes).map_err(failed)?;
    let output = std::process::Command::new("pkexec")
        .args(command)
        .arg(&package)
        .stdin(std::process::Stdio::null())
        .output()
        .map_err(|e| InstallError::Failed(format!("pkexec: {e}")))?;
    pkexec_result(output.status.code(), &String::from_utf8_lossy(&output.stderr))
}

/// pkexec ends with the command's own exit code, or 126 when the user closed the prompt.
#[cfg(target_os = "linux")]
fn pkexec_result(code: Option<i32>, stderr: &str) -> Result<(), InstallError> {
    match code {
        Some(0) => Ok(()),
        Some(126) => Err(InstallError::Dismissed),
        Some(code) => Err(InstallError::Failed(format!("exit code {code}: {}", stderr.trim()))),
        None => Err(InstallError::Failed(format!("stopped: {}", stderr.trim()))),
    }
}

/// Last thing before the process ends: the replaced AppImage starts (after "Relaunch to update").
/// Not the framework's restart: it would hand the new version this one's environment, where the
/// AppImage's start script put the paths of this version's mount (libraries, data, plugins). The
/// new version then read files from the old mount and kept it, and the paths piled up at each update.
pub fn relaunch_if_asked(app: &AppHandle) {
    let asked = app.try_state::<AppUpdate>().is_some_and(|s| s.relaunch.load(Ordering::Relaxed));
    let Some(appimage) = std::env::var_os("APPIMAGE").filter(|_| asked) else {
        return;
    };
    let mut cmd = std::process::Command::new(&appimage);
    cmd.args(std::env::args_os().skip(1));
    if let Some(dir) = std::env::var_os("APPDIR") {
        for (key, value) in std::env::vars_os() {
            let kept = without_dir(value.as_encoded_bytes(), dir.as_encoded_bytes());
            if kept.len() != value.len() {
                match kept.is_empty() {
                    true => cmd.env_remove(&key),
                    // SAFETY: parts of a value from this process's environment.
                    false => cmd.env(&key, unsafe { std::ffi::OsString::from_encoded_bytes_unchecked(kept) }),
                };
            }
        }
    }
    // The folder the user started the app from (the start script moves into the mount).
    if let Some(owd) = std::env::var_os("OWD") {
        cmd.current_dir(&owd).env("PWD", &owd);
    }
    for key in ["APPDIR", "APPIMAGE", "ARGV0", "OWD"] {
        cmd.env_remove(key);
    }
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: one system call between fork and exec. The AppImage runtime hands its program a
        // handle on its mount; passed on, it kept the old mount alive until the new version quit.
        unsafe {
            cmd.pre_exec(|| {
                libc::syscall(libc::SYS_close_range, 3u32, u32::MAX, libc::CLOSE_RANGE_CLOEXEC);
                Ok(())
            });
        }
    }
    if let Err(e) = cmd.spawn() {
        eprintln!("[app-update] start {}: {e}", appimage.to_string_lossy());
    }
}

/// A `:`-separated value without its parts under `dir` (all of it when it is one such path).
fn without_dir(value: &[u8], dir: &[u8]) -> Vec<u8> {
    let under = |part: &[u8]| part.starts_with(dir) && matches!(part.get(dir.len()), None | Some(b'/'));
    let parts: Vec<&[u8]> = value.split(|b| *b == b':').filter(|p| !under(p)).collect();
    if parts.len() == value.split(|b| *b == b':').count() {
        return value.to_vec();
    }
    parts.join(&b':')
}

#[tauri::command]
#[specta::specta]
pub fn app_build_info(app: AppHandle) -> BuildInfo {
    BuildInfo {
        version: app.package_info().version.to_string(),
        build_date: env!("OPENTRADER_BUILD_DATE").to_string(),
        updates: updates_itself(),
    }
}

/// The computer, for a bug report (Settings > About > Copy diagnostic info): what a performance or display problem
/// depends on and the browser engine's user agent does not tell (Windows 11 reads as 10, macOS as 10.15).
#[derive(Clone, Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    /// "Windows 11 Pro (kernel 26200)", "macOS 15.1 Sequoia (kernel 24.1.0)"…
    pub os: String,
    pub arch: String,
    pub cpu: String,
    pub threads: u32,
    pub memory_gb: f64,
    /// The system web view's version (WebView2, WebKit).
    pub webview: String,
}

#[tauri::command]
#[specta::specta]
pub async fn app_system_info() -> SystemInfo {
    tauri::async_runtime::spawn_blocking(|| {
        let mut sys = sysinfo::System::new();
        sys.refresh_memory();
        sys.refresh_cpu_list(sysinfo::CpuRefreshKind::nothing());
        SystemInfo {
            // The kernel build tells Windows releases apart ("Windows 11 Pro" alone does not).
            os: match (sysinfo::System::long_os_version(), sysinfo::System::kernel_version()) {
                (Some(os), Some(kernel)) => format!("{os} (kernel {kernel})"),
                (Some(os), None) => os,
                _ => std::env::consts::OS.to_string(),
            },
            arch: std::env::consts::ARCH.to_string(),
            cpu: sys.cpus().first().map(|c| c.brand().trim().to_string()).unwrap_or_default(),
            threads: sys.cpus().len() as u32,
            memory_gb: (sys.total_memory() as f64 / 1e9 * 10.0).round() / 10.0,
            webview: tauri::webview_version().unwrap_or_default(),
        }
    })
    .await
    .unwrap_or_else(|_| SystemInfo {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        cpu: String::new(),
        threads: 0,
        memory_gb: 0.0,
        webview: String::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const H: Duration = Duration::from_secs(60 * 60);

    fn due(waited: Duration, idle: Duration, alerts: bool, required: bool) -> bool {
        let now = Instant::now() + 30 * 24 * H;
        let update = AppUpdate::default();
        update.status.locked().state = UpdateState::ReadyToInstall;
        *update.ready_since.locked() = Some(("9.9.9".into(), now - waited));
        *update.last_active.locked() = now - idle;
        update.alerts_active.store(alerts, Ordering::Relaxed);
        update.required.store(required, Ordering::Relaxed);
        idle_install_due(&update, now)
    }

    #[test]
    fn installs_when_idle_after_the_wait_with_no_alert() {
        assert!(due(73 * H, 3 * H, false, false));
        assert!(!due(71 * H, 3 * H, false, false), "not waited long enough");
        assert!(!due(73 * H, H, false, false), "used an hour ago");
        assert!(!due(73 * H, 3 * H, true, false), "an alert is on");
    }

    #[test]
    fn a_version_no_longer_served_only_waits_for_idle() {
        assert!(due(Duration::ZERO, 3 * H, true, true));
        assert!(!due(Duration::ZERO, H, true, true));
    }

    /// The updater plugin has its own HTTP client: it must speak SOCKS5 to a
    /// SOCKS5 proxy like the rest of the app, not send it HTTP (#399).
    #[tokio::test]
    async fn the_updater_client_speaks_socks5_to_a_socks5_proxy() {
        use tokio::io::AsyncReadExt;
        let _ = rustls::crypto::ring::default_provider().install_default();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        // The scheme opentrader_core::net gives a SOCKS5 proxy (its tests check it).
        let proxy = reqwest_updater::Proxy::all(format!("socks5h://127.0.0.1:{port}")).unwrap();
        let client = reqwest_updater::Client::builder().proxy(proxy).build().unwrap();
        let request = tokio::spawn(async move { client.get("http://updates.example/latest.json").send().await });
        // Without SOCKS support the client ignores the proxy: nothing comes.
        let (mut conn, _) = tokio::time::timeout(Duration::from_secs(10), listener.accept())
            .await
            .expect("the updater's HTTP client did not go through the SOCKS5 proxy")
            .unwrap();
        let mut first = [0u8; 1];
        conn.read_exact(&mut first).await.unwrap();
        request.abort();
        assert_eq!(first[0], 5, "the updater's HTTP client did not greet the proxy in SOCKS5");
    }

    /// An HTTP server sending `chunks` parts, one every `every`, then nothing more on the open connection; its URL.
    async fn slow_server(chunks: usize, total: usize, every: Duration) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://127.0.0.1:{}/app.bin", listener.local_addr().unwrap().port());
        tokio::spawn(async move {
            let (mut conn, _) = listener.accept().await.unwrap();
            let _ = conn.read(&mut [0u8; 4096]).await;
            if total > 0 {
                conn.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {total}\r\n\r\n").as_bytes()).await.unwrap();
            }
            for _ in 0..chunks {
                tokio::time::sleep(every).await;
                conn.write_all(b"x").await.unwrap();
            }
            tokio::time::sleep(Duration::from_secs(60)).await;
        });
        url
    }

    /// A check or a download on a stalled connection ends with a timeout; one that is only slow goes on.
    #[tokio::test]
    async fn the_updater_client_gives_up_on_a_stall_not_on_a_slow_download() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let stall = Duration::from_millis(500);
        let get = |url: String| async move {
            let client = without_stalls(reqwest_updater::Client::builder().no_proxy(), stall).build().unwrap();
            let read = async { client.get(url).send().await?.bytes().await };
            tokio::time::timeout(Duration::from_secs(10), read).await.expect("the request never ended")
        };
        let ms = Duration::from_millis;
        assert!(get(slow_server(0, 0, ms(0)).await).await.unwrap_err().is_timeout(), "no answer at all");
        assert!(get(slow_server(3, 10, ms(10)).await).await.unwrap_err().is_timeout(), "stopped part way");
        assert_eq!(get(slow_server(10, 10, ms(150)).await).await.unwrap().len(), 10, "1.5 s in all, never 0.5 s without a byte");
    }

    #[test]
    fn an_install_did_not_take_when_the_app_is_still_older() {
        let running = semver::Version::parse("0.5.5").unwrap();
        assert!(install_did_not_take("0.5.6", &running));
        assert!(!install_did_not_take("0.5.5", &running), "installed");
        assert!(!install_did_not_take("0.5.4", &running), "a newer copy installed by hand");
        assert!(!install_did_not_take("", &running));
    }

    /// The updater reads the changed config as a shown msiexec install (#443), from the app's own config.
    #[test]
    fn an_msi_copy_shows_its_installer() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let mut updater = conf["plugins"]["updater"].clone();
        let mode = |u: &serde_json::Value| {
            let c: tauri_plugin_updater::Config = serde_json::from_value(u.clone()).unwrap();
            c.windows.unwrap_or_default().install_mode.msiexec_args()
        };
        assert_eq!(mode(&updater), ["/quiet"]);
        show_installer(&mut updater);
        assert_eq!(mode(&updater), ["/passive"]);
    }

    /// rpm 6 refuses our packages without `--nosignature`, and closing the password prompt is no failure.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_system_package_installs_behind_one_prompt() {
        use tauri::utils::config::BundleType;
        assert_eq!(package_install(&BundleType::Rpm), Some(("rpm", &["rpm", "-U", "--nosignature"][..])));
        assert_eq!(package_install(&BundleType::Deb), Some(("deb", &["dpkg", "-i"][..])));
        assert_eq!(package_install(&BundleType::AppImage), None);
        assert_eq!(pkexec_result(Some(0), ""), Ok(()));
        assert_eq!(pkexec_result(Some(126), "Request dismissed"), Err(InstallError::Dismissed));
        assert_eq!(pkexec_result(Some(1), "no signature\n"), Err(InstallError::Failed("exit code 1: no signature".into())));
    }

    #[test]
    fn the_relaunch_drops_the_old_mount_paths() {
        let dir = b"/tmp/.mount_OpenTrAbc";
        assert_eq!(without_dir(b"/tmp/.mount_OpenTrAbc/usr/bin/:/usr/bin:/bin", dir), b"/usr/bin:/bin");
        assert_eq!(without_dir(b"/tmp/.mount_OpenTrAbc/usr/share/glib-2.0/schemas", dir), b"");
        assert_eq!(without_dir(b"/usr/share::/home/me/.local/share", dir), b"/usr/share::/home/me/.local/share");
        // Another mount whose name starts the same stays.
        assert_eq!(without_dir(b"/tmp/.mount_OpenTrAbcd/usr/lib:/usr/lib", dir), b"/tmp/.mount_OpenTrAbcd/usr/lib:/usr/lib");
        // Trailing separators are kept as written.
        assert_eq!(without_dir(b"/tmp/.mount_OpenTrAbc/usr/share/perl5/:/opt/perl:", dir), b"/opt/perl:");
    }

    #[test]
    fn a_failed_check_keeps_an_update_that_is_ready() {
        let error = UpdateError { reason: UpdateFailure::Connection, detail: "offline".into() };
        assert_eq!(after_failure(Some("9.9.9".into()), error.clone()), (UpdateState::ReadyToInstall, Some("9.9.9".into()), None));
        assert_eq!(after_failure(None, error.clone()), (UpdateState::Error, None, Some(error)));
    }

    #[test]
    fn nothing_without_a_ready_update() {
        let now = Instant::now() + 30 * 24 * H;
        let update = AppUpdate::default();
        *update.last_active.locked() = now - 3 * H;
        update.required.store(true, Ordering::Relaxed);
        assert!(!idle_install_due(&update, now));
    }
}
