/*
 * Seconds bars (#473). The broker gives a stretch of them per request (30 minutes of 1-second bars) and refuses the
 * requests for 1-second bars after about fifty in ten minutes. So:
 *   • a load or a scroll-back asks the newest stretches only, and the app asks for the older ones when the chart needs
 *     them;
 *   • the last bars are asked again and again by a chart that is open (the app does every 30 seconds): they are read
 *     from the broker now and then only, the more charts the less often, and between two reads they are completed by
 *     the live quotes (`Seconds`).
 * A stock with few trades has most of its seconds empty: when a stretch holds no trade, half-hour bars (which have no
 * such limit) tell where the trades before it are.
 */
use crate::datafeed::{ask_history, FeedTurn};
use crate::link::{BarTime, HistBar, HistQuery, HistSize, Link, Span};
use crate::rpc::RpcError;
use ibapi::contracts::Contract;
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};

/// Requests of one answer at most.
const STRETCHES: i64 = 4;
/// Bars with trades enough for one answer.
const ENOUGH: usize = 300;
/// Days of half-hour bars read to find the trades before an empty stretch.
const LOOK_BACK_DAYS: u32 = 10;
/// How often the last bars of one open series are read again; shared by the series that are open.
const READ_EVERY: i64 = 60;
const READ_EVERY_MAX: i64 = 300;
/// A series not asked for this long is not open.
const OPEN_FOR: i64 = 120;
/// Read again before the last read: the bar that was forming then, and trades that came late.
const OVERLAP: i64 = 30;
/// Bars kept of a series, and seconds of live quotes.
const KEPT_BARS: usize = 7200;
const KEPT_LIVE: usize = 900;

/// The seconds of one request, the broker's most for the size.
fn stretch(size: HistSize) -> i64 {
    match size {
        HistSize::Sec1 => 1800,
        HistSize::Sec5 => 3600,
        HistSize::Sec10 | HistSize::Sec15 => 14_400,
        _ => 28_800,
    }
}

fn at(b: &HistBar) -> i64 {
    match b.time {
        BarTime::At(t) => t,
        BarTime::Day(_) => 0,
    }
}

/// What a request asks: the bars of `size` (`secs` long) that start in [`from`, `to`].
#[derive(Debug, Clone, Copy)]
pub struct Ask {
    pub size: HistSize,
    pub secs: i64,
    pub from: i64,
    pub to: i64,
    pub midpoint: bool,
}

/// Bars read from the broker, and the time from which every bar is among them.
struct Read {
    bars: Vec<HistBar>,
    from: i64,
}

/// Read the bars asked, newest stretch first: the whole range when it fits in one answer, else its newest bars.
async fn read(turn: &FeedTurn, link: &Link, contract: &Contract, a: Ask) -> Result<Read, RpcError> {
    let whole = a.to - a.from <= stretch(a.size) * STRETCHES;
    let mut bars: VecDeque<HistBar> = VecDeque::new();
    let mut end = a.to + a.secs;
    for _ in 0..STRETCHES {
        // Whole minutes: the broker takes no span under 30 seconds.
        let span = ((end - a.from + 59) / 60 * 60).clamp(60, stretch(a.size));
        let q = HistQuery { size: a.size, end, span: Span::Secs(span as u32), midpoint: a.midpoint };
        let page = match ask_history(turn, link, contract, q).await {
            Ok(p) => p,
            // The newest bars are there: the chart starts with them. A gap to fill has to be filled whole.
            Err(_) if !whole && !bars.is_empty() => break,
            Err(e) => return Err(e),
        };
        let Some(first) = page.first().map(at).filter(|t| *t < end) else {
            // The history starts there.
            return Ok(Read { bars: bars.into(), from: a.from });
        };
        let had = bars.len();
        for b in page.into_iter().rev().filter(|b| at(b) < end && (a.midpoint || b.volume > 0.0)) {
            bars.push_front(b);
        }
        let empty = bars.len() == had;
        end = first;
        if end <= a.from {
            break;
        }
        if !whole && bars.len() >= ENOUGH {
            break;
        }
        if !whole && empty {
            match last_traded(turn, link, contract, a.from, end).await? {
                Some(t) => end = end.min(t),
                None => return Ok(Read { bars: bars.into(), from: a.from }),
            }
        }
    }
    Ok(Read { bars: bars.into(), from: end })
}

