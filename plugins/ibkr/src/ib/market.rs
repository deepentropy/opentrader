//! The contracts the tickers stand for, and what streams of them: the order ticket's quotes, the charts' quotes and
//! the DOM's order books.
use super::{lock, sync_tasks, Conn, Ibkr};
use crate::datafeed::{Live as LiveQuote, UNKNOWN_SYMBOL};
use crate::orders;
use crate::rpc::RpcError;
use crate::symbols;
use crate::ticks::LiveTimes;
use crate::wire::*;
use ibapi::contracts::tick_types::TickType;
use ibapi::contracts::{Contract, ContractDetails};
use ibapi::market_data::realtime::{MarketDepths, TickTypes};
use ibapi::subscriptions::SubscriptionItem;
use ibapi::Error as IbError;
use opentrader_plugin_api::methods;
use serde_json::json;
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

const QUOTE_EVERY: Duration = Duration::from_millis(250);
/// How long after a chart symbol's quote stopped it is asked again: twice as long each time, up to the maximum.
const STREAM_RETRY: Duration = Duration::from_secs(15);
const STREAM_RETRY_MAX: Duration = Duration::from_secs(300);
/// The broker's refusal of a tick feed too many: it gives an account a few at a time (5 without a market data booster).
const MAX_TICK_FEEDS: i32 = 10190;
const TOO_MANY_TICKS: &str = "Interactive Brokers streams the ticks of a few symbols at a time. Close another tick chart: this one then goes on by itself.";
/// Rows of each side of an order book: what IB gives by default.
const DEPTH_ROWS: i32 = 10;

/// What a chart symbol streams.
#[derive(Clone, Copy)]
enum Live {
    Quote,
    Ticks,
}

impl Ibkr {
    // ── Contracts ──────────────────────────────────────────────────────────

    fn remember_details(&self, d: &ContractDetails) -> Contract {
        let c = symbols::routed(d.contract.clone());
        if d.min_tick > 0.0 {
            lock(&self.ticks).insert(c.contract_id, d.min_tick);
        }
        let positive = |v: Option<f64>| v.filter(|v| v.is_finite() && *v > 0.0);
        lock(&self.sizes).insert(c.contract_id, (positive(d.min_size), positive(d.size_increment)));
        lock(&self.routes).insert(c.contract_id, orders::routes(&d.valid_exchanges));
        lock(&self.by_id).insert(c.contract_id, c.clone());
        lock(&self.contracts).insert(symbols::ticker_of(&c), c.clone());
        c
    }

    /// `broker.resolveSymbol`: the US stock or fund an app symbol ("NASDAQ:AAPL") stands for. None when the app's
    /// exchange is not a US stock exchange or the broker has no such stock there.
    pub async fn resolve_symbol(&self, symbol: &str, ticker: &str) -> Result<Option<String>, String> {
        let conn = self.current()?;
        let exchange = symbols::exchange_of(symbol);
        // The plugin's own chart symbols: the contract their data comes from.
        if exchange.is_some_and(|e| e.eq_ignore_ascii_case(crate::EXCHANGE)) {
            let s = self.data.resolve(&conn.client, ticker).await.map_err(|e| e.message)?;
            let c = self.contract_by_id(&conn, s.contract.contract_id).await?;
            return Ok(Some(symbols::ticker_of(&c)));
        }
        let wanted = exchange.map(symbols::broker_exchanges).unwrap_or(&[]);
        if exchange.is_some() && wanted.is_empty() {
            return Ok(None);
        }
        let query = Contract::stock(symbols::broker_ticker(ticker)).build();
        let details = match conn.client.contract_details(&query).await {
            Ok(d) => d,
            // "No security definition has been found."
            Err(IbError::Notice(n)) if n.code == 200 => return Ok(None),
            Err(e) => return Err(format!("Looking up {ticker} failed: {e}")),
        };
        let pick = details
            .iter()
            .find(|d| wanted.iter().any(|w| d.contract.primary_exchange.as_str().eq_ignore_ascii_case(w)))
            .or_else(|| if wanted.is_empty() || details.len() == 1 { details.first() } else { None });
        Ok(pick.map(|d| symbols::ticker_of(&self.remember_details(d))))
    }

