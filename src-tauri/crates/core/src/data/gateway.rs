/*
 * gateway — the one door to market data.
 *
 * Every market-data call (REST and stream) goes through the OpenTrader
 * gateway (`deepentropy/gateway`, a Cloudflare Worker) and its own contract,
 * the "Market API (v2)" of `gateway/doc/README.md`: REST under
 * `/market/v1/`, the stream at `/market/v1/stream`, the screener feed at
 * `/screener/v2/live`. The app depends on that contract only: the gateway
 * holds the upstream credentials and shares one upstream stream connection
 * between all running apps, so users need no key of their own.
 *
 * The token is compiled in from `OPENTRADER_GATEWAY_TOKEN` (`build.rs` takes it
 * from the environment, else from the repo-root `.env`). It is never committed.
 * A build without it reads the same variable at run time (the web server); with
 * neither there is no market data. It is sent as
 * `Authorization: Bearer <token>`, or as the first stream message.
 */
use reqwest::StatusCode;
use std::fmt;
use std::time::Duration;

/// Gateway origin. No trailing slash: the ticker logo URLs of the details
/// answer start with exactly this origin (see `market_rest::fetch_icon`).
pub const BASE: &str = "https://api.opentrader.markets";

/// REST base of the market API: `<MARKET>/<path>?<query>`.
pub const MARKET: &str = "https://api.opentrader.markets/market/v1";

/// The gateway's origin for a call made now: `BASE`. A test answers it from a
/// local listener (`data::test_gateway`).
pub(crate) fn origin() -> String {
    #[cfg(test)]
    if let Some(origin) = crate::data::test_gateway::origin() {
        return origin;
    }
    BASE.to_string()
}

/// `MARKET` at `origin()`.
pub(crate) fn market() -> String {
    format!("{}/market/v1", origin())
}

/// The market stream of the free tier (delayed). The gateway holds the one
/// upstream connection and shares it between the apps.
pub const STREAM_URL: &str = "wss://api.opentrader.markets/market/v1/stream";

/// The real-time stream of subscribed accounts (#252): the same protocol, a
/// pass (`data::pass`) instead of the app token.
pub const STREAM_RT_URL: &str = "wss://api.opentrader.markets/market/v1/stream/rt";

/// The screener's real-time live feed (#253): a subscriber's, with the pass.
pub const SCREENER_LIVE_RT_URL: &str = "wss://api.opentrader.markets/screener/v2/live/rt";

/// The screener's live feed: one full-market table, then its changes every
/// 10 s, polled once by the gateway for every app (`?token=<token>`).
pub const SCREENER_LIVE_URL: &str = "wss://api.opentrader.markets/screener/v2/live";

/// Shown when the build has no token. Surfaces in the UI as the reason a chart
/// failed to load.
pub const NO_TOKEN: &str =
    "No gateway token — set OPENTRADER_GATEWAY_TOKEN when building the app or starting the server";

/// The token the gateway calls send: this install's own (`install_token`),
/// else the shared one. `None` when there is neither. Data calls take
/// `data_token`, which waits for a first registration in flight.
pub fn token() -> Option<&'static str> {
    #[cfg(test)]
    if crate::data::test_gateway::origin().is_some() {
        return Some(crate::data::test_gateway::TOKEN);
    }
    crate::data::install_token::current().or_else(shared_token)
}

/// `token` once the registration in flight (a new install) has ended, so a
/// data call goes with the install's own token (gateway#16).
pub async fn data_token() -> Option<&'static str> {
    crate::data::install_token::settle().await;
    token()
}

/// The shared app token: the compiled-in one, else `OPENTRADER_GATEWAY_TOKEN`
/// from the process environment. `None` when neither is set. It registers the
/// install's own token, and stands in until there is one.
pub fn shared_token() -> Option<&'static str> {
    static RUNTIME: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    option_env!("OPENTRADER_GATEWAY_TOKEN")
        .or_else(|| RUNTIME.get_or_init(|| std::env::var("OPENTRADER_GATEWAY_TOKEN").ok()).as_deref())
        .map(str::trim)
        .filter(|t| !t.is_empty())
}

static CLIENT_NAME: std::sync::OnceLock<&'static str> = std::sync::OnceLock::new();

/// Names this process in `user_agent` (default "OpenTrader"). Set at start,
/// before the first gateway call.
pub fn set_client_name(name: &'static str) {
    let _ = CLIENT_NAME.set(name);
}

