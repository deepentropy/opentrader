//! The app's trading requests: orders placed, changed and cancelled, positions closed and their exits.
use super::account::order_row;
use super::{lock, Conn, Ibkr};
use crate::link::Link;
use crate::orders::{self, Leg, EXIT_GROUP};
use crate::state::{shares, Bracket, Mend, OrdRow, PosRow, Tables};
use crate::symbols;
use crate::turns::Held;
use crate::wire::*;
use ibapi::contracts::Contract;
use ibapi::orders::{OcaType, Order as IbOrder};
use std::sync::Arc;
use std::time::Duration;

/// How long a request waits for the broker to accept or refuse an order before answering anyway.
const SETTLE: Duration = Duration::from_secs(8);
/// How long the exits the broker cancels with an order of their group have to show as cancelled.
const EXIT_GONE: Duration = Duration::from_secs(2);
const CLOSE_WAITS: &str = "An order that closes this position is waiting to fill: cancel it first";
/// How long a bracket's order has to show that it went although the leg that sends it was refused.
const HELD_BACK: Duration = Duration::from_secs(1);
/// How long an order waits for the broker's rules of its contract (`learn_rules`).
const RULES_WAIT: Duration = Duration::from_secs(3);

impl Ibkr {
    // ── Trading ────────────────────────────────────────────────────────────

    fn account(&self) -> Result<String, String> {
        self.store.read(|t| t.account.clone()).ok_or_else(|| "No account selected".to_string())
    }

    /// Send orders and wait for the broker to accept or refuse the first. A refusal is the request's error.
    async fn send(&self, conn: &Conn, contract: &Contract, legs: &[IbOrder]) -> Result<String, String> {
        let keys: Vec<String> = legs.iter().map(|o| orders::order_key(conn.client_id, o.order_id, 0)).collect();
        self.store.update(|t| {
            for (o, key) in legs.iter().zip(&keys) {
                t.upsert_order(order_row(key.clone(), o.order_id, conn.client_id, contract, o, OrderStatus::Placing, true));
                t.awaiting.insert(key.clone());
            }
        });
        let result = self.submit_and_settle(conn, contract, legs, &keys).await;
        self.store.update(|t| {
            for k in &keys {
                t.awaiting.remove(k);
            }
        });
        result.map(|_| keys[0].clone())
    }

    async fn submit_and_settle(&self, conn: &Conn, contract: &Contract, legs: &[IbOrder], keys: &[String]) -> Result<(), String> {
        for (i, o) in legs.iter().enumerate() {
            if let Err(e) = conn.client.submit_order(contract, o).await {
                let msg = format!("The order was not sent: {e}");
                self.store.update(|t| keys.iter().for_each(|k| t.reject(k, &msg)));
                self.withdraw(conn, contract, &legs[..i]).await;
                return Err(msg);
            }
        }
        let (first, last) = (&keys[0], &keys[keys.len() - 1]);
        let settled = |t: &Tables| t.orders.get(first).is_none_or(|o| o.status != OrderStatus::Placing);
        // The last leg sends the bracket: refused itself, it leaves the others held at the broker, which says nothing
        // of them.
        let refused = |t: &Tables| t.orders.get(last).filter(|o| o.status == OrderStatus::Rejected).map(|o| o.message.clone().unwrap_or_else(|| "Rejected by the broker".into()));
        self.store.wait_until(SETTLE, |t| settled(t) || refused(t).is_some()).await;
        if let Some(why) = self.store.read(|t| refused(t).filter(|_| !settled(t))) {
            if !self.store.wait_until(HELD_BACK, settled).await {
                self.store.update(|t| keys.iter().for_each(|k| t.reject(k, &why)));
                self.withdraw(conn, contract, &legs[..legs.len() - 1]).await;
                return Err(why);
            }
        }
        self.store.read(|t| match t.orders.get(first) {
            Some(o) if o.status == OrderStatus::Rejected => Err(o.message.clone().unwrap_or_else(|| "Rejected by the broker".into())),
            _ => Ok(()),
        })
    }

    /// Take back the first legs of a bracket that did not go whole: the broker holds them, and a held leg is in no list of
    /// orders. "Not found" is as good as cancelled.
    async fn withdraw(&self, conn: &Conn, contract: &Contract, legs: &[IbOrder]) {
        for o in legs {
            if let Err(e) = conn.client.cancel_order(o.order_id).await {
                return self.store.update(|t| {
                    t.alarm("warn", format!("{}: a part of the order that was not sent may be held in IB, and could not be cancelled ({e}): check it in TWS", symbols::ticker_of(contract)))
                });
            }
        }
    }

    /// `held`: a market order's turn, kept until the position it changes shows it.
    pub async fn place(self: &Arc<Self>, ticket: OrderTicket, held: Option<Held>) -> Result<String, String> {
        orders::validate(&ticket)?;
        let conn = self.current()?;
        let account = self.account()?;
        let contract = self.contract_for(&conn, &ticket.ticker).await?;
        let ticket = orders::rounded(&ticket, self.tick_of(contract.contract_id));
        // A price under half a tick rounds to 0.
        orders::validate(&ticket)?;
        let contract = self.routed_for(&contract, &ticket);
        self.learn_rules(&conn, &contract, &ticket, &account).await;
        let mut ids = Vec::new();
        for _ in 0..orders::bracket_size(&ticket) {
            ids.push(conn.client.next_order_id().await);
        }
        let mut ids = ids.into_iter();
        let legs = orders::bracket(&ticket, &account, || ids.next().unwrap_or_default());
        let before = self.store.read(|t| t.positions.get(&contract.contract_id).cloned()).filter(|_| ticket.order_type == OrderType::Market);
        let of_leg = |leg: OrderType| legs.iter().skip(1).find(|o| orders::type_of(&o.order_type) == leg).map(|o| orders::order_key(conn.client_id, o.order_id, 0));
        let bracket = Bracket { order: orders::order_key(conn.client_id, legs[0].order_id, 0), take_profit: of_leg(OrderType::Limit), stop_loss: of_leg(OrderType::Stop) };
        let changes = self.store.update(|t| {
            t.guarded.extend(bracket.exits().cloned());
            t.change_count(contract.contract_id)
        });
        let held = held.map(Arc::new);
        let key = match self.send(&conn, &contract, &legs).await {
            Ok(key) => key,
            Err(e) => {
                self.unguard(&bracket);
                return Err(e);
            }
        };
        if bracket.exits().next().is_some() {
            self.mend_exits(conn.clone(), contract.clone(), account.clone(), bracket, changes, held.clone());
        }
        match before {
            Some(p) if orders::turns_over(&ticket, p.qty) => self.follow(conn, account, p, key.clone(), Vec::new(), held),
            Some(p) => self.keep_turn(p, key.clone(), held),
            None => {}
        }
        Ok(key)
    }

    /// A direct login looks the rules of a contract up at the session's first limit order on it, and that order waits for
    /// the answer. In a bracket whose order is a market one, that is the take profit: the order leaves alone, fills, and
    /// the take profit is refused ("Parent order is being cancelled"). A what-if limit order, which places nothing,
    /// makes the lookup before. Without an answer in time the order goes anyway. IB Gateway and TWS send a bracket
    /// whole.
    async fn learn_rules(&self, conn: &Conn, contract: &Contract, ticket: &OrderTicket, account: &str) {
        let key = (contract.contract_id, contract.exchange.as_str().to_string());
        if !matches!(conn.client, Link::Direct(_)) || !orders::needs_rules(ticket) || lock(&conn.rules).contains(&key) {
            return;
        }
        let mut probe = orders::rules_probe(ticket, account);
        probe.order_id = conn.client.next_order_id().await;
        // Refused or not, it was answered after the lookup.
        match tokio::time::timeout(RULES_WAIT, conn.client.what_if(contract, &probe)).await {
            Ok(_) => {
                lock(&conn.rules).insert(key);
            }
            Err(_) => println!("[warn] {}: no answer on its order rules, the order goes without them", ticket.ticker),
        }
    }

    fn unguard(&self, b: &Bracket) {
        self.store.update(|t| t.guarded.retain(|k| !b.exits().any(|x| x == k)));
    }

    /// Watch a bracket just sent: an exit the broker refused although the order filled is put back, once.
    fn mend_exits(self: &Arc<Self>, conn: Arc<Conn>, contract: Contract, account: String, b: Bracket, changes: u64, held: Option<Arc<Held>>) {
        let me = self.clone();
        tokio::spawn(async move {
            me.mend(&conn, &contract, &account, &b, changes, held).await;
            me.unguard(&b);
        });
    }

