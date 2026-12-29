pub mod calendar;
pub mod coalesce;
pub mod daily_archive;
pub mod gateway;
pub mod install_token;
pub mod listings;
pub mod live_quotes;
pub mod market_rest;
pub mod market_stream;
pub mod ny;
pub mod pass;
pub mod provider;
pub mod quote_poll;
pub mod session;
pub mod symbol;
#[cfg(test)]
pub(crate) mod test_gateway;
pub mod ticker_case;
pub mod trading_calendar;
pub mod types;

/// Folder of the disk caches: `OPENTRADER_CACHE_DIR` when set (a server next
/// to a desktop app keeps its own), else `<user cache>/opentrader`.
pub fn cache_root() -> std::path::PathBuf {
    #[cfg(test)]
    if let Some(dir) = test_gateway::cache_root() {
        return dir;
    }
    match std::env::var_os("OPENTRADER_CACHE_DIR") {
        Some(dir) if !dir.is_empty() => dir.into(),
        _ => dirs::cache_dir().unwrap_or_else(std::env::temp_dir).join("opentrader"),
    }
}