    /// The contract to trade a ticker with: resolved before, held or ordered, or a US stock of that name.
    pub(super) async fn contract_for(&self, conn: &Conn, ticker: &str) -> Result<Contract, String> {
        if let Some(c) = lock(&self.contracts).get(ticker) {
            return Ok(c.clone());
        }
        let known = self.store.read(|t| {
            t.positions
                .values()
                .find(|p| p.ticker == ticker)
                .map(|p| p.contract_id)
                .or_else(|| t.orders.values().find(|o| o.ticker == ticker).map(|o| o.contract_id))
        });
        if let Some(cid) = known.filter(|c| *c != 0) {
            return self.contract_by_id(conn, cid).await;
        }
        let details = conn
            .client
            .contract_details(&Contract::stock(symbols::broker_ticker(ticker)).build())
            .await
            .map_err(|e| format!("{ticker}: IB has no US stock of that name ({e})"))?;
        let d = details.first().ok_or_else(|| format!("{ticker}: IB has no US stock of that name"))?;
        Ok(self.remember_details(d))
    }

    /// The contract of a reported row, with its price step.
    pub(super) async fn contract_by_id(&self, conn: &Conn, cid: i32) -> Result<Contract, String> {
        if let Some(c) = lock(&self.by_id).get(&cid) {
            return Ok(c.clone());
        }
        let details = conn.client.contract_details(&symbols::by_id(cid)).await.map_err(|e| format!("The contract {cid} is unknown: {e}"))?;
        let d = symbols::main_listing(&details).ok_or_else(|| format!("The contract {cid} is unknown"))?;
        Ok(self.remember_details(d))
    }

    pub(super) fn tick_of(&self, cid: i32) -> Option<f64> {
        lock(&self.ticks).get(&cid).copied()
    }

    /// `broker.instrument`: the smallest order and the size step IB gives for the contract, and its point value, the
    /// contract multiplier (ES: 50) in the account's currency. The order ticket sizes risk and shows the tick value
    /// with it.
    pub async fn instrument(&self, ticker: &str) -> Result<Instrument, String> {
        let conn = self.current()?;
        let contract = self.contract_for(&conn, ticker).await?;
        let (min, step) = lock(&self.sizes).get(&contract.contract_id).copied().unwrap_or((None, None));
        // IB lists fractional shares, but the API refuses a fractional size (10243): whole units only.
        let qty_step = Some(step.map_or(1.0, |s| s.ceil().max(1.0)));
        let qty_min = Some(min.map_or(1.0, |m| m.ceil().max(1.0)));
        let multiplier = contract.multiplier.parse::<f64>().ok().filter(|m| *m > 0.0).unwrap_or(1.0);
        let rate = self.store.read(|t| t.rate_to_base(&contract.currency.0));
        // A contract with more than one venue: the Routing selector, then the Outside RTH boxes (this ticker's fields
        // replace the capabilities').
        let routes = self.routes_of(contract.contract_id);
        let ticket_fields = (routes.len() > 1).then(|| [vec![orders::routing_field(&routes)], orders::ticket_fields()].concat());
        Ok(Instrument { qty_min, qty_step, point_value: rate.map(|r| multiplier * r), ticket_fields, ..Default::default() })
    }

    fn routes_of(&self, cid: i32) -> Vec<String> {
        lock(&self.routes).get(&cid).cloned().unwrap_or_default()
    }

    /// The contract routed as the ticket picked (SMART by default).
    pub(super) fn routed_for(&self, contract: &Contract, t: &OrderTicket) -> Contract {
        let routes = self.routes_of(contract.contract_id);
        match orders::route_of(t, &routes) {
            Some(r) => Contract { exchange: r.into(), ..contract.clone() },
            None => contract.clone(),
        }
    }

