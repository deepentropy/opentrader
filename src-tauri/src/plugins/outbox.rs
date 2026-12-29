//! A data plugin's quotes become events for the windows: they wait here for the next flush, the newest per symbol, as
//! the market stream's do (`coalesce`, #261). A fast plugin (a hundred quotes a second) sent the windows one event per
//! quote, each a message every window parses and every chart handles (#249: about 1.5 cores at 100 quotes a second).
use super::data::PluginTrade;
use crate::data::types::{ChartAggregate, ChartQuote, TradeTick};
use opentrader_core::data::coalesce::{Bars, Paced, LAST_PRICES};
use std::collections::HashMap;
use std::time::Instant;

/// An event of the outbox, to emit.
pub enum Out {
    Bar(ChartAggregate),
    Quote(ChartQuote),
    Trade(PluginTrade),
    Tick(TradeTick),
}

pub struct Outbox {
    bars: Bars<ChartAggregate>,
    quotes: HashMap<String, ChartQuote>,
    /// In order; the quotes of one symbol within one second make one trade.
    trades: Vec<PluginTrade>,
    ticks: HashMap<String, TradeTick>,
    /// The first last prices go out at once; the interval starts again each time some go out.
    ticks_sent: Paced,
    /// A flush is on its way (`super::data` schedules one when the outbox stops being empty).
    pub scheduled: bool,
}

impl Default for Outbox {
    fn default() -> Self {
        Self { bars: Bars::default(), quotes: HashMap::new(), trades: Vec::new(), ticks: HashMap::new(), ticks_sent: Paced::new(LAST_PRICES), scheduled: false }
    }
}

impl Outbox {
    pub fn is_empty(&self) -> bool {
        self.bars.is_empty() && self.quotes.is_empty() && self.trades.is_empty() && self.ticks.is_empty()
    }

    /// The symbol's newest bar; the bar it replaces goes out at once when it is another bar (a closed bar keeps its
    /// last values).
    pub fn bar(&mut self, bar: ChartAggregate) -> Option<Out> {
        self.bars.put(bar).map(Out::Bar)
    }

    pub fn quote(&mut self, quote: ChartQuote) {
        self.quotes.insert(quote.symbol.clone(), quote);
    }

    /// A trade adds its volume: within the same second as the symbol's trade waiting, it joins it (the price range kept).
    pub fn trade(&mut self, t: PluginTrade) {
        let second = t.time.floor();
        if let Some(last) = self.trades.iter_mut().rev().find(|x| x.symbol == t.symbol) {
            if last.time.floor() == second {
                last.time = t.time;
                last.price = t.price;
                last.high = last.high.max(t.high);
                last.low = last.low.min(t.low);
                last.volume += t.volume;
                return;
            }
        }
        self.trades.push(t);
    }

    pub fn tick(&mut self, tick: TradeTick) {
        self.ticks.insert(tick.symbol.clone(), tick);
    }

    /// What goes out now: the bars, quotes and trades, and the last prices once their interval is over.
    pub fn take(&mut self, now: Instant) -> Vec<Out> {
        let mut out: Vec<Out> = self.bars.drain().map(Out::Bar).collect();
        out.extend(self.quotes.drain().map(|(_, q)| Out::Quote(q)));
        out.extend(self.trades.drain(..).map(Out::Trade));
        if self.ticks_sent.due(now) {
            if !self.ticks.is_empty() {
                self.ticks_sent.restart(now);
            }
            out.extend(self.ticks.drain().map(|(_, t)| Out::Tick(t)));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use opentrader_core::data::coalesce::FRAME;
    use std::time::Duration;

    fn bar(symbol: &str, time: f64, close: f64) -> ChartAggregate {
        ChartAggregate { symbol: symbol.into(), time, open: 1.0, high: 2.0, low: 0.5, close, volume: 10.0, day: None }
    }

    fn trade(time: f64, price: f64, volume: f64) -> PluginTrade {
        PluginTrade { symbol: "P:A".into(), time, price, open: price, high: price, low: price, volume }
    }

    fn tick(symbol: &str, price: f64) -> TradeTick {
        TradeTick {
            symbol: symbol.into(),
            price,
            change: None,
            change_percent: None,
            ext_change_percent: None,
            volume: None,
            source: None,
            trade_price: None,
            trade_time: None,
            trade_high: None,
            trade_low: None,
            day_high: None,
            day_low: None,
        }
    }

    #[test]
    fn newest_bar_per_symbol_and_a_closed_bar_at_once() {
        let mut o = Outbox::default();
        assert!(o.bar(bar("P:A", 60.0, 1.0)).is_none());
        assert!(o.bar(bar("P:A", 60.0, 1.5)).is_none());
        let Some(Out::Bar(closed)) = o.bar(bar("P:A", 120.0, 2.0)) else { panic!("the closed bar goes out") };
        assert_eq!((closed.time, closed.close), (60.0, 1.5));
        let out = o.take(Instant::now());
        assert!(matches!(&out[..], [Out::Bar(b)] if b.time == 120.0 && b.close == 2.0));
    }

    #[test]
    fn trades_of_one_second_join_and_keep_their_range() {
        let mut o = Outbox::default();
        o.trade(trade(10.1, 5.0, 1.0));
        o.trade(trade(10.5, 7.0, 2.0));
        o.trade(trade(10.9, 4.0, 3.0));
        o.trade(trade(11.2, 6.0, 4.0));
        let out = o.take(Instant::now());
        let trades: Vec<&PluginTrade> = out.iter().filter_map(|x| if let Out::Trade(t) = x { Some(t) } else { None }).collect();
        assert_eq!(trades.len(), 2);
        let t = trades[0];
        assert_eq!((t.open, t.high, t.low, t.price, t.volume, t.time), (5.0, 7.0, 4.0, 4.0, 6.0, 10.9));
        assert_eq!((trades[1].price, trades[1].volume), (6.0, 4.0));
    }

    #[test]
    fn last_prices_go_out_every_tenth_of_a_second() {
        let mut o = Outbox::default();
        let t0 = Instant::now();
        o.tick(tick("P:A", 1.0));
        o.tick(tick("P:A", 2.0));
        let out = o.take(t0);
        assert!(matches!(&out[..], [Out::Tick(t)] if t.price == 2.0));
        o.tick(tick("P:A", 3.0));
        assert!(o.take(t0 + Duration::from_millis(50)).is_empty());
        assert!(!o.is_empty());
        assert!(matches!(&o.take(t0 + LAST_PRICES)[..], [Out::Tick(t)] if t.price == 3.0));
        assert!(o.is_empty());
    }

    /// The interval runs from the last prices sent, not from a flush that had none: a price after a quiet while goes
    /// out with the next flush.
    #[test]
    fn a_flush_without_last_prices_does_not_restart_their_interval() {
        let mut o = Outbox::default();
        let t0 = Instant::now();
        o.tick(tick("P:A", 1.0));
        assert_eq!(o.take(t0).len(), 1);
        o.bar(bar("P:A", 60.0, 1.0));
        assert!(matches!(&o.take(t0 + LAST_PRICES)[..], [Out::Bar(_)]));
        o.tick(tick("P:A", 2.0));
        assert!(matches!(&o.take(t0 + LAST_PRICES + FRAME)[..], [Out::Tick(t)] if t.price == 2.0));
    }
}
