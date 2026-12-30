/*
 * Past and live ticks (#473): the trades that count for the last price, or the midpoint of bid and ask for forex.
 *
 * The broker dates them to the second. The app orders them by the millisecond, so the ticks of a second are numbered:
 * past ones by their rank in it, live ones by the moment they came. A second is read whole, so a tick has the same time
 * every time it is read.
 *
 * The broker gives about 1,000 past ticks a request and holds the requests for some 5 seconds each after the first
 * ones. The app asks up to 100,000 at once: it is given what was read in a few seconds, and asks for older ones when
 * the chart needs them.
 */
use crate::datafeed::{hist_error, take_turn, FeedTurn, BUSY};
use crate::link::{BrokerTick, HistError, Link, TickSpan, TICKS_PER_REQUEST};
use crate::rpc::RpcError;
use ibapi::contracts::Contract;
use serde_json::{json, Value};
use std::time::Duration;
use tokio::time::Instant;

/// How long an answer is read for once it has the ticks of a bar of any size.
const READ_FOR: Duration = Duration::from_secs(4);
/// How long it is read for at most: less than the app waits (60 seconds) with a last request's own wait.
const READ_AT_MOST: Duration = Duration::from_secs(28);
/// A page of midpoints with this many may stop within a second, which is then read with the next page; pages of trades
/// have whole seconds.
const FULL: usize = TICKS_PER_REQUEST as usize;
/// The ticks of the largest tick bars.
const LARGEST_BAR: usize = 1000;

/// `(UNIX milliseconds, price, volume)`.
type Row = (i64, f64, f64);

/// The ticks as the app takes them. `volume` 1 for a midpoint.
fn rows(ticks: &[BrokerTick]) -> Vec<Row> {
    let mut out: Vec<Row> = Vec::with_capacity(ticks.len());
    let (mut second, mut rank) = (i64::MIN, 0);
    for t in ticks.iter().filter(|t| t.reported) {
        rank = if t.second == second { rank + 1 } else { 0 };
        second = t.second;
        out.push((second * 1000 + rank.min(999), t.price, volume(t)));
    }
    out
}

fn volume(t: &BrokerTick) -> f64 {
    if t.size > 0.0 { t.size } else { 1.0 }
}

fn answer(rows: &[Row]) -> Value {
    json!({ "ticks": rows.iter().map(|(t, p, v)| json!([t, p, v])).collect::<Vec<_>>() })
}

async fn page(turn: &FeedTurn, link: &Link, contract: &Contract, span: TickSpan, midpoint: bool) -> Result<Vec<BrokerTick>, RpcError> {
    let _turn = take_turn(turn).await?;
    match link.past_ticks(contract, span, midpoint).await {
        Ok(t) => Ok(t),
        Err(HistError::NoData) => Ok(Vec::new()),
        Err(e) => Err(hist_error(e)),
    }
}

/// The newest `count` ticks before `to` (UNIX milliseconds), oldest first; fewer when they take long to read.
pub async fn before(turn: &FeedTurn, link: &Link, contract: &Contract, midpoint: bool, to: i64, count: usize) -> Result<Value, RpcError> {
    let began = Instant::now();
    let mut pages: Vec<Vec<Row>> = Vec::new();
    let mut have = 0;
    let mut end = to.div_euclid(1000) + i64::from(to.rem_euclid(1000) > 0);
    let mut all = false;
    while have < count {
        let read = began.elapsed();
        if read > READ_FOR && have >= LARGEST_BAR.min(count) || read > READ_AT_MOST {
            break;
        }
        let ticks = match page(turn, link, contract, TickSpan::Before(end), midpoint).await {
            Ok(t) => t,
            Err(_) if have >= LARGEST_BAR => break,
            Err(e) => return Err(e),
        };
        let Some(first) = ticks.first().map(|t| t.second).filter(|s| *s < end) else {
            all = true;
            break;
        };
        let cut = midpoint && ticks.len() >= FULL;
        let whole = if cut { ticks.partition_point(|t| t.second == first) } else { 0 };
        end = if whole > 0 && whole < ticks.len() { first + 1 } else { first };
        let mut r = rows(if end > first { &ticks[whole..] } else { &ticks });
        r.retain(|t| t.0 < to);
        have += r.len();
        pages.push(r);
    }
    if have == 0 && !all {
        return Err(RpcError::new(BUSY, "Interactive Brokers takes long to give these ticks"));
    }
    let mut out: Vec<Row> = pages.into_iter().rev().flatten().collect();
    // Whole bars of 1, 10, 100 or 1000 ticks when more are to come: the app groups what it is given.
    let keep = if out.len() < count && !all && out.len() >= LARGEST_BAR { out.len() / LARGEST_BAR * LARGEST_BAR } else { count };
    out.drain(..out.len().saturating_sub(keep));
    Ok(answer(&out))
}