    // ── Order ticket quotes ────────────────────────────────────────────────

    /// `broker.watchQuote`: the whole set of tickers to send `broker.quote` for.
    pub fn watch_quotes(self: &Arc<Self>, tickers: Vec<String>) {
        *lock(&self.watched) = tickers;
        if let Ok(conn) = self.current() {
            self.sync_quotes(&conn);
        }
    }

    pub(super) fn sync_quotes(self: &Arc<Self>, conn: &Arc<Conn>) {
        let wanted: HashSet<String> = lock(&self.watched).iter().cloned().collect();
        sync_tasks(&mut lock(&conn.quotes), wanted, true, |ticker| {
            let me = self.clone();
            let c = conn.clone();
            tokio::spawn(async move { me.run_quote(c, ticker).await })
        });
    }

    async fn run_quote(self: Arc<Self>, conn: Arc<Conn>, ticker: String) {
        let contract = match self.contract_for(&conn, &ticker).await {
            Ok(c) => c,
            Err(e) => return println!("[warn] no quote for {ticker}: {e}"),
        };
        let mut sub = match conn.client.quotes(&contract).await {
            Ok(s) => s,
            Err(e) => return println!("[warn] no quote for {ticker}: {e}"),
        };
        let mut quote = Quote::default();
        let mut sent = tokio::time::Instant::now() - QUOTE_EVERY;
        let mut pending = false;
        loop {
            tokio::select! {
                item = sub.next() => match item {
                    Some(Ok(SubscriptionItem::Data(tick))) => pending |= quote.apply(&tick),
                    Some(Ok(SubscriptionItem::Notice(_))) => {}
                    Some(Err(e)) => return println!("[warn] quote of {ticker} stopped: {e}"),
                    None => return,
                },
                _ = tokio::time::sleep_until(sent + QUOTE_EVERY), if pending => {
                    self.out().notify(methods::BROKER_QUOTE, json!({ "ticker": ticker, "bid": quote.bid, "ask": quote.ask, "last": quote.last }));
                    pending = false;
                    sent = tokio::time::Instant::now();
                }
            }
        }
    }

    // ── Chart quotes (datafeed) ────────────────────────────────────────────

    /// `data.subscribe`: the whole set of chart tickers to send `data.quote` for.
    pub fn stream(self: &Arc<Self>, tickers: Vec<String>) {
        *lock(&self.streamed) = tickers;
        if let Ok(conn) = self.current() {
            self.sync_streams(&conn);
        }
    }

    pub(super) fn sync_streams(self: &Arc<Self>, conn: &Arc<Conn>) {
        let wanted: HashSet<String> = lock(&self.streamed).iter().cloned().collect();
        sync_tasks(&mut lock(&conn.streams), wanted, false, |ticker| {
            let me = self.clone();
            let c = conn.clone();
            tokio::spawn(async move { me.run_stream(c, ticker, Live::Quote).await })
        });
    }

    /// `data.watchTicks`: the whole set of tickers to send `data.tick` for.
    pub fn stream_ticks(self: &Arc<Self>, tickers: Vec<String>) {
        *lock(&self.tick_streamed) = tickers;
        if let Ok(conn) = self.current() {
            self.sync_tick_streams(&conn);
        }
    }

    pub(super) fn sync_tick_streams(self: &Arc<Self>, conn: &Arc<Conn>) {
        let wanted: HashSet<String> = lock(&self.tick_streamed).iter().cloned().collect();
        sync_tasks(&mut lock(&conn.tick_streams), wanted, false, |ticker| {
            let me = self.clone();
            let c = conn.clone();
            tokio::spawn(async move { me.run_stream(c, ticker, Live::Ticks).await })
        });
    }

