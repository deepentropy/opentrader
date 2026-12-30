/*
 * Where the app's own settings are kept on this computer: a JSON file per feature in the app's config folder, and
 * the secrets (a password, a session token) in the system's encrypted credential store (Credential Manager, Keychain,
 * Secret Service), never in those files.
 */
use opentrader_core::files;
use opentrader_core::sync::LockExt;
use serde::de::DeserializeOwned;
use serde::Serialize;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

/// The settings saved in `file` of the config folder; their defaults when it is missing or does not read.
pub fn config<T: DeserializeOwned + Default>(app: &AppHandle, file: &str) -> T {
    app.path().app_config_dir().map(|d| files::load_or_default(&d.join(file))).unwrap_or_default()
}

pub fn save_config<T: Serialize>(app: &AppHandle, file: &str, config: &T) -> Result<(), String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    files::save_json(&dir.join(file), config).map_err(|e| e.to_string())
}

/// Runs a call to the credential store on a thread of its own: on Linux the store's client starts an async runtime to
/// wait for its answer, which panics on a thread that already runs one (every async command's).
fn off_runtime<T: Send>(call: impl FnOnce() -> T + Send) -> T {
    std::thread::scope(|threads| threads.spawn(call).join()).unwrap_or_else(|panic| std::panic::resume_unwind(panic))
}

/// One secret of the app in the credential store, under the app's identifier.
pub struct Secret {
    service: String,
    account: String,
    /// Where the value lasts until the app closes when the store can't keep it; none: it is lost then.
    unsaved: Option<&'static Mutex<Option<String>>>,
}

impl Secret {
    pub fn new(app: &AppHandle, account: impl Into<String>) -> Secret {
        Secret { service: app.config().identifier.clone(), account: account.into(), unsaved: None }
    }

    /// A value the store refuses is kept in `slot` for this session.
    pub fn kept_in(self, slot: &'static Mutex<Option<String>>) -> Secret {
        Secret { unsaved: Some(slot), ..self }
    }

    fn entry(&self) -> keyring::Result<keyring::Entry> {
        keyring::Entry::new(&self.service, &self.account)
    }

    /// The value the store refused in this session, if any.
    pub fn unsaved(&self) -> Option<String> {
        self.unsaved.and_then(|slot| slot.locked().clone())
    }

    /// The saved value (this session's first); None when there is none.
    pub fn get(&self) -> keyring::Result<Option<String>> {
        if let Some(value) = self.unsaved() {
            return Ok(Some(value));
        }
        match off_runtime(|| self.entry()?.get_password()) {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e),
        }
    }

    /// Saves `value`; an empty one removes the entry. An error: the store refused, and the value lasts until the app
    /// closes when the secret has a slot for it.
    pub fn set(&self, value: &str) -> keyring::Result<()> {
        let stored =
            if value.is_empty() { self.remove() } else { off_runtime(|| self.entry()?.set_password(value)) };
        if let Some(slot) = self.unsaved {
            *slot.locked() = stored.is_err().then(|| value.to_string());
        }
        stored
    }

    /// Removes the value, this session's too. Already gone is no error.
    pub fn forget(&self) -> keyring::Result<()> {
        if let Some(slot) = self.unsaved {
            *slot.locked() = None;
        }
        self.remove()
    }

    fn remove(&self) -> keyring::Result<()> {
        match off_runtime(|| self.entry()?.delete_credential()) {
            Err(keyring::Error::NoEntry) => Ok(()),
            other => other,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What the store's client does on Linux: block on a runtime of its own.
    fn waits_on_a_runtime() -> u8 {
        tokio::runtime::Builder::new_current_thread().build().unwrap().block_on(async { 7 })
    }

    #[test]
    fn the_store_is_called_from_an_async_command() {
        let runtime = tokio::runtime::Builder::new_multi_thread().worker_threads(1).build().unwrap();
        let read = runtime.block_on(async { tokio::spawn(async { off_runtime(waits_on_a_runtime) }).await });
        assert_eq!(read.unwrap(), 7);
    }
}