/// The first `count` ticks from `from` on, before `to` (UNIX milliseconds): Bar Replay.
pub async fn from(turn: &FeedTurn, link: &Link, contract: &Contract, midpoint: bool, from: i64, to: i64, count: usize) -> Result<Value, RpcError> {
    let began = Instant::now();
    let now = chrono::Utc::now().timestamp();
    let mut out: Vec<Row> = Vec::new();
    let mut start = from.div_euclid(1000);
    // The broker refuses a start in the future.
    while out.len() < count && start * 1000 < to && start < now && began.elapsed() < READ_AT_MOST {
        let ticks = match page(turn, link, contract, TickSpan::From(start), midpoint).await {
            Ok(t) => t,
            Err(_) if !out.is_empty() => break,
            Err(e) => return Err(e),
        };
        // A page ends with its session, short of its count: only an empty one is the last. One of midpoints opens with
        // the midpoint in force before it.
        let Some(last) = ticks.last().map(|t| t.second).filter(|s| *s >= start) else { break };
        let cut = midpoint && ticks.len() >= FULL && last > start;
        let whole = if cut { ticks.partition_point(|t| t.second < last) } else { ticks.len() };
        out.extend(rows(&ticks[..whole]).into_iter().filter(|t| t.0 >= from.max(start * 1000) && t.0 < to));
        start = if cut { last } else { last + 1 };
    }
    out.truncate(count);
    Ok(answer(&out))
}

/// The live ticks' times: the moment each came, within the second the broker gives, after the one before.
pub struct LiveTimes {
    asked: i64,
    last: i64,
    midpoint: f64,
}

impl LiveTimes {
    /// `asked`: when the ticks were asked for (UNIX seconds).
    pub fn new(asked: i64) -> Self {
        Self { asked, last: 0, midpoint: 0.0 }
    }