/// `<client>/<app version>`, sent with every gateway call and stream: the
/// gateway's request log counts the versions in use from it.
pub fn user_agent() -> String {
    format!("{}/{}", CLIENT_NAME.get().copied().unwrap_or("OpenTrader"), env!("OPENTRADER_APP_VERSION"))
}

fn update_required_flag() -> &'static tokio::sync::watch::Sender<bool> {
    static FLAG: std::sync::OnceLock<tokio::sync::watch::Sender<bool>> = std::sync::OnceLock::new();
    FLAG.get_or_init(|| tokio::sync::watch::channel(false).0)
}

/// Becomes true (for the rest of the run) once the gateway answered that this
/// version is no longer served: the app asks the user to update.
pub fn update_required() -> tokio::sync::watch::Receiver<bool> {
    update_required_flag().subscribe()
}

fn raise_update_required() {
    update_required_flag().send_if_modified(|v| !std::mem::replace(v, true));
}

/// Error codes of the market API (`code` of an error body). Anything else the
/// gateway may add later reads as `Other`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ErrorCode {
    BadRequest,
    Unauthorized,
    NotEntitled,
    NotFound,
    RateLimited,
    /// The gateway no longer serves this version (`MIN_APP_VERSION`).
    UpdateRequired,
    /// The gateway disabled this copy (a revoked install token, gateway#16).
    InstallDisabled,
    UpstreamError,
    UpstreamTimeout,
    Internal,
    Other,
}

impl ErrorCode {
    pub fn parse(code: &str) -> Self {
        match code {
            "BAD_REQUEST" => Self::BadRequest,
            "UNAUTHORIZED" => Self::Unauthorized,
            "NOT_ENTITLED" => Self::NotEntitled,
            "NOT_FOUND" => Self::NotFound,
            "RATE_LIMITED" => Self::RateLimited,
            "UPDATE_REQUIRED" => Self::UpdateRequired,
            "INSTALL_DISABLED" => Self::InstallDisabled,
            "UPSTREAM_ERROR" => Self::UpstreamError,
            "UPSTREAM_TIMEOUT" => Self::UpstreamTimeout,
            "INTERNAL" => Self::Internal,
            _ => Self::Other,
        }
    }

    /// The code of an answer without a readable error body, from its status.
    fn from_status(status: StatusCode) -> Self {
        match status.as_u16() {
            400 => Self::BadRequest,
            401 => Self::Unauthorized,
            403 => Self::NotEntitled,
            404 => Self::NotFound,
            429 => Self::RateLimited,
            426 => Self::UpdateRequired,
            502 => Self::UpstreamError,
            504 => Self::UpstreamTimeout,
            500 => Self::Internal,
            _ => Self::Other,
        }
    }
}

/// A failed gateway call: the error body `{"code","error","ref"}` (or what
/// could be read of it). `Display` is the message the user sees; it carries
/// `ref`, which finds the cause in the gateway log.
#[derive(Debug, Clone)]
pub struct ApiError {
    /// What was asked ("bars", "symbol search"…), to read the message alone.
    pub what: &'static str,
    pub code: ErrorCode,
    /// The code as sent (kept for an unknown one).
    pub code_text: String,
    /// The gateway's message (never upstream text).
    pub message: String,
    pub reference: Option<String>,
    /// `Retry-After` of a `RATE_LIMITED` answer.
    pub retry_after: Option<Duration>,
    /// HTTP status of the error answer; none when there was no answer (the
    /// request failed or was not made).
    pub status: Option<StatusCode>,
}

impl ApiError {
    /// The answer for a symbol that cannot exist, given without asking.
    pub fn unknown_symbol(what: &'static str) -> Self {
        Self {
            what,
            code: ErrorCode::NotFound,
            code_text: "NOT_FOUND".into(),
            message: "unknown symbol".into(),
            reference: None,
            retry_after: None,
            status: None,
        }
    }

    /// The request did not reach the gateway or its answer could not be read.
    pub fn transport(what: &'static str, message: impl Into<String>) -> Self {
        Self {
            what,
            code: ErrorCode::Other,
            code_text: "NETWORK".into(),
            message: message.into(),
            reference: None,
            retry_after: None,
            status: None,
        }
    }

