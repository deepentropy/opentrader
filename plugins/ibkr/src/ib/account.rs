//! The selected account's values, positions and P&L, and the orders, fills and order notices the broker reports.
use super::{lock, Conn, Ibkr};
use crate::link::Feed;
use crate::orders;
use crate::state::{OrdRow, PosRow, Tables};
use crate::symbols;
use crate::wire::*;
use ibapi::accounts::{AccountSummaryResult, AccountUpdate, PnL, PnLSingle};
use ibapi::contracts::Contract;
use ibapi::orders::{ExecutionSide, Executions, Order as IbOrder, OrderStatusKind, OrderUpdate, Orders};
use ibapi::subscriptions::SubscriptionItem;
use ibapi::{Notice, NoticeCategory};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;
use tokio::task::JoinHandle;

/// Aborts its tasks when dropped (an account switch drops the per-position feeds with the account task).
#[derive(Default)]
struct Tasks(HashMap<i32, JoinHandle<()>>);

impl Drop for Tasks {
    fn drop(&mut self) {
        for (_, t) in self.0.drain() {
            t.abort();
        }
    }
}

impl Ibkr {
    // ── Account ────────────────────────────────────────────────────────────

    pub(super) fn start_account(self: &Arc<Self>, conn: &Arc<Conn>, account: String) {
        let me = self.clone();
        let c = conn.clone();
        let task = tokio::spawn(async move { me.run_account(c, account).await });
        if let Some(old) = lock(&conn.account_task).replace(task) {
            old.abort();
        }
    }

    async fn run_account(self: Arc<Self>, conn: Arc<Conn>, account: String) {
        let mut updates = match conn.client.account_updates(&account).await {
            Ok(s) => s,
            Err(e) => return self.account_error(&conn, &e),
        };
        let mut pnl = conn.client.pnl(&account).await;
        // The values the account updates leave out (SMA, Reg T equity, day trades left…).
        let mut summary = conn.client.account_summary().await;
        let mut feeds = Tasks::default();
        let mine = |t: &Tables| t.account.as_deref() == Some(account.as_str());
        loop {
            tokio::select! {
                item = updates.next() => match item {
                    Some(Ok(SubscriptionItem::Data(AccountUpdate::AccountValue(v)))) => self.store.update(|t| {
                        if mine(t) {
                            t.values.insert((v.key.clone(), v.currency.clone()), v.value.clone());
                        }
                    }),
                    Some(Ok(SubscriptionItem::Data(AccountUpdate::PortfolioValue(p)))) => {
                        let cid = p.contract.contract_id;
                        if p.position == 0.0 {
                            if let Some(h) = feeds.0.remove(&cid) {
                                h.abort();
                            }
                            self.store.update(|t| { t.positions.remove(&cid); });
                        } else {
                            let mult: f64 = p.contract.multiplier.parse().ok().filter(|m: &f64| *m > 0.0).unwrap_or(1.0);
                            let row = PosRow {
                                contract_id: cid,
                                ticker: symbols::ticker_of(&p.contract),
                                qty: p.position,
                                avg_price: p.average_cost / mult,
                                last: orders::positive(Some(p.market_price)),
                                unrealized: orders::finite(Some(p.unrealized_pnl)),
                                realized: orders::finite(Some(p.realized_pnl)),
                            };
                            self.store.update(|t| {
                                if !mine(t) {
                                    return;
                                }
                                // The P&L feed's live figures win over the portfolio's, which lag.
                                let live = t.positions.get(&cid).map(|q| (q.last, q.unrealized));
                                let mut row = row;
                                if let Some((last, unrealized)) = live {
                                    row.last = last.or(row.last);
                                    row.unrealized = unrealized.or(row.unrealized);
                                }
                                t.positions.insert(cid, row);
                            });
                            feeds.0.entry(cid).or_insert_with(|| {
                                let me = self.clone();
                                let c = conn.clone();
                                let a = account.clone();
                                tokio::spawn(async move { me.run_pnl_single(c, a, cid, mult).await })
                            });
                        }
                    }
                    Some(Ok(SubscriptionItem::Data(_))) => {}
                    Some(Ok(SubscriptionItem::Notice(n))) => self.log_notice(&n),
                    Some(Err(e)) if e.is_connection_lost() => return,
                    Some(Err(e)) => return self.account_error(&conn, &e.to_string()),
                    None => return,
                },
                item = next_of(&mut summary) => match item {
                    Some(Ok(SubscriptionItem::Data(AccountSummaryResult::Summary(s)))) if s.account == account => {
                        self.store.update(|t| {
                            if mine(t) {
                                // The account updates' own value wins.
                                t.values.entry((s.tag.clone(), s.currency.clone())).or_insert(s.value.clone());
                            }
                        });
                    }
                    Some(Ok(_)) => {}
                    Some(Err(_)) | None => summary = None,
                },
                item = next_of(&mut pnl) => match item {
                    Some(Ok(SubscriptionItem::Data(PnL { realized_pnl, unrealized_pnl, .. }))) => self.store.update(|t| {
                        if mine(t) {
                            t.pnl = (orders::finite(realized_pnl).or(t.pnl.0), orders::finite(unrealized_pnl).or(t.pnl.1));
                        }
                    }),
                    Some(Ok(_)) => {}
                    Some(Err(_)) | None => pnl = None,
                },
            }
        }
    }