    /// The row of a tick that came at `now` (UNIX milliseconds). None for a trade that is not one to show, or is the
    /// last one before the ticks were asked, which the broker sends first and the history has.
    pub fn row(&mut self, t: &BrokerTick, now: i64) -> Option<Value> {
        let first = self.last == 0;
        if !t.reported || (first && t.second <= self.asked) {
            return None;
        }
        // The broker sends a midpoint again when only the sizes changed; the past ones are changes of price.
        if t.size == 0.0 {
            if t.price == self.midpoint {
                return None;
            }
            self.midpoint = t.price;
        }
        self.last = now.clamp(t.second * 1000, t.second * 1000 + 999).max(self.last + 1);
        Some(json!([self.last, t.price, volume(t)]))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::link::fake::Fake;
    use std::sync::Arc;

    /// 2026-12-29 00:00:00 UTC.
    const T: i64 = 1_798_502_400;

    fn tick(second: i64, price: f64) -> BrokerTick {
        BrokerTick { second, price, size: 2.0, reported: true }
    }

    /// Four ticks a second up to `T`, priced by their rank from the oldest.
    fn broker(n: i64) -> Link {
        let f = Fake::new(17, Vec::new());
        f.traded((0..n).map(|i| tick(T - n / 4 + i / 4, i as f64 + 1.0)).collect());
        Link::Fake(Arc::new(f))
    }

    fn prices(v: &Value) -> Vec<i64> {
        v["ticks"].as_array().unwrap().iter().map(|t| t[1].as_f64().unwrap() as i64).collect()
    }

    fn first_ms(v: &Value) -> i64 {
        v["ticks"][0][0].as_i64().unwrap()
    }

    #[tokio::test]
    async fn pages_follow_each_other_without_a_gap_or_a_repeat() {
        let (link, turn, c) = (broker(8000), FeedTurn::default(), Contract::default());
        let newest = before(&turn, &link, &c, false, T * 1000, 1500).await.unwrap();
        assert_eq!(prices(&newest), (6501..=8000).collect::<Vec<_>>());
        // The page before starts within a second: its other ticks are the older page's.
        let older = before(&turn, &link, &c, false, first_ms(&newest) + 2, 1500).await.unwrap();
        assert_eq!(prices(&older), (5003..=6502).collect::<Vec<_>>());
        let all = before(&turn, &link, &c, false, T * 1000, 100_000).await.unwrap();
        assert_eq!(prices(&all).len(), 8000, "the whole history, its odd ticks too");
        assert_eq!(prices(&before(&turn, &link, &c, false, first_ms(&all), 10).await.unwrap()), Vec::<i64>::new());
    }

    #[tokio::test]
    async fn pages_of_midpoints_that_stop_within_a_second_lose_nothing() {
        // 7 a second: a thousand stop within one.
        let f = Fake::new(17, Vec::new());
        f.traded((0..7000).map(|i| BrokerTick { size: 0.0, ..tick(T - 1000 + i / 7, i as f64 + 1.0) }).collect());
        f.cuts_seconds();
        let (link, turn, c) = (Link::Fake(Arc::new(f)), FeedTurn::default(), Contract::default());
        let got = before(&turn, &link, &c, true, T * 1000, 5000).await.unwrap();
        assert_eq!(prices(&got), (2001..=7000).collect::<Vec<_>>());
        let forward = from(&turn, &link, &c, true, (T - 1000) * 1000, T * 1000, 5000).await.unwrap();
        assert_eq!(prices(&forward), (1..=5000).collect::<Vec<_>>());
    }

    #[tokio::test]
    async fn read_forward() {
        let (link, turn, c) = (broker(8000), FeedTurn::default(), Contract::default());
        let start = (T - 2000) * 1000 + 1;
        let got = from(&turn, &link, &c, false, start, T * 1000, 5000).await.unwrap();
        assert_eq!(prices(&got), (2..=5001).collect::<Vec<_>>());
        assert_eq!(prices(&from(&turn, &link, &c, false, (T - 1) * 1000, T * 1000, 5000).await.unwrap()), [7997, 7998, 7999, 8000]);
        let future = (chrono::Utc::now().timestamp() + 60) * 1000;
        assert_eq!(prices(&from(&turn, &link, &c, false, future, future + 1000, 10).await.unwrap()), Vec::<i64>::new());
    }

    #[test]
    fn ticks_of_a_second_are_numbered_and_unreported_ones_left_out() {
        let odd = BrokerTick { reported: false, ..tick(5, 9.0) };
        let mid = BrokerTick { size: 0.0, ..tick(6, 3.0) };
        assert_eq!(rows(&[tick(5, 1.0), odd, tick(5, 2.0), mid]), [(5000, 1.0, 2.0), (5001, 2.0, 2.0), (6000, 3.0, 1.0)]);
        let busy: Vec<BrokerTick> = (0..1200).map(|_| tick(5, 1.0)).collect();
        assert_eq!(rows(&busy).last().unwrap().0, 5999);
    }

    #[test]
    fn live_ticks_come_in_order() {
        let mut l = LiveTimes::new(100);
        assert_eq!(l.row(&tick(90, 1.0), 100_500), None);
        assert_eq!(l.row(&tick(101, 1.0), 101_200).unwrap()[0], 101_200);
        assert_eq!(l.row(&tick(101, 1.0), 101_200).unwrap()[0], 101_201);
        // It came in the next second; the computer's clock is behind.
        assert_eq!(l.row(&tick(101, 1.0), 102_100).unwrap()[0], 101_999);
        assert_eq!(l.row(&tick(102, 1.0), 101_000).unwrap()[0], 102_000);
        assert_eq!(l.row(&BrokerTick { reported: false, ..tick(102, 1.0) }, 102_500), None);
        let mid = |price| BrokerTick { size: 0.0, ..tick(103, price) };
        assert!(l.row(&mid(1.5), 103_100).is_some() && l.row(&mid(1.5), 103_200).is_none() && l.row(&mid(1.6), 103_300).is_some());
    }
}
