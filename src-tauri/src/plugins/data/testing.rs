//! What the tests of several files share.
use super::PluginData;
use opentrader_core::plugins::hub::{Allowed, Hub};
use opentrader_core::plugins::manifest::Capability;
use opentrader_core::sync::LockExt;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;

pub fn iv(list: &[&str]) -> Vec<String> {
    list.iter().map(|s| s.to_string()).collect()
}

/// Two data plugins: `mt5` of one exchange, `algo` of three, asked with whole symbols.
pub fn maps() -> (HashMap<String, String>, HashSet<String>) {
    let ex: HashMap<String, String> =
        [("MT5", "mt5"), ("NSE", "algo"), ("BSE", "algo"), ("NFO", "algo")].iter().map(|(e, p)| (e.to_string(), p.to_string())).collect();
    (ex, HashSet::from(["algo".to_string()]))
}

/// The data plugin `feed` of the exchange `FX`, connected to a hub of its own: it answers each request as `answer`
/// says (an error: its code and message) and keeps every message it got. The plugin `away` of the exchange `OFF` may
/// connect too, and never does.
pub struct FakeFeed {
    pub data: PluginData,
    pub hub: Hub,
    got: Arc<Mutex<Vec<(String, Value)>>>,
}

impl FakeFeed {
    pub async fn connect(answer: impl Fn(&str, &Value) -> Result<Value, (i64, &'static str)> + Send + 'static) -> FakeFeed {
        let hub = Hub::new();
        hub.set_allowed(
            ["feed", "away"].iter().map(|id| Allowed { id: id.to_string(), token: "t".into(), provides: vec![Capability::Datafeed] }).collect(),
        );
        let port = hub.listen(0).unwrap();
        let (read, mut write) = TcpStream::connect(("127.0.0.1", port)).await.unwrap().into_split();
        let mut lines = BufReader::new(read).lines();
        let hello = json!({ "jsonrpc": "2.0", "id": 1, "method": "hello", "params": { "plugin": "feed", "token": "t", "api": 1 } });
        write.write_all(format!("{hello}\n").as_bytes()).await.unwrap();
        // The hub's answer: the plugin is connected from here on.
        lines.next_line().await.unwrap().unwrap();
        let got: Arc<Mutex<Vec<(String, Value)>>> = Default::default();
        let seen = got.clone();
        tokio::spawn(async move {
            while let Ok(Some(line)) = lines.next_line().await {
                let msg: Value = serde_json::from_str(&line).unwrap();
                let method = msg["method"].as_str().unwrap_or_default().to_string();
                seen.locked().push((method.clone(), msg["params"].clone()));
                if msg["id"].is_null() {
                    continue;
                }
                let reply = match answer(&method, &msg["params"]) {
                    Ok(result) => json!({ "jsonrpc": "2.0", "id": msg["id"], "result": result }),
                    Err((code, message)) => json!({ "jsonrpc": "2.0", "id": msg["id"], "error": { "code": code, "message": message } }),
                };
                if write.write_all(format!("{reply}\n").as_bytes()).await.is_err() {
                    break;
                }
            }
        });
        let data = PluginData::default();
        data.exchanges.locked().extend([("FX".to_string(), "feed".to_string()), ("OFF".to_string(), "away".to_string())]);
        FakeFeed { data, hub, got }
    }

    /// The params of the `method` messages the plugin got, in order.
    pub fn got(&self, method: &str) -> Vec<Value> {
        self.got.locked().iter().filter(|(m, _)| m == method).map(|(_, p)| p.clone()).collect()
    }
}

/// A symbol traded around the clock, so that a test finds sessions whatever the day it runs.
pub fn info_json() -> Value {
    json!({ "description": "Euro", "type": "forex", "timezone": "UTC", "session": "24x7", "pricescale": 100000, "intervals": ["1", "1D", "1T"], "series": ["OI"] })
}