    /// `changes`: the count of the user's changes on the contract when the order was sent. `held`: the turn, taken here
    /// when the order had none.
    async fn mend(&self, conn: &Conn, contract: &Contract, account: &str, b: &Bracket, changes: u64, mut held: Option<Arc<Held>>) {
        let refused = |t: &Tables| !t.refused_exits(b).is_empty();
        let ended = |t: &Tables| t.orders.get(&b.order).is_none_or(|o| !o.status.active());
        // "Inactive" and "cancelled" can come before the refusal itself.
        let answered = |t: &Tables| b.exits().all(|k| t.orders.get(k).is_none_or(|o| matches!(o.status, OrderStatus::Working | OrderStatus::Filled | OrderStatus::Rejected)));
        self.store.wait_until(SETTLE, |t| refused(t) || (answered(t) && ended(t))).await;
        if self.store.read(ended) {
            // An exit held until its order fills may be refused then.
            self.store.wait_until(Duration::from_secs(1), refused).await;
        }
        if !self.store.read(refused) {
            return;
        }
        let resting = self.store.read(|t| t.orders.get(&b.order).is_some_and(|o| o.order_type != OrderType::Market));
        self.store.wait_until(if resting { HELD_BACK } else { SETTLE }, |t| answered(t) && ended(t)).await;
        let ticker = symbols::ticker_of(contract);
        // An order waiting for its price would fill without the exit it was sent with: it is taken back.
        let waits = |t: &Tables| t.orders.get(&b.order).filter(|o| o.status.active() && o.filled <= 0.0 && t.change_count(contract.contract_id) == changes).cloned();
        if let Some(order) = self.store.read(waits).filter(|_| resting && self.is_current(conn.generation)) {
            if let Err(e) = self.cancel_row(conn, &order).await {
                println!("[warn] {ticker}: {e}");
            }
            self.store.wait_until(SETTLE, ended).await;
            if self.store.read(|t| ended(t) && t.bracket_filled(b) <= 0.0) {
                self.tell_refused(b);
                return self.store.update(|t| t.alarm("warn", format!("{ticker}: the order was cancelled, as IB refused an exit it was sent with")));
            }
        }
        if self.store.read(ended) && self.store.read(|t| t.bracket_filled(b) <= 0.0) {
            // The order itself came to nothing, which was told.
            return println!("[info] {ticker}: the exits went with their order");
        }
        if held.is_none() {
            held = self.turns.queue(&ticker).come(SETTLE).await.ok().map(Arc::new);
        }
        // Still working, changed by the user since, or another account's tables: only told.
        let mine = |t: &Tables| t.account.as_deref() == Some(account) && t.change_count(contract.contract_id) == changes;
        if held.is_none() || !self.is_current(conn.generation) || !self.store.read(|t| ended(t) && mine(t)) {
            return self.tell_refused(b);
        }
        self.store.wait_until(SETTLE, |t| t.mend(b) != Mend::NotShown).await;
        let (what, legs, have) = self.store.read(|t| {
            let row = |k: &Option<String>| k.as_ref().and_then(|k| t.orders.get(k)).cloned();
            let legs = (row(&b.take_profit), row(&b.stop_loss));
            let active = |o: &Option<OrdRow>| o.clone().filter(|o| o.status.active());
            (t.mend(b), legs.clone(), (active(&legs.0), active(&legs.1)))
        });
        let (take_profit, stop_loss, qty, crossed) = match what {
            Mend::Put { take_profit, stop_loss, qty, crossed } => (take_profit, stop_loss, qty, crossed),
            Mend::Closed => return self.store.update(|t| t.notice("info", format!("{ticker}: IB refused an exit of the last order; the position is closed since"))),
            Mend::NotShown => return self.tell_refused(b),
        };
        let group = format!("{EXIT_GROUP}{}-{}", contract.contract_id, orders::now_ms() as u64);
        let outside = |leg: Leg| if leg == Leg::TakeProfit { &legs.0 } else { &legs.1 }.as_ref().is_some_and(|o| o.outside_rth);
        let missing = take_profit.is_some() && have.0.is_none() || stop_loss.is_some() && have.1.is_none();
        let side = legs.0.as_ref().or(legs.1.as_ref()).map_or(Side::Sell, |o| o.side);
        let done = if missing {
            self.reshape_exits(conn, contract, have, (take_profit, stop_loss), qty, |leg, price, qty| IbOrder {
                outside_rth: outside(leg),
                ..orders::grouped_exit(leg, side, qty, price, account, &group)
            })
            .await
        } else {
            Ok(())
        };
        self.store.update(|t| {
            if t.mend(b) == Mend::Closed {
                return t.notice("info", format!("{ticker}: an exit of the position filled while the one IB refused was put back"));
            }
            let works = |leg: Leg| {
                let old = if leg == Leg::TakeProfit { &b.take_profit } else { &b.stop_loss };
                t.orders.values().any(|o| o.status.active() && (o.oca_group == group || Some(&o.key) == old.as_ref()) && (o.order_type == OrderType::Limit) == (leg == Leg::TakeProfit))
            };
            let lost = orders::missing_exits(legs.0.is_some() && !works(Leg::TakeProfit), legs.1.is_some() && !works(Leg::StopLoss));
            let why = match (&done, crossed) {
                (Err(e), _) => format!("IB refused it, and again when it was put back: {e}"),
                (_, Some(_)) => "IB refused it, and the price has passed it since".to_string(),
                _ => "IB refused it".to_string(),
            };
            for k in b.exits() {
                if let Some(o) = t.orders.get_mut(k).filter(|o| o.status == OrderStatus::Rejected) {
                    o.detached = true;
                }
            }
            match lost {
                Some(lost) => t.alarm("error", format!("{ticker}: the position has {lost}. {why}")),
                None => t.notice("info", format!("{ticker}: IB refused an exit of the order at first; it was put back and works")),
            }
        });
    }

    /// The refusals held back while the exit could be put back, as any other order's.
    fn tell_refused(&self, b: &Bracket) {
        self.store.update(|t| {
            let rows: Vec<OrdRow> = t.refused_exits(b).into_iter().cloned().collect();
            for o in rows {
                let message = o.message.clone().unwrap_or_else(|| "Rejected by the broker".into());
                let exit = if o.order_type == OrderType::Limit { "take profit" } else { "stop loss" };
                t.notice("error", format!("{}: IB refused the {exit}, which is not in place: {message}", o.ticker));
                t.event(o.event("rejected", Some(message)));
            }
        });
    }

    /// Follow the market order `key`, which takes from the position `p` (a close, the app's Reverse), until it ends. The
    /// exits of a position that is gone are cancelled, or they would open a new one or add to it; not before the order
    /// filled: refused, or waiting for the market to open, it leaves the position as it was, and its stop loss with it.
    /// Those of a position still held are fitted to what is left (`fit_exits`).
    /// `before`: the exits as they were before the order.
    fn follow(self: &Arc<Self>, conn: Arc<Conn>, account: String, p: PosRow, key: String, before: Vec<OrdRow>, held: Option<Arc<Held>>) {
        if !self.store.update(|t| t.followed.insert(key.clone())) {
            return;
        }
        let me = self.clone();
        tokio::spawn(async move {
            me.follow_to_end(&conn, &account, &p, &key, before, held).await;
            me.store.update(|t| t.followed.remove(&key));
        });
    }

    /// Follow the orders that were already waiting when the plugin connected: IB Gateway restarts every night, while a
    /// close sent in the evening waits for the morning.
    pub(super) fn follow_waiting(self: &Arc<Self>, conn: &Arc<Conn>) {
        let (me, conn) = (self.clone(), conn.clone());
        tokio::spawn(async move {
            // The positions come on their own. A market order that opens one has none.
            let shown = |t: &Tables| t.orders.values().filter(|o| o.mine && o.status.active() && o.order_type == OrderType::Market).all(|o| t.positions.contains_key(&o.contract_id));
            me.store.wait_until(SETTLE, shown).await;
            let (account, orders) = me.store.read(|t| (t.account.clone(), t.waiting_closes()));
            let Some(account) = account.filter(|_| me.is_current(conn.generation)) else { return };
            for (p, key, before) in orders {
                me.follow(conn.clone(), account.clone(), p, key, before, None);
            }
        });
    }

    async fn follow_to_end(self: &Arc<Self>, conn: &Conn, account: &str, p: &PosRow, key: &str, before: Vec<OrdRow>, mut held: Option<Arc<Held>>) {
        let ended = |t: &Tables| t.turned_over(p, key) || t.orders.get(key).is_none_or(|o| !o.status.active());
        // The tables are the selected account's: another one selected meanwhile has its own exits.
        let mine = |t: &Tables| t.account.as_deref() == Some(account) && t.orders.contains_key(key);
        let waited = !self.store.wait_until(SETTLE, ended).await;
        if waited {
            // It waits (the market is closed): so do the exits, and other requests may run.
            held = None;
            while !self.store.wait_until(Duration::from_secs(60), ended).await {
                if !self.is_current(conn.generation) {
                    return;
                }
            }
        }
        if held.is_none() {
            held = self.turns.queue(&p.ticker).come(Duration::from_secs(60)).await.ok().map(Arc::new);
        }
        if !self.is_current(conn.generation) || !self.store.read(mine) {
            return;
        }
        if self.store.read(|t| t.turned_over(p, key)) {
            self.drop_exits(conn, p, key, waited).await;
        } else {
            self.fit_exits(conn, account, p, key, &before).await;
        }
        self.keep_turn(p.clone(), key.to_string(), held);
    }

    /// Order `key` closed the whole of `p`: cancel the exits that are left. `waited`: long after it was sent.
    async fn drop_exits(&self, conn: &Conn, p: &PosRow, key: &str, waited: bool) {
        // The broker cancels those of the order's own group.
        self.group_gone(p, key).await;
        if self.store.read(|t| t.exit_legs(p).is_empty()) {
            return;
        }
        // The position may have changed since the order was sent: only one that is gone needs no exits.
        if waited && !self.store.wait_until(SETTLE, |t| t.off_side(p)).await {
            return self.store.update(|t| {
                t.alarm("warn", format!("{}: the take profit and stop loss were kept after the order that closes the position filled: check them", p.ticker))
            });
        }
        let (mine, others): (Vec<OrdRow>, Vec<OrdRow>) = self.store.read(|t| t.exit_legs(p).into_iter().cloned().partition(|o| o.mine));
        if !others.is_empty() {
            self.store.update(|t| {
                t.alarm("warn", format!("{}: the previous position's take profit or stop loss was placed in TWS or by another program and is still working: cancel it there", p.ticker))
            });
        }
        if !mine.is_empty() {
            if let Err(e) = self.cancel_all(conn, &mine).await {
                self.store.update(|t| t.alarm("error", format!("{}: the previous position's take profit or stop loss may still be working: {e}", p.ticker)));
            }
        }
    }

    /// Wait for the broker to cancel the exits in the group of order `key`, which ended.
    async fn group_gone(&self, p: &PosRow, key: &str) {
        let group = self.store.read(|t| t.orders.get(key).map(|o| o.oca_group.clone())).unwrap_or_default();
        if !group.is_empty() {
            self.store.wait_until(EXIT_GONE, |t| t.exit_legs(p).iter().all(|o| o.oca_group != group)).await;
        }
    }

