/*
 * The connection to the broker (`link`: the user's IB Gateway / TWS, or a direct login) and the broker requests of
 * the app.
 *
 * While configured, the supervisor keeps one connection up, retrying with a growing delay when the broker can't be
 * reached or refuses. Per connection:
 *   • the order stream: orders, statuses, fills, commissions and order notices of this client id;
 *   • the account task: the selected account's values, portfolio rows and live P&L, and one P&L feed per position
 *     (its live last price and unrealized P&L);
 *   • the notice task: connection-level messages. The socket API client retries a dropped socket for a few minutes
 *     and says when it is back; subscriptions are then made again and the order lists read again, since what
 *     happened during the gap is lost. A direct login reconnects to the broker's servers and keeps its subscriptions
 *     itself. When either gives up, the supervisor starts over;
 *   • one market data feed per ticker the order ticket watches;
 *   • one order book feed per ticker the DOM watches;
 *   • one market data feed per chart symbol the app streams (`datafeed`: `data.quote`);
 *   • one tick feed per symbol of a tick chart (`ticks`: `data.tick`).
 *
 * Requests that share an answer type (open / completed orders, executions) run one at a time behind `lists`.
 */
use crate::datafeed::DataFeed;
use crate::link::Link;
use crate::prompt::Prompts;
use crate::rpc::Out;
use crate::state::Store;
use crate::turns::Turns;
use ibapi::contracts::Contract;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::watch;
use tokio::task::JoinHandle;

mod account;
mod config;
mod connection;
mod market;
mod trading;

pub use config::{Config, Connection};

/// A live connection.
struct Conn {
    client: Link,
    /// What it is connected to, for the user's messages.
    target: String,
    generation: u64,
    client_id: i32,
    tasks: Mutex<Vec<JoinHandle<()>>>,
    account_task: Mutex<Option<JoinHandle<()>>>,
    quotes: Mutex<HashMap<String, JoinHandle<()>>>,
    depths: Mutex<HashMap<String, JoinHandle<()>>>,
    /// The chart symbols' quotes (`data.subscribe`).
    streams: Mutex<HashMap<String, JoinHandle<()>>>,
    /// The tick charts' ticks (`data.watchTicks`).
    tick_streams: Mutex<HashMap<String, JoinHandle<()>>>,
    lists: tokio::sync::Mutex<()>,
    /// The contracts, on the venue they are routed to, whose order rules a direct login has (`learn_rules`).
    rules: Mutex<HashSet<(i32, String)>>,
}

impl Conn {
    fn new(client: Link, target: String, generation: u64, client_id: i32) -> Self {
        Self {
            client,
            target,
            generation,
            client_id,
            tasks: Mutex::new(Vec::new()),
            account_task: Mutex::new(None),
            quotes: Mutex::new(HashMap::new()),
            depths: Mutex::new(HashMap::new()),
            streams: Mutex::new(HashMap::new()),
            tick_streams: Mutex::new(HashMap::new()),
            lists: tokio::sync::Mutex::new(()),
            rules: Mutex::new(HashSet::new()),
        }
    }

    fn abort_all(&self) {
        for t in lock(&self.tasks).drain(..) {
            t.abort();
        }
        if let Some(t) = lock(&self.account_task).take() {
            t.abort();
        }
        self.abort_feeds();
    }

