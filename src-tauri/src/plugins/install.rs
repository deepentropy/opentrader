//! A plugin's package on this computer: installed or updated from the catalog or from a file, the files its
//! installation steps copy elsewhere, and its removal.
use super::package::{self, CatalogEntry};
use super::process::stop_process;
use super::{apply, changed, data_dir, forget_secret, installed_manifest, log, new_token, plugins_dir, secret_keys, status, update_plugin};
use super::{PluginRemoved, Plugins, PluginsStatus, FILE};
use crate::store;
use opentrader_core::plugins::manifest::{self, Manifest, Runtime};
use opentrader_core::sync::LockExt;
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

const CATALOG_URL: &str = "https://raw.githubusercontent.com/deepentropy/opentrader/main/plugins/catalog.json";

/// A package chosen by hand, before it is installed.
#[derive(Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PackagePreview {
    pub path: String,
    pub manifest: Manifest,
    pub verified: bool,
    /// The installed version it replaces.
    pub replaces: Option<String>,
}

/// Install a package (zip bytes): unpacked into the plugin's folder, kept enabled when it was, with a token.
fn install(app: &AppHandle, bytes: &[u8], verified: bool) -> Result<Manifest, String> {
    let m = package::read_manifest(bytes)?;
    if !m.supported_here() {
        return Err(format!("{} does not run on this computer", m.name));
    }
    let dir = plugins_dir(app)?.join(&m.id);
    // A running program holds its files: stop it while they are replaced.
    stop_process(app, &m.id);
    // The program takes a moment to exit and let go of its files: an update tried at once found them in use.
    let mut unpacked = package::unpack(bytes, &dir);
    for _ in 0..20 {
        if unpacked.is_ok() {
            break;
        }
        std::thread::sleep(Duration::from_millis(250));
        unpacked = package::unpack(bytes, &dir);
    }
    unpacked?;
    let state = app.state::<Plugins>();
    // An update refreshes the files its installation copied elsewhere (same names, same folders).
    let copied = state.config.locked().plugins.get(&m.id).map(|p| p.copied.clone()).unwrap_or_default();
    for target in copied {
        let target = PathBuf::from(target);
        let name = target.file_name().map(|n| n.to_os_string());
        let step = m.install.iter().find(|s| Path::new(&s.copy).file_name().map(|n| n.to_os_string()) == name);
        if let Some(step) = step {
            if let Err(e) = std::fs::copy(dir.join(&step.copy), &target) {
                log(app, &m.id, format!("Could not update {}: {e}", target.display()));
            }
        }
    }
    let config = {
        let mut c = state.config.locked();
        let p = c.plugins.entry(m.id.clone()).or_default();
        if p.token.is_empty() {
            p.token = new_token()?;
        }
        p.verified = verified;
        c.clone()
    };
    store::save_config(app, FILE, &config)?;
    log(app, &m.id, format!("Installed version {}{}", m.version, if verified { "" } else { " (unverified)" }));
    apply(app);
    Ok(m)
}

fn verified(app: &AppHandle, bytes: &[u8], signature: Option<&str>) -> bool {
    signature.is_some_and(|s| crate::app_update::verify(app, bytes, s).is_ok())
}

static CLIENT: opentrader_core::net::SharedClient =
    opentrader_core::net::SharedClient::new(|b| b.connect_timeout(Duration::from_secs(20)).timeout(Duration::from_secs(300)));

async fn download(url: &str) -> Result<Vec<u8>, String> {
    let res = CLIENT.get().get(url).send().await.map_err(|e| format!("Download failed: {e}"))?;
    if !res.status().is_success() {
        return Err(format!("Download failed: HTTP {}", res.status().as_u16()));
    }
    res.bytes().await.map(|b| b.to_vec()).map_err(|e| format!("Download failed: {e}"))
}

/// The catalog's plugins.
#[tauri::command]
#[specta::specta]
pub async fn plugin_catalog() -> Result<Vec<CatalogEntry>, String> {
    let bytes = download(CATALOG_URL).await?;
    package::parse_catalog(&bytes)
}

/// Install (or update) a plugin of the catalog: its package must match the catalog's checksum and signature.
#[tauri::command]
#[specta::specta]
pub async fn plugin_install_catalog(app: AppHandle, id: String) -> Result<PluginsStatus, String> {
    let entry = package::parse_catalog(&download(CATALOG_URL).await?)?
        .into_iter()
        .find(|e| e.id == id)
        .ok_or_else(|| format!("{id} is not in the catalog"))?;
    let bytes = download(&entry.url).await?;
    if package::sha256(&bytes) != entry.sha256.to_lowercase() {
        return Err("The downloaded package is not the published one (checksum)".into());
    }
    if !verified(&app, &bytes, Some(&entry.signature)) {
        return Err("The downloaded package's signature does not check".into());
    }
    let m = tauri::async_runtime::spawn_blocking({
        let app = app.clone();
        move || install(&app, &bytes, true)
    })
    .await
    .map_err(|e| e.to_string())??;
    if m.id != id {
        return Err(format!("The catalog's package for {id} is {}", m.id));
    }
    Ok(status(&app))
}