    /// Order `key` ended and a part of the position `p`, or all of it, is still held: its exits are to be for that. Those
    /// cut for a close that did not fill are whole again, and those the broker cancelled with a close of their group are
    /// placed again.
    async fn fit_exits(&self, conn: &Conn, account: &str, p: &PosRow, key: &str, before: &[OrdRow]) {
        self.group_gone(p, key).await;
        let Some(order) = self.store.read(|t| t.orders.get(key).cloned()) else { return };
        let since = |t: &Tables, e: &OrdRow| t.orders.get(&e.key).map_or(0.0, |o| (o.filled_qty() - e.filled).max(0.0));
        let exited = self.store.read(|t| before.iter().map(|e| since(t, e)).sum::<f64>());
        let taken = order.filled_qty() + exited;
        if taken > 0.0 {
            self.store.wait_until(SETTLE, |t| t.positions.get(&p.contract_id).is_none_or(|now| now.qty != p.qty)).await;
        }
        let (working, lost, cut) = self.store.read(|t| {
            let whole = |e: &OrdRow| before.iter().find(|b| b.key == e.key).map_or(e.qty, |b| b.qty.max(e.qty));
            let working: Vec<OrdRow> = t.exit_legs(p).into_iter().filter(|e| e.mine).map(|e| OrdRow { qty: whole(e), ..e.clone() }).collect();
            // As they were last: a price may have been moved while the order waited.
            let gone = before.iter().filter(|b| order.is_grouped_close() && b.oca_group == order.oca_group).filter_map(|b| t.orders.get(&b.key));
            let lost: Vec<OrdRow> = gone.filter(|o| o.status == OrderStatus::Cancelled).cloned().collect();
            let cut = working.iter().any(|e| t.orders[&e.key].qty < e.qty);
            (working, lost, cut)
        });
        // An order that came to nothing and had changed nothing.
        if order.filled_qty() <= 0.0 && lost.is_empty() && !cut {
            return;
        }
        let now = self.store.read(|t| t.positions.get(&p.contract_id).map_or(0.0, |now| if now.qty * p.qty > 0.0 { now.qty.abs() } else { 0.0 }));
        let left = (p.qty.abs() - taken).min(now);
        if left <= 0.0 {
            return;
        }
        let contract = match self.contract_by_id(conn, p.contract_id).await {
            Ok(c) => c,
            Err(e) => return self.store.update(|t| t.alarm("error", format!("{}: the take profit and stop loss were not updated: {e}", p.ticker))),
        };
        let (kept, rest) = shares(&working, left);
        self.resize(conn, &contract, &p.ticker, &kept).await;
        let surplus: Vec<OrdRow> = kept.into_iter().filter(|(_, keep)| *keep <= 0.0).map(|(e, _)| e).collect();
        if !surplus.is_empty() {
            if let Err(e) = self.cancel_all(conn, &surplus).await {
                self.store.update(|t| t.alarm("error", format!("{}: exit orders for more than the position may still be working: {e}", p.ticker)));
            }
        }
        if !lost.is_empty() && rest > 0.0 {
            self.place_again(conn, &contract, account, p, &lost, rest).await;
        }
    }

    /// Give each exit its share of the position (`shares`), in place. One without a share is left as it is.
    async fn resize(&self, conn: &Conn, contract: &Contract, ticker: &str, exits: &[(OrdRow, f64)]) {
        for (exit, keep) in exits.iter().filter(|(_, keep)| *keep > 0.0) {
            let Some(now) = self.store.read(|t| t.orders.get(&exit.key).filter(|o| o.status.active()).cloned()) else { continue };
            let total = orders::exit_total(*keep, exit.qty, now.filled);
            if now.qty == total {
                continue;
            }
            if let Err(e) = self.resubmit(conn, contract, &now, |o| o.total_quantity = total).await {
                self.store.update(|t| t.alarm("warn", format!("{ticker}: the exit order {} was not updated: {e}", exit.key)));
            }
        }
    }

    /// Place the exits the broker cancelled with the order closing the position again, for `left` at most.
    async fn place_again(&self, conn: &Conn, contract: &Contract, account: &str, p: &PosRow, lost: &[OrdRow], left: f64) {
        let group = format!("{EXIT_GROUP}{}-{}", p.contract_id, orders::now_ms() as u64);
        self.store.update(|t| lost.iter().for_each(|e| if let Some(o) = t.orders.get_mut(&e.key) { o.detached = true }));
        // The stop loss first: nothing protects the position meanwhile.
        let (stops, limits): (Vec<_>, Vec<_>) = shares(lost, left).0.into_iter().partition(|(e, _)| e.order_type != OrderType::Limit);
        for (e, qty) in stops.into_iter().chain(limits) {
            let (leg, price) = if e.order_type == OrderType::Limit { (Leg::TakeProfit, e.limit) } else { (Leg::StopLoss, e.stop) };
            let Some(price) = price else { continue };
            let order_id = conn.client.next_order_id().await;
            let exit = IbOrder { order_id, outside_rth: e.outside_rth, ..orders::grouped_exit(leg, e.side, qty, price, account, &group) };
            if let Err(why) = self.send(conn, contract, &[exit]).await {
                let what = orders::missing_exits(leg == Leg::TakeProfit, leg == Leg::StopLoss).unwrap_or_default();
                self.store.update(|t| t.alarm("error", format!("{}: the position has {what}. IB cancelled it with the order that closes the position, and refused it when it was placed again: {why}", p.ticker)));
            }
        }
        let works = self.store.read(|t| t.orders.values().any(|o| o.oca_group == group && o.status.active()));
        if works {
            self.store.update(|t| t.notice("info", format!("{}: the order that closes the position did not fill whole; the take profit and stop loss IB cancelled with it are placed again", p.ticker)));
        }
    }

    /// What an order would do (`broker.previewOrder`): the broker's what-if answer for the order itself (its take profit
    /// and stop loss are left out, as the confirmation page says), as the preview's tables.
    pub async fn preview(&self, ticket: OrderTicket) -> Result<serde_json::Value, String> {
        orders::validate(&ticket)?;
        let conn = self.current()?;
        let account = self.account()?;
        let contract = self.contract_for(&conn, &ticket.ticker).await?;
        let ticket = orders::rounded(&ticket, self.tick_of(contract.contract_id));
        let contract = self.routed_for(&contract, &ticket);
        let mut order = orders::build_order(&ticket, &account);
        order.order_id = conn.client.next_order_id().await;
        let warnings: Vec<String> = orders::outside_rth_any(&ticket).then(|| "Order can be executed outside regular trading hours.".to_string()).into_iter().collect();
        Ok(match conn.client.what_if(&contract, &order).await {
            Ok(state) => orders::preview_of(&state, warnings),
            // A refusal is the preview's answer: the user sees why, and the order is not sent.
            Err(e) => serde_json::json!({ "sections": [], "warnings": warnings, "errors": [e] }),
        })
    }

    /// A working order of this plugin's client id.
    fn own_order(&self, key: &str) -> Result<OrdRow, String> {
        let row = self.store.read(|t| t.orders.get(key).cloned()).ok_or("The order is gone")?;
        if !row.mine {
            return Err("This order was placed in TWS or by another program: change it there".into());
        }
        if !row.status.active() {
            return Err("The order is no longer working".into());
        }
        Ok(row)
    }

    /// Send an order again under its id with changed fields (a modification).
    async fn resubmit(&self, conn: &Conn, contract: &Contract, row: &OrdRow, change: impl FnOnce(&mut IbOrder)) -> Result<(), String> {
        let (order_type, limit, stop) = match row.order_type {
            OrderType::Market => ("MKT", None, None),
            OrderType::Limit => ("LMT", row.limit, None),
            OrderType::Stop => ("STP", None, row.stop),
            OrderType::StopLimit => ("STP LMT", row.limit, row.stop),
        };
        let mut o = IbOrder {
            order_id: row.order_id,
            action: orders::action(row.side),
            total_quantity: row.qty,
            order_type: order_type.into(),
            limit_price: limit,
            aux_price: stop,
            tif: row.tif.clone(),
            outside_rth: row.outside_rth,
            parent_id: row.parent_id,
            oca_group: row.oca_group.clone(),
            oca_type: row.oca_type,
            account: row.account.clone(),
            transmit: true,
            ..Default::default()
        };
        change(&mut o);
        conn.client.submit_order(contract, &o).await.map_err(|e| format!("The change was not sent: {e}"))?;
        let (qty, limit, stop) = (o.total_quantity, orders::positive(o.limit_price), orders::positive(o.aux_price));
        self.store.update(|t| {
            if let Some(r) = t.orders.get_mut(&row.key) {
                r.qty = qty;
                r.limit = limit;
                r.stop = stop;
                r.message = None;
                r.updated_ms = orders::now_ms();
            }
        });
        Ok(())
    }

    async fn cancel_row(&self, conn: &Conn, row: &OrdRow) -> Result<(), String> {
        let refused = conn.client.cancel_order(row.order_id).await.map_err(|e| format!("The cancel was not sent: {e}"))?;
        refused.map_or(Ok(()), Err)
    }

    /// `app_filled`: what the app had seen filled (`orders::modified_total`).
    pub async fn modify(&self, key: &str, ticket: OrderTicket, app_filled: Option<f64>) -> Result<(), String> {
        orders::validate(&ticket)?;
        let conn = self.current()?;
        let row = self.own_order(key)?;
        let ticket = OrderTicket { qty: orders::modified_total(ticket.qty, app_filled, row.qty, row.filled)?, ..ticket };
        // A modified order keeps the venue it was routed to (reference: Routing can't be changed on a working order).
        let contract = self.contract_by_id(&conn, row.contract_id).await?;
        let contract = if row.exchange.is_empty() { contract } else { Contract { exchange: row.exchange.as_str().into(), ..contract } };
        let ticket = orders::rounded(&ticket, self.tick_of(row.contract_id));
        // A price under half a tick rounds to 0.
        orders::validate(&ticket)?;
        if row.is_grouped_close() {
            return Err("This order closes the position together with its take profit and stop loss, and can't be changed: cancel it and close the position again".into());
        }
        self.store.update(|t| t.changed(row.contract_id));
        let built = orders::build_order(&ticket, &row.account);
        let target = OrdRow { order_type: ticket.order_type, side: ticket.side, ..row.clone() };
        self.resubmit(&conn, &contract, &target, |o| {
            o.action = built.action;
            o.total_quantity = built.total_quantity;
            o.order_type = built.order_type.clone();
            o.limit_price = built.limit_price;
            o.aux_price = built.aux_price;
            // The time in force picked; an app that sends none keeps the order's.
            if ticket.duration.is_some() {
                o.tif = built.tif.clone();
            }
        })
        .await?;
        self.store.update(|t| {
            if let Some(r) = t.orders.get_mut(key) {
                r.order_type = ticket.order_type;
                r.side = ticket.side;
            }
        });

        // The bracket's legs follow.
        let have = self.store.read(|t| {
            let (tp, sl) = t.children(&row);
            (tp.cloned(), sl.cloned())
        });
        let (exit, account, parent_id) = (ticket.side.opposite(), row.account.clone(), row.order_id);
        self.reshape_exits(&conn, &contract, have, (ticket.take_profit, ticket.stop_loss), ticket.qty, |leg, price, qty| IbOrder {
            parent_id,
            ..orders::exit_order(leg, exit, qty, price, &account)
        })
        .await?;
        let event = self.store.read(|t| t.orders.get(key).map(|r| r.event("modified", None)));
        if let Some(e) = event {
            self.store.update(|t| t.event(e));
        }
        Ok(())
    }