    async fn run_pnl_single(self: Arc<Self>, conn: Arc<Conn>, account: String, cid: i32, mult: f64) {
        let Some(mut sub) = conn.client.pnl_single(&account, cid).await else { return };
        while let Some(item) = sub.next().await {
            match item {
                Ok(SubscriptionItem::Data(PnLSingle { position, unrealized_pnl, realized_pnl, value, .. })) => {
                    self.store.update(|t| {
                        if t.account.as_deref() != Some(account.as_str()) {
                            return;
                        }
                        if let Some(p) = t.positions.get_mut(&cid) {
                            if let (Some(v), true) = (orders::finite(Some(value)), position != 0.0) {
                                p.last = Some(orders::price_of_value(v, position, mult));
                            }
                            p.unrealized = orders::finite(Some(unrealized_pnl)).or(p.unrealized);
                            p.realized = orders::finite(Some(realized_pnl)).or(p.realized);
                        }
                    });
                }
                Ok(SubscriptionItem::Notice(_)) => {}
                Err(_) => return,
            }
        }
    }

    fn account_error(&self, conn: &Conn, e: &str) {
        if self.is_current(conn.generation) {
            self.store.update(|t| t.alarm("error", format!("Account updates stopped: {e}")));
        }
    }

    pub fn select_account(self: &Arc<Self>, account: &str) -> Result<(), String> {
        let conn = self.current()?;
        let known = self.store.update(|t| {
            if !t.accounts.iter().any(|a| a == account) {
                return false;
            }
            if t.account.as_deref() != Some(account) {
                t.account = Some(account.to_string());
                t.values.clear();
                t.pnl = (None, None);
                t.positions.clear();
            }
            true
        });
        if !known {
            return Err(format!("Unknown account {account}"));
        }
        self.start_account(&conn, account.to_string());
        Ok(())
    }

    // ── Orders ─────────────────────────────────────────────────────────────

    /// Read the open and completed orders and the week's executions.
    pub(super) async fn load_lists(self: &Arc<Self>, conn: &Arc<Conn>) {
        let _guard = conn.lists.lock().await;
        for completed in [false, true] {
            let what = if completed { "completed orders" } else { "open orders" };
            match conn.client.orders(completed).await {
                Ok(items) => {
                    println!("[info] {what}: {}", items.len());
                    for item in items {
                        match item {
                            Orders::OrderData(d) => {
                                let msg = non_empty(&d.order_state.reject_reason).or_else(|| non_empty(&d.order_state.warning_text));
                                self.apply_order(conn, &d.contract, &d.order, d.order_id, &d.order_state.status, msg);
                            }
                            Orders::OrderStatus(s) => self.apply_status(&s),
                        }
                    }
                }
                Err(e) => println!("[warn] reading the {what} failed: {e}"),
            }
        }
        match conn.client.executions().await {
            Ok(items) => self.store.update(|t| {
                for item in items {
                    match item {
                        Executions::ExecutionData(d) => apply_execution(t, &d.contract, &d.execution, false),
                        Executions::CommissionReport(c) => apply_commission(t, &c.execution_id, c.commission, c.realized_pnl),
                    }
                }
            }),
            Err(e) => println!("[warn] reading the executions failed: {e}"),
        }
        self.follow_waiting(conn);
    }