/// Choose a package file; nothing is installed yet.
#[tauri::command]
#[specta::specta]
pub async fn plugin_pick_file(app: AppHandle) -> Result<Option<PackagePreview>, String> {
    use tauri_plugin_dialog::DialogExt as _;
    let dialog = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        dialog.dialog().file().set_title("Plugin package").add_filter("Plugin package", &["zip"]).blocking_pick_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(picked) = picked else { return Ok(None) };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    let (bytes, signature) = package::read_file(&path)?;
    let manifest = package::read_manifest(&bytes)?;
    let replaces = installed_manifest(&app, &manifest.id).map(|m| m.version);
    Ok(Some(PackagePreview {
        path: path.to_string_lossy().into_owned(),
        verified: verified(&app, &bytes, signature.as_deref()),
        manifest,
        replaces,
    }))
}

/// Install the package file chosen with `plugin_pick_file` (the user accepted it).
#[tauri::command]
#[specta::specta]
pub async fn plugin_install_file(app: AppHandle, path: String) -> Result<PluginsStatus, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (bytes, signature) = package::read_file(Path::new(&path))?;
        let ok = verified(&handle, &bytes, signature.as_deref());
        install(&handle, &bytes, ok)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(status(&app))
}

/// Remove the plugin: its program stops, its folder, connection file and copied files are deleted.
#[tauri::command]
#[specta::specta]
pub async fn plugin_remove(app: AppHandle, id: String) -> Result<PluginsStatus, String> {
    let m = installed_manifest(&app, &id).ok_or_else(|| format!("{id} is not installed"))?;
    stop_process(&app, &id);
    let state = app.state::<Plugins>();
    state.hub.disconnect(&id);
    let removed = state.config.locked().plugins.remove(&id);
    if let Runtime::External { connection_file: Some(t) } = &m.runtime {
        if let Some(p) = manifest::expand(t) {
            let _ = std::fs::remove_file(p);
        }
    }
    for f in removed.map(|p| p.copied).unwrap_or_default() {
        let _ = std::fs::remove_file(f);
    }
    for key in secret_keys(&m) {
        let _ = forget_secret(&app, &id, &key);
    }
    if let Ok(data) = data_dir(&app, &id) {
        let _ = std::fs::remove_dir_all(data);
    }
    let dir = plugins_dir(&app)?.join(&id);
    // The program may take a moment to let go of its files.
    let mut last = Ok(());
    for _ in 0..20 {
        last = std::fs::remove_dir_all(&dir);
        if last.is_ok() || !dir.exists() {
            last = Ok(());
            break;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    let config = state.config.locked().clone();
    store::save_config(&app, FILE, &config)?;
    state.logs.locked().remove(&id);
    apply(&app);
    let _ = PluginRemoved { plugin: id.clone() }.emit(&app);
    last.map_err(|e| format!("The plugin's folder could not be deleted: {e}"))?;
    Ok(status(&app))
}

/// The folders installation step `step` suggests (its template's matches).
#[tauri::command]
#[specta::specta]
pub fn plugin_folder_candidates(app: AppHandle, id: String, step: u32) -> Result<Vec<String>, String> {
    let m = installed_manifest(&app, &id).ok_or_else(|| format!("{id} is not installed"))?;
    let s = m.install.get(step as usize).ok_or("no such installation step")?;
    Ok(s.to.suggest.as_deref().map(manifest::candidates).unwrap_or_default().into_iter().map(|p| p.to_string_lossy().into_owned()).collect())
}

#[tauri::command]
#[specta::specta]
pub async fn plugin_pick_folder(app: AppHandle, title: String) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt as _;
    let picked = tauri::async_runtime::spawn_blocking(move || app.dialog().file().set_title(title).blocking_pick_folder())
        .await
        .map_err(|e| e.to_string())?;
    match picked {
        Some(p) => Ok(Some(p.into_path().map_err(|e| e.to_string())?.to_string_lossy().into_owned())),
        None => Ok(None),
    }
}

/// Run installation step `step`: copy its file into each folder (which must end as the step expects).
#[tauri::command]
#[specta::specta]
pub fn plugin_copy_files(app: AppHandle, id: String, step: u32, folders: Vec<String>) -> Result<PluginsStatus, String> {
    let m = installed_manifest(&app, &id).ok_or_else(|| format!("{id} is not installed"))?;
    let s = m.install.get(step as usize).ok_or("no such installation step")?;
    let source = plugins_dir(&app)?.join(&id).join(&s.copy);
    let name = source.file_name().ok_or("bad file")?.to_owned();
    let mut copied = Vec::new();
    for folder in &folders {
        let folder = Path::new(folder);
        if let Some(expect) = &s.to.expect {
            if !manifest::folder_matches(folder, expect) {
                return Err(format!("{} is not a {expect} folder", folder.display()));
            }
        }
        let target = folder.join(&name);
        std::fs::copy(&source, &target).map_err(|e| format!("Could not copy to {}: {e}", folder.display()))?;
        log(&app, &id, format!("Copied {} to {}", s.copy, folder.display()));
        copied.push(target.to_string_lossy().into_owned());
    }
    update_plugin(&app, &id, |p| {
        for c in copied {
            if !p.copied.contains(&c) {
                p.copied.push(c);
            }
        }
    })?;
    changed(&app);
    Ok(status(&app))
}