    /// Cancel exit legs and wait until the broker reports them done. One refusal is not final: cancelling a leg of a
    /// one-cancels-all group cancels the others, which may then refuse their own cancel.
    async fn cancel_all(&self, conn: &Conn, rows: &[OrdRow]) -> Result<(), String> {
        self.store.update(|t| {
            for r in rows {
                if let Some(o) = t.orders.get_mut(&r.key) {
                    o.detached = true;
                }
            }
        });
        for r in rows {
            let _ = self.cancel_row(conn, r).await;
        }
        let keys: Vec<&str> = rows.iter().map(|r| r.key.as_str()).collect();
        let done = self
            .store
            .wait_until(SETTLE, |t| keys.iter().all(|k| t.orders.get(*k).is_none_or(|o| !o.status.active())))
            .await;
        if done {
            Ok(())
        } else {
            // Still working at the broker: they are the exits, as far as is known.
            self.store.update(|t| {
                for r in rows {
                    if let Some(o) = t.orders.get_mut(&r.key).filter(|o| o.status.active()) {
                        o.detached = false;
                    }
                }
            });
            Err("IB did not confirm the cancellation of the previous take profit / stop loss in time".into())
        }
    }

    /// Set a pair of exits (take profit, stop loss) to `want`. Moved prices are changed in place. Adding or removing
    /// a leg replaces the pair: the broker cancels the other orders of a one-cancels-all group with a cancelled one,
    /// so the old legs are all cancelled and, once the broker confirms, the wanted ones are placed again (`build`).
    async fn reshape_exits(
        &self,
        conn: &Conn,
        contract: &Contract,
        have: (Option<OrdRow>, Option<OrdRow>),
        want: (Option<f64>, Option<f64>),
        qty: f64,
        build: impl Fn(Leg, f64, f64) -> IbOrder,
    ) -> Result<(), String> {
        let (tp, sl) = have;
        if want.0.is_some() == tp.is_some() && want.1.is_some() == sl.is_some() {
            for (leg, price, row) in [(Leg::TakeProfit, want.0, tp), (Leg::StopLoss, want.1, sl)] {
                let (Some(price), Some(row)) = (price, row) else { continue };
                let now = if leg == Leg::TakeProfit { row.limit } else { row.stop };
                let total = orders::exit_total(qty, row.qty, row.filled);
                if now == Some(price) && row.qty == total {
                    continue;
                }
                self.resubmit(conn, contract, &row, |o| {
                    o.total_quantity = total;
                    match leg {
                        Leg::TakeProfit => o.limit_price = Some(price),
                        Leg::StopLoss => o.aux_price = Some(price),
                    }
                })
                .await?;
            }
            return Ok(());
        }
        let old: Vec<OrdRow> = tp.into_iter().chain(sl).collect();
        self.cancel_all(conn, &old).await?;
        // One may have filled before its cancel reached the broker: the new ones are for what that left.
        let filled = self.store.read(|t| old.iter().map(|r| t.orders.get(&r.key).map_or(0.0, |o| o.filled - r.filled)).sum::<f64>());
        let qty = orders::left_after(qty, filled).ok_or("The take profit or the stop loss filled before it could be changed")?;
        let had_stop = old.iter().any(|r| r.order_type != OrderType::Limit);
        // The stop loss first: nothing protects the position meanwhile, and a refused take profit must not keep it away.
        for (leg, price) in [(Leg::StopLoss, want.1), (Leg::TakeProfit, want.0)] {
            if let Some(price) = price {
                let mut o = build(leg, price, qty);
                o.order_id = conn.client.next_order_id().await;
                if let Err(e) = self.send(conn, contract, &[o]).await {
                    if leg == Leg::StopLoss && had_stop {
                        self.store.update(|t| t.alarm("error", format!("{}: there is no stop loss any more, the new one was refused: {e}", contract.symbol)));
                    }
                    return Err(e);
                }
            }
        }
        Ok(())
    }

    pub async fn cancel(&self, key: &str) -> Result<(), String> {
        let conn = self.current()?;
        let row = self.own_order(key)?;
        self.store.update(|t| t.changed(row.contract_id));
        self.cancel_row(&conn, &row).await
    }

    fn position(&self, id: &str) -> Result<PosRow, String> {
        let cid: i32 = id.parse().map_err(|_| format!("Unknown position {id}"))?;
        self.store.read(|t| t.positions.get(&cid).cloned()).ok_or_else(|| "The position is closed".to_string())
    }

    /// The position's exit orders, refused when any was placed elsewhere (this client id cannot change them).
    fn own_exits(&self, p: &PosRow) -> Result<(Option<OrdRow>, Option<OrdRow>), String> {
        let (tp, sl) = self.store.read(|t| {
            let (tp, sl) = t.exits(p);
            (tp.cloned(), sl.cloned())
        });
        if tp.iter().chain(sl.iter()).any(|o| !o.mine) {
            return Err("This position's take profit or stop loss was placed in TWS or by another program: change it there".into());
        }
        Ok((tp, sl))
    }

    /// `broker.closePosition`: a market order the other way. The exits protect the position until it fills, which may be
    /// at the next open. An order closing the whole position joins the one-cancels-all group of its exits: the broker
    /// cancels them as it fills, also when the plugin does not run by then. One closing a part would take them along
    /// whole: it stays out, and the exits are cut to what it leaves as soon as the broker takes it.
    /// `held_turn`: the request's turn, kept until the position shows the close (`follow`).
    pub async fn close_position(self: &Arc<Self>, id: &str, qty: Option<f64>, held_turn: Option<Held>) -> Result<(), String> {
        let conn = self.current()?;
        let account = self.account()?;
        let p = self.position(id)?;
        let held = p.qty.abs();
        let qty = qty.filter(|q| q.is_finite() && *q > 0.0).map_or(held, |q| q.min(held));
        let contract = self.contract_by_id(&conn, p.contract_id).await?;
        let ticket = OrderTicket {
            ticker: p.ticker.clone(),
            side: p.side().opposite(),
            order_type: OrderType::Market,
            qty,
            limit_price: None,
            stop_price: None,
            take_profit: None,
            stop_loss: None,
            duration: None,
            fields: Default::default(),
            confirm_id: None,
            exit_levels: Vec::new(),
            filled_qty: None,
        };
        if self.store.read(|t| t.grouped_close(&p).is_some()) {
            return Err(CLOSE_WAITS.into());
        }
        let mut order = orders::build_order(&ticket, &account);
        order.order_id = conn.client.next_order_id().await;
        self.store.update(|t| t.changed(p.contract_id));
        let exits: Vec<OrdRow> = self.store.read(|t| t.exit_legs(&p).into_iter().filter(|o| o.mine).cloned().collect());
        let left = held - qty;
        // Of several groups, one with a stop loss.
        let grouped = || exits.iter().filter(|o| !o.oca_group.is_empty() && o.oca_type != OcaType::None);
        let group = grouped().find(|o| o.order_type != OrderType::Limit).or(grouped().next()).filter(|_| left <= 0.0);
        if let Some(e) = group {
            // The type is the group's too: another one is refused.
            (order.oca_group, order.oca_type) = (e.oca_group.clone(), e.oca_type);
        }
        let key = match self.send(&conn, &contract, &[order.clone()]).await {
            // Refused for its group: the close matters more. The exits are cancelled once it filled (`follow`).
            Err(e) if group.is_some() && e.contains("OCA") => {
                println!("[warn] {}: the closing order goes without the group of the exits: {e}", p.ticker);
                let refused = orders::order_key(conn.client_id, order.order_id, 0);
                self.store.update(|t| if let Some(o) = t.orders.get_mut(&refused) { o.detached = true });
                order.order_id = conn.client.next_order_id().await;
                (order.oca_group, order.oca_type) = Default::default();
                self.send(&conn, &contract, &[order]).await?
            }
            sent => sent?,
        };
        if left > 0.0 {
            self.resize(&conn, &contract, &p.ticker, &shares(&exits, left).0).await;
        }
        self.follow(conn, account, p, key, exits, held_turn.map(Arc::new));
        Ok(())
    }

    /// Keep a request's turn after its answer until order `key` is done and the position `p` shows it, at most SETTLE:
    /// the next request would read the position as it was, and close it again or protect what is no longer held.
    fn keep_turn(self: &Arc<Self>, p: PosRow, key: String, held: Option<Arc<Held>>) {
        let me = self.clone();
        tokio::spawn(async move {
            me.store.wait_until(SETTLE, |t| t.shows_order(&p, &key)).await;
            drop(held);
        });
    }

    /// `broker.setPositionBrackets`: the position's take profit (limit) and stop loss (stop) as exit orders for its
    /// whole quantity, in a one-cancels-all group (see `reshape_exits`).
    pub async fn set_position_brackets(&self, id: &str, take_profit: Option<f64>, stop_loss: Option<f64>) -> Result<(), String> {
        let conn = self.current()?;
        let account = self.account()?;
        let p = self.position(id)?;
        let have = self.own_exits(&p)?;
        // Adding or removing an exit cancels the others of its group.
        if (take_profit.is_some(), stop_loss.is_some()) != (have.0.is_some(), have.1.is_some()) && self.store.read(|t| t.grouped_close(&p).is_some()) {
            return Err(CLOSE_WAITS.into());
        }
        let contract = self.contract_by_id(&conn, p.contract_id).await?;
        let tick = self.tick_of(p.contract_id);
        let want = (orders::on_tick(take_profit, tick), orders::on_tick(stop_loss, tick));
        for (p, what) in [(want.0, "take profit"), (want.1, "stop loss")] {
            if p.is_some_and(|v| !(v.is_finite() && v > 0.0)) {
                return Err(format!("The {what} price must be above 0"));
            }
        }
        self.store.update(|t| t.changed(p.contract_id));
        let (qty, exit) = (p.qty.abs(), p.side().opposite());
        let group = format!("{EXIT_GROUP}{}-{}", p.contract_id, orders::now_ms() as u64);
        self.reshape_exits(&conn, &contract, have, want, qty, |leg, price, qty| orders::grouped_exit(leg, exit, qty, price, &account, &group))
            .await
    }
}

