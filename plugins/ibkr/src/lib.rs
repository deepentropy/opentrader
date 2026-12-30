/*
 * OpenTrader's Interactive Brokers plugin: a broker plugin (plugins/PROTOCOL.md) between the app and the user's IB
 * Gateway / TWS, or the broker's servers it logs in to itself (`direct`). The app starts it with its address and token in the environment; `run_session` says hello, then
 * answers the app's broker requests and pushes the account until the app closes the connection.
 */
pub mod datafeed;
pub mod direct;
#[cfg(test)]
mod fixtures;
pub mod ib;
pub mod link;
pub mod orders;
pub mod prompt;
pub mod rpc;
pub mod seconds;
pub mod state;
pub mod symbols;
pub mod ticks;
pub mod turns;
/// The Plugin API's broker shapes, the app's own (plugins/PROTOCOL.md, "Broker plugins").
pub use opentrader_plugin_api::broker as wire;

use ib::{Config, Ibkr};
use opentrader_plugin_api::methods;
use rpc::{params, Out, RpcError, PARSE_ERROR, UNKNOWN_METHOD};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use turns::Held;
use wire::OrderTicket;

pub const API: u32 = 3;
/// The app's Plugin API that has toasts. Older apps do without: the plugin needs only `API`.
const TOASTS_API: u64 = 8;
/// The exchange of the plugin's chart symbols (`IBKR:AAPL`), as in the manifest.
pub const EXCHANGE: &str = "IBKR";
const HELLO_TIMEOUT: Duration = Duration::from_secs(15);
/// How long a trading request waits for the ones before it on the same ticker: with the time it takes itself, less than
/// the app waits for its answer.
const TURN_WAIT: Duration = Duration::from_secs(10);

