/*
 * Screener commands. `screener_open` / `screener_close` start and stop the
 * market table per panel (owner = "<window label>:screener"); scans run
 * on the in-memory table (see `screener/`). The bodies are shared with the
 * web server (`opentrader_core::commands`).
 */
use crate::screener::fields::FieldInfo;
use crate::screener::progress::ScreenerProgress;
use crate::screener::scan::{ScanRequest, ScanResult};
use crate::screener::{Screener, ScreenerStatus};
use opentrader_core::commands as core;
use opentrader_core::host::HostRef;
use tauri::State;

#[tauri::command]
#[specta::specta]
pub async fn screener_open(
    host: State<'_, HostRef>,
    screener: State<'_, Screener>,
    owner: String,
) -> Result<ScreenerStatus, String> {
    Ok(screener.open(host.inner().clone(), owner))
}

#[tauri::command]
#[specta::specta]
pub async fn screener_close(screener: State<'_, Screener>, owner: String) -> Result<(), String> {
    screener.close(&owner);
    Ok(())
}

/// Filter, sort and page the current table (the reference app `/scan` grammar).
#[tauri::command]
#[specta::specta]
pub async fn screener_scan(screener: State<'_, Screener>, req: ScanRequest) -> Result<ScanResult, String> {
    let screener = screener.inner().clone();
    computed(move || core::screener_scan(&screener, &req)).await
}

/// Run `work` over the whole table off the async threads: the other commands and the live events go through them
/// while it runs.
async fn computed<T: Send + 'static>(work: impl FnOnce() -> opentrader_core::error::Result<T> + Send + 'static) -> Result<T, String> {
    Ok(tauri::async_runtime::spawn_blocking(work).await.map_err(|e| e.to_string())??)
}

/// Download progress of what the next complete table waits on (the loading wheel).
#[tauri::command]
#[specta::specta]
pub async fn screener_progress(screener: State<'_, Screener>) -> Result<ScreenerProgress, String> {
    Ok(core::screener_progress(&screener))
}

/// The field ids a scan accepts, and whether their source is loaded.
#[tauri::command]
#[specta::specta]
pub async fn screener_fields(screener: State<'_, Screener>) -> Result<Vec<FieldInfo>, String> {
    Ok(core::screener_fields(&screener))
}

/// Ask for custom moving-average / RSI lengths ("EMA137", "SMA150", "RSI21"): they join the field catalog and the
/// scans from the table's next update. Returns the ids accepted.
#[tauri::command]
#[specta::specta]
pub async fn screener_custom_fields(screener: State<'_, Screener>, ids: Vec<String>) -> Result<Vec<String>, String> {
    Ok(screener.request_custom(ids))
}

/// Distinct values of a text field (sector, industry, type, exchange) in the
/// current table, sorted: the options of the checkbox filters.
#[tauri::command]
#[specta::specta]
pub async fn screener_values(screener: State<'_, Screener>, field: String) -> Result<Vec<String>, String> {
    let screener = screener.inner().clone();
    computed(move || core::screener_values(&screener, &field)).await
}

#[cfg(test)]
mod tests {
    use super::computed;
    use opentrader_core::error::Error;

    #[tokio::test]
    async fn computed_work_runs_on_another_thread_and_keeps_its_answer() {
        let here = std::thread::current().id();
        assert_eq!(computed(move || Ok(std::thread::current().id() != here)).await, Ok(true));
        let failed: Result<(), String> = computed(|| Err(Error::invalid("unknown field: x"))).await;
        assert_eq!(failed, Err("unknown field: x".to_string()));
    }
}
