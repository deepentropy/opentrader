/*
 * REST snapshot poller — the live-data transport that needs no stream
 * entitlement.
 *
 * Which stream channels the plan may use is measured by the entitlement
 * probe (`provider::entitlements`). This task provides the live feed
 * without the stream by polling the bulk snapshot endpoint on an interval
 * and re-emitting the identical `TradeTick` / `ChartAggregate` events the
 * frontend already listens for — so the watchlist and chart light up with
 * no frontend change. It also supplies the day bar and change / change% /
 * volume, which the stream's minute bars and trades do not carry.
 *
 * It reuses market_stream's subscription plumbing (`SubscribeMsg`,
 * `WsHandle`) so `commands/realtime.rs` and the managed app state are
 * unchanged: the frontend still declares its desired chart symbol +
 * watchlist set, and this task polls exactly that union.
 *
 * A subscription change polls at once only for a ticker not polled yet
 * (at most once per `MIN_GAP`); a view subscribing to an already-polled
 * symbol gets its last values at once instead. Many views changing together
 * (the web server's visitors) then cost one poll, not one each.
 *
 * Outside the session (trading days 04:00-20:20 New York, the delayed feed
 * lagging 15 minutes) the snapshot does not move: one poll per
 * `QUIET_INTERVAL` then, instead of one per `POLL_INTERVAL` all night. A
 * failed poll is the exception: it is tried again at the next `POLL_INTERVAL`,
 * or a start without network would leave the lists empty for a minute.
 *
 * It always runs. When the probe grants 1-second bars, the second-bars
 * stream (`market_stream::spawn_second_bars`) runs next to it for the
 * seconds charts only (see `provider/gateway.rs` spawn).
 */
use crate::data::live_quotes;
use crate::data::market_rest::{self, LiveTick};
use crate::data::provider::entitlements;
use crate::data::symbol::could_be_ticker;
use crate::data::ny;
use chrono::{DateTime, Utc};
use crate::data::market_stream::{ticker_of, ChartAggregate, ChartQuote, SubscribeMsg, SubscriptionState, TradeTick, WsHandle};
use crate::host::{Event, HostRef};
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::time::{interval, Instant, MissedTickBehavior};

/// How often to poll. The data is 15-minute delayed, so a tight loop buys
/// nothing new from the feed; 5s keeps the watchlist visibly fresh without
/// hammering. The cadence is purely a UI-freshness choice (a rate-limited
/// answer is retried by the REST client after its `Retry-After`).
const POLL_INTERVAL: Duration = Duration::from_secs(5);

/// How often to poll outside the session: the values do not change then.
const QUIET_INTERVAL: Duration = Duration::from_secs(60);

/// Shortest wait between two polls asked by subscription changes.
const MIN_GAP: Duration = Duration::from_secs(1);

pub fn spawn(app: HostRef) -> WsHandle {
    let (tx, rx) = mpsc::channel::<SubscribeMsg>(32);
    // `rt::spawn` — see the note in market_stream::spawn_mode.
    crate::rt::spawn(async move {
        run_poller(app, rx).await;
    });
    WsHandle { tx }
}

struct Poller {
    app: HostRef,
    /// Desired state, declared per owner (window / window:pane) by the
    /// frontend via the realtime commands; the poller consumes the unions.
    state: SubscriptionState,
    /// Last snapshot of each ticker polled: what a view subscribing to an
    /// already-polled symbol gets at once.
    last: HashMap<String, LiveTick>,
    /// Tickers the last poll asked for.
    polled: HashSet<String>,
    last_poll: Option<Instant>,
    /// The last poll got no answer: the views may have no value at all.
    failed: bool,
}

async fn run_poller(app: HostRef, mut rx: mpsc::Receiver<SubscribeMsg>) {
    let mut p = Poller { app, state: SubscriptionState::default(), last: HashMap::new(), polled: HashSet::new(), last_poll: None, failed: false };

    let mut ticker = interval(POLL_INTERVAL);
    // If a poll runs long (slow network), don't fire a burst of catch-up
    // ticks afterwards — just resume the cadence from now.
    ticker.set_missed_tick_behavior(MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            _ = ticker.tick() => {
                if p.due(crate::clock::utc()) {
                    p.poll().await;
                }
            }
            msg = rx.recv() => {
                let Some(msg) = msg else { return; }; // mpsc closed → app shutting down
                // Every update already queued is part of the same change.
                let mut burst = vec![msg];
                while let Ok(m) = rx.try_recv() {
                    burst.push(m);
                }
                for m in burst {
                    p.replay(&m);
                    p.seed_quotes(&m);
                    p.state.apply(m);
                }
                // A ticker not polled yet: poll now so the view populates
                // without waiting up to POLL_INTERVAL.
                if !p.state.all_tickers().is_subset(&p.polled) {
                    if let Some(t) = p.last_poll {
                        tokio::time::sleep_until(t + MIN_GAP).await;
                    }
                    p.poll().await;
                }
            }
        }
    }
}

