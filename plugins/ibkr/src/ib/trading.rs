//! The app's trading requests: orders placed, changed and cancelled, positions closed and their exits.
use super::account::order_row;
use super::{lock, Conn, Ibkr};
use crate::link::Link;
use crate::orders::{self, Leg, EXIT_GROUP};
use crate::state::{Bracket, Mend, OrdRow, PosRow, Tables};
use crate::symbols;
use crate::turns::Held;
use crate::wire::*;
use ibapi::contracts::Contract;
use ibapi::orders::Order as IbOrder;
use std::sync::Arc;
use std::time::Duration;

/// How long a request waits for the broker to accept or refuse an order before answering anyway.
const SETTLE: Duration = Duration::from_secs(8);
/// How long a refused cancel of a closed position's exit waits for that exit to show as cancelled.
const EXIT_GONE: Duration = Duration::from_secs(2);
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
        for o in legs {
            if let Err(e) = conn.client.submit_order(contract, o).await {
                let msg = format!("The order was not sent: {e}");
                self.store.update(|t| keys.iter().for_each(|k| t.reject(k, &msg)));
                return Err(msg);
            }
        }
        let first = &keys[0];
        self.store
            .wait_until(SETTLE, |t| t.orders.get(first).is_none_or(|o| o.status != OrderStatus::Placing))
            .await;
        self.store.read(|t| match t.orders.get(first) {
            Some(o) if o.status == OrderStatus::Rejected => Err(o.message.clone().unwrap_or_else(|| "Rejected by the broker".into())),
            _ => Ok(()),
        })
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
            Some(p) if orders::turns_over(&ticket, p.qty) => self.drop_exits_after(conn, account, p, key.clone(), held),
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
        self.store.wait_until(SETTLE, |t| answered(t) && ended(t)).await;
        let ticker = symbols::ticker_of(contract);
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

    /// Order `key` turns the position `p` over (the app's Reverse): once it filled, the exits of `p` are cancelled, or
    /// they would add to the new position. Not before: a refused order, or one waiting for the market to open, leaves
    /// the position as it was, and its stop loss with it.
    fn drop_exits_after(self: &Arc<Self>, conn: Arc<Conn>, account: String, p: PosRow, key: String, held: Option<Arc<Held>>) {
        let me = self.clone();
        tokio::spawn(async move {
            let ended = |t: &Tables| t.turned_over(&p, &key) || t.orders.get(&key).is_none_or(|o| !o.status.active());
            // The tables are the selected account's: another one selected meanwhile has its own exits.
            let same_account = |t: &Tables| t.account.as_deref() == Some(account.as_str());
            let mut held = held;
            if !me.store.wait_until(SETTLE, ended).await {
                // It waits (the market is closed): so do the exits, and other requests may run.
                held = None;
                while !me.store.wait_until(Duration::from_secs(60), ended).await {
                    if !me.is_current(conn.generation) {
                        return;
                    }
                }
                if me.store.read(|t| same_account(t) && t.turned_over(&p, &key)) {
                    held = me.turns.queue(&p.ticker).come(Duration::from_secs(60)).await.ok().map(Arc::new);
                    // The position may have changed since the order was sent: only one that is gone needs no exits.
                    if !me.store.wait_until(SETTLE, |t| t.off_side(&p)).await {
                        return me.store.update(|t| {
                            t.alarm("warn", format!("{}: the take profit and stop loss were kept after the reversing order filled: check them", p.ticker))
                        });
                    }
                }
            }
            if !me.is_current(conn.generation) || !me.store.read(|t| same_account(t) && t.turned_over(&p, &key)) {
                return;
            }
            let (mine, others): (Vec<OrdRow>, Vec<OrdRow>) = me.store.read(|t| t.exit_legs(&p).into_iter().cloned().partition(|o| o.mine));
            if !others.is_empty() {
                me.store.update(|t| {
                    t.alarm("warn", format!("{}: the previous position's take profit or stop loss was placed in TWS or by another program and is still working: cancel it there", p.ticker))
                });
            }
            if !mine.is_empty() {
                if let Err(e) = me.cancel_all(&conn, &mine).await {
                    me.store.update(|t| t.alarm("error", format!("{}: the previous position's take profit or stop loss may still be working: {e}", p.ticker)));
                }
            }
            me.keep_turn(p, key, held);
        });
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

    /// `broker.closePosition`: a market order the other way. Once the broker takes it, the position's exit orders
    /// are cancelled (whole close) or cut to what is left (partial close), so none is left to open a new position.
    /// `held_turn`: the request's turn, kept until the position shows the close (`keep_turn`).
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
        let mut order = orders::build_order(&ticket, &account);
        order.order_id = conn.client.next_order_id().await;
        self.store.update(|t| t.changed(p.contract_id));
        let key = self.send(&conn, &contract, &[order]).await?;

        let (tp, sl) = self.store.read(|t| {
            let (tp, sl) = t.exits(&p);
            (tp.filter(|o| o.mine).cloned(), sl.filter(|o| o.mine).cloned())
        });
        let left = held - qty;
        for exit in tp.into_iter().chain(sl) {
            let done = if left <= 0.0 {
                self.cancel_row(&conn, &exit).await
            } else {
                let total = orders::exit_total(left, exit.qty, exit.filled);
                self.resubmit(&conn, &contract, &exit, |o| o.total_quantity = total).await
            };
            if let Err(e) = done {
                // Cancelling one exit cancels the other (one-cancels-all): refused, as it is gone already.
                let gone = |t: &Tables| t.orders.get(&exit.key).is_some_and(|o| o.status == OrderStatus::Cancelled);
                if left <= 0.0 && self.store.wait_until(EXIT_GONE, gone).await {
                    continue;
                }
                self.store.update(|t| t.alarm("warn", format!("{}: the exit order {} was not updated: {e}", p.ticker, exit.key)));
            }
        }
        self.keep_turn(p, key, held_turn.map(Arc::new));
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
