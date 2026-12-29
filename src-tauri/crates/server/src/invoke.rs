/*
 * `POST /api/invoke/<command>` — the desktop commands the web version needs,
 * with the arguments named as the bindings send them (camelCase). Their bodies
 * and argument structs are the core's (`opentrader_core::commands`), shared
 * with the desktop app; what is left here is the web part: the client of a
 * call, its limits, and the HTTP status of an error. Commands of the desktop
 * shell (windows, updater, files, the alert engine) and the webhook relay are
 * not served: the web frontend has its own backing for them.
 */
use crate::clients::{valid_id, valid_name, valid_symbol, Subs, CLIENT_HEADER};
use crate::history_room::{self, max_days, Room};
use crate::limits;
use crate::Shared;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use opentrader_core::commands::{self as core, args};
use opentrader_core::data::types::{SubscribeMsg, Timespan};
use opentrader_core::error::Error;
use opentrader_core::screener::fields::Field;
use opentrader_core::screener::scan::Operand;
use opentrader_core::sync::LockExt;
use opentrader_core::history;
use serde::de::DeserializeOwned;
use serde::Serialize;
use std::sync::{Arc, Mutex};

/// Panes one client may chart at once (the largest layout has 16).
const MAX_PANES: usize = 16;
/// Watchlist symbols one client may stream.
const MAX_WATCHLIST: usize = 500;
/// Columns of one scan: more than the fields there are (430 on 21/12/2026) and the custom lengths kept.
const MAX_SCAN_COLUMNS: usize = 500;
/// Filters of one scan (the filter bar offers about 140), and the values of all of them (the industries are 150).
const MAX_SCAN_FILTERS: usize = 200;
const MAX_SCAN_VALUES: usize = 2_000;
/// Symbols a scan may be kept to: the largest index holds about 3,000, a watchlist 1,000.
const MAX_SCAN_TICKERS: usize = 20_000;
/// Values one scan may answer: the CSV file of the whole market (30,000 rows) with some 90 columns.
const MAX_SCAN_CELLS: u64 = 2_800_000;
/// Longest arguments of a history call, bytes.
const MAX_HISTORY_ARGS: usize = 4096;

/// A failed call: its status and the error string the command returns.
struct Fail(StatusCode, String);

/// The status of each kind of core error.
impl From<Error> for Fail {
    fn from(e: Error) -> Self {
        let status = match &e {
            Error::NotFound(_) => StatusCode::NOT_FOUND,
            Error::InvalidInput(_) => StatusCode::UNPROCESSABLE_ENTITY,
            Error::RateLimited(_) => StatusCode::TOO_MANY_REQUESTS,
            Error::Upstream(_) => StatusCode::BAD_GATEWAY,
            Error::Io(_) => StatusCode::INTERNAL_SERVER_ERROR,
        };
        Fail(status, e.to_string())
    }
}

impl IntoResponse for Fail {
    fn into_response(self) -> Response {
        (self.0, Json(self.1)).into_response()
    }
}

/// A command's value as JSON, written at once: a tree of values first takes six times the memory of the bars.
#[derive(Debug)]
struct Reply {
    json: Vec<u8>,
    /// What is left of a history window longer than one answer (`history_room::REST_HEADER`).
    rest: Option<history::Rest>,
}

type Answer = Result<Reply, Fail>;