/// The end of the last half hour with trades that starts before `end` and reaches past `from`.
async fn last_traded(turn: &FeedTurn, link: &Link, contract: &Contract, from: i64, end: i64) -> Result<Option<i64>, RpcError> {
    const HALF_HOUR: i64 = 1800;
    let q = HistQuery { size: HistSize::Min30, end, span: Span::Days(LOOK_BACK_DAYS), midpoint: false };
    let bars = ask_history(turn, link, contract, q).await?;
    Ok(bars.iter().rev().find(|b| b.volume > 0.0 && at(b) < end && at(b) + HALF_HOUR > from).map(|b| at(b) + HALF_HOUR))
}

/// The last bars of a series: as read from the broker, whole from `from` to `read_at`.
struct Recent {
    bars: Vec<HistBar>,
    from: i64,
    read_at: i64,
    asked_at: i64,
}

/// The live quotes of a symbol as 1-second bars, from `since` on.
struct LiveSeconds {
    since: i64,
    bars: VecDeque<HistBar>,
    /// The day's volume at the last quote.
    volume: Option<f64>,
}

type Key = (String, HistSize);

#[derive(Default)]
pub struct Seconds {
    recent: Mutex<HashMap<Key, Recent>>,
    live: Mutex<HashMap<String, LiveSeconds>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// A symbol's quotes, kept as 1-second bars while they stream: forgotten when this is dropped.
pub struct Quotes {
    of: Arc<Seconds>,
    ticker: String,
}

impl Quotes {
    /// The price and the day's volume at `now`.
    pub fn add(&self, now: i64, price: f64, volume: Option<f64>) {
        let mut live = lock(&self.of.live);
        let Some(l) = live.get_mut(&self.ticker) else { return };
        let traded = match (l.volume, volume) {
            (Some(before), Some(v)) => (v - before).max(0.0),
            _ => 0.0,
        };
        l.volume = volume.or(l.volume);
        match l.bars.back_mut() {
            Some(b) if at(b) == now => {
                b.high = b.high.max(price);
                b.low = b.low.min(price);
                b.close = price;
                b.volume += traded;
            }
            _ => l.bars.push_back(HistBar { time: BarTime::At(now), open: price, high: price, low: price, close: price, volume: traded }),
        }
        while l.bars.len() > KEPT_LIVE {
            l.bars.pop_front();
            l.since = l.bars.front().map_or(l.since, at);
        }
    }
}

impl Drop for Quotes {
    fn drop(&mut self) {
        lock(&self.of.live).remove(&self.ticker);
    }
}

impl Seconds {
    pub fn quotes(self: &Arc<Self>, ticker: &str, now: i64) -> Quotes {
        // From the next second on: this one has trades before the first quote.
        lock(&self.live).insert(ticker.to_string(), LiveSeconds { since: now + 1, bars: VecDeque::new(), volume: None });
        Quotes { of: self.clone(), ticker: ticker.to_string() }
    }