/// One session with the app: Ok when the app closed the connection, Err with the reason when it refused the plugin
/// or could not be reached.
pub async fn run_session(addr: &str, plugin: &str, token: &str) -> Result<(), String> {
    let stream = TcpStream::connect(addr).await.map_err(|e| format!("OpenTrader is not reachable at {addr}: {e}"))?;
    let _ = stream.set_nodelay(true);
    let (read, mut write) = stream.into_split();
    let (out, mut queue) = Out::channel();
    tokio::spawn(async move {
        while let Some(line) = queue.recv().await {
            if write.write_all(line.as_bytes()).await.is_err() {
                return;
            }
        }
    });
    let mut lines = BufReader::new(read).lines();

    out.send(json!({ "jsonrpc": "2.0", "id": 1, "method": methods::HELLO,
        "params": { "plugin": plugin, "token": token, "api": API, "version": env!("CARGO_PKG_VERSION") } }));
    let answer = tokio::time::timeout(HELLO_TIMEOUT, async {
        while let Ok(Some(line)) = lines.next_line().await {
            match serde_json::from_str::<Value>(&line) {
                Ok(msg) if msg.get("method").is_none() && msg.get("id") == Some(&json!(1)) => return Some(msg),
                _ => println!("[warn] ignored before hello: {line}"),
            }
        }
        None
    })
    .await
    .map_err(|_| "OpenTrader did not answer hello".to_string())?
    .ok_or("OpenTrader closed the connection during hello")?;
    if let Some(e) = answer.get("error") {
        let message = e.get("message").and_then(Value::as_str).unwrap_or("refused");
        return Err(format!("OpenTrader refused the plugin: {message}"));
    }
    println!("[info] connected to OpenTrader at {addr}");

    let ib = Ibkr::new(out.clone());
    let app_api = answer.pointer("/result/api").and_then(Value::as_u64).unwrap_or(0);
    ib.store.update(|t| t.toasts = app_api >= TOASTS_API);
    tokio::spawn(state::push_states(ib.store.clone()));
    tokio::spawn(ib.clone().supervise());

    while let Ok(Some(line)) = lines.next_line().await {
        let msg: Value = match serde_json::from_str(&line) {
            Ok(m) => m,
            Err(e) => {
                out.answer(Value::Null, Err(RpcError::new(PARSE_ERROR, format!("Parse error: {e}"))));
                continue;
            }
        };
        let Some(method) = msg.get("method").and_then(Value::as_str).map(str::to_string) else { continue };
        let p = msg.get("params").cloned().unwrap_or(Value::Null);
        match msg.get("id").cloned() {
            // Requests run on their own: an order waiting on the broker doesn't hold the others up. Those that change a
            // position's or an order's exits take turns (`turns`).
            Some(id) => {
                let ib = ib.clone();
                let out = out.clone();
                let turn = traded_ticker(&ib, &method, &p).map(|t| ib.turns.queue(&t));
                tokio::spawn(async move {
                    let held = match turn {
                        Some(t) => match t.come(TURN_WAIT).await {
                            Ok(held) => Some(held),
                            Err(e) => return out.answer(id, Err(e.into())),
                        },
                        None => None,
                    };
                    out.answer(id, request(&ib, &method, p, held).await)
                });
            }
            None => notification(&ib, &method, p),
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResolveParams {
    symbol: String,
    #[serde(default)]
    ticker: Option<String>,
}

#[derive(Deserialize)]
struct AccountParams {
    account: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModifyParams {
    order_id: String,
    /// With what the app had seen filled (`filledQty`: `qty` is then the whole order); left out by an older app.
    #[serde(flatten)]
    ticket: OrderTicket,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OrderParams {
    order_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CloseParams {
    position_id: String,
    #[serde(default)]
    qty: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BracketParams {
    position_id: String,
    #[serde(default)]
    take_profit: Option<f64>,
    #[serde(default)]
    stop_loss: Option<f64>,
    /// Not declared by this plugin: read to refuse them, as such a request has no price of its own and would otherwise
    /// remove every exit.
    #[serde(default)]
    exit_levels: Vec<Value>,
}

#[derive(Deserialize)]
struct ConfigureParams {
    settings: HashMap<String, String>,
}

#[derive(Deserialize)]
struct SearchParams {
    query: String,
}

#[derive(Deserialize)]
struct TickerParams {
    ticker: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BarsParams {
    ticker: String,
    resolution: String,
    // Numbers: the app may send them with a fraction (1794528000.0).
    from: f64,
    to: f64,
    #[serde(default)]
    count_back: Option<f64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TicksParams {
    ticker: String,
    #[serde(default)]
    from: Option<f64>,
    to: f64,
    #[serde(default)]
    count_back: Option<f64>,
}

#[derive(Deserialize)]
struct PromptAnswerParams {
    id: String,
    #[serde(default)]
    value: Option<String>,
}

#[derive(Deserialize)]
struct InstrumentParams {
    ticker: String,
}

#[derive(Deserialize)]
struct WatchParams {
    tickers: Vec<String>,
}

/// The ticker whose orders a request changes, for its turn: none for the requests that change no exits (a new order that
/// is not a market one) and those that will be refused (an order or a position that is gone).
fn traded_ticker(ib: &Ibkr, method: &str, p: &Value) -> Option<String> {
    let text = |k: &str| p.get(k).and_then(Value::as_str);
    match method {
        methods::BROKER_PLACE if text("type") == Some("market") => text("ticker").map(str::to_string),
        methods::BROKER_MODIFY | methods::BROKER_CANCEL => ib.store.read(|t| t.orders.get(text("orderId")?).map(|o| o.ticker.clone())),
        methods::BROKER_CLOSE_POSITION | methods::BROKER_SET_POSITION_BRACKETS => {
            let cid: i32 = text("positionId")?.parse().ok()?;
            ib.store.read(|t| t.positions.get(&cid).map(|q| q.ticker.clone()))
        }
        _ => None,
    }
}

/// `held`: the request's turn on its ticker, let go once it is answered unless the request keeps it longer.
async fn request(ib: &Arc<Ibkr>, method: &str, p: Value, held: Option<Held>) -> Result<Value, RpcError> {
    match method {
        methods::BROKER_RESOLVE_SYMBOL => {
            let r: ResolveParams = params(method, p)?;
            let ticker = r.ticker.unwrap_or_else(|| r.symbol.split_once(':').map_or(r.symbol.as_str(), |(_, t)| t).to_string());
            Ok(json!({ "ticker": ib.resolve_symbol(&r.symbol, &ticker).await? }))
        }
        methods::DATA_SEARCH => {
            let r: SearchParams = params(method, p)?;
            ib.data.search(&ib.data_link()?, &r.query).await
        }
        methods::DATA_SYMBOL_INFO => {
            let r: TickerParams = params(method, p)?;
            ib.data.symbol_info(&ib.data_link()?, &r.ticker).await
        }
        methods::DATA_BARS => {
            let r: BarsParams = params(method, p)?;
            let count_back = r.count_back.filter(|c| c.is_finite() && *c >= 1.0).map_or(5000, |c| c as usize);
            ib.data.bars(&ib.data_link()?, &r.ticker, &r.resolution, r.from as i64, r.to as i64, count_back).await
        }
        methods::DATA_TICKS => {
            let r: TicksParams = params(method, p)?;
            let count_back = r.count_back.filter(|c| c.is_finite() && *c >= 1.0).map_or(1500, |c| c as usize);
            ib.data.ticks(&ib.data_link()?, &r.ticker, r.from.map(|t| t as i64), r.to as i64, count_back).await
        }
        methods::BROKER_GET_STATE => Ok(ib.store.read(|t| serde_json::to_value(t.snapshot()).unwrap_or_default())),
        methods::BROKER_INSTRUMENT => {
            let r: InstrumentParams = params(method, p)?;
            Ok(serde_json::to_value(ib.instrument(&r.ticker).await?).unwrap_or_default())
        }
        methods::BROKER_SELECT_ACCOUNT => {
            let r: AccountParams = params(method, p)?;
            ib.select_account(&r.account)?;
            Ok(json!({}))
        }
        methods::BROKER_PLACE => {
            let t: OrderTicket = params(method, p)?;
            Ok(json!({ "orderId": ib.place(t, held).await? }))
        }
        methods::BROKER_PREVIEW_ORDER => {
            let t: OrderTicket = params(method, p)?;
            Ok(ib.preview(t).await?)
        }
        methods::BROKER_MODIFY => {
            let r: ModifyParams = params(method, p)?;
            let app_filled = r.ticket.filled_qty;
            ib.modify(&r.order_id, r.ticket, app_filled).await?;
            Ok(json!({}))
        }
        methods::BROKER_CANCEL => {
            let r: OrderParams = params(method, p)?;
            ib.cancel(&r.order_id).await?;
            Ok(json!({}))
        }
        methods::BROKER_CLOSE_POSITION => {
            let r: CloseParams = params(method, p)?;
            ib.close_position(&r.position_id, r.qty, held).await?;
            Ok(json!({}))
        }
        methods::BROKER_SET_POSITION_BRACKETS => {
            let r: BracketParams = params(method, p)?;
            if !r.exit_levels.is_empty() {
                return Err("This plugin sets one take profit and one stop loss on a position, not several levels: the exits were left as they are".to_string().into());
            }
            ib.set_position_brackets(&r.position_id, r.take_profit, r.stop_loss).await?;
            Ok(json!({}))
        }
        _ => Err(RpcError::new(UNKNOWN_METHOD, format!("Unknown method {method}"))),
    }
}

fn notification(ib: &Arc<Ibkr>, method: &str, p: Value) {
    match method {
        methods::PLUGIN_CONFIGURE => {
            // The plugin's data folder, which the app gives its plugins (a direct login's restart token).
            let data = std::env::var_os("OPENTRADER_PLUGIN_DATA").filter(|d| !d.is_empty()).map(std::path::PathBuf::from);
            match params::<ConfigureParams>(method, p).map_err(|e| e.message).and_then(|r| Config::from_settings(&r.settings, data)) {
                Ok(cfg) => {
                    println!("[info] settings: {}, client ID {}", cfg.target(), cfg.client_id);
                    ib.configure(cfg);
                }
                Err(e) => ib.store.update(|t| t.notice("error", e)),
            }
        }
        methods::PLUGIN_PROMPT_ANSWER => match params::<PromptAnswerParams>(method, p) {
            Ok(r) => ib.prompts.answer(&r.id, r.value),
            Err(e) => println!("[warn] {}", e.message),
        },
        methods::DATA_SUBSCRIBE => match params::<WatchParams>(method, p) {
            Ok(r) => ib.stream(r.tickers),
            Err(e) => println!("[warn] {}", e.message),
        },
        methods::DATA_WATCH_TICKS => match params::<WatchParams>(method, p) {
            Ok(r) => ib.stream_ticks(r.tickers),
            Err(e) => println!("[warn] {}", e.message),
        },
        methods::BROKER_WATCH_QUOTE => match params::<WatchParams>(method, p) {
            Ok(r) => ib.watch_quotes(r.tickers),
            Err(e) => println!("[warn] {}", e.message),
        },
        methods::BROKER_WATCH_DEPTH => match params::<WatchParams>(method, p) {
            Ok(r) => ib.watch_depth(r.tickers),
            Err(e) => println!("[warn] {}", e.message),
        },
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bars_params_take_fractions() {
        let r: BarsParams = params("data.bars", json!({ "ticker": "AAPL", "resolution": "5", "from": 1794528000.0, "to": 1795212000, "countBack": 300.0 })).unwrap();
        assert_eq!((r.from as i64, r.to as i64, r.count_back), (1_794_528_000, 1_795_212_000, Some(300.0)));
    }

    #[test]
    fn requests_that_change_the_same_exits_share_a_ticker() {
        let (out, _queue) = Out::channel();
        let ib = Ibkr::new(out);
        ib.store.update(|t| {
            let p = state::PosRow { contract_id: 265598, ticker: "AAPL".into(), qty: 100.0, avg_price: 200.0, last: None, unrealized: None, realized: None };
            t.positions.insert(265598, p);
        });
        let ticker = |method: &str, p: Value| traded_ticker(&ib, method, &p);
        assert_eq!(ticker("broker.setPositionBrackets", json!({ "positionId": "265598", "takeProfit": 210 })).as_deref(), Some("AAPL"));
        assert_eq!(ticker("broker.closePosition", json!({ "positionId": "265598", "qty": null })).as_deref(), Some("AAPL"));
        assert_eq!(ticker("broker.place", json!({ "ticker": "AAPL", "type": "market" })).as_deref(), Some("AAPL"));
        // A limit order waiting for the broker holds nothing up; what is gone is refused by the request itself.
        assert_eq!(ticker("broker.place", json!({ "ticker": "AAPL", "type": "limit" })), None);
        assert_eq!(ticker("broker.closePosition", json!({ "positionId": "1" })), None);
        assert_eq!(ticker("broker.modify", json!({ "orderId": "17:4" })), None);
        assert_eq!(ticker("broker.getState", json!({})), None);
    }

    #[test]
    fn modify_params_carry_the_ticket() {
        let r: ModifyParams = params(
            "broker.modify",
            json!({ "orderId": "17:4", "ticker": "AAPL", "side": "buy", "type": "limit", "qty": 1, "limitPrice": 1.01,
                    "stopPrice": null, "takeProfit": null, "stopLoss": 0.5 }),
        )
        .unwrap();
        assert_eq!(r.order_id, "17:4");
        assert_eq!((r.ticket.limit_price, r.ticket.stop_loss, r.ticket.filled_qty), (Some(1.01), Some(0.5), None));
        let r: ModifyParams = params("broker.modify", json!({ "orderId": "17:4", "ticker": "AAPL", "side": "buy", "type": "market", "qty": 100, "filledQty": 40 })).unwrap();
        assert_eq!((r.ticket.qty, r.ticket.filled_qty), (100.0, Some(40.0)));
        let bad = params::<OrderTicket>("broker.place", json!({ "ticker": "AAPL" })).unwrap_err();
        assert_eq!(bad.code, rpc::BAD_PARAMS);
    }
}