    /// Stop the market data feeds.
    fn abort_feeds(&self) {
        for tasks in [&self.quotes, &self.depths, &self.streams, &self.tick_streams] {
            for (_, t) in lock(tasks).drain() {
                t.abort();
            }
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// One task per wanted ticker: the tasks of the others are stopped, the missing ones started (`spawn`). With
/// `restart_finished`, a task that ended is started again.
fn sync_tasks(tasks: &mut HashMap<String, JoinHandle<()>>, wanted: HashSet<String>, restart_finished: bool, spawn: impl Fn(String) -> JoinHandle<()>) {
    tasks.retain(|t, h| {
        let keep = wanted.contains(t) && !(restart_finished && h.is_finished());
        if !keep {
            h.abort();
        }
        keep
    });
    for ticker in wanted {
        if tasks.contains_key(&ticker) {
            continue;
        }
        let task = spawn(ticker.clone());
        tasks.insert(ticker, task);
    }
}

pub struct Ibkr {
    pub store: Arc<Store>,
    /// Questions to the user (a direct login's second factor).
    pub prompts: Arc<Prompts>,
    /// Chart data: symbols, bars.
    pub data: DataFeed,
    /// The trading requests of a ticker, one at a time.
    pub turns: Turns,
    /// The chart symbols whose quotes the app wants.
    streamed: Mutex<Vec<String>>,
    /// The symbols of the tick charts.
    tick_streamed: Mutex<Vec<String>>,
    config: watch::Sender<Option<Config>>,
    conn: Mutex<Option<Arc<Conn>>>,
    generation: AtomicU64,
    /// Ticker → contract to trade it with.
    contracts: Mutex<HashMap<String, Contract>>,
    /// Contract id → contract as looked up, for the rows the broker reports (their own contract has no venue).
    by_id: Mutex<HashMap<i32, Contract>>,
    /// Contract id → price step.
    ticks: Mutex<HashMap<i32, f64>>,
    /// Contract id → the smallest order and the size step IB gives (`broker.instrument`).
    sizes: Mutex<HashMap<i32, (Option<f64>, Option<f64>)>>,
    /// Contract id → the venues an order may be routed to (the ticket's Routing).
    routes: Mutex<HashMap<i32, Vec<String>>>,
    /// The tickers whose quotes the app wants.
    watched: Mutex<Vec<String>>,
    /// The tickers whose order book the app wants.
    watched_depth: Mutex<Vec<String>>,
}

impl Ibkr {
    pub fn new(out: Out) -> Arc<Self> {
        Arc::new(Self {
            prompts: Arc::new(Prompts::new(out.clone())),
            data: DataFeed::new(std::env::var_os("OPENTRADER_PLUGIN_DATA").filter(|d| !d.is_empty()).map(PathBuf::from)),
            turns: Turns::default(),
            streamed: Mutex::new(Vec::new()),
            tick_streamed: Mutex::new(Vec::new()),
            store: Arc::new(Store::new(out)),
            config: watch::Sender::new(None),
            conn: Mutex::new(None),
            generation: AtomicU64::new(0),
            contracts: Mutex::new(HashMap::new()),
            by_id: Mutex::new(HashMap::new()),
            ticks: Mutex::new(HashMap::new()),
            sizes: Mutex::new(HashMap::new()),
            routes: Mutex::new(HashMap::new()),
            watched: Mutex::new(Vec::new()),
            watched_depth: Mutex::new(Vec::new()),
        })
    }

    fn out(&self) -> &Out {
        self.store.out()
    }

    /// New settings: reconnect when they changed.
    pub fn configure(&self, cfg: Config) {
        self.config.send_if_modified(|c| {
            let changed = c.as_ref() != Some(&cfg);
            *c = Some(cfg);
            changed
        });
    }

    fn current(&self) -> Result<Arc<Conn>, String> {
        lock(&self.conn).clone().ok_or_else(|| {
            if let Some(cfg) = self.config.borrow().as_ref() {
                format!("Not connected to {}", cfg.target())
            } else {
                "The plugin is not configured yet".to_string()
            }
        })
    }

    /// The connection for a chart data request. Not connected yet: busy, so the app asks again a little later.
    pub fn data_link(&self) -> Result<Link, crate::rpc::RpcError> {
        self.current().map(|c| c.client.clone()).map_err(|e| crate::rpc::RpcError::new(crate::datafeed::BUSY, e))
    }

    fn is_current(&self, generation: u64) -> bool {
        self.generation.load(Ordering::SeqCst) == generation
    }
}

#[cfg(test)]
mod tests {
    use super::sync_tasks;
    use std::collections::{HashMap, HashSet};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    /// The tasks of `a` end at once, the others run until stopped; `started` lists the tickers in the order asked.
    #[tokio::test]
    async fn tasks_follow_the_wanted_tickers() {
        let started: Arc<Mutex<Vec<String>>> = Default::default();
        let spawn = |ticker: String| {
            started.lock().unwrap().push(ticker.clone());
            tokio::spawn(async move {
                if ticker != "A" {
                    std::future::pending::<()>().await;
                }
            })
        };
        let wanted = |list: &[&str]| -> HashSet<String> { list.iter().map(|t| t.to_string()).collect() };
        let take = || -> Vec<String> {
            let mut v: Vec<String> = started.lock().unwrap().drain(..).collect();
            v.sort();
            v
        };
        let mut tasks = HashMap::new();
        sync_tasks(&mut tasks, wanted(&["A", "B"]), false, spawn);
        assert_eq!(take(), vec!["A", "B"]);
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(tasks["A"].is_finished() && !tasks["B"].is_finished());
        // A task that ended is left as it is, a running one too; a ticker no longer wanted has its task stopped.
        let b = tasks["B"].abort_handle();
        sync_tasks(&mut tasks, wanted(&["A", "C"]), false, spawn);
        assert_eq!(take(), vec!["C"]);
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(b.is_finished() && !tasks.contains_key("B") && !tasks["C"].is_finished());
        // Asked to, it starts the ended one again and keeps the running one.
        sync_tasks(&mut tasks, wanted(&["A", "C"]), true, spawn);
        assert_eq!(take(), vec!["A"]);
        assert_eq!(tasks.len(), 2);
        for (_, t) in tasks {
            t.abort();
        }
    }
}