/// The trading requests against the tests' broker (`link::fake`), as they behave: what goes to the broker and in which
/// order, what the request answers and what the app is told. The waits run on the tests' clock.
#[cfg(test)]
mod tests {
    use super::*;
    use crate::link::fake::{Answer, Fake};
    use crate::rpc::Out;
    use opentrader_plugin_api::fixtures::{answered, case, fixture};
    use ibapi::contracts::{ContractDetails, SecurityType};
    use serde_json::{json, Value};
    use std::sync::atomic::Ordering;
    use tokio::sync::mpsc::UnboundedReceiver;
    use tokio::time::Instant;

    const AAPL: &str = "265598";
    const REFUSAL: &str = "Order rejected - reason: the exchange is closed";
    const NONE: [&str; 0] = [];

    /// The plugin connected to the tests' broker as client 17, account DU1 selected, the order updates read as on any
    /// connection; with it, the queue to the app.
    struct Desk {
        ib: Arc<Ibkr>,
        broker: Arc<Fake>,
        queue: UnboundedReceiver<String>,
    }

    async fn desk() -> Desk {
        let stock = Contract { contract_id: 265598, symbol: "AAPL".into(), security_type: SecurityType::Stock, primary_exchange: "NASDAQ".into(), ..Default::default() };
        let details = ContractDetails { contract: stock, min_tick: 0.01, valid_exchanges: vec!["SMART".into(), "ARCA".into()], ..Default::default() };
        let broker = Arc::new(Fake::new(17, vec![details]));
        let (out, queue) = Out::channel();
        let ib = Ibkr::new(out);
        let conn = Arc::new(Conn::new(Link::Fake(broker.clone()), "the tests' broker".into(), 1, 17));
        ib.generation.store(1, Ordering::SeqCst);
        *lock(&ib.conn) = Some(conn.clone());
        ib.store.update(|t| {
            t.connected = true;
            t.accounts = vec!["DU1".into()];
            t.account = Some("DU1".into());
        });
        let updates = conn.client.order_updates().await.unwrap();
        tokio::spawn(ib.clone().run_orders(conn, updates));
        Desk { ib, broker, queue }
    }

    impl Desk {
        /// What the app was told since the last call: the orders' events and the notices.
        fn told(&mut self) -> Vec<String> {
            let mut out = Vec::new();
            while let Ok(line) = self.queue.try_recv() {
                let msg: Value = serde_json::from_str(&line).unwrap();
                let (p, text) = (&msg["params"], |v: &Value| v.as_str().unwrap_or_default().to_string());
                match msg["method"].as_str() {
                    Some("broker.event") => {
                        let price = p["price"].as_f64().map(|v| format!(" at {v}")).unwrap_or_default();
                        let message = p["message"].as_str().map(|m| format!(": {m}")).unwrap_or_default();
                        out.push(format!("{} {} {} {} {}{price}{message}", text(&p["kind"]), text(&p["ticker"]), text(&p["side"]), text(&p["type"]), p["qty"].as_f64().unwrap_or_default()));
                    }
                    Some("broker.notice") => out.push(format!("{}: {}", text(&p["level"]), text(&p["message"]))),
                    _ => {}
                }
            }
            out
        }

        fn status(&self, key: &str) -> OrderStatus {
            self.ib.store.read(|t| t.orders[key].status)
        }

        /// The account's AAPL position, as its updates write it; 0: none.
        fn holds(&self, qty: f64) {
            self.ib.store.update(|t| {
                t.positions.remove(&265598);
                if qty != 0.0 {
                    t.positions.insert(265598, PosRow { contract_id: 265598, ticker: "AAPL".into(), qty, avg_price: 187.0, last: Some(189.5), unrealized: None, realized: None });
                }
            });
        }

        /// The position's exits as the app shows them.
        fn exits(&self) -> (Option<f64>, Option<f64>) {
            self.ib.store.read(|t| t.snapshot().positions.first().map(|p| (p.take_profit, p.stop_loss)).unwrap_or_default())
        }

        /// Long 100 with a stop loss at 185 (order 1) and a take profit at 195 (order 2).
        async fn protected(&mut self) {
            self.holds(100.0);
            self.ib.set_position_brackets(AAPL, Some(195.0), Some(185.0)).await.unwrap();
            assert_eq!(self.broker.sent().len(), 2);
            assert_eq!(self.told(), NONE);
        }

        /// An order ended, filled or cancelled, and the broker cancelled the others of its group with it.
        fn ends_with_group(&self, id: i32, filled: bool, others: &[i32]) {
            if filled {
                self.broker.fills(id, 189.0);
            } else {
                self.broker.cancels(id);
            }
            others.iter().for_each(|o| self.broker.cancels(*o));
        }

        /// Every wait of the requests' follow-ups has passed.
        async fn later(&self) {
            tokio::time::sleep(Duration::from_secs(150)).await;
        }
    }

    fn market(side: Side, qty: f64) -> OrderTicket {
        OrderTicket {
            ticker: "AAPL".into(),
            side,
            order_type: OrderType::Market,
            qty,
            limit_price: None,
            stop_price: None,
            take_profit: None,
            stop_loss: None,
            fields: Default::default(),
            duration: None,
            confirm_id: None,
            exit_levels: Vec::new(),
            filled_qty: None,
        }
    }

    fn limit(side: Side, qty: f64, price: f64) -> OrderTicket {
        OrderTicket { order_type: OrderType::Limit, limit_price: Some(price), ..market(side, qty) }
    }

    fn with_exits(t: OrderTicket, take_profit: Option<f64>, stop_loss: Option<f64>) -> OrderTicket {
        OrderTicket { take_profit, stop_loss, ..t }
    }

    fn ticked(t: OrderTicket, fields: &[(&str, &str)]) -> OrderTicket {
        OrderTicket { fields: fields.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect(), ..t }
    }

    #[tokio::test(start_paused = true)]
    async fn an_order_is_answered_once_the_broker_takes_it() {
        let mut d = desk().await;
        assert_eq!(d.ib.place(market(Side::Buy, 100.0), None).await.unwrap(), "17:1");
        assert_eq!(d.broker.sent(), ["place 1 buy 100 MKT Day"]);
        assert_eq!(d.status("17:1"), OrderStatus::Working);
        assert_eq!(d.told(), ["placed AAPL buy market 100"]);

        // Prices go on the contract's tick, and the venue picked is the order's.
        let routed = ticked(limit(Side::Sell, 50.0, 187.004), &[("route", "ARCA"), ("outsideRth", "true")]);
        assert_eq!(d.ib.place(OrderTicket { duration: Some("day".into()), ..routed }, None).await.unwrap(), "17:2");
        assert_eq!(d.broker.sent(), ["place 2 sell 50 LMT limit 187 Day outside RTH on ARCA"]);
        assert_eq!(d.told(), ["placed AAPL sell limit 50 at 187"]);

        // A broker that says nothing: the request is answered after the wait, the order still shown as being placed.
        d.broker.will("place 3", Answer::Silent);
        let asked = Instant::now();
        assert_eq!(d.ib.place(market(Side::Buy, 1.0), None).await.unwrap(), "17:3");
        assert_eq!(asked.elapsed(), SETTLE);
        assert_eq!(d.status("17:3"), OrderStatus::Placing);
        assert_eq!(d.told(), NONE);
    }