    /// The bars asked at `now`, oldest first; fewer than the range holds when it is a long one (its newest).
    pub async fn bars(&self, turn: &FeedTurn, link: &Link, ticker: &str, contract: &Contract, a: Ask, now: i64) -> Result<Vec<HistBar>, RpcError> {
        if a.to < now - a.secs {
            return Ok(read(turn, link, contract, a).await?.bars);
        }
        let key = (ticker.to_string(), a.size);
        // What to read: from a little before the last read, when the bars before it are kept.
        let mut from = a.from;
        {
            let mut recent = lock(&self.recent);
            if let Some(r) = recent.get_mut(&key).filter(|r| r.from <= a.from) {
                r.asked_at = now;
                let read_at = r.read_at;
                let open = recent.values().filter(|r| now - r.asked_at < OPEN_FOR).count() as i64;
                if now - read_at < (READ_EVERY * open).min(READ_EVERY_MAX) {
                    if let Some(bars) = self.completed(&recent[&key], ticker, a) {
                        return Ok(bars);
                    }
                }
                from = from.max(read_at - OVERLAP);
            }
        }
        let got = read(turn, link, contract, Ask { from, ..a }).await?;
        let mut recent = lock(&self.recent);
        // From the start of a bar: a bar is taken whole from one read.
        let from = from.div_euclid(a.secs) * a.secs;
        let mut r = Recent { bars: got.bars, from: got.from.max(from), read_at: now, asked_at: now };
        if let Some(before) = recent.remove(&key).filter(|b| b.from <= r.from && r.from <= b.read_at) {
            // The request was rounded up to whole minutes: what it gave before `from` is kept already.
            let mut bars: Vec<HistBar> = before.bars.into_iter().filter(|b| at(b) < r.from).collect();
            bars.extend(r.bars.into_iter().filter(|b| at(b) >= r.from));
            r = Recent { bars, from: before.from, ..r };
        }
        if r.bars.len() > KEPT_BARS {
            r.bars.drain(..r.bars.len() - KEPT_BARS);
            r.from = at(&r.bars[0]);
        }
        recent.retain(|_, r| now - r.asked_at < 3600);
        let bars = r.bars.clone();
        recent.insert(key, r);
        Ok(bars)
    }