    /// An error answer: its status, headers' `Retry-After` and body. An
    /// `UPDATE_REQUIRED` one also raises `update_required()`, an
    /// `INSTALL_DISABLED` one `install_token::disabled()` (with its code).
    pub fn from_answer(what: &'static str, status: StatusCode, retry_after: Option<Duration>, body: &[u8]) -> Self {
        #[derive(serde::Deserialize)]
        struct Body {
            #[serde(default)]
            code: Option<String>,
            #[serde(default)]
            error: Option<String>,
            #[serde(default, rename = "ref")]
            reference: Option<String>,
            #[serde(default)]
            install: Option<String>,
        }
        let parsed: Option<Body> = serde_json::from_slice(body).ok();
        let code_text = parsed.as_ref().and_then(|b| b.code.clone());
        let code = code_text.as_deref().map_or_else(|| ErrorCode::from_status(status), ErrorCode::parse);
        if code == ErrorCode::UpdateRequired {
            raise_update_required();
        }
        if code == ErrorCode::InstallDisabled {
            crate::data::install_token::mark_disabled(parsed.as_ref().and_then(|b| b.install.as_deref()).unwrap_or(""));
        }
        Self {
            what,
            code,
            code_text: code_text.unwrap_or_else(|| format!("HTTP {}", status.as_u16())),
            message: parsed
                .as_ref()
                .and_then(|b| b.error.clone())
                .unwrap_or_else(|| status.canonical_reason().unwrap_or("error").to_lowercase()),
            reference: parsed.and_then(|b| b.reference),
            retry_after,
            status: Some(status),
        }
    }
}

impl fmt::Display for ApiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {} ({}", self.what, self.message, self.code_text)?;
        if let Some(r) = &self.reference {
            write!(f, ", ref {r}")?;
        }
        write!(f, ")")
    }
}

impl std::error::Error for ApiError {}

impl ApiError {
    /// A failure a later try can get past: the gateway could not be reached,
    /// or was busy or failing. (A build without a token never recovers.)
    pub fn is_transient(&self) -> bool {
        if self.code_text == "NETWORK" {
            return self.message != NO_TOKEN;
        }
        matches!(self.code, ErrorCode::RateLimited | ErrorCode::UpstreamError | ErrorCode::UpstreamTimeout | ErrorCode::Internal)
            || self.code_text.starts_with("HTTP 5")
    }
}

/// Debug builds: the environment variable `var` = `<n>` makes the requests
/// that check it fail as unreachable during the first `n` seconds after the
/// first check (live tests of a server that cannot be reached for one kind
/// of request: `OPENTRADER_TEST_ARCHIVE_DOWN_SECS`,
/// `OPENTRADER_TEST_SYMBOL_HISTORY_DOWN_SECS`).
#[cfg(debug_assertions)]
pub fn test_outage(var: &'static str) -> bool {
    use crate::sync::LockExt;
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    use std::time::Instant;
    static OUTAGES: OnceLock<Mutex<HashMap<&'static str, (Instant, u64)>>> = OnceLock::new();
    let mut outages = OUTAGES.get_or_init(|| Mutex::new(HashMap::new())).locked();
    let (start, secs) = *outages
        .entry(var)
        .or_insert_with(|| (Instant::now(), std::env::var(var).ok().and_then(|v| v.parse().ok()).unwrap_or(0)));
    start.elapsed().as_secs() < secs
}