fn ok<T: Serialize>(v: T) -> Answer {
    let json = serde_json::to_vec(&v).map_err(|e| Fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(Reply { json, rest: None })
}

fn args<T: DeserializeOwned>(body: &Bytes) -> Result<T, Fail> {
    let body: &[u8] = if body.is_empty() { b"{}" } else { body };
    serde_json::from_slice(body).map_err(|e| Fail(StatusCode::BAD_REQUEST, format!("arguments: {e}")))
}

/// The calling client and its subscriptions; it must hold the events WebSocket.
fn connected_client(state: &Shared, headers: &HeaderMap) -> Result<(String, Arc<Mutex<Subs>>), Fail> {
    let client = client_of(headers)?;
    let subs = state
        .clients
        .connected(&client)
        .ok_or_else(|| Fail(StatusCode::CONFLICT, "open the events connection first".into()))?;
    Ok((client, subs))
}

fn client_of(headers: &HeaderMap) -> Result<String, Fail> {
    headers
        .get(CLIENT_HEADER)
        .and_then(|v| v.to_str().ok())
        .filter(|id| valid_id(id))
        .map(str::to_string)
        .ok_or_else(|| Fail(StatusCode::BAD_REQUEST, format!("missing or invalid {CLIENT_HEADER} header")))
}

/// A name or symbol of a subscription, which is kept while the client is connected: refused when too long.
fn kept(ok: bool, what: &str) -> Result<(), Fail> {
    if ok {
        Ok(())
    } else {
        Err(Fail(StatusCode::UNPROCESSABLE_ENTITY, format!("{what} too long")))
    }
}

/// The symbols streamed for all visitors together stay under the cap
/// (OPENTRADER_MAX_LIVE_SYMBOLS): `adding` for this client (replacing its
/// chart `pane`, or its whole watchlist when `pane` is None).
fn live_room(state: &Shared, client: &str, subs: &Arc<Mutex<Subs>>, adding: &[String], pane: Option<&str>) -> Result<(), Fail> {
    let max = state.limits.max_live_symbols;
    if max == 0 {
        return Ok(());
    }
    let mut all = state.clients.live_symbols(client);
    {
        let s = subs.locked();
        for (p, sym) in &s.charts {
            if pane != Some(p.as_str()) {
                all.insert(sym.clone());
            }
        }
        if pane.is_some() {
            all.extend(s.watchlist.iter().cloned());
        }
    }
    let before = all.len();
    all.extend(adding.iter().cloned());
    if all.len() > max && all.len() > before {
        return Err(Fail(StatusCode::SERVICE_UNAVAILABLE, "live data limit reached: no live updates for this symbol now".into()));
    }
    Ok(())
}

pub async fn handle(
    State(state): State<Shared>,
    Path(command): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    // A history call or a scan waits for its share of the memory the answers may take (history_room.rs).
    let sized = match command.as_str() {
        "screener_scan" => scan_size(&body, state.screener.table().rows.len()).map(Some),
        other => match company_size(other) {
            None => history_bars(other, &body),
            size => Ok(size),
        },
    };
    let room = match sized {
        Ok(None) => None,
        Ok(Some(bars)) => match state.history.enter(limits::address(&headers), bars).await {
            Some(room) => Some(room),
            None => return Fail(StatusCode::TOO_MANY_REQUESTS, history_room::BUSY.into()).into_response(),
        },
        Err(f) => return f.into_response(),
    };
    match dispatch(&state, &command, &headers, &body).await {
        Ok(reply) => respond(reply, room),
        Err(f) => f.into_response(),
    }
}

fn respond(reply: Reply, room: Option<Room>) -> Response {
    let mut res = (
        [(header::CONTENT_TYPE, HeaderValue::from_static("application/json"))],
        history_room::body(reply.json, room, history_room::SEND_STALL),
    )
        .into_response();
    if let Some(value) = reply.rest.and_then(|r| HeaderValue::from_str(&format!("{},{}", r.before_sec, r.span_days)).ok()) {
        res.headers_mut().insert(history_room::REST_HEADER, value);
    }
    res
}

/// The memory of the other answers that can be large, in bars (600 bytes each): the values and their JSON.
fn company_size(command: &str) -> Option<u32> {
    match command {
        // Every company with its weights: some megabytes.
        "get_themes_index" => Some(20_000),
        // The name of every symbol, for the fields that tell each apart.
        "screener_values" => Some(10_000),
        // The statements of a company, its revenue by segment; up to 1,400 matches.
        "get_fundamentals" | "get_revenue_breakdown" | "search_tickers" => Some(2_000),
        _ => None,
    }
}

/// The memory of a scan's answer, in bars; an error when it asks for more than a screen can (a page of its table, the
/// whole market as a CSV file, the symbols of a list or an index).
fn scan_size(body: &Bytes, table_rows: usize) -> Result<u32, Fail> {
    let req = args::<args::Scan>(body)?.req;
    fn values(o: &Operand) -> usize {
        match o {
            Operand::List(v) => v.iter().map(values).sum(),
            _ => 1,
        }
    }
    let too_many = |what: &str| Err(Fail(StatusCode::UNPROCESSABLE_ENTITY, format!("too many {what} in one scan")));
    if req.columns.len() > MAX_SCAN_COLUMNS {
        return too_many("columns");
    }
    if req.filter.len() > MAX_SCAN_FILTERS || req.filter.iter().map(|c| values(&c.right)).sum::<usize>() > MAX_SCAN_VALUES {
        return too_many("filters");
    }
    if req.tickers.as_ref().is_some_and(|t| t.len() > MAX_SCAN_TICKERS) {
        return too_many("symbols");
    }
    let rows = (req.range.1.saturating_sub(req.range.0) as usize).min(table_rows) as u64;
    // A row holds its ticker too; a text takes about three times a number.
    let columns: u64 = 2 + req.columns.iter().map(|c| if Field::parse(c).is_some_and(|f| f.is_text()) { 3 } else { 1 }).sum::<u64>();
    if rows * columns > MAX_SCAN_CELLS {
        return too_many("columns for so many rows");
    }
    Ok((rows * columns / history_room::CELLS_PER_BAR) as u32 + 1)
}

/// The most bars the answer of a history command can hold; `None` for another command.
fn history_bars(command: &str, body: &Bytes) -> Result<Option<u32>, Fail> {
    use history_room::{bars_of, daily_bars, second_size, tail_bars};
    if !command.contains("_history") && command != "get_aggregates_before" {
        return Ok(None);
    }
    // A few short arguments: they are kept while the call waits.
    if body.len() > MAX_HISTORY_ARGS {
        return Err(Fail(StatusCode::PAYLOAD_TOO_LARGE, "arguments too long".into()));
    }
    Ok(match command {
        "get_daily_history" => Some(daily_bars(&args::<args::Daily>(body)?.symbol)),
        "get_daily_history_before" => Some(daily_bars(&args::<args::DailyBefore>(body)?.symbol)),
        "get_minute_history" => {
            let a: args::Minute = args(body)?;
            Some(bars_of(a.days, minutes(a.interval_min)))
        }
        "get_second_history" => {
            let a: args::Second = args(body)?;
            Some(bars_of(a.days, second_size(a.mult)))
        }
        "get_second_history_tail" => {
            let a: args::SecondTail = args(body)?;
            Some(tail_bars(opentrader_core::clock::now() - a.since_sec, a.mult))
        }
        "get_aggregates_before" => {
            let a: args::AggregatesBefore = args(body)?;
            Some(bars_of(a.span_days, bar_secs(&a)))
        }
        _ => None,
    })
}

fn minutes(n: u32) -> u32 {
    n.max(1).saturating_mul(60)
}

fn bar_secs(a: &args::AggregatesBefore) -> u32 {
    if a.timespan == Timespan::Second { history_room::second_size(a.mult) } else { minutes(a.mult) }
}

/// One route per served command: `ROUTES` names them (checked against
/// `core::SERVED` in the tests) and `dispatch` calls the function of that name.
macro_rules! routes {
    ($($name:ident),* $(,)?) => {
        #[cfg(test)]
        const ROUTES: &[&str] = &[$(stringify!($name)),*];

        async fn dispatch(state: &Shared, command: &str, headers: &HeaderMap, body: &Bytes) -> Answer {
            match command {
                $(stringify!($name) => $name(state, headers, body).await,)*
                _ => Err(Fail(StatusCode::NOT_FOUND, format!("unknown command: {command}"))),
            }
        }
    };
}

routes!(
    get_daily_history,
    get_minute_history,
    get_second_history,
    get_second_history_tail,
    get_aggregates_before,
    get_daily_history_before,
    clear_cache,
    set_chart_subscription,
    set_watchlist_subscription,
    get_ticker_info,
    get_symbol_session,
    get_ticker_snapshot,
    search_tickers,
    search_economic,
    economic_sources,
    economic_countries,
    get_dividends,
    get_splits,
    get_latest_news,
    get_fundamentals,
    get_filings,
    read_filing,
    get_revenue_breakdown,
    get_themes_index,
    get_theme_company,
    get_data_provider,
    get_provider_capabilities,
    server_clock,
    screener_open,
    screener_close,
    screener_scan,
    screener_fields,
    screener_custom_fields,
    screener_values,
    screener_progress,
);

// ── History ──

async fn get_daily_history(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::Daily = args(body)?;
    ok(history::get_daily_history(&state.provider, a.symbol, a.days.min(history_room::MAX_DAYS), a.adjusted).await?)
}

async fn get_minute_history(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::Minute = args(body)?;
    ok(history::get_minute_history(&state.provider, a.symbol, a.days.min(max_days(minutes(a.interval_min))), a.interval_min, a.adjusted).await?)
}

async fn get_second_history(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::Second = args(body)?;
    ok(history::get_second_history(&state.provider, a.symbol, a.mult, a.days.min(max_days(history_room::second_size(a.mult))), a.adjusted).await?)
}

async fn get_second_history_tail(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::SecondTail = args(body)?;
    ok(history::get_second_history_tail(&state.provider, a.symbol, a.mult, a.since_sec, a.adjusted).await?)
}

async fn get_aggregates_before(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::AggregatesBefore = args(body)?;
    // A window longer than one answer: its newest part, and where the rest starts.
    let days = max_days(bar_secs(&a));
    let rest = if a.span_days > days {
        history::rest_of_window(&state.provider, &a.symbol, a.timespan, a.before_sec, a.span_days.min(history_room::MAX_DAYS), days).await?
    } else {
        None
    };
    let bars = history::get_aggregates_before(&state.provider, a.symbol, a.timespan, a.mult, a.before_sec, a.span_days.min(days), a.adjusted).await?;
    Ok(Reply { rest, ..ok(bars)? })
}

async fn get_daily_history_before(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::DailyBefore = args(body)?;
    ok(history::get_daily_history_before(&state.provider, a.symbol, a.before_sec, a.span_days.min(history_room::MAX_DAYS), a.adjusted).await?)
}

/// The cache is shared by every visitor: a visitor's "Clear cache" leaves it.
async fn clear_cache(_: &Shared, _: &HeaderMap, _: &Bytes) -> Answer {
    ok(())
}

// ── Live subscriptions (owner = client, as the window label on desktop) ──

async fn set_chart_subscription(state: &Shared, headers: &HeaderMap, body: &Bytes) -> Answer {
    let (client, subs) = connected_client(state, headers)?;
    let a: args::ChartSubscription = args(body)?;
    kept(valid_name(&a.pane), "pane name")?;
    let symbol = core::live_symbol(a.symbol);
    kept(symbol.as_deref().is_none_or(valid_symbol), "symbol")?;
    if let Some(s) = &symbol {
        live_room(state, &client, &subs, std::slice::from_ref(s), Some(&a.pane))?;
    }
    {
        let mut subs = subs.locked();
        match &symbol {
            Some(s) => {
                if !subs.charts.contains_key(&a.pane) && subs.charts.len() >= MAX_PANES {
                    return Err(Fail(StatusCode::TOO_MANY_REQUESTS, "too many charts".into()));
                }
                subs.charts.insert(a.pane.clone(), s.clone());
            }
            None => {
                subs.charts.remove(&a.pane);
            }
        }
    }
    let owner = core::chart_owner(&client, &a.pane);
    ok(core::subscribe(&state.live, SubscribeMsg::SetChart { owner, symbol }).await?)
}

async fn set_watchlist_subscription(state: &Shared, headers: &HeaderMap, body: &Bytes) -> Answer {
    let (client, subs) = connected_client(state, headers)?;
    let a: args::WatchlistSubscription = args(body)?;
    let mut symbols = core::live_symbols(a.symbols);
    // A text of a list that is no symbol: the others still stream.
    symbols.retain(|s| valid_symbol(s));
    if symbols.len() > MAX_WATCHLIST {
        return Err(Fail(StatusCode::TOO_MANY_REQUESTS, "too many watchlist symbols".into()));
    }
    live_room(state, &client, &subs, &symbols, None)?;
    subs.locked().watchlist = symbols.iter().cloned().collect();
    ok(core::subscribe(&state.live, SubscribeMsg::SetWatchlist { owner: client, symbols }).await?)
}

// ── Reference ──

async fn get_ticker_info(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::Symbol = args(body)?;
    ok(core::ticker_info(&state.provider, &a.symbol).await?)
}

async fn get_symbol_session(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::Symbol = args(body)?;
    ok(core::symbol_session(&state.provider, &a.symbol).await?)
}

async fn get_ticker_snapshot(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::Symbol = args(body)?;
    ok(core::ticker_snapshot(&state.provider, &a.symbol).await?)
}

async fn search_tickers(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::Search = args(body)?;
    ok(core::search_tickers(&state.provider, &a.query, a.type_filter.as_deref()).await?)
}

async fn search_economic(_: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::EconomicSearch = args(body)?;
    ok(core::search_economic(&a.query, a.source.as_deref(), a.category.as_deref(), a.country.as_deref()))
}

async fn economic_sources(_: &Shared, _: &HeaderMap, _: &Bytes) -> Answer {
    ok(core::economic_sources())
}

async fn economic_countries(_: &Shared, _: &HeaderMap, _: &Bytes) -> Answer {
    ok(core::economic_countries())
}

// ── Chart events ──

async fn get_dividends(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::Symbol = args(body)?;
    ok(core::dividends(&state.provider, &a.symbol).await?)
}

async fn get_splits(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::Symbol = args(body)?;
    ok(core::splits(&state.provider, &a.symbol).await?)
}

async fn get_latest_news(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::News = args(body)?;
    ok(core::latest_news(&state.provider, &a.symbol, a.limit).await)
}

async fn get_fundamentals(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::Symbol = args(body)?;
    ok(core::fundamentals(&state.provider, &a.symbol).await?)
}

async fn get_filings(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::Filings = args(body)?;
    ok(core::filings(&state.provider, &a.symbol, &a.query).await?)
}

async fn read_filing(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::ReadFiling = args(body)?;
    ok(core::read_filing(&state.provider, &a.symbol, &a.accn, a.section.as_deref(), a.offset).await?)
}

async fn get_revenue_breakdown(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::Symbol = args(body)?;
    ok(core::revenue_breakdown(&state.provider, &a.symbol).await?)
}

// ── Themes ──

async fn get_themes_index(_: &Shared, _: &HeaderMap, _: &Bytes) -> Answer {
    ok(core::themes_index().await?)
}

async fn get_theme_company(_: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::Ticker = args(body)?;
    ok(core::theme_company(&a.ticker).await?)
}

// ── Provider ──

async fn get_data_provider(state: &Shared, _: &HeaderMap, _: &Bytes) -> Answer {
    ok(core::data_provider(&state.provider))
}

async fn get_provider_capabilities(state: &Shared, _: &HeaderMap, _: &Bytes) -> Answer {
    ok(core::provider_capabilities(&state.provider))
}

async fn server_clock(_: &Shared, _: &HeaderMap, _: &Bytes) -> Answer {
    ok(core::server_clock())
}

// ── Screener (owners prefixed with the client, so tabs stay apart) ──

async fn screener_open(state: &Shared, headers: &HeaderMap, body: &Bytes) -> Answer {
    let (client, subs) = connected_client(state, headers)?;
    let a: args::Owner = args(body)?;
    kept(valid_name(&a.owner), "panel name")?;
    let owner = format!("{client}/{}", a.owner);
    if !subs.locked().add_screener_owner(&owner) {
        return Err(Fail(StatusCode::TOO_MANY_REQUESTS, "too many screener panels".into()));
    }
    ok(state.screener.open(state.host.clone(), owner))
}

async fn screener_close(state: &Shared, headers: &HeaderMap, body: &Bytes) -> Answer {
    let client = client_of(headers)?;
    let a: args::Owner = args(body)?;
    let owner = format!("{client}/{}", a.owner);
    if let Some(subs) = state.clients.connected(&client) {
        subs.locked().screener_owners.remove(&owner);
    }
    state.screener.close(&owner);
    ok(())
}

async fn screener_scan(state: &Shared, headers: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::Scan = args(body)?;
    let screener = state.screener.clone();
    computed(state, headers, move || ok(core::screener_scan(&screener, &a.req)?)).await
}

/// Run `work` over the whole table off the server's own thread (the container has one, which every visitor's calls and
/// live events go through), in its turn: one at a time for an address, SCANS in all.
async fn computed(state: &Shared, headers: &HeaderMap, work: impl FnOnce() -> Answer + Send + 'static) -> Answer {
    let busy = || Fail(StatusCode::TOO_MANY_REQUESTS, history_room::BUSY.into());
    let turn = state.scans.enter(limits::address(headers), 1).await.ok_or_else(busy)?;
    // The turn goes with the work: a visitor that leaves does not stop it.
    tokio::task::spawn_blocking(move || {
        let _turn = turn;
        work()
    })
    .await
    .map_err(|e| Fail(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
}

async fn screener_fields(state: &Shared, _: &HeaderMap, _: &Bytes) -> Answer {
    ok(core::screener_fields(&state.screener))
}

async fn screener_custom_fields(state: &Shared, _: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::CustomFields = args(body)?;
    ok(state.screener.request_custom(a.ids))
}

async fn screener_values(state: &Shared, headers: &HeaderMap, body: &Bytes) -> Answer {
    let a: args::Field = args(body)?;
    let screener = state.screener.clone();
    computed(state, headers, move || ok(core::screener_values(&screener, &a.field)?)).await
}

async fn screener_progress(state: &Shared, _: &HeaderMap, _: &Bytes) -> Answer {
    ok(core::screener_progress(&state.screener))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The server routes exactly the commands the core shares with the desktop
    /// app (whose tests check each is a registered desktop command).
    #[test]
    fn routes_are_the_served_commands() {
        let mut routes = ROUTES.to_vec();
        let mut served = core::SERVED.to_vec();
        routes.sort_unstable();
        served.sort_unstable();
        assert_eq!(routes, served);
    }

    /// Names and symbols a client sends are kept while it is connected: endless ones are refused before.
    #[tokio::test]
    async fn long_names_of_subscriptions_are_refused() {
        let (tx, mut sent) = tokio::sync::mpsc::channel(8);
        let state: Shared = Arc::new(crate::AppState { live: opentrader_core::data::types::WsHandle { tx }, ..crate::testing::state() });
        let subs = state.clients.connect("tab");
        let mut headers = HeaderMap::new();
        headers.insert(CLIENT_HEADER, "tab".parse().unwrap());
        let long = "x".repeat(100_000);
        let call = |command: &'static str, body: serde_json::Value| {
            let (state, headers) = (state.clone(), headers.clone());
            async move { dispatch(&state, command, &headers, &Bytes::from(body.to_string())).await.map(|_| ()).map_err(|f| f.0) }
        };
        let refused = Err(StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(call("screener_open", serde_json::json!({ "owner": long })).await, refused);
        assert_eq!(call("set_chart_subscription", serde_json::json!({ "pane": long, "symbol": "AAPL" })).await, refused);
        assert_eq!(call("set_chart_subscription", serde_json::json!({ "pane": "0", "symbol": long })).await, refused);
        assert!(call("set_chart_subscription", serde_json::json!({ "pane": "0", "symbol": "NASDAQ:AAPL" })).await.is_ok());
        assert!(call("set_watchlist_subscription", serde_json::json!({ "symbols": ["NASDAQ:MSFT", long] })).await.is_ok());
        {
            let s = subs.locked();
            assert!(s.screener_owners.is_empty());
            assert_eq!(s.charts.len(), 1);
            assert_eq!(s.watchlist.iter().collect::<Vec<_>>(), ["NASDAQ:MSFT"]);
        }
        sent.close();
        let mut n = 0;
        while sent.recv().await.is_some() {
            n += 1;
        }
        assert_eq!(n, 2, "the two accepted subscriptions reach the live task");
    }

    #[tokio::test]
    async fn one_scan_of_an_address_runs_at_a_time_and_the_server_goes_on() {
        let state: Shared = Arc::new(crate::testing::state());
        let mut headers = HeaderMap::new();
        headers.insert(limits::ADDRESS, "10.0.0.1".parse().unwrap());
        let (tx, rx) = std::sync::mpsc::channel::<()>();
        let work = {
            let (state, headers) = (state.clone(), headers.clone());
            tokio::spawn(async move {
                computed(&state, &headers, move || {
                    let _ = rx.recv();
                    ok(1)
                })
                .await
                .is_ok()
            })
        };
        // This test's one thread still runs, the address's next scan waits, another address's does not.
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        let short = std::time::Duration::from_millis(100);
        assert!(tokio::time::timeout(short, computed(&state, &headers, || ok(2))).await.is_err());
        let mut other = HeaderMap::new();
        other.insert(limits::ADDRESS, "10.0.0.2".parse().unwrap());
        assert!(tokio::time::timeout(short * 20, computed(&state, &other, || ok(3))).await.unwrap().is_ok());
        // Its visitor gone, the work still holds its turn.
        work.abort();
        assert!(tokio::time::timeout(short, computed(&state, &headers, || ok(4))).await.is_err());
        tx.send(()).unwrap();
        assert!(tokio::time::timeout(short * 20, computed(&state, &headers, || ok(5))).await.unwrap().is_ok());
    }

    #[test]
    fn a_scan_is_bounded_and_the_app_s_own_pass() {
        let market = 31_303;
        let size = |columns: Vec<&str>, filter: serde_json::Value, to: u32, tickers: Option<usize>| {
            let tickers = tickers.map(|n| (0..n).map(|i| format!("T{i}")).collect::<Vec<_>>());
            let req = serde_json::json!({ "req": { "columns": columns, "filter": filter, "sort": null, "range": [0, to], "tickers": tickers } });
            scan_size(&Bytes::from(req.to_string()), market).map_err(|f| f.0)
        };
        let clause = |right: serde_json::Value| serde_json::json!({ "left": "close", "operation": "in_range", "right": right });
        let none = || serde_json::json!([]);
        let refused = Err(StatusCode::UNPROCESSABLE_ENTITY);
        // A page of the table, the heatmap, the CSV file with 80 columns, an alert's scan of the whole market, an index.
        let page = size(vec!["close", "change", "volume", "sector", "description", "currency"], serde_json::json!([clause(serde_json::json!([1, 2]))]), 100, None);
        assert!(page.unwrap() < 200, "a page waits for next to nothing");
        assert!(size(vec!["close", "change", "sector", "description", "currency"], none(), 16_000, None).is_ok());
        let mut csv = vec!["close"; 80];
        csv.extend(["description", "currency"]);
        assert!(size(csv, none(), 30_000, None).unwrap() <= history_room::MAX_ANSWER_BARS);
        assert!(size(vec!["close"], none(), 100_000, None).is_ok());
        assert!(size(vec![], none(), 10_000, Some(3_000)).is_ok());
        // Every field at once, on a page.
        assert!(size(vec!["close"; 490], none(), 200, None).is_ok());

        assert_eq!(size(vec!["close"; 501], none(), 1, None), refused);
        assert_eq!(size(vec!["close"; 400], none(), u32::MAX, None), refused);
        assert_eq!(size(vec!["description"; 60], none(), 30_000, None), refused);
        assert_eq!(size(vec![], none(), 1, Some(20_001)), refused);
        assert_eq!(size(vec![], serde_json::json!(vec![clause(serde_json::json!([1, 2])); 201]), 1, None), refused);
        assert_eq!(size(vec![], serde_json::json!([clause(serde_json::json!(vec![1; 2_001]))]), 1, None), refused);
    }

    #[test]
    fn a_history_call_is_sized_by_its_window() {
        let size = |command: &str, body: serde_json::Value| history_bars(command, &Bytes::from(body.to_string())).map_err(|f| f.0);
        assert_eq!(size("get_daily_history", serde_json::json!({ "symbol": "A", "days": 7560, "adjusted": true })), Ok(Some(history_room::MAX_DAYS)));
        // Five sessions and today of 960 minutes.
        assert_eq!(size("get_minute_history", serde_json::json!({ "symbol": "A", "days": 5, "intervalMin": 1, "adjusted": true })), Ok(Some(5760)));
        let before = |span: u32, timespan: &str| serde_json::json!({ "symbol": "A", "timespan": timespan, "mult": 10, "beforeSec": 1.0, "spanDays": span, "adjusted": true });
        assert_eq!(size("get_aggregates_before", before(2, "second")), Ok(Some(3 * 5760)));
        assert_eq!(size("get_aggregates_before", before(u32::MAX, "second")), Ok(Some(history_room::MAX_ANSWER_BARS)));
        let now = opentrader_core::clock::now();
        let tail = |since: f64| serde_json::json!({ "symbol": "A", "mult": 1, "sinceSec": since, "adjusted": true });
        assert!(size("get_second_history_tail", tail(now - 30.0)).unwrap().unwrap() < 100, "the refresh of a seconds chart is small");
        assert_eq!(size("get_second_history_tail", tail(0.0)), Ok(Some(history_room::MAX_ANSWER_BARS)));
        assert_eq!(size("get_ticker_info", serde_json::json!({ "symbol": "A" })), Ok(None));
        // The largest other answer: ten at once for an address.
        assert_eq!(company_size("get_themes_index").map(|n| 10 * n), Some(history_room::MAX_ANSWER_BARS));
        assert_eq!(company_size("get_ticker_info"), None);
        assert_eq!(size("get_daily_history", serde_json::json!({ "symbol": "A".repeat(5000), "days": 1, "adjusted": true })), Err(StatusCode::PAYLOAD_TOO_LARGE));
    }

    #[tokio::test]
    async fn an_answer_in_part_says_what_is_left() {
        let part = Reply { rest: Some(history::Rest { before_sec: 1_768_000_000, span_days: 46 }), ..ok([1.5, 2.0]).ok().unwrap() };
        let res = respond(part, None);
        assert_eq!(res.headers()[history_room::REST_HEADER], "1768000000,46");
        assert_eq!(res.headers()[header::CONTENT_TYPE], "application/json");
        assert_eq!(&axum::body::to_bytes(res.into_body(), 1000).await.unwrap()[..], b"[1.5,2.0]");
        assert!(!respond(ok(()).ok().unwrap(), None).headers().contains_key(history_room::REST_HEADER));
    }

    #[test]
    fn error_kinds_pick_the_status() {
        assert_eq!(Fail::from(Error::not_found("x")).0, StatusCode::NOT_FOUND);
        assert_eq!(Fail::from(Error::invalid("x")).0, StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(Fail::from(Error::RateLimited("x".into())).0, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(Fail::from(Error::upstream("x")).0, StatusCode::BAD_GATEWAY);
        assert_eq!(Fail::from(Error::io("x")).1, "x");
    }
}