    /// A chart symbol's quote or ticks, asked again when they stop (a refused request, another session using the market
    /// data), later each time. A reason is told once.
    async fn run_stream(self: Arc<Self>, conn: Arc<Conn>, ticker: String, live: Live) {
        let what = match live {
            Live::Quote => "live quote",
            Live::Ticks => "live ticks",
        };
        let mut wait = STREAM_RETRY;
        let mut told = String::new();
        loop {
            let asked = tokio::time::Instant::now();
            let ended = match live {
                Live::Quote => self.stream_quote(&conn, &ticker).await,
                Live::Ticks => self.stream_ticks_of(&conn, &ticker).await,
            };
            let why = match ended {
                Ok(()) => String::new(),
                Err(e) if e.code == UNKNOWN_SYMBOL => return println!("[warn] no {what} for {}:{ticker}: {}", crate::EXCHANGE, e.message),
                Err(e) => e.message,
            };
            // Without the connection there is nothing to say: it tells its own loss, and its return asks again.
            if !why.is_empty() && why != told && conn.client.is_connected() {
                self.store.update(|t| t.notice("warn", format!("No {what} for {}:{ticker}: {why}", crate::EXCHANGE)));
                told = why;
            }
            // Too many tick charts: one may be closed any moment.
            if asked.elapsed() > STREAM_RETRY_MAX || told == TOO_MANY_TICKS {
                wait = STREAM_RETRY;
            }
            tokio::time::sleep(wait).await;
            wait = (wait * 2).min(STREAM_RETRY_MAX);
            if !self.is_current(conn.generation) {
                return;
            }
        }
    }

    /// One request of a chart symbol's quote, until it stops: its ticks folded into the price, the forming minute and
    /// the day, sent at most every `QUOTE_EVERY`.
    async fn stream_quote(&self, conn: &Conn, ticker: &str) -> Result<(), RpcError> {
        let s = self.data.resolve(&conn.client, ticker).await?;
        let mut sub = conn.client.quotes(&s.contract).await?;
        let seconds = self.data.seconds.quotes(ticker, chrono::Utc::now().timestamp());
        let mut live = LiveQuote::new(s.tz, s.kind == crate::datafeed::Kind::Forex);
        let mut sent = tokio::time::Instant::now() - QUOTE_EVERY;
        let mut pending = false;
        loop {
            tokio::select! {
                item = sub.next() => match item {
                    Some(Ok(SubscriptionItem::Data(tick))) => {
                        let now = chrono::Utc::now().timestamp();
                        if live.apply(&tick, now) {
                            pending = true;
                            if let Some(price) = live.price() {
                                seconds.add(now, price, live.volume());
                            }
                        }
                    }
                    Some(Ok(SubscriptionItem::Notice(_))) => {}
                    Some(Err(e)) => return Err(e.to_string().into()),
                    None => return Ok(()),
                },
                _ = tokio::time::sleep_until(sent + QUOTE_EVERY), if pending => {
                    if let Some(q) = live.quote(ticker, chrono::Utc::now().timestamp()) {
                        self.out().notify(methods::DATA_QUOTE, q);
                    }
                    pending = false;
                    sent = tokio::time::Instant::now();
                }
            }
        }
    }

    /// One request of a symbol's ticks, until it stops, sent at most every `QUOTE_EVERY`.
    async fn stream_ticks_of(&self, conn: &Conn, ticker: &str) -> Result<(), RpcError> {
        let s = self.data.resolve(&conn.client, ticker).await?;
        let mut times = LiveTimes::new(chrono::Utc::now().timestamp());
        let mut sub = conn.client.live_ticks(&s.contract, s.kind == crate::datafeed::Kind::Forex).await?;
        let mut sent = tokio::time::Instant::now() - QUOTE_EVERY;
        let mut rows = Vec::new();
        loop {
            tokio::select! {
                item = sub.next() => match item {
                    Some(Ok(SubscriptionItem::Data(tick))) => rows.extend(times.row(&tick, chrono::Utc::now().timestamp_millis())),
                    Some(Ok(SubscriptionItem::Notice(_))) => {}
                    Some(Err(IbError::Notice(n))) if n.code == MAX_TICK_FEEDS => return Err(TOO_MANY_TICKS.into()),
                    Some(Err(e)) => return Err(e.to_string().into()),
                    None => return Ok(()),
                },
                _ = tokio::time::sleep_until(sent + QUOTE_EVERY), if !rows.is_empty() => {
                    self.out().notify(methods::DATA_TICK, json!({ "ticker": ticker, "ticks": std::mem::take(&mut rows) }));
                    sent = tokio::time::Instant::now();
                }
            }
        }
    }

