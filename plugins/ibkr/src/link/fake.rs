/*
 * A broker for the tests. It keeps what the plugin sends it, a line each (`sent`), and answers through the order
 * updates as the socket API does. An order works and a cancel cancels, at once, unless the test said otherwise ahead
 * (`will`); what happens to an order later is the test's to say (`fills`, `fills_some`, `cancels`, `refuses`).
 *
 * It is not a market: an order's fill comes as its status alone, without an execution, a bracket's exits are not
 * cancelled with their order nor a group's orders with one of them, and the account's positions are the test's to
 * write in the tables.
 */
use super::{BarTime, BrokerTick, HistBar, HistError, HistQuery, HistSize, Item, Span, TickSpan, TICKS_PER_REQUEST};
use ibapi::contracts::{Contract, ContractDetails};
use ibapi::orders::{Action, Order, OrderData, OrderState, OrderStatus, OrderStatusKind, OrderUpdate};
use ibapi::subscriptions::SubscriptionItem;
use ibapi::{Error as IbError, Notice};
use std::collections::HashMap;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::Mutex;
use tokio::sync::mpsc;

/// Why a subscription the tests don't play has nothing.
pub const NO_FEED: &str = "The tests' broker has no such data";

/// How the broker answers an order, a cancel or a preview.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Answer {
    /// It takes it: the order works, the cancelled order is cancelled, the preview has its numbers.
    Takes,
    /// The order fills whole at this price.
    Fills(f64),
    /// It refuses it, with this message.
    Refuses(&'static str),
    /// The message does not reach it.
    NotSent(&'static str),
    /// It says nothing.
    Silent,
}

/// An order as last sent, and what it has filled.
struct Held {
    order: Order,
    filled: f64,
}

#[derive(Default)]
struct Book {
    sent: Vec<String>,
    orders: HashMap<i32, Held>,
    /// The answers told ahead: each for the next message whose line holds its text.
    told: Vec<(String, Answer)>,
    /// The past trades, oldest first: the bars and ticks of the past are made of them.
    tape: Vec<BrokerTick>,
    cuts_seconds: bool,
}

pub struct Fake {
    client_id: i32,
    contracts: Vec<ContractDetails>,
    next_id: AtomicI32,
    updates: mpsc::UnboundedSender<Item<OrderUpdate>>,
    /// The order updates, until the plugin takes them.
    feed: Mutex<Option<mpsc::UnboundedReceiver<Item<OrderUpdate>>>>,
    book: Mutex<Book>,
}

impl Fake {
    /// A broker that knows `contracts`, for a plugin connected as `client_id`.
    pub fn new(client_id: i32, contracts: Vec<ContractDetails>) -> Self {
        let (updates, feed) = mpsc::unbounded_channel();
        Self { client_id, contracts, next_id: AtomicI32::new(1), updates, feed: Mutex::new(Some(feed)), book: Mutex::default() }
    }

    fn book(&self) -> std::sync::MutexGuard<'_, Book> {
        self.book.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The next message whose line (see `sent`) holds `part` is answered so.
    pub fn will(&self, part: &str, answer: Answer) {
        self.book().told.push((part.to_string(), answer));
    }

    /// What the plugin sent since the last call, a line each: `place 2 sell 100 LMT limit 195 GoodTillCanceled
    /// parent 1 held` (held: not to be transmitted yet), `cancel 2`, `what-if 1 buy 100 MKT Day`.
    pub fn sent(&self) -> Vec<String> {
        std::mem::take(&mut self.book().sent)
    }

    /// The one-cancels-all group of an order, as last sent.
    pub fn group_of(&self, order_id: i32) -> String {
        self.book().orders.get(&order_id).map(|h| h.order.oca_group.clone()).unwrap_or_default()
    }

    /// The trades of the past, oldest first.
    pub fn traded(&self, tape: Vec<BrokerTick>) {
        self.book().tape = tape;
    }

    /// A page of ticks stops at its count, within a second, as those of midpoints do.
    pub fn cuts_seconds(&self) {
        self.book().cuts_seconds = true;
    }

    /// The order fills whole.
    pub fn fills(&self, order_id: i32, price: f64) {
        let qty = self.book().orders.get(&order_id).map_or(0.0, |h| h.order.total_quantity);
        self.fills_some(order_id, qty, price);
    }

    /// The order has filled `qty` in all.
    pub fn fills_some(&self, order_id: i32, qty: f64, price: f64) {
        let whole = {
            let mut book = self.book();
            let Some(h) = book.orders.get_mut(&order_id) else { return };
            h.filled = qty;
            qty >= h.order.total_quantity
        };
        self.status(order_id, if whole { OrderStatusKind::Filled } else { OrderStatusKind::Submitted }, Some(price));
    }

    /// The order is cancelled: by the user elsewhere, or by the broker with its bracket or its group.
    pub fn cancels(&self, order_id: i32) {
        self.status(order_id, OrderStatusKind::Cancelled, None);
    }

    /// The broker refuses an order it had not answered, or one it held.
    pub fn refuses(&self, order_id: i32, message: &str) {
        let n = Notice { request_id: Some(order_id), code: 201, message: message.to_string(), error_time: None, advanced_order_reject_json: String::new() };
        let _ = self.updates.send(Ok(SubscriptionItem::Notice(n)));
    }

    fn status(&self, order_id: i32, status: OrderStatusKind, price: Option<f64>) {
        let Some((qty, filled, parent_id)) = self.book().orders.get(&order_id).map(|h| (h.order.total_quantity, h.filled, h.order.parent_id)) else { return };
        let s = OrderStatus {
            order_id,
            status,
            filled,
            remaining: qty - filled,
            average_fill_price: price,
            perm_id: self.perm_id(order_id),
            parent_id,
            last_fill_price: price,
            client_id: self.client_id,
            why_held: String::new(),
            market_cap_price: None,
        };
        let _ = self.updates.send(Ok(SubscriptionItem::Data(OrderUpdate::OrderStatus(s))));
    }

    /// The broker's own id of an order, there from its first answer.
    fn perm_id(&self, order_id: i32) -> i64 {
        1000 + i64::from(order_id)
    }

    /// Keep a message's line and take the answer told for it.
    fn hears(&self, line: String) -> Answer {
        let mut book = self.book();
        let told = book.told.iter().position(|(part, _)| line.contains(part.as_str())).map(|i| book.told.remove(i).1);
        book.sent.push(line);
        told.unwrap_or(Answer::Takes)
    }
}

/// The link's requests.
impl Fake {
    pub(super) fn accounts(&self) -> Vec<String> {
        vec!["DU1".into()]
    }

    pub(super) fn order_updates(&self) -> Result<mpsc::UnboundedReceiver<Item<OrderUpdate>>, String> {
        self.feed.lock().unwrap_or_else(|e| e.into_inner()).take().ok_or_else(|| "The order updates are taken".to_string())
    }

    /// By contract id, else by symbol; none: the broker's notice 200.
    pub(super) fn contract_details(&self, query: &Contract) -> Result<Vec<ContractDetails>, IbError> {
        let found: Vec<ContractDetails> = self
            .contracts
            .iter()
            .filter(|d| if query.contract_id != 0 { d.contract.contract_id == query.contract_id } else { d.contract.symbol == query.symbol })
            .cloned()
            .collect();
        if found.is_empty() {
            let message = "No security definition has been found for the request".to_string();
            return Err(IbError::Notice(Notice { request_id: None, code: 200, message, error_time: None, advanced_order_reject_json: String::new() }));
        }
        Ok(found)
    }

    /// Bars of the tape as the broker gives them: every slot of the span, the ones without trades empty. A span with
    /// nothing before it has no data.
    pub(super) fn history(&self, q: HistQuery) -> Result<Vec<HistBar>, HistError> {
        let (n, unit) = q.duration();
        if let Answer::Refuses(why) = self.hears(format!("bars {} {n} {unit} to {}", q.size.name(), q.end)) {
            return Err(HistError::of_notice(162, why));
        }
        let secs = match q.size {
            HistSize::Sec1 => 1,
            HistSize::Sec5 => 5,
            HistSize::Sec10 => 10,
            HistSize::Sec15 => 15,
            HistSize::Sec30 => 30,
            HistSize::Min30 => 1800,
            _ => return Err(HistError::Failed(NO_FEED.into())),
        };
        let span = match q.span {
            Span::Secs(n) => i64::from(n),
            Span::Days(n) => i64::from(n) * 86_400,
        };
        let book = self.book();
        if book.tape.first().is_none_or(|t| t.second >= q.end) {
            return Err(HistError::NoData);
        }
        let start = (q.end - span).div_euclid(secs) * secs;
        Ok((start..q.end)
            .step_by(secs as usize)
            .map(|at| {
                let t: Vec<&BrokerTick> = book.tape.iter().filter(|t| t.second >= at && t.second < (at + secs).min(q.end)).collect();
                let price = |f: fn(f64, f64) -> f64| t.iter().map(|t| t.price).reduce(f).unwrap_or(0.0);
                HistBar {
                    time: BarTime::At(at),
                    open: t.first().map_or(0.0, |t| t.price),
                    high: price(f64::max),
                    low: price(f64::min),
                    close: t.last().map_or(0.0, |t| t.price),
                    volume: t.iter().map(|t| t.size).sum(),
                }
            })
            .collect())
    }

    /// Ticks of the tape, the seconds they start or end in whole.
    pub(super) fn past_ticks(&self, span: TickSpan) -> Result<Vec<BrokerTick>, HistError> {
        self.hears(format!("ticks {span:?}"));
        let book = self.book();
        let (tape, n, cut) = (&book.tape, TICKS_PER_REQUEST as usize, book.cuts_seconds);
        Ok(match span {
            TickSpan::Before(end) => {
                let to = tape.partition_point(|t| t.second < end);
                let from = if to > n && cut { to - n } else if to > n { tape.partition_point(|t| t.second < tape[to - n].second) } else { 0 };
                tape[from..to].to_vec()
            }
            TickSpan::From(start) => {
                let from = tape.partition_point(|t| t.second < start);
                let to = if from + n < tape.len() && cut { from + n } else if from + n < tape.len() { tape.partition_point(|t| t.second <= tape[from + n - 1].second) } else { tape.len() };
                tape[from..to].to_vec()
            }
        })
    }

    pub(super) fn next_order_id(&self) -> i32 {
        self.next_id.fetch_add(1, Ordering::SeqCst)
    }

    /// An order, or an order sent again under its id (a change).
    pub(super) fn submit_order(&self, contract: &Contract, order: &Order) -> Result<(), String> {
        let answer = self.hears(format!("place {}", line(contract, order)));
        if let Answer::NotSent(why) = answer {
            return Err(why.into());
        }
        let filled = {
            let mut book = self.book();
            let filled = book.orders.get(&order.order_id).map_or(0.0, |h| h.filled);
            book.orders.insert(order.order_id, Held { order: order.clone(), filled });
            filled
        };
        match answer {
            Answer::Takes => {
                let d = OrderData {
                    order_id: order.order_id,
                    contract: contract.clone(),
                    order: Order { client_id: self.client_id, perm_id: self.perm_id(order.order_id), filled_quantity: filled, ..order.clone() },
                    order_state: OrderState { status: OrderStatusKind::Submitted, ..Default::default() },
                };
                let _ = self.updates.send(Ok(SubscriptionItem::Data(OrderUpdate::OpenOrder(d))));
                self.status(order.order_id, OrderStatusKind::Submitted, None);
            }
            Answer::Fills(price) => self.fills(order.order_id, price),
            Answer::Refuses(why) => self.refuses(order.order_id, why),
            Answer::NotSent(_) | Answer::Silent => {}
        }
        Ok(())
    }

    pub(super) async fn what_if(&self, contract: &Contract, order: &Order) -> Result<OrderState, String> {
        match self.hears(format!("what-if {}", line(contract, order))) {
            Answer::Takes => Ok(OrderState {
                commission: Some(1.0),
                commission_currency: "USD".into(),
                initial_margin_before: Some(0.0),
                initial_margin_change: Some(262.38),
                initial_margin_after: Some(262.38),
                ..Default::default()
            }),
            Answer::Refuses(why) | Answer::NotSent(why) => Err(why.into()),
            Answer::Silent => std::future::pending().await,
            Answer::Fills(_) => panic!("a preview fills nothing"),
        }
    }

    pub(super) fn cancel_order(&self, order_id: i32) -> Result<Option<String>, String> {
        match self.hears(format!("cancel {order_id}")) {
            Answer::Takes => {
                self.cancels(order_id);
                Ok(None)
            }
            Answer::Refuses(why) => Ok(Some(why.into())),
            Answer::NotSent(why) => Err(why.into()),
            Answer::Silent => Ok(None),
            Answer::Fills(_) => panic!("a cancel fills nothing"),
        }
    }
}

/// An order in a line: its id, side, quantity, type and prices, time in force, then what is not the default.
fn line(c: &Contract, o: &Order) -> String {
    let mut s = format!("{} {} {} {}", o.order_id, if matches!(o.action, Action::Buy) { "buy" } else { "sell" }, o.total_quantity, o.order_type);
    if let Some(p) = o.limit_price {
        s += &format!(" limit {p}");
    }
    if let Some(p) = o.aux_price {
        s += &format!(" stop {p}");
    }
    s += &format!(" {:?}", o.tif);
    if o.outside_rth {
        s += " outside RTH";
    }
    if o.parent_id != 0 {
        s += &format!(" parent {}", o.parent_id);
    }
    if !o.oca_group.is_empty() {
        s += " grouped";
    }
    if !o.transmit {
        s += " held";
    }
    if c.exchange.as_str() != "SMART" {
        s += &format!(" on {}", c.exchange.as_str());
    }
    s
}