/// True while the snapshot moves: a trading day from 04:00 to 20:20 New York
/// (the extended session, plus the delayed feed's 15 minutes).
fn in_session(utc: DateTime<Utc>) -> bool {
    ny::in_window(utc, 4 * 60..20 * 60 + 20)
}

/// A timer tick polls in the session and after a failed poll, else once per
/// `QUIET_INTERVAL` (a tick of slack: the timer may fire a little early).
/// `since` is the time since the last poll, `None` before the first.
fn due(since: Option<Duration>, failed: bool, in_session: bool) -> bool {
    since.is_none_or(|t| in_session || failed || t + POLL_INTERVAL / 2 >= QUIET_INTERVAL)
}

impl Poller {
    fn due(&self, now: DateTime<Utc>) -> bool {
        due(self.last_poll.map(|t| t.elapsed()), self.failed, in_session(now))
    }

    /// The last values of the symbols `msg` subscribes, to its owner only,
    /// for the tickers already polled (the others come with the next poll).
    fn replay(&self, msg: &SubscribeMsg) {
        match msg {
            SubscribeMsg::SetChart { owner, symbol: Some(symbol) } => {
                if let Some(t) = self.last.get(&ticker_of(symbol)) {
                    if let Some(e) = trade_tick(symbol, t) {
                        let _ = e.emit_to(&self.app, owner);
                    }
                    if let Some(e) = chart_aggregate(symbol, t) {
                        let _ = e.emit_to(&self.app, owner);
                    }
                }
            }
            SubscribeMsg::SetWatchlist { owner, symbols } => {
                for symbol in symbols {
                    if let Some(e) = self.last.get(&ticker_of(symbol)).and_then(|t| trade_tick(symbol, t)) {
                        let _ = e.emit_to(&self.app, owner);
                    }
                }
            }
            SubscribeMsg::SetLevel1 { owner, symbols } => {
                for symbol in symbols {
                    let Some(t) = self.last.get(&ticker_of(symbol)) else { continue };
                    if let Some(e) = trade_tick(symbol, t) {
                        let _ = e.emit_to(&self.app, owner);
                    }
                    if let Some(e) = chart_quote(symbol, t) {
                        let _ = e.emit_to(&self.app, owner);
                    }
                }
            }
            _ => {}
        }
    }

    /// The last quote of the level 1 symbols `msg` adds, read once: a delayed session's stream sends a symbol's bid
    /// and ask only when they change, which a quiet symbol does not do for minutes (a real-time snapshot carries
    /// them). Asked only when the stream serves quotes to this session: an older gateway has no such answer.
    fn seed_quotes(&self, msg: &SubscribeMsg) {
        let SubscribeMsg::SetLevel1 { symbols, .. } = msg else { return };
        if crate::data::pass::realtime() || !entitlements::subscribe().borrow().stream_allows(|s| s.quotes) {
            return;
        }
        let known = self.state.level1_symbols();
        for symbol in symbols.iter().filter(|s| !known.contains(*s) && could_be_ticker(&ticker_of(s))) {
            let (app, symbol) = (self.app.clone(), symbol.clone());
            crate::rt::spawn(async move {
                match market_rest::fetch_quote(&symbol).await {
                    Ok(Some(q)) => {
                        let _ = ChartQuote { symbol, time: q.time, bid: q.bid, ask: q.ask, bid_size: q.bid_size, ask_size: q.ask_size, bid_exchange: q.bid_exchange, ask_exchange: q.ask_exchange }.emit(&app);
                    }
                    Ok(None) => {}
                    Err(e) => eprintln!("[quote_poll] last quote of {symbol}: {e:#}"),
                }
            });
        }
    }

    async fn poll(&mut self) {
        // Union of everything we care about — one bulk request covers it all
        // (vendor tickers; events go back under each subscribed full name).
        let tickers = self.state.all_tickers();
        self.last_poll = Some(Instant::now());
        self.last.retain(|t, _| tickers.contains(t));
        self.polled = tickers.clone();
        self.failed = false;
        if tickers.is_empty() {
            return;
        }
        // A watchlist row that cannot be a ticker (an uploaded table's cell) is not asked for (#355).
        let symbols: Vec<String> = tickers.into_iter().filter(|t| could_be_ticker(t)).collect();
        if symbols.is_empty() {
            return;
        }

        let ticks = match market_rest::fetch_snapshots(&symbols).await {
            Ok(t) => t,
            Err(e) => {
                eprintln!("[quote_poll] snapshot poll failed: {e:#}");
                self.failed = true;
                return;
            }
        };

        let app = &self.app;
        for t in ticks {
            // A subscriber's streamed trades are ahead of the snapshot.
            let t = live_quotes::polled(t);
            // Watchlist quote update (every polled symbol gets one).
            for symbol in self.state.symbols_for(&t.ticker) {
                if let Some(e) = trade_tick(symbol, &t) {
                    // The host's alert rules read every quote, with the
                    // minute bar for what happened since the previous one.
                    app.on_quote(symbol, t.last, t.minute.as_ref());
                    let _ = e.emit(app);
                }
            }
            // Chart minute bar — for every full name some pane currently charts
            // with this ticker (any window; the frontend filters by symbol).
            for symbol in self.state.chart_symbols_for(&t.ticker) {
                if let Some(e) = chart_aggregate(symbol, &t) {
                    let _ = e.emit(app);
                }
            }
            // A real-time snapshot's last quote: the bid and ask of a chart or of a level 1 window before the
            // stream's next one.
            for symbol in self.state.quote_symbols_for(&t.ticker) {
                if let Some(e) = chart_quote(symbol, &t) {
                    let _ = e.emit(app);
                }
            }
            self.last.insert(t.ticker.clone(), t);
        }
    }
}