    // ── DOM order books ────────────────────────────────────────────────────

    /// `broker.watchDepth`: the whole set of tickers to send `broker.depth` for.
    pub fn watch_depth(self: &Arc<Self>, tickers: Vec<String>) {
        *lock(&self.watched_depth) = tickers;
        if let Ok(conn) = self.current() {
            self.sync_depths(&conn);
        }
    }

    pub(super) fn sync_depths(self: &Arc<Self>, conn: &Arc<Conn>) {
        let wanted: HashSet<String> = lock(&self.watched_depth).iter().cloned().collect();
        // A finished feed (refused, halted) is asked again only when the DOM watches its ticker anew.
        sync_tasks(&mut lock(&conn.depths), wanted, false, |ticker| {
            let me = self.clone();
            let c = conn.clone();
            tokio::spawn(async move { me.run_depth(c, ticker).await })
        });
    }

    /// The order book of a ticker: IB's rows applied as they come, sent whole at most every `QUOTE_EVERY`.
    async fn run_depth(self: Arc<Self>, conn: Arc<Conn>, ticker: String) {
        let refused = |e: String| {
            println!("[warn] no order book for {ticker}: {e}");
            self.store.update(|t| t.notice("warn", format!("No order book for {ticker}: {e}")));
        };
        let contract = match self.contract_for(&conn, &ticker).await {
            Ok(c) => c,
            Err(e) => return refused(e),
        };
        let mut sub = match conn.client.depth(&contract, DEPTH_ROWS).await {
            Ok(s) => s,
            Err(e) => return refused(e),
        };
        let mut book = Book::default();
        let mut sent = tokio::time::Instant::now() - QUOTE_EVERY;
        let mut pending = false;
        loop {
            tokio::select! {
                item = sub.next() => match item {
                    Some(Ok(SubscriptionItem::Data(row))) => pending |= book.apply(&row),
                    Some(Ok(SubscriptionItem::Notice(_))) => {}
                    Some(Err(e)) => {
                        // The book stopped (halted): the DOM must not show it as current.
                        self.out().notify(methods::BROKER_DEPTH, json!({ "ticker": ticker, "snapshot": true, "bids": [], "asks": [] }));
                        return refused(e.to_string());
                    }
                    None => return,
                },
                _ = tokio::time::sleep_until(sent + QUOTE_EVERY), if pending => {
                    let (bids, asks) = book.levels();
                    self.out().notify(methods::BROKER_DEPTH, json!({ "ticker": ticker, "snapshot": true, "bids": bids, "asks": asks }));
                    pending = false;
                    sent = tokio::time::Instant::now();
                }
            }
        }
    }
}

/// The order ticket's bid / ask / last.
#[derive(Default)]
struct Quote {
    bid: Option<f64>,
    ask: Option<f64>,
    last: Option<f64>,
}

impl Quote {
    /// Fold a tick in; true when bid, ask or last changed.
    fn apply(&mut self, tick: &TickTypes) -> bool {
        let (tt, price) = match tick {
            TickTypes::Price(t) => (&t.tick_type, t.price),
            TickTypes::PriceSize(t) => (&t.price_tick_type, t.price),
            _ => return false,
        };
        let slot = match tt {
            TickType::Bid | TickType::DelayedBid => &mut self.bid,
            TickType::Ask | TickType::DelayedAsk => &mut self.ask,
            TickType::Last | TickType::DelayedLast => &mut self.last,
            _ => return false,
        };
        let p = orders::positive(Some(price));
        if p.is_none() || *slot == p {
            return false;
        }
        *slot = p;
        true
    }
}