    #[tokio::test(start_paused = true)]
    async fn a_refused_order_is_the_requests_error() {
        let mut d = desk().await;
        d.broker.will("place 1", Answer::Refuses(REFUSAL));
        assert_eq!(d.ib.place(market(Side::Buy, 100.0), None).await.unwrap_err(), REFUSAL);
        assert_eq!(d.status("17:1"), OrderStatus::Rejected);
        // The request's answer says it: no event, the broker's message in the log.
        assert_eq!(d.told(), [format!("error: {REFUSAL} (code 201)")]);

        d.broker.will("place 2", Answer::NotSent("the socket is closed"));
        assert_eq!(d.ib.place(market(Side::Buy, 100.0), None).await.unwrap_err(), "The order was not sent: the socket is closed");
        assert_eq!(d.status("17:2"), OrderStatus::Rejected);
        assert_eq!(d.told(), NONE);
        assert_eq!(d.broker.sent(), ["place 1 buy 100 MKT Day", "place 2 buy 100 MKT Day"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_ticket_that_cannot_go_is_refused_before_the_broker_hears_of_it() {
        let d = desk().await;
        let place = |t: OrderTicket| async { d.ib.place(t, None).await.unwrap_err() };
        assert_eq!(place(market(Side::Buy, 0.0)).await, "The quantity must be above 0");
        assert_eq!(place(OrderTicket { limit_price: None, ..limit(Side::Buy, 1.0, 1.0) }).await, "The limit price is missing");
        // A price under half a tick rounds to 0.
        assert_eq!(place(limit(Side::Buy, 1.0, 0.004)).await, "The limit price must be above 0");
        assert_eq!(place(OrderTicket { ticker: "ZZZZ".into(), ..market(Side::Buy, 1.0) }).await, "ZZZZ: IB has no US stock of that name ([200] No security definition has been found for the request)");
        d.ib.store.update(|t| t.account = None);
        assert_eq!(place(market(Side::Buy, 1.0)).await, "No account selected");
        assert_eq!(d.broker.sent(), NONE);

        let (out, _queue) = Out::channel();
        assert_eq!(Ibkr::new(out).place(market(Side::Buy, 1.0), None).await.unwrap_err(), "The plugin is not configured yet");
    }

    #[tokio::test(start_paused = true)]
    async fn a_bracket_goes_whole_and_only_its_last_order_is_transmitted() {
        let mut d = desk().await;
        let t = ticked(with_exits(limit(Side::Buy, 100.0, 187.0), Some(195.0), Some(185.0)), &[("outsideRth", "true"), ("tpOutsideRth", "true")]);
        assert_eq!(d.ib.place(t, None).await.unwrap(), "17:1");
        assert_eq!(
            d.broker.sent(),
            [
                "place 1 buy 100 LMT limit 187 GoodTillCanceled outside RTH held",
                "place 2 sell 100 LMT limit 195 GoodTillCanceled outside RTH parent 1 held",
                "place 3 sell 100 STP stop 185 GoodTillCanceled parent 1",
            ]
        );
        // The exits are the order's, not orders of their own.
        assert_eq!(d.told(), ["placed AAPL buy limit 100 at 187"]);
        let shown = d.ib.store.read(|t| t.snapshot().orders);
        assert_eq!(shown.iter().map(|o| (o.id.as_str(), o.take_profit, o.stop_loss)).collect::<Vec<_>>(), [("17:1", Some(195.0), Some(185.0))]);

        // An exit that cannot be sent takes the whole bracket with it.
        d.broker.will("place 5", Answer::NotSent("the socket is closed"));
        let e = d.ib.place(with_exits(limit(Side::Buy, 100.0, 187.0), Some(195.0), None), None).await.unwrap_err();
        assert_eq!(e, "The order was not sent: the socket is closed");
        assert_eq!((d.status("17:4"), d.status("17:5")), (OrderStatus::Rejected, OrderStatus::Rejected));
        // The broker holds the order already sent: it is taken back.
        assert_eq!(
            d.broker.sent(),
            ["place 4 buy 100 LMT limit 187 GoodTillCanceled held", "place 5 sell 100 LMT limit 195 GoodTillCanceled parent 4", "cancel 4"]
        );

        // The leg that sends the bracket is refused: the broker holds the others and says nothing of them.
        d.told();
        d.broker.will("place 6", Answer::Silent);
        d.broker.will("place 7", Answer::Silent);
        d.broker.will("place 8", Answer::Refuses("The price does not conform"));
        let e = d.ib.place(with_exits(limit(Side::Buy, 100.0, 187.0), Some(195.0), Some(185.0)), None).await.unwrap_err();
        assert_eq!(e, "The price does not conform");
        assert_eq!(d.broker.sent()[3..], ["cancel 6", "cancel 7"]);
        assert_eq!(["17:6", "17:7", "17:8"].map(|k| d.status(k)), [OrderStatus::Rejected; 3]);
        // Not even the cancel leaves: said.
        d.broker.will("place 10", Answer::NotSent("the socket is closed"));
        d.broker.will("cancel 9", Answer::NotSent("the socket is closed"));
        d.told();
        d.ib.place(with_exits(limit(Side::Buy, 100.0, 187.0), Some(195.0), None), None).await.unwrap_err();
        assert_eq!(d.told(), ["warn: AAPL: a part of the order that was not sent may be held in IB, and could not be cancelled (the socket is closed): check it in TWS"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_changed_order_goes_again_under_its_id_and_its_exits_follow() {
        let mut d = desk().await;
        let t = with_exits(limit(Side::Buy, 100.0, 187.0), Some(195.0), Some(185.0));
        d.ib.place(t.clone(), None).await.unwrap();
        d.broker.sent();
        d.told();

        // Moved prices and a new quantity: each order sent again, in place.
        let changed = OrderTicket { qty: 120.0, limit_price: Some(186.0), take_profit: Some(196.0), ..t.clone() };
        d.ib.modify("17:1", changed.clone(), Some(0.0)).await.unwrap();
        assert_eq!(
            d.broker.sent(),
            [
                "place 1 buy 120 LMT limit 186 GoodTillCanceled",
                "place 2 sell 120 LMT limit 196 GoodTillCanceled parent 1",
                "place 3 sell 120 STP stop 185 GoodTillCanceled parent 1",
            ]
        );
        assert_eq!(d.told(), ["modified AAPL buy limit 120 at 186"]);

        // Nothing changed: the order goes again all the same, its exits don't. A time in force picked replaces the order's.
        d.ib.modify("17:1", OrderTicket { duration: Some("day".into()), ..changed.clone() }, Some(0.0)).await.unwrap();
        assert_eq!(d.broker.sent(), ["place 1 buy 120 LMT limit 186 Day"]);

        // A leg removed: the pair is cancelled, and what is still wanted placed again once the broker confirmed.
        d.ib.modify("17:1", OrderTicket { take_profit: None, ..changed.clone() }, Some(0.0)).await.unwrap();
        assert_eq!(d.broker.sent(), ["place 1 buy 120 LMT limit 186 GoodTillCanceled", "cancel 2", "cancel 3", "place 4 sell 120 STP stop 185 GoodTillCanceled parent 1"]);
        // A leg added: the same, the stop loss first.
        d.ib.modify("17:1", changed.clone(), Some(0.0)).await.unwrap();
        assert_eq!(
            d.broker.sent(),
            [
                "place 1 buy 120 LMT limit 186 GoodTillCanceled",
                "cancel 4",
                "place 5 sell 120 STP stop 185 GoodTillCanceled parent 1",
                "place 6 sell 120 LMT limit 196 GoodTillCanceled parent 1",
            ]
        );
        // Both removed.
        d.ib.modify("17:1", with_exits(changed, None, None), Some(0.0)).await.unwrap();
        assert_eq!(d.broker.sent(), ["place 1 buy 120 LMT limit 186 GoodTillCanceled", "cancel 6", "cancel 5"]);
        assert_eq!(d.told(), ["modified AAPL buy limit 120 at 186"; 4]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_partly_filled_order_keeps_what_it_filled_when_changed() {
        let d = desk().await;
        let t = limit(Side::Buy, 100.0, 187.0);
        d.ib.place(t.clone(), None).await.unwrap();
        d.broker.fills_some(1, 40.0, 187.0);
        assert!(d.ib.store.wait_until(SETTLE, |t| t.orders["17:1"].filled == 40.0).await);
        d.broker.sent();

        // The app says what it had seen filled: its quantity is the whole order's.
        d.ib.modify("17:1", OrderTicket { qty: 120.0, ..t.clone() }, Some(40.0)).await.unwrap();
        assert_eq!(d.broker.sent(), ["place 1 buy 120 LMT limit 187 GoodTillCanceled"]);
        let e = d.ib.modify("17:1", OrderTicket { qty: 40.0, ..t.clone() }, Some(40.0)).await.unwrap_err();
        assert_eq!(e, "40 of this order is already filled: its quantity must be above that");
        // An older app sends what is left: the order keeps its quantity, and another one cannot be told from a fill.
        d.ib.modify("17:1", OrderTicket { qty: 80.0, limit_price: Some(186.0), ..t.clone() }, None).await.unwrap();
        assert_eq!(d.broker.sent(), ["place 1 buy 120 LMT limit 186 GoodTillCanceled"]);
        let e = d.ib.modify("17:1", OrderTicket { qty: 50.0, ..t }, None).await.unwrap_err();
        assert_eq!(e, "40 of this order is filled: this version of OpenTrader cannot change its quantity. Update OpenTrader, or cancel the order and place a new one");
        assert_eq!(d.broker.sent(), NONE);
    }

    #[tokio::test(start_paused = true)]
    async fn a_cancel_is_answered_at_once_and_its_refusal_is_the_requests_error() {
        let mut d = desk().await;
        for _ in 0..3 {
            d.ib.place(limit(Side::Buy, 100.0, 187.0), None).await.unwrap();
        }
        d.broker.sent();
        d.told();
        d.ib.cancel("17:1").await.unwrap();
        assert!(d.ib.store.wait_until(SETTLE, |t| t.orders["17:1"].status == OrderStatus::Cancelled).await);
        assert_eq!(d.told(), ["cancelled AAPL buy limit 100 at 187"]);

        d.broker.will("cancel 2", Answer::Refuses("The order filled"));
        assert_eq!(d.ib.cancel("17:2").await.unwrap_err(), "The order filled");
        d.broker.will("cancel 3", Answer::NotSent("the socket is closed"));
        assert_eq!(d.ib.cancel("17:3").await.unwrap_err(), "The cancel was not sent: the socket is closed");
        assert_eq!(d.broker.sent(), ["cancel 1", "cancel 2", "cancel 3"]);
        assert_eq!((d.status("17:2"), d.status("17:3")), (OrderStatus::Working, OrderStatus::Working));
        assert_eq!(d.told(), NONE);
    }

    #[tokio::test(start_paused = true)]
    async fn only_this_plugins_working_orders_are_changed_or_cancelled() {
        let d = desk().await;
        d.ib.place(limit(Side::Buy, 100.0, 187.0), None).await.unwrap();
        d.ib.place(limit(Side::Buy, 100.0, 187.0), None).await.unwrap();
        d.ib.store.update(|t| {
            t.orders.get_mut("17:1").unwrap().mine = false;
            t.update_status("17:2", 0, |o| o.status = OrderStatus::Filled);
        });
        d.broker.sent();
        let t = limit(Side::Buy, 100.0, 186.0);
        for (key, why) in [
            ("17:1", "This order was placed in TWS or by another program: change it there"),
            ("17:2", "The order is no longer working"),
            ("17:9", "The order is gone"),
        ] {
            assert_eq!(d.ib.modify(key, t.clone(), Some(0.0)).await.unwrap_err(), why);
            assert_eq!(d.ib.cancel(key).await.unwrap_err(), why);
        }
        assert_eq!(d.broker.sent(), NONE);
    }

    #[tokio::test(start_paused = true)]
    async fn a_positions_exits_are_two_grouped_orders() {
        let mut d = desk().await;
        d.holds(100.0);
        let set = |tp, sl| d.ib.set_position_brackets(AAPL, tp, sl);
        // The stop loss first; prices on the tick.
        set(Some(195.004), Some(185.0)).await.unwrap();
        assert_eq!(d.broker.sent(), ["place 1 sell 100 STP stop 185 GoodTillCanceled grouped", "place 2 sell 100 LMT limit 195 GoodTillCanceled grouped"]);
        assert!(d.broker.group_of(1).starts_with("OT-EXIT-265598-") && d.broker.group_of(1) == d.broker.group_of(2));
        assert_eq!(d.exits(), (Some(195.0), Some(185.0)));
        // They show on the position, not as orders.
        assert_eq!(d.ib.store.read(|t| t.snapshot().orders.len()), 0);

        // A moved price is changed in place; the same prices send nothing.
        set(Some(196.0), Some(185.0)).await.unwrap();
        assert_eq!(d.broker.sent(), ["place 2 sell 100 LMT limit 196 GoodTillCanceled grouped"]);
        set(Some(196.0), Some(185.0)).await.unwrap();
        assert_eq!(d.broker.sent(), NONE);
        // One removed: both are cancelled, and the one kept is placed again once the broker confirmed.
        set(None, Some(185.0)).await.unwrap();
        assert_eq!(d.broker.sent(), ["cancel 2", "cancel 1", "place 3 sell 100 STP stop 185 GoodTillCanceled grouped"]);
        assert_eq!(d.exits(), (None, Some(185.0)));
        set(None, None).await.unwrap();
        assert_eq!(d.broker.sent(), ["cancel 3"]);
        assert_eq!(d.exits(), (None, None));

        // A short position's exits are buys.
        d.holds(-30.0);
        set(Some(180.0), None).await.unwrap();
        assert_eq!(d.broker.sent(), ["place 4 buy 30 LMT limit 180 GoodTillCanceled grouped"]);
        assert_eq!(d.told(), NONE);
    }

    #[tokio::test(start_paused = true)]
    async fn exits_that_cannot_be_set_say_why() {
        let mut d = desk().await;
        assert_eq!(d.ib.set_position_brackets(AAPL, Some(195.0), None).await.unwrap_err(), "The position is closed");
        assert_eq!(d.ib.set_position_brackets("abc", Some(195.0), None).await.unwrap_err(), "Unknown position abc");
        d.protected().await;
        assert_eq!(d.ib.set_position_brackets(AAPL, Some(-1.0), None).await.unwrap_err(), "The take profit price must be above 0");
        assert_eq!(d.ib.set_position_brackets(AAPL, None, Some(0.001)).await.unwrap_err(), "The stop loss price must be above 0");
        assert_eq!(d.broker.sent(), NONE);

        // The broker does not confirm a cancel: nothing is placed, and the exits are still the position's.
        d.broker.will("cancel 2", Answer::Silent);
        let asked = Instant::now();
        let e = d.ib.set_position_brackets(AAPL, None, Some(186.0)).await.unwrap_err();
        assert_eq!(e, "IB did not confirm the cancellation of the previous take profit / stop loss in time");
        assert_eq!(asked.elapsed(), SETTLE);
        assert_eq!(d.broker.sent(), ["cancel 2", "cancel 1"]);
        assert_eq!(d.exits(), (Some(195.0), None));

        // The new stop loss is refused after the old one was cancelled: an alarm besides the request's error.
        d.ib.set_position_brackets(AAPL, Some(195.0), Some(185.0)).await.unwrap();
        assert_eq!(d.broker.sent().len(), 3);
        d.broker.will("place 5", Answer::Refuses(REFUSAL));
        assert_eq!(d.ib.set_position_brackets(AAPL, None, Some(186.0)).await.unwrap_err(), REFUSAL);
        assert_eq!(d.broker.sent(), ["cancel 4", "cancel 3", "place 5 sell 100 STP stop 186 GoodTillCanceled grouped"]);
        assert_eq!(d.told(), [format!("error: {REFUSAL} (code 201)"), format!("error: AAPL: there is no stop loss any more, the new one was refused: {REFUSAL}")]);
        assert_eq!(d.exits(), (None, None));

        // Several exit levels are not this plugin's: refused, not read as "no exits".
        let levels = json!({ "positionId": AAPL, "takeProfit": null, "stopLoss": null, "exitLevels": [{ "qty": 50, "takeProfit": 195, "stopLoss": 185 }] });
        d.ib.set_position_brackets(AAPL, Some(195.0), None).await.unwrap();
        d.broker.sent();
        let e = crate::request(&d.ib, "broker.setPositionBrackets", levels, None).await.unwrap_err();
        assert!(e.message.contains("the exits were left as they are"));
        assert_eq!((d.broker.sent(), d.exits()), (vec![], (Some(195.0), None)));

        // Exits placed by another program are not this plugin's to change.
        d.ib.set_position_brackets(AAPL, Some(195.0), None).await.unwrap();
        d.ib.store.update(|t| t.orders.get_mut("17:6").unwrap().mine = false);
        let e = d.ib.set_position_brackets(AAPL, Some(196.0), None).await.unwrap_err();
        assert_eq!(e, "This position's take profit or stop loss was placed in TWS or by another program: change it there");
    }

    #[tokio::test(start_paused = true)]
    async fn a_closed_position_takes_its_exits_with_it_once_the_order_fills() {
        let mut d = desk().await;
        d.protected().await;
        // A part: the exits are cut to what is left.
        d.ib.close_position(AAPL, Some(40.0), None).await.unwrap();
        assert_eq!(
            d.broker.sent(),
            ["place 3 sell 40 MKT Day", "place 1 sell 60 STP stop 185 GoodTillCanceled grouped", "place 2 sell 60 LMT limit 195 GoodTillCanceled grouped"]
        );
        assert_eq!(d.told(), ["placed AAPL sell market 40"]);
        d.broker.fills(3, 189.0);
        d.holds(60.0);
        d.later().await;
        assert_eq!(d.broker.sent(), NONE);
        // The whole, also when more than is held is asked: the order joins the exits, which work until it fills.
        d.ib.close_position(AAPL, Some(500.0), None).await.unwrap();
        d.later().await;
        assert_eq!(d.broker.sent(), ["place 4 sell 60 MKT Day grouped"]);
        assert_eq!((d.broker.group_of(4), d.exits()), (d.broker.group_of(1), (Some(195.0), Some(185.0))));
        // It is an order like any other to the user.
        assert_eq!(d.told(), ["placed AAPL sell market 60"]);
        assert_eq!(d.ib.store.read(|t| t.snapshot().orders.iter().filter(|o| o.status.active()).map(|o| o.id.clone()).collect::<Vec<_>>()), ["17:4"]);
        // Filled: the broker cancels its group, and nothing is left to do.
        d.ends_with_group(4, true, &[1, 2]);
        d.holds(0.0);
        d.later().await;
        assert_eq!((d.broker.sent(), d.told()), (vec![], vec![]));

        // A short position is bought back; no quantity is the whole.
        d.holds(-30.0);
        d.ib.close_position(AAPL, None, None).await.unwrap();
        assert_eq!(d.broker.sent(), ["place 5 buy 30 MKT Day"]);
        d.broker.fills(5, 189.0);
        d.holds(0.0);
        assert_eq!(d.ib.close_position(AAPL, None, None).await.unwrap_err(), "The position is closed");
    }

    #[tokio::test(start_paused = true)]
    async fn a_close_the_broker_refuses_leaves_the_exits() {
        let mut d = desk().await;
        d.protected().await;
        d.broker.will("place 3", Answer::Refuses(REFUSAL));
        assert_eq!(d.ib.close_position(AAPL, None, None).await.unwrap_err(), REFUSAL);
        d.later().await;
        assert_eq!(d.broker.sent(), ["place 3 sell 100 MKT Day grouped"]);
        assert_eq!(d.exits(), (Some(195.0), Some(185.0)));
        assert_eq!(d.told(), [format!("error: {REFUSAL} (code 201)")]);

        // Refused for its group: it goes without, and the exits are cancelled once it filled.
        d.broker.will("place 4", Answer::Refuses("Order rejected - reason:OCA handling method mismatch."));
        d.ib.close_position(AAPL, None, None).await.unwrap();
        d.later().await;
        assert_eq!(d.broker.sent(), ["place 4 sell 100 MKT Day grouped", "place 5 sell 100 MKT Day"]);
        assert_eq!(d.exits(), (Some(195.0), Some(185.0)));
        d.broker.fills(5, 189.0);
        d.holds(0.0);
        d.later().await;
        assert_eq!(d.broker.sent(), ["cancel 1", "cancel 2"]);
        assert_eq!(d.told(), ["error: Order rejected - reason:OCA handling method mismatch. (code 201)", "placed AAPL sell market 100"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_close_cancelled_before_it_fills_gives_the_position_its_exits_back() {
        let mut d = desk().await;
        d.protected().await;
        d.ib.store.update(|t| t.orders.get_mut("17:2").unwrap().outside_rth = true);
        d.ib.close_position(AAPL, None, None).await.unwrap();
        d.later().await;
        d.broker.sent();
        d.told();

        // While it waits: a price is moved in place; what would take the order along, or close twice, is refused.
        d.ib.set_position_brackets(AAPL, Some(195.0), Some(186.0)).await.unwrap();
        assert_eq!(d.ib.set_position_brackets(AAPL, Some(195.0), None).await.unwrap_err(), CLOSE_WAITS);
        assert_eq!(d.ib.close_position(AAPL, Some(10.0), None).await.unwrap_err(), CLOSE_WAITS);
        assert!(d.ib.modify("17:3", market(Side::Sell, 50.0), Some(0.0)).await.unwrap_err().starts_with("This order closes the position"));
        assert_eq!(d.broker.sent(), ["place 1 sell 100 STP stop 186 GoodTillCanceled grouped"]);

        // The broker cancels the exits with it.
        d.ib.cancel("17:3").await.unwrap();
        d.ends_with_group(3, false, &[1, 2]);
        d.later().await;
        assert_eq!(
            d.broker.sent(),
            ["cancel 3", "place 4 sell 100 STP stop 186 GoodTillCanceled grouped", "place 5 sell 100 LMT limit 195 GoodTillCanceled outside RTH grouped"]
        );
        assert_eq!(d.exits(), (Some(195.0), Some(186.0)));
        let again = "info: AAPL: the order that closes the position did not fill whole; the take profit and stop loss IB cancelled with it are placed again";
        assert_eq!(d.told(), ["cancelled AAPL sell market 100", again]);

        // Filled in part before: the exits are for the rest.
        d.ib.close_position(AAPL, None, None).await.unwrap();
        d.broker.fills_some(6, 30.0, 189.0);
        d.holds(70.0);
        d.ends_with_group(6, false, &[4, 5]);
        d.broker.will("place 7", Answer::Refuses(REFUSAL));
        d.later().await;
        assert_eq!(
            d.broker.sent(),
            ["place 6 sell 100 MKT Day grouped", "place 7 sell 70 STP stop 186 GoodTillCanceled grouped", "place 8 sell 70 LMT limit 195 GoodTillCanceled outside RTH grouped"]
        );
        let gone = format!("error: AAPL: the position has no stop loss. IB cancelled it with the order that closes the position, and refused it when it was placed again: {REFUSAL}");
        assert!(d.told().contains(&gone));

        // An exit that fills takes the order away: nothing to put back.
        d.ib.close_position(AAPL, None, None).await.unwrap();
        d.broker.fills(8, 195.0);
        d.ends_with_group(9, false, &[]);
        d.holds(0.0);
        d.later().await;
        assert_eq!(d.broker.sent(), ["place 9 sell 70 MKT Day grouped"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_partial_close_that_does_not_fill_leaves_the_exits_whole() {
        let mut d = desk().await;
        d.protected().await;
        d.ib.close_position(AAPL, Some(40.0), None).await.unwrap();
        d.later().await;
        assert_eq!(d.broker.sent().len(), 3);
        // 10 of the 40 filled.
        d.broker.fills_some(3, 10.0, 189.0);
        d.holds(90.0);
        d.broker.cancels(3);
        d.later().await;
        assert_eq!(d.broker.sent(), ["place 1 sell 90 STP stop 185 GoodTillCanceled grouped", "place 2 sell 90 LMT limit 195 GoodTillCanceled grouped"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_position_of_several_brackets_keeps_exits_for_what_is_left() {
        let d = desk().await;
        // Two pairs, of 60 and 40.
        for (qty, id) in [(60.0, 1), (40.0, 4)] {
            d.broker.will(&format!("place {id} "), Answer::Fills(187.0));
            d.ib.place(with_exits(market(Side::Buy, qty), Some(195.0), Some(185.0)), None).await.unwrap();
        }
        d.holds(100.0);
        d.later().await;
        d.broker.sent();
        // 50 are left: the first pair is cut to that, the second goes once the order filled.
        d.ib.close_position(AAPL, Some(50.0), None).await.unwrap();
        d.later().await;
        assert_eq!(
            d.broker.sent(),
            ["place 7 sell 50 MKT Day", "place 2 sell 50 LMT limit 195 GoodTillCanceled parent 1", "place 3 sell 50 STP stop 185 GoodTillCanceled parent 1"]
        );
        d.broker.fills(7, 189.0);
        d.holds(50.0);
        d.later().await;
        assert_eq!(d.broker.sent(), ["cancel 5", "cancel 6"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_waiting_close_is_followed_again_after_a_reconnection() {
        let mut d = desk().await;
        d.protected().await;
        d.ib.close_position(AAPL, Some(40.0), None).await.unwrap();
        d.later().await;
        d.broker.sent();
        d.told();
        // The connection is another: the first one's tasks end, the tables are read again.
        let conn = Arc::new(Conn::new(Link::Fake(d.broker.clone()), "the tests' broker".into(), 2, 17));
        d.ib.generation.store(2, Ordering::SeqCst);
        *lock(&d.ib.conn) = Some(conn.clone());
        d.later().await;
        d.ib.follow_waiting(&conn);
        d.later().await;
        assert_eq!(d.broker.sent(), NONE);
        d.broker.cancels(3);
        d.later().await;
        assert_eq!(d.broker.sent(), ["place 1 sell 100 STP stop 185 GoodTillCanceled grouped", "place 2 sell 100 LMT limit 195 GoodTillCanceled grouped"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_reversed_position_loses_its_exits_once_the_order_filled() {
        let mut d = desk().await;
        d.protected().await;
        // Taken, not filled (the market is closed): the position keeps its exits.
        assert_eq!(d.ib.place(market(Side::Sell, 200.0), None).await.unwrap(), "17:3");
        d.later().await;
        assert_eq!(d.broker.sent(), ["place 3 sell 200 MKT Day"]);
        assert_eq!(d.exits(), (Some(195.0), Some(185.0)));
        // Filled, and the account shows the new position: the old one's exits are cancelled.
        d.broker.fills(3, 189.0);
        d.holds(-100.0);
        d.later().await;
        assert_eq!(d.broker.sent(), ["cancel 1", "cancel 2"]);
        assert_eq!(d.told(), ["placed AAPL sell market 200"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_reversal_that_fills_at_once_cancels_the_exits_without_waiting_for_the_position() {
        let mut d = desk().await;
        d.protected().await;
        d.broker.will("place 3", Answer::Fills(189.0));
        d.ib.place(market(Side::Sell, 200.0), None).await.unwrap();
        d.later().await;
        assert_eq!(d.broker.sent(), ["place 3 sell 200 MKT Day", "cancel 1", "cancel 2"]);
        assert_eq!(d.told(), NONE);

        // Exits placed by another program are left, and said.
        d.holds(100.0);
        d.ib.set_position_brackets(AAPL, None, Some(185.0)).await.unwrap();
        d.ib.store.update(|t| t.orders.get_mut("17:4").unwrap().mine = false);
        d.broker.will("place 5", Answer::Fills(189.0));
        d.ib.place(market(Side::Sell, 200.0), None).await.unwrap();
        d.later().await;
        assert_eq!(d.broker.sent(), ["place 4 sell 100 STP stop 185 GoodTillCanceled grouped", "place 5 sell 200 MKT Day"]);
        assert_eq!(d.told(), ["warn: AAPL: the previous position's take profit or stop loss was placed in TWS or by another program and is still working: cancel it there"]);
    }

    #[tokio::test(start_paused = true)]
    async fn an_exit_refused_although_its_order_filled_is_put_back() {
        let mut d = desk().await;
        d.broker.will("place 1", Answer::Fills(187.0));
        d.broker.will("place 2", Answer::Refuses("Parent order is being cancelled"));
        let t = with_exits(market(Side::Buy, 100.0), Some(195.0), Some(185.0));
        assert_eq!(d.ib.place(t.clone(), None).await.unwrap(), "17:1");
        d.holds(100.0);
        d.later().await;
        // The stop loss that worked is cancelled and both go again, as the position's exits. The tests' broker is not a
        // direct login: no what-if order asks for the contract's rules before (`learn_rules`).
        assert_eq!(
            d.broker.sent(),
            [
                "place 1 buy 100 MKT Day held",
                "place 2 sell 100 LMT limit 195 GoodTillCanceled parent 1 held",
                "place 3 sell 100 STP stop 185 GoodTillCanceled parent 1",
                "cancel 3",
                "place 4 sell 100 STP stop 185 GoodTillCanceled grouped",
                "place 5 sell 100 LMT limit 195 GoodTillCanceled grouped",
            ]
        );
        assert_eq!(d.told(), ["info: AAPL: IB refused an exit of the order at first; it was put back and works"]);
        assert_eq!(d.exits(), (Some(195.0), Some(185.0)));

        // The position never shows: the refusal is told as any other.
        d.holds(0.0);
        d.broker.will("place 6", Answer::Fills(187.0));
        d.broker.will("place 7", Answer::Refuses("Parent order is being cancelled"));
        d.ib.place(t, None).await.unwrap();
        d.later().await;
        assert_eq!(d.broker.sent().len(), 3);
        assert_eq!(
            d.told(),
            [
                "error: AAPL: IB refused the take profit, which is not in place: Parent order is being cancelled",
                "rejected AAPL sell limit 100 at 195: Parent order is being cancelled",
            ]
        );
    }

    #[tokio::test(start_paused = true)]
    async fn an_order_waiting_for_its_price_is_cancelled_when_one_of_its_exits_is_refused() {
        let mut d = desk().await;
        d.protected().await;
        d.broker.will("place 5", Answer::Refuses(REFUSAL));
        let t = with_exits(limit(Side::Buy, 100.0, 187.0), Some(196.0), Some(184.0));
        assert_eq!(d.ib.place(t.clone(), None).await.unwrap(), "17:3");
        d.later().await;
        assert_eq!(d.broker.sent()[3..], ["cancel 3"]);
        d.broker.cancels(4);
        assert_eq!(
            d.told(),
            [
                "placed AAPL buy limit 100 at 187".to_string(),
                "cancelled AAPL buy limit 100 at 187".into(),
                format!("error: AAPL: IB refused the stop loss, which is not in place: {REFUSAL}"),
                format!("rejected AAPL sell stop 100 at 184: {REFUSAL}"),
                "warn: AAPL: the order was cancelled, as IB refused an exit it was sent with".into(),
            ]
        );
        // The position's exits are its own, not those of an order still waiting.
        d.ib.place(t, None).await.unwrap();
        d.ib.store.update(|t| ["17:7", "17:8"].iter().for_each(|k| t.orders.get_mut(*k).unwrap().oca_group = "1006".into()));
        assert_eq!(d.exits(), (Some(195.0), Some(185.0)));
        d.broker.sent();
        d.ib.close_position(AAPL, None, None).await.unwrap();
        d.broker.fills(9, 189.0);
        d.holds(0.0);
        d.later().await;
        assert_eq!(d.broker.sent(), ["place 9 sell 100 MKT Day grouped", "cancel 1", "cancel 2"]);
    }

    #[tokio::test(start_paused = true)]
    async fn a_preview_is_the_brokers_what_if_answer() {
        let d = desk().await;
        let t = with_exits(limit(Side::Buy, 100.0, 187.0), Some(195.0), Some(185.0));
        let fixture = answered(case(&fixture("broker.previewOrder"), "as the Interactive Brokers plugin answers"));
        assert_eq!(Some(d.ib.preview(t.clone()).await.unwrap()), fixture);
        // The order alone, without its exits.
        assert_eq!(d.broker.sent(), ["what-if 1 buy 100 LMT limit 187 GoodTillCanceled"]);
        let outside = d.ib.preview(ticked(t.clone(), &[("slOutsideRth", "true")])).await.unwrap();
        assert_eq!(outside["warnings"], json!(["Order can be executed outside regular trading hours."]));
        // A refusal is the preview's answer, not the request's error.
        d.broker.will("what-if 3", Answer::Refuses(REFUSAL));
        assert_eq!(d.ib.preview(t).await.unwrap(), json!({ "sections": [], "warnings": [], "errors": [REFUSAL] }));
        assert_eq!(d.ib.preview(market(Side::Buy, 0.0)).await.unwrap_err(), "The quantity must be above 0");
    }
}