/// True when `e` is (or wraps) a gateway failure a later try can get past.
pub fn is_transient(e: &anyhow::Error) -> bool {
    e.chain().any(|c| c.downcast_ref::<ApiError>().is_some_and(ApiError::is_transient))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transient_errors_are_the_ones_a_later_try_can_get_past() {
        assert!(ApiError::transport("bars", "request failed: timeout").is_transient());
        assert!(!ApiError::transport("bars", NO_TOKEN).is_transient());
        assert!(ApiError::from_answer("bars", StatusCode::BAD_GATEWAY, None, b"").is_transient());
        assert!(ApiError::from_answer("bars", StatusCode::SERVICE_UNAVAILABLE, None, b"").is_transient());
        assert!(ApiError::from_answer("bars", StatusCode::TOO_MANY_REQUESTS, None, b"").is_transient());
        assert!(!ApiError::from_answer("bars", StatusCode::NOT_FOUND, None, b"").is_transient());
        assert!(!ApiError::from_answer("bars", StatusCode::FORBIDDEN, None, b"").is_transient());
        let wrapped = anyhow::Error::from(ApiError::transport("archive", "request failed")).context("outer");
        assert!(is_transient(&wrapped));
        assert!(!is_transient(&anyhow::anyhow!("archive: columns of different lengths")));
    }

    #[test]
    fn error_body_reads_code_message_and_ref() {
        let e = ApiError::from_answer(
            "bars",
            StatusCode::FORBIDDEN,
            None,
            br#"{"code":"NOT_ENTITLED","error":"this data is not available","ref":"35a8903f"}"#,
        );
        assert_eq!(e.code, ErrorCode::NotEntitled);
        assert_eq!(e.to_string(), "bars: this data is not available (NOT_ENTITLED, ref 35a8903f)");
        // The gateway sends no ref for its own checks (wrong token, bad parameter).
        let e = ApiError::from_answer("bars", StatusCode::UNAUTHORIZED, None, br#"{"code":"UNAUTHORIZED","error":"invalid app token"}"#);
        assert_eq!(e.to_string(), "bars: invalid app token (UNAUTHORIZED)");
    }

    #[test]
    fn unreadable_body_falls_back_on_the_status() {
        let e = ApiError::from_answer("news", StatusCode::TOO_MANY_REQUESTS, Some(Duration::from_secs(3)), b"<html>");
        assert_eq!(e.code, ErrorCode::RateLimited);
        assert_eq!(e.retry_after, Some(Duration::from_secs(3)));
        assert_eq!(e.to_string(), "news: too many requests (HTTP 429)");
        assert_eq!(ErrorCode::parse("SOMETHING_NEW"), ErrorCode::Other);
    }

    #[test]
    fn message_and_code_survive_anyhow() {
        // Commands hand `e.to_string()` to the frontend: the ref must be in it.
        let err: anyhow::Error = ApiError::from_answer("x", StatusCode::NOT_FOUND, None, br#"{"code":"NOT_FOUND","error":"not found","ref":"a1"}"#).into();
        assert_eq!(err.to_string(), "x: not found (NOT_FOUND, ref a1)");
        assert_eq!(err.downcast_ref::<ApiError>().map(|e| e.code), Some(ErrorCode::NotFound));
    }

    #[test]
    fn update_required_answer_raises_the_flag() {
        let flag = update_required();
        let e = ApiError::from_answer("bars", StatusCode::NOT_FOUND, None, br#"{"code":"NOT_FOUND","error":"no"}"#);
        assert_eq!(e.code, ErrorCode::NotFound);
        let e = ApiError::from_answer("bars", StatusCode::UPGRADE_REQUIRED, None, br#"{"code":"UPDATE_REQUIRED","error":"update the app"}"#);
        assert_eq!(e.code, ErrorCode::UpdateRequired);
        assert!(*flag.borrow());
        assert!(!e.is_transient());
        assert_eq!(ErrorCode::from_status(StatusCode::UPGRADE_REQUIRED), ErrorCode::UpdateRequired);
    }

    /// A revoked install (gateway#16): flagged with its code, no fallback to the shared token
    /// (not `Unauthorized`), cleared once a call goes through again.
    #[test]
    fn install_disabled_answer_flags_the_copy() {
        let flag = crate::data::install_token::disabled();
        let body = br#"{"code":"INSTALL_DISABLED","error":"this copy of OpenTrader has been disabled; write to support with the code 0123","install":"0123"}"#;
        let e = ApiError::from_answer("bars", StatusCode::UNAUTHORIZED, None, body);
        assert_eq!(e.code, ErrorCode::InstallDisabled);
        assert!(!e.is_transient());
        assert!(e.to_string().contains("code 0123"), "{e}");
        assert_eq!(flag.borrow().as_deref(), Some("0123"));
        crate::data::install_token::mark_served();
        assert_eq!(*flag.borrow(), None);
    }

    /// No registration in flight: data calls do not wait.
    #[tokio::test]
    async fn data_token_does_not_wait_without_a_registration() {
        let t = std::time::Instant::now();
        let _ = data_token().await;
        assert!(t.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn calls_go_to_the_gateway_outside_a_test_listener() {
        assert_eq!(origin(), BASE);
        assert_eq!(market(), MARKET);
    }

    #[test]
    fn user_agent_is_the_client_and_the_app_version() {
        let root = include_str!("../../../../Cargo.toml");
        let version = root.lines().find_map(|l| l.strip_prefix("version = \"")?.strip_suffix('"')).unwrap();
        assert_eq!(user_agent(), format!("OpenTrader/{version}"));
    }
}