/// An order book as IB updates it: rows by position on each side (0 the best), inserted, updated and deleted.
#[derive(Default)]
struct Book {
    bids: Vec<(f64, f64)>,
    asks: Vec<(f64, f64)>,
}

impl Book {
    /// Fold a row in; true when the book changed.
    fn apply(&mut self, m: &MarketDepths) -> bool {
        let (position, operation, side, price, size) = match m {
            MarketDepths::MarketDepth(d) => (d.position, d.operation, d.side, d.price, d.size),
            MarketDepths::MarketDepthL2(d) => (d.position, d.operation, d.side, d.price, d.size),
            MarketDepths::Reset => {
                self.bids.clear();
                self.asks.clear();
                return true;
            }
        };
        let rows = if side == 1 { &mut self.bids } else { &mut self.asks };
        let at = position.max(0) as usize;
        match operation {
            0 => rows.insert(at.min(rows.len()), (price, size)),
            1 if at < rows.len() => rows[at] = (price, size),
            1 => rows.push((price, size)),
            2 if at < rows.len() => {
                rows.remove(at);
            }
            _ => return false,
        }
        true
    }

    /// Each side's levels, best first: rows at one price add up (smart depth lists each venue on its own row).
    fn levels(&self) -> (Vec<serde_json::Value>, Vec<serde_json::Value>) {
        fn side(rows: &[(f64, f64)], best_high: bool) -> Vec<serde_json::Value> {
            let mut by_price: Vec<(f64, f64)> = Vec::new();
            for &(price, size) in rows {
                if !(price > 0.0 && size > 0.0 && price.is_finite() && size.is_finite()) {
                    continue;
                }
                match by_price.iter_mut().find(|(p, _)| *p == price) {
                    Some(l) => l.1 += size,
                    None => by_price.push((price, size)),
                }
            }
            by_price.sort_by(|a, b| if best_high { b.0.total_cmp(&a.0) } else { a.0.total_cmp(&b.0) });
            by_price.into_iter().map(|(price, qty)| json!({ "price": price, "qty": qty })).collect()
        }
        (side(&self.bids, true), side(&self.asks, false))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ibapi::market_data::realtime::{MarketDepth, MarketDepthL2};

    #[test]
    fn book_applies_ib_rows_and_adds_up_venues() {
        let row = |position, operation, side, price, size| MarketDepths::MarketDepth(MarketDepth { position, operation, side, price, size });
        let mut b = Book::default();
        for r in [row(0, 0, 1, 1.0974, 2.0e6), row(1, 0, 1, 1.0973, 3.0e6), row(0, 0, 0, 1.0975, 1.0e6), row(0, 1, 1, 1.0974, 2.5e6)] {
            assert!(b.apply(&r));
        }
        let venue = MarketDepthL2 { position: 2, market_maker: "MEMX".into(), operation: 0, side: 1, price: 1.0973, size: 1.0e6, smart_depth: true };
        assert!(b.apply(&MarketDepths::MarketDepthL2(venue)));
        let (bids, asks) = b.levels();
        assert_eq!(bids, vec![json!({ "price": 1.0974, "qty": 2.5e6 }), json!({ "price": 1.0973, "qty": 4.0e6 })]);
        assert_eq!(asks, vec![json!({ "price": 1.0975, "qty": 1.0e6 })]);
        assert!(b.apply(&row(0, 2, 1, 0.0, 0.0)));
        assert_eq!(b.levels().0.len(), 1);
        assert!(b.apply(&MarketDepths::Reset));
        assert!(b.levels().0.is_empty() && b.levels().1.is_empty());
    }
}