    pub(super) async fn run_orders(self: Arc<Self>, conn: Arc<Conn>, mut stream: Feed<OrderUpdate>) {
        loop {
            while let Some(item) = stream.next().await {
                match item {
                    Ok(SubscriptionItem::Data(u)) => match u {
                        // A preview's what-if order is answered on its own request: never an order of the account.
                        OrderUpdate::OpenOrder(d) if d.order.what_if => {}
                        OrderUpdate::OpenOrder(d) => {
                            let msg = non_empty(&d.order_state.reject_reason).or_else(|| non_empty(&d.order_state.warning_text));
                            self.apply_order(&conn, &d.contract, &d.order, d.order_id, &d.order_state.status, msg);
                        }
                        OrderUpdate::OrderStatus(s) => self.apply_status(&s),
                        // A new fill comes with request id -1; the answers to the executions request (at connection) come here
                        // too, with that request's id, and are history.
                        OrderUpdate::ExecutionData(d) => self.store.update(|t| apply_execution(t, &d.contract, &d.execution, d.request_id < 0)),
                        OrderUpdate::CommissionReport(c) => {
                            self.store.update(|t| apply_commission(t, &c.execution_id, c.commission, c.realized_pnl))
                        }
                        OrderUpdate::OrderBound(_) => {}
                    },
                    Ok(SubscriptionItem::Notice(n)) => self.order_notice(&conn, &n),
                    Err(e) => {
                        if !self.is_current(conn.generation) {
                            return;
                        }
                        println!("[warn] order stream ended: {e}");
                        break;
                    }
                }
            }
            if !self.is_current(conn.generation) {
                return;
            }
            // The stream ended (it survives socket retries, so this is rare): ask again, then read the lists again.
            tokio::time::sleep(Duration::from_secs(2)).await;
            match conn.client.order_updates().await {
                Ok(s) => {
                    stream = s;
                    self.load_lists(&conn).await;
                }
                Err(_) if !conn.client.is_connected() => continue,
                Err(e) => {
                    self.store.update(|t| t.alarm("error", format!("Order updates stopped: {e}")));
                    return;
                }
            }
        }
    }

    fn apply_order(&self, conn: &Conn, c: &Contract, o: &IbOrder, order_id: i32, status: &OrderStatusKind, message: Option<String>) {
        let key = orders::order_key(o.client_id, order_id, o.perm_id);
        let mine = o.client_id == conn.client_id && order_id > 0;
        let row = OrdRow { message, ..order_row(key, order_id, o.client_id, c, o, orders::status_of(status), mine) };
        self.store.update(|t| t.upsert_order(row));
    }

    fn apply_status(&self, s: &ibapi::orders::OrderStatus) {
        let key = orders::order_key(s.client_id, s.order_id, s.perm_id);
        let status = orders::status_of(&s.status);
        self.store.update(|t| {
            t.update_status(&key, s.perm_id, |o| {
                o.status = status;
                o.filled = s.filled;
                o.avg_fill = orders::positive(s.average_fill_price).or(o.avg_fill);
            })
        });
    }

    /// An order-bound notice: a rejection marks the order, the rest goes to the notifications log.
    fn order_notice(&self, conn: &Conn, n: &Notice) {
        let category = n.category();
        if matches!(category, NoticeCategory::Cancellation) {
            return;
        }
        let key = n.request_id.map(|id| orders::order_key(conn.client_id, id, 0));
        // "Cannot be cancelled, state: Cancelled": a leg its one-cancels-all group cancelled first (`cancel_all`). And
        // what the cancel of a bracket's held legs is answered beside its confirmation (`withdraw`).
        let moot = self.store.read(|t| {
            let order = key.as_ref().and_then(|k| t.orders.get(k));
            order.is_some_and(|o| n.code == 10148 && o.is_exit_leg() || matches!(n.code, 161 | 10147 | 10148) && o.status == OrderStatus::Rejected)
        });
        if moot {
            return;
        }
        let quiet = self.store.update(|t| {
            let quiet = key.as_ref().is_some_and(|k| t.guarded.contains(k));
            if let Some(k) = &key {
                // An error on an order IB never acknowledged refuses it too: the API's own checks (10243, a
                // fractional size) answer with error codes outside the rejection range.
                let unsent = t.orders.get(k).is_some_and(|o| o.status == OrderStatus::Placing)
                    && matches!(category, NoticeCategory::Error | NoticeCategory::RequestError);
                if matches!(category, NoticeCategory::OrderRejection) || unsent {
                    t.reject(k, &n.message);
                } else {
                    t.update_status(k, 0, |o| o.message = Some(n.message.clone()));
                }
            }
            quiet && key.as_ref().and_then(|k| t.orders.get(k)).is_some_and(|o| o.status == OrderStatus::Rejected)
        });
        // Told by `mend_exits` if the exit cannot be put back.
        if quiet {
            return println!("[warn] exit {}: {} (code {})", key.unwrap_or_default(), n.message, n.code);
        }
        self.log_notice(n);
    }
}