/// The watchlist quote of a snapshot: regular-session last + change / Chg% /
/// Vol, plus the pre/post Ext move and session source so the UI can blank Ext
/// during regular hours, and the session's range for the details panel. None
/// without a price.
fn trade_tick(symbol: &str, t: &LiveTick) -> Option<TradeTick> {
    (t.last > 0.0).then(|| TradeTick {
        symbol: symbol.to_string(),
        price: t.last,
        change: Some(t.change),
        change_percent: Some(t.change_percent),
        ext_change_percent: t.ext_change_percent,
        volume: Some(t.volume),
        source: Some(t.source.clone()),
        trade_price: t.minute.as_ref().map(|m| m.close),
        trade_time: t.minute.as_ref().map(|m| m.time),
        trade_high: t.minute.as_ref().map(|m| m.high),
        trade_low: t.minute.as_ref().map(|m| m.low),
        day_high: Some(t.day_high),
        day_low: Some(t.day_low),
    })
}

/// The chart bar of a snapshot. Prefers the minute bar; when the snapshot has
/// no minute bar but DOES have a day bar (illiquid minute edge case), still
/// one, so daily-family charts keep updating. That fallback stamps `time: 0`
/// so the frontend's intraday bucketing skips it (only the daily path, which
/// reads `day` directly, consumes such a tick).
/// A symbol whose trades are streamed takes its intraday bars from them
/// (`ChartTrade`): its day bar only.
fn chart_quote(symbol: &str, t: &LiveTick) -> Option<ChartQuote> {
    let q = t.quote.as_ref()?;
    Some(ChartQuote {
        symbol: symbol.to_string(),
        time: q.time,
        bid: q.bid,
        ask: q.ask,
        bid_size: q.bid_size,
        ask_size: q.ask_size,
        bid_exchange: q.bid_exchange.clone(),
        ask_exchange: q.ask_exchange.clone(),
    })
}

fn chart_aggregate(symbol: &str, t: &LiveTick) -> Option<ChartAggregate> {
    let day_only = t.minute.is_none() || live_quotes::streamed(&t.ticker);
    let bar = if day_only { t.day.as_ref()? } else { t.minute.as_ref()? };
    Some(ChartAggregate {
        symbol: symbol.to_string(),
        time: if day_only { 0.0 } else { bar.time },
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
        // Today's full daily bar rides along so daily/weekly/monthly charts
        // update exactly (see bucketLiveTick).
        day: t.day.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::{due, in_session, POLL_INTERVAL, QUIET_INTERVAL};
    use chrono::{TimeZone, Utc};

    #[test]
    fn quiet_hours_poll_slowly_but_a_failed_poll_is_tried_again_at_once() {
        assert!(due(None, false, false), "the first poll");
        assert!(due(Some(POLL_INTERVAL), false, true), "in the session");
        assert!(!due(Some(POLL_INTERVAL), false, false), "outside it");
        assert!(due(Some(QUIET_INTERVAL), false, false), "outside it, a minute later");
        assert!(due(Some(POLL_INTERVAL), true, false), "outside it, the last poll failed");
    }

    #[test]
    fn session_window() {
        let at = |y, m, d, h, min| Utc.with_ymd_and_hms(y, m, d, h, min, 0).unwrap();
        // Thu 12/11/2026, New York = UTC-5.
        assert!(!in_session(at(2026, 11, 12, 8, 59)), "03:59 New York");
        assert!(in_session(at(2026, 11, 12, 9, 0)), "04:00");
        assert!(in_session(at(2026, 11, 13, 1, 19)), "20:19");
        assert!(!in_session(at(2026, 11, 13, 1, 20)), "20:20");
        // Sat 14/11/2026 and Thanksgiving 26/11/2026.
        assert!(!in_session(at(2026, 11, 14, 15, 0)));
        assert!(!in_session(at(2026, 11, 26, 15, 0)));
        // Summer time: Tue 07/07/2026 04:00 New York = 08:00 UTC.
        assert!(in_session(at(2026, 7, 7, 8, 0)));
        assert!(!in_session(at(2026, 7, 7, 7, 59)));
    }
}
