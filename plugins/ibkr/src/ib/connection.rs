//! The connection's life: the supervisor that keeps one up, the connection itself and its notices.
use super::{lock, Config, Conn, Connection, Ibkr};
use crate::direct;
use crate::link::{Link, Notices};
use ibapi::{Client, Error as IbError, Notice, NoticeCategory};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{oneshot, watch};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Notice codes of IB Gateway / TWS about its own link to the broker's servers.
const SERVERS_LOST: i32 = 1100;
const SERVERS_BACK: i32 = 1101;
const SERVERS_BACK_DATA_KEPT: i32 = 1102;
const RETRY_MIN: Duration = Duration::from_secs(2);
const RETRY_MAX: Duration = Duration::from_secs(30);

impl Ibkr {
    // ── Connection ─────────────────────────────────────────────────────────

    /// Keep a connection up with the latest settings.
    pub async fn supervise(self: Arc<Self>) {
        let mut rx = self.config.subscribe();
        loop {
            let cfg = rx.borrow_and_update().clone();
            match cfg {
                Some(cfg) => self.run_config(&cfg, &mut rx).await,
                None => {
                    if rx.changed().await.is_err() {
                        return;
                    }
                }
            }
        }
    }

    /// Connect with `cfg` and stay connected until the settings change.
    async fn run_config(self: &Arc<Self>, cfg: &Config, rx: &mut watch::Receiver<Option<Config>>) {
        let mut delay = RETRY_MIN;
        let mut last_error: Option<String> = None;
        loop {
            match self.connect(cfg).await {
                Ok(ended) => {
                    delay = RETRY_MIN;
                    last_error = None;
                    tokio::select! {
                        _ = ended => {
                            self.drop_connection().await;
                            self.store.update(|t| {
                                t.connected = false;
                                t.clear_account();
                                t.link_lost("error", format!("Lost the connection to {}. Reconnecting.", cfg.target()));
                            });
                        }
                        _ = rx.changed() => {
                            self.drop_connection().await;
                            self.store.update(|t| { t.connected = false; t.clear_account(); t.link_changed(); });
                            return;
                        }
                    }
                }
                Err(msg) => {
                    // Said once; the retries are quiet until the reason changes.
                    if last_error.as_deref() != Some(msg.as_str()) {
                        self.store.update(|t| {
                            t.connected = false;
                            t.notice("warn", msg.clone());
                        });
                        last_error = Some(msg);
                    }
                }
            }
            tokio::select! {
                _ = tokio::time::sleep(delay) => {}
                _ = rx.changed() => {
                    self.store.update(|t| t.link_changed());
                    return;
                }
            }
            delay = (delay * 2).min(RETRY_MAX);
        }
    }

    /// Connect and start the connection's tasks. The receiver resolves when the connection is gone for good.
    async fn connect(self: &Arc<Self>, cfg: &Config) -> Result<oneshot::Receiver<()>, String> {
        let target = cfg.target();
        let (client, notices) = match &cfg.connection {
            Connection::Gateway { host, port } => {
                let address = format!("{host}:{port}");
                let attempt = tokio::time::timeout(
                    CONNECT_TIMEOUT,
                    Client::builder().address(address.as_str()).client_id(cfg.client_id).connect_with_notice_stream(),
                )
                .await;
                match attempt {
                    Ok(Ok((client, notices))) => (Link::Gateway(Arc::new(client)), Notices::Gateway(notices)),
                    Ok(Err(e)) => return Err(connect_error(&e, cfg)),
                    Err(_) => return Err(format!("No answer from {target}. {ENABLE_API}")),
                }
            }
            Connection::Direct(login) => {
                let (client, notices) = direct::connect(login, cfg.client_id, &self.prompts).await?;
                (Link::Direct(client), Notices::Direct(notices))
            }
        };
        let accounts = match client.managed_accounts().await {
            Ok(a) if !a.is_empty() => a,
            Ok(_) => {
                client.disconnect().await;
                return Err(format!("{target} lists no account"));
            }
            Err(e) => {
                client.disconnect().await;
                return Err(format!("{target} did not list the accounts: {e}"));
            }
        };
        client.prefer_delayed().await;
        let order_stream = match client.order_updates().await {
            Ok(s) => s,
            Err(e) => {
                client.disconnect().await;
                return Err(format!("{target} refused the order updates: {e}"));
            }
        };

        let generation = self.generation.fetch_add(1, Ordering::SeqCst) + 1;
        let conn = Arc::new(Conn {
            client: client.clone(),
            target: target.clone(),
            generation,
            client_id: cfg.client_id,
            tasks: Mutex::new(Vec::new()),
            account_task: Mutex::new(None),
            quotes: Mutex::new(HashMap::new()),
            depths: Mutex::new(HashMap::new()),
            streams: Mutex::new(HashMap::new()),
            lists: tokio::sync::Mutex::new(()),
            rules: Mutex::new(HashSet::new()),
        });
        *lock(&self.conn) = Some(conn.clone());
        let account = self.store.update(|t| {
            let account = t.account.clone().filter(|a| accounts.contains(a)).or_else(|| accounts.first().cloned());
            t.clear_account();
            t.connected = true;
            t.accounts = accounts.clone();
            t.account = account.clone();
            let kind = if account.as_deref().is_some_and(|a| a.starts_with('D')) { "paper" } else { "live" };
            t.notice("info", format!("Connected to {target} ({kind} account {})", account.clone().unwrap_or_default()));
            t.link_back(&target);
            account
        });

        let (ended_tx, ended) = oneshot::channel();
        let me = self.clone();
        let c = conn.clone();
        let orders_task = tokio::spawn(async move { me.run_orders(c, order_stream).await });
        let me = self.clone();
        let c = conn.clone();
        let notice_task = tokio::spawn(async move { me.run_notices(c, notices, ended_tx).await });
        let me = self.clone();
        let c = conn.clone();
        let watchdog = tokio::spawn(async move { me.watch_link(c).await });
        lock(&conn.tasks).extend([orders_task, notice_task, watchdog]);
        if let Some(a) = account {
            self.start_account(&conn, a);
        }
        let me = self.clone();
        let c = conn.clone();
        tokio::spawn(async move { me.load_lists(&c).await });
        self.sync_quotes(&conn);
        self.sync_depths(&conn);
        self.sync_streams(&conn);
        Ok(ended)
    }