/// Next item of an optional feed; pending forever when there is none.
async fn next_of<T>(sub: &mut Option<Feed<T>>) -> Option<crate::link::Item<T>> {
    match sub {
        Some(s) => s.next().await,
        None => std::future::pending().await,
    }
}

fn non_empty(s: &str) -> Option<String> {
    let s = s.trim();
    (!s.is_empty()).then(|| s.to_string())
}

/// The row of an order as sent or as the broker reports it.
pub(super) fn order_row(key: String, order_id: i32, client_id: i32, c: &Contract, o: &IbOrder, status: OrderStatus, mine: bool) -> OrdRow {
    let order_type = orders::type_of(&o.order_type);
    let (limit, stop) = orders::prices_of(order_type, o.limit_price, o.aux_price);
    OrdRow {
        key,
        order_id,
        perm_id: o.perm_id,
        client_id,
        parent_id: o.parent_id,
        parent_perm: o.parent_perm_id.unwrap_or(0),
        oca_group: o.oca_group.clone(),
        oca_type: o.oca_type,
        account: o.account.clone(),
        contract_id: c.contract_id,
        ticker: symbols::ticker_of(c),
        side: orders::side_of(&o.action),
        order_type,
        qty: o.total_quantity,
        filled: orders::finite(Some(o.filled_quantity)).unwrap_or(0.0).max(0.0),
        limit,
        stop,
        avg_fill: None,
        status,
        tif: o.tif.clone(),
        outside_rth: o.outside_rth,
        exchange: c.exchange.as_str().to_string(),
        message: None,
        mine,
        detached: false,
        updated_ms: orders::now_ms(),
    }
}

/// A fill. New fills of the live stream are told to the user; the ones read back at connection are not.
fn apply_execution(t: &mut Tables, c: &Contract, e: &ibapi::orders::Execution, live: bool) {
    let side = match e.side {
        ExecutionSide::Bought => Side::Buy,
        ExecutionSide::Sold => Side::Sell,
    };
    let order = t.orders.values().find(|o| (e.perm_id != 0 && o.perm_id == e.perm_id) || (o.order_id == e.order_id && o.order_id != 0 && o.client_id == e.client_id));
    let order_id = order.map(|o| o.key.clone()).or_else(|| (e.perm_id != 0).then(|| format!("p{}", e.perm_id)));
    let order_type = order.map_or(OrderType::Market, |o| o.order_type);
    let prev = t.executions.get(&e.execution_id);
    let fresh = prev.is_none_or(|p| p.exec.qty == 0.0);
    let exec = Execution {
        id: e.execution_id.clone(),
        order_id,
        ticker: symbols::ticker_of(c),
        side,
        qty: e.shares,
        price: e.price,
        time_ms: orders::parse_time(&e.time).unwrap_or_else(orders::now_ms),
        commission: prev.and_then(|p| p.exec.commission),
        realized_pnl: prev.and_then(|p| p.exec.realized_pnl),
    };
    // Only a fill of the last minute is news (a fill the broker sends again after a reconnection is not).
    if live && fresh && exec.time_ms > orders::now_ms() - 60_000.0 {
        t.event(BrokerEvent {
            kind: "executed".into(),
            ticker: exec.ticker.clone(),
            side,
            order_type,
            qty: e.shares,
            price: Some(e.price),
            message: None,
        });
    }
    t.executions.insert(exec.id.clone(), crate::state::ExecRow { exec, account: e.account_number.clone(), perm_id: e.perm_id });
}

/// A fill's commission and realized P&L, which come after it (or, rarely, before).
fn apply_commission(t: &mut Tables, exec_id: &str, commission: f64, realized: Option<f64>) {
    let row = t.executions.entry(exec_id.to_string()).or_insert_with(|| crate::state::ExecRow {
        exec: Execution {
            id: exec_id.to_string(),
            order_id: None,
            ticker: String::new(),
            side: Side::Buy,
            qty: 0.0,
            price: 0.0,
            time_ms: orders::now_ms(),
            commission: None,
            realized_pnl: None,
        },
        account: String::new(),
        perm_id: 0,
    });
    row.exec.commission = orders::finite(Some(commission));
    row.exec.realized_pnl = orders::finite(realized);
}
