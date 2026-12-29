//! Live events wait for the next flush before they go to the views: a busy symbol (hundreds of messages a second) sends
//! them one event per flush instead of one per message, each a JSON message every window parses and every chart
//! handles (#249, #261). Here is what the market stream's events (`market_stream::events`) and the data plugins' quotes
//! (the app's `plugins::outbox`) share: the two intervals, the bars' rule and the last prices' pace. Each keeps its own
//! events, their order, and what restarts its last prices' interval.
use std::collections::HashMap;
use std::time::{Duration, Instant};

/// How often the charts' events go to the views: about one display frame.
pub const FRAME: Duration = Duration::from_millis(16);
/// How often the last prices do: the watchlist and the alerts read them.
pub const LAST_PRICES: Duration = Duration::from_millis(100);

/// A bar as it waits: whose it is and when it starts.
pub trait Bar {
    fn symbol(&self) -> &str;
    fn time(&self) -> f64;
}

/// The newest bar of each symbol since the last flush.
pub struct Bars<B>(HashMap<String, B>);

impl<B> Default for Bars<B> {
    fn default() -> Self {
        Self(HashMap::new())
    }
}

impl<B: Bar> Bars<B> {
    /// `bar` is its symbol's newest. Returns the one it replaces when that is another bar: it goes out at once, so a
    /// closed bar keeps its last values.
    pub fn put(&mut self, bar: B) -> Option<B> {
        let time = bar.time();
        self.0.insert(bar.symbol().to_string(), bar).filter(|prev| prev.time() != time)
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    /// The bars waiting, in no order.
    pub fn drain(&mut self) -> impl Iterator<Item = B> + '_ {
        self.0.drain().map(|(_, bar)| bar)
    }
}

/// What goes out once per interval at most: when its interval last started.
pub struct Paced {
    every: Duration,
    last: Option<Instant>,
}

impl Paced {
    /// Due at once.
    pub fn new(every: Duration) -> Self {
        Self { every, last: None }
    }

    /// Due once the interval has passed since `now`.
    pub fn from(every: Duration, now: Instant) -> Self {
        Self { every, last: Some(now) }
    }

    pub fn due(&self, now: Instant) -> bool {
        self.last.is_none_or(|last| now.duration_since(last) >= self.every)
    }

    /// The interval starts again at `now`.
    pub fn restart(&mut self, now: Instant) {
        self.last = Some(now);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct B(&'static str, f64, f64);
    impl Bar for B {
        fn symbol(&self) -> &str {
            self.0
        }
        fn time(&self) -> f64 {
            self.1
        }
    }

    #[test]
    fn the_newest_bar_per_symbol_waits_and_a_closed_bar_comes_back() {
        let mut bars = Bars::default();
        assert!(bars.put(B("A", 60.0, 1.0)).is_none());
        assert!(bars.put(B("A", 60.0, 1.5)).is_none());
        assert!(bars.put(B("B", 60.0, 9.0)).is_none());
        let closed = bars.put(B("A", 120.0, 2.0)).expect("the bar of the minute before");
        assert_eq!((closed.1, closed.2), (60.0, 1.5));
        let mut out: Vec<(&str, f64, f64)> = bars.drain().map(|b| (b.0, b.1, b.2)).collect();
        out.sort_by(|a, b| a.0.cmp(b.0));
        assert_eq!(out, vec![("A", 120.0, 2.0), ("B", 60.0, 9.0)]);
        assert!(bars.is_empty());
    }

    #[test]
    fn paced_is_due_at_once_or_an_interval_after_its_start() {
        let t0 = Instant::now();
        let mut p = Paced::new(LAST_PRICES);
        assert!(p.due(t0));
        p.restart(t0);
        assert!(!p.due(t0 + LAST_PRICES / 2) && p.due(t0 + LAST_PRICES));
        let p = Paced::from(LAST_PRICES, t0);
        assert!(!p.due(t0) && p.due(t0 + LAST_PRICES));
    }
}