    async fn drop_connection(&self) {
        self.generation.fetch_add(1, Ordering::SeqCst);
        let conn = lock(&self.conn).take();
        if let Some(conn) = conn {
            conn.abort_all();
            conn.client.disconnect().await;
        }
    }

    /// The socket's state as `connected`: false while the client retries a dropped socket.
    async fn watch_link(self: Arc<Self>, conn: Arc<Conn>) {
        loop {
            tokio::time::sleep(Duration::from_secs(2)).await;
            if !self.is_current(conn.generation) {
                return;
            }
            let up = conn.client.is_connected();
            if self.store.read(|t| t.connected) != up {
                self.store.update(|t| {
                    t.connected = up;
                    if !up {
                        t.link_lost("warn", format!("The connection to {} dropped. Retrying.", conn.target));
                    }
                });
            }
        }
    }

    async fn run_notices(self: Arc<Self>, conn: Arc<Conn>, mut notices: Notices, ended: oneshot::Sender<()>) {
        while let Some(n) = notices.next().await {
            if !self.is_current(conn.generation) {
                return;
            }
            if n.code == ibapi::TRANSPORT_RECONNECT_CODE {
                // The socket is back: subscriptions are gone, the events of the gap are lost.
                self.store.update(|t| {
                    t.connected = true;
                    t.notice("info", format!("The connection to {} is back", conn.target));
                    t.link_back(&conn.target);
                });
                conn.client.prefer_delayed().await;
                if let Some(a) = self.store.read(|t| t.account.clone()) {
                    self.start_account(&conn, a);
                }
                for (_, t) in lock(&conn.quotes).drain().chain(lock(&conn.depths).drain()).chain(lock(&conn.streams).drain()) {
                    t.abort();
                }
                self.sync_quotes(&conn);
                self.sync_depths(&conn);
                self.sync_streams(&conn);
                self.load_lists(&conn).await;
                continue;
            }
            // Farm status chatter (2104, 2106, 2158…) and data advisories.
            if n.connectivity_status().is_some() || n.is_data_advisory() {
                continue;
            }
            match n.code {
                // IB Gateway / TWS itself lost the broker's servers, then has them again.
                SERVERS_LOST => self.store.update(|t| t.link_lost("error", format!("{} (code {})", n.message, n.code))),
                SERVERS_BACK | SERVERS_BACK_DATA_KEPT => {
                    self.log_notice(&n);
                    self.store.update(|t| t.link_back("Interactive Brokers"));
                }
                _ => self.log_notice(&n),
            }
        }
        // The client gave up retrying the socket.
        let _ = ended.send(());
    }

    pub(super) fn log_notice(&self, n: &Notice) {
        let level = match n.category() {
            NoticeCategory::Error | NoticeCategory::RequestError | NoticeCategory::OrderRejection => "error",
            NoticeCategory::Warning | NoticeCategory::SystemMessage => "warn",
            _ => "info",
        };
        self.store.update(|t| t.notice(level, format!("{} (code {})", n.message, n.code)));
    }
}

const ENABLE_API: &str = "Start IB Gateway or TWS, log in, and enable the API: Configure > Settings > API > Settings, tick \
\"Enable ActiveX and Socket Clients\", set the socket port to the plugin's port and allow 127.0.0.1. Retrying.";

fn connect_error(e: &IbError, cfg: &Config) -> String {
    let address = match &cfg.connection {
        Connection::Gateway { host, port } => format!("{host}:{port}"),
        Connection::Direct(_) => String::new(),
    };
    match e {
        IbError::Io(_) | IbError::ConnectionFailed | IbError::ConnectionReset => {
            format!("IB Gateway / TWS not reachable at {address}. {ENABLE_API}")
        }
        IbError::ConnectionRejected(m) => format!("IB Gateway / TWS at {address} refused the connection: {m}"),
        IbError::ServerVersion(..) => "This IB Gateway / TWS is too old: install version 10.40 or newer.".into(),
        IbError::Notice(n) if n.code == 326 => {
            format!("Client ID {} is already in use on {address}: pick another client ID in the plugin's settings.", cfg.client_id)
        }
        other => format!("Connection to IB Gateway / TWS at {address} failed: {other}"),
    }
}