    /// A series' kept bars and the live ones since they were read; None when the live quotes did not follow all along.
    fn completed(&self, r: &Recent, ticker: &str, a: Ask) -> Option<Vec<HistBar>> {
        let live = lock(&self.live);
        let l = live.get(ticker).filter(|l| l.since <= r.read_at)?;
        let mut bars = r.bars.clone();
        for b in l.bars.iter().filter(|b| at(b) >= r.read_at && (a.midpoint || b.volume > 0.0)) {
            let start = at(b).div_euclid(a.secs) * a.secs;
            match bars.last_mut() {
                Some(last) if at(last) == start => {
                    last.high = last.high.max(b.high);
                    last.low = last.low.min(b.low);
                    last.close = b.close;
                    last.volume += b.volume;
                }
                Some(last) if at(last) > start => {}
                _ => bars.push(HistBar { time: BarTime::At(start), ..*b }),
            }
        }
        Some(bars)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::link::fake::{Answer, Fake};
    use crate::link::BrokerTick;

    /// 2026-12-30 14:30:00 UTC.
    const T: i64 = 1_798_641_000;

    /// One trade of 1 at each of the seconds.
    fn broker(seconds: impl IntoIterator<Item = i64>) -> (Arc<Fake>, Link) {
        let f = Arc::new(Fake::new(17, Vec::new()));
        f.traded(seconds.into_iter().map(|second| BrokerTick { second, price: 100.0, size: 1.0, reported: true }).collect());
        (f.clone(), Link::Fake(f))
    }

    fn ask(from: i64, to: i64) -> Ask {
        Ask { size: HistSize::Sec1, secs: 1, from, to, midpoint: false }
    }

    fn times(bars: &[HistBar]) -> Vec<i64> {
        bars.iter().map(at).collect()
    }

    async fn bars(s: &Seconds, link: &Link, a: Ask, now: i64) -> Result<Vec<HistBar>, RpcError> {
        let got = s.bars(&FeedTurn::default(), link, "X", &Contract::default(), a, now).await?;
        assert!(got.windows(2).all(|w| at(&w[0]) < at(&w[1])), "each bar once, in order");
        Ok(got)
    }

    #[tokio::test]
    async fn a_long_range_gives_its_newest_stretch_and_a_page_the_one_before() {
        let (f, link) = broker(T - 10_000..T);
        let s = Seconds::default();
        let got = bars(&s, &link, ask(T - 90_000, T), T).await.unwrap();
        assert_eq!(f.sent(), [format!("bars 1 secs 1800 S to {}", T + 1)]);
        assert_eq!(times(&got), (T + 1 - 1800..T).collect::<Vec<_>>());
        let older = bars(&s, &link, ask(T - 90_000, T - 1800), T).await.unwrap();
        assert_eq!(times(&older), (T - 1799 - 1800..T - 1799).collect::<Vec<_>>());
    }

    #[tokio::test]
    async fn quiet_seconds_are_read_past() {
        // One trade in three minutes, then none for a day.
        let (f, link) = broker((0..200).map(|i| T - 126_000 + i * 180).filter(|t| *t < T - 90_000));
        let got = bars(&Seconds::default(), &link, ask(T - 260_000, T), T).await.unwrap();
        let sent = f.sent();
        assert_eq!(sent.len(), 5, "{sent:?}");
        assert!(sent[1].starts_with("bars 30 mins 10 D"), "{sent:?}");
        assert!(got.len() >= 20 && times(&got).last().unwrap() > &(T - 91_000));
        assert!(got.iter().all(|b| b.volume > 0.0));
    }

    #[tokio::test]
    async fn a_symbol_without_trades_and_the_start_of_the_history_end_the_pages() {
        let (_, link) = broker([]);
        assert!(bars(&Seconds::default(), &link, ask(T - 90_000, T), T).await.unwrap().is_empty());
        let (_, link) = broker(T - 100..T);
        assert_eq!(bars(&Seconds::default(), &link, ask(T - 90_000, T), T).await.unwrap().len(), 100);
        assert!(bars(&Seconds::default(), &link, ask(T - 90_000, T - 101), T).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_short_gap_is_filled_whole_or_refused() {
        let (f, link) = broker((0..80).map(|i| T - 8000 + i * 100));
        let s = Seconds::default();
        let got = bars(&s, &link, ask(T - 7000, T), T).await.unwrap();
        assert_eq!((got.len(), f.sent().len()), (70, 4));
        f.will(&format!("to {}", T - 1799), Answer::Refuses("Historical data request pacing violation"));
        let refused = bars(&Seconds::default(), &link, ask(T - 7000, T), T).await.unwrap_err();
        assert_eq!(refused.code, crate::datafeed::BUSY);
    }

    #[tokio::test]
    async fn an_open_chart_reads_the_broker_now_and_then() {
        let (f, link) = broker(T - 10_000..T);
        let s = Arc::new(Seconds::default());
        let live = s.quotes("X", T - 5);
        bars(&s, &link, ask(T - 90_000, T), T).await.unwrap();
        f.sent();
        live.add(T + 3, 101.0, Some(10.0));
        live.add(T + 4, 102.0, Some(15.0));
        // A quote without trades makes no bar.
        live.add(T + 6, 102.0, Some(15.0));
        let got = bars(&s, &link, ask(T - 600, T + 30), T + 30).await.unwrap();
        assert_eq!(f.sent(), Vec::<String>::new());
        let last = got.last().unwrap();
        assert_eq!((at(last), last.close, last.volume), (T + 4, 102.0, 5.0));
        // A minute after the last read, the bars since a little before it are read, one request.
        let got = bars(&s, &link, ask(T - 570, T + 60), T + 60).await.unwrap();
        assert_eq!(f.sent(), [format!("bars 1 secs 120 S to {}", T + 61)]);
        assert_eq!(at(&got[0]), T + 1 - 1800);
        // Without the live quotes, every time.
        drop(live);
        bars(&s, &link, ask(T - 540, T + 90), T + 90).await.unwrap();
        assert_eq!(f.sent().len(), 1);
    }

    #[tokio::test]
    async fn the_more_series_are_open_the_less_often_each_is_read() {
        let (f, link) = broker(T - 10_000..T);
        let s = Arc::new(Seconds::default());
        let _live = s.quotes("X", T - 5);
        let five = Ask { size: HistSize::Sec5, secs: 5, ..ask(T - 90_000, T) };
        for a in [ask(T - 90_000, T), five] {
            bars(&s, &link, a, T).await.unwrap();
        }
        f.sent();
        for i in 1..=10 {
            let now = T + 30 * i;
            for a in [ask(now - 600, now), Ask { from: now - 600, to: now, ..five }] {
                bars(&s, &link, a, now).await.unwrap();
            }
        }
        assert_eq!(f.sent().len(), 4, "each every two minutes, for five");
    }
}
