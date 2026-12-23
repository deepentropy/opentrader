/*
 * The memory of history answers. A window of seconds bars is as long as the visitor asks, and its bars are all held at
 * once: read from the gateway, joined, written as JSON, sent.
 *
 * Bytes per bar, measured with a counting allocator on 33,000 and 50,000 bars (23/12/2026):
 *   - read: the gateway's text 71, its parsed columns 126-191, the bars 48 (up to 95 with the vector's spare room):
 *     about 360 at once;
 *   - joined: the pages 48-95, the copy written to the disk cache 48, the joined series 48: about 190;
 *   - written: the bars 95, the copy still on its way to the disk 48, the JSON 160 (up to 380 while its buffer grows):
 *     about 520, the peak. (Through a tree of JSON values, as before: 1,200.)
 * Counted as 600. The container has 1 GiB (1,074 MB) and the server held 298 MB under load with the screener open
 * (22/12/2026). Once a day the screener's new state is read beside the old one (its text 78 MB, its columns 125), and a
 * custom length brings the closes file (63 MB, 125 more while its columns are made): 690 MB at the worst. So:
 *   - the answers under way hold at most 400,000 bars together: 240 MB, 930 MB with all of that;
 *   - one address holds at most half of that, so that it never keeps the others out;
 *   - one answer holds at most 200,000 bars (120 MB). A longer window is answered by its newest part, with what is left
 *     of it in the `x-opentrader-rest` header; the page (src/web/server.ts) asks for that and joins the parts, so what
 *     asked for the window gets it whole.
 *
 * A call waits for its room in turn and keeps it until its answer is sent. A window is counted full (every second of
 * the extended hours traded, the longest day served here), so a quiet stock's is counted for more than it holds.
 */
use axum::body::{Body, Bytes};
use futures_util::StreamExt;
use opentrader_core::sync::LockExt;
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// Bars one answer holds at most.
pub const MAX_ANSWER_BARS: u32 = 200_000;
/// Bars of all the answers under way (OPENTRADER_MAX_HISTORY_BARS).
const MAX_BARS: u32 = 400_000;
/// Trading days one window may span: more than the calendar holds (it starts in 2000).
pub const MAX_DAYS: u32 = 10_000;
/// A day of the longest trading hours served, pre- and post-market included (04:00 to 20:00).
const DAY_SECS: u32 = 16 * 3600;
/// History calls of one address under way or waiting: a full page of charts with their comparisons and studies.
const MAX_CALLS: usize = 128;
/// Longest wait for room: sixteen panes of 1-second bars go one at a time, 2 to 3 seconds each.
const WAIT: Duration = Duration::from_secs(60);
/// A visitor that takes nothing of its answer for this long is let go.
pub const SEND_STALL: Duration = Duration::from_secs(30);
/// Names what is left of a window: `<beforeSec>,<spanDays>` of the next call.
pub const REST_HEADER: &str = "x-opentrader-rest";
/// The code tells the page to try again (src/data/connection.ts).
pub const BUSY: &str = "too many history requests, try again in a moment (RATE_LIMITED)";

/// Values of a screener scan that take the memory of one bar: 43 bytes each, the cells and their JSON (measured on the
/// 31,303 symbols of 21/12/2026: 30,000 rows of 100 columns take 126 MB at the peak).
pub const CELLS_PER_BAR: u64 = 14;

/// Most bars a full trading day holds, of `secs` seconds each.
fn day_bars(secs: u32) -> u32 {
    DAY_SECS.div_ceil(secs.max(1))
}

/// The bars of a window of `days` sessions and the day it ends on.
pub fn bars_of(days: u32, secs: u32) -> u32 {
    days.max(1).saturating_add(1).saturating_mul(day_bars(secs)).min(MAX_ANSWER_BARS)
}

/// The sessions one answer may span so that it stays within `MAX_ANSWER_BARS`, with the day it ends on.
pub fn max_days(secs: u32) -> u32 {
    (MAX_ANSWER_BARS / day_bars(secs) - 1).min(MAX_DAYS)
}

/// A daily history: a closed listing is answered whole whatever is asked, and an economic series too (the longest
/// daily ones have 26,000 values).
pub fn daily_bars(symbol: &str) -> u32 {
    let economic = symbol.trim().get(..10).is_some_and(|s| s.eq_ignore_ascii_case("ECONOMICS:"));
    if economic { 30_000 } else { MAX_DAYS }
}

/// The bar size a seconds window is sized by. Each session is a request to the gateway whatever the size, so a large one
/// (the app's largest is 45) does not make a window of thousands of sessions.
pub fn second_size(mult: u32) -> u32 {
    mult.min(60)
}

/// The bars of the last `age` seconds.
pub fn tail_bars(age: f64, secs: u32) -> u32 {
    (age.max(0.0) / secs.max(1) as f64).min((MAX_ANSWER_BARS - 1) as f64) as u32 + 1
}

/// The room of one address; its references count its calls.
struct Share {
    bars: Arc<Semaphore>,
}

pub struct HistoryRoom {
    /// 0 = no limit.
    max: u32,
    all: Arc<Semaphore>,
    shares: Mutex<HashMap<IpAddr, Arc<Share>>>,
}

/// The room of one call, given back when dropped.
pub struct Room {
    _all: Option<OwnedSemaphorePermit>,
    _own: Option<OwnedSemaphorePermit>,
    _share: Option<Arc<Share>>,
}

impl HistoryRoom {
    pub fn new(max: u32) -> Self {
        Self { max, all: Arc::new(Semaphore::new(max as usize)), shares: Mutex::default() }
    }

    pub fn from_env() -> Self {
        Self::new(std::env::var("OPENTRADER_MAX_HISTORY_BARS").ok().and_then(|v| v.trim().parse().ok()).unwrap_or(MAX_BARS))
    }

    /// Wait for the room of `bars` bars; `None` when the address has too many calls or the wait is too long.
    pub async fn enter(&self, ip: Option<IpAddr>, bars: u32) -> Option<Room> {
        self.enter_within(ip, bars, WAIT).await
    }

    async fn enter_within(&self, ip: Option<IpAddr>, bars: u32, wait: Duration) -> Option<Room> {
        if self.max == 0 {
            return Some(Room { _all: None, _own: None, _share: None });
        }
        let half = (self.max / 2).max(1);
        // A call larger than the share of an address (a small limit) takes it whole.
        let bars = bars.clamp(1, half);
        let share = match ip {
            Some(ip) => Some(self.share(ip, half)?),
            None => None,
        };
        let taken = async {
            // The address's own room first: its calls wait there, not in front of the others'.
            let own = match &share {
                Some(s) => Some(s.bars.clone().acquire_many_owned(bars).await.ok()?),
                None => None,
            };
            Some((own, self.all.clone().acquire_many_owned(bars).await.ok()?))
        };
        let (own, all) = tokio::time::timeout(wait, taken).await.ok()??;
        Some(Room { _all: Some(all), _own: own, _share: share })
    }

    /// The share of an address, one more call on it; `None` when it has too many.
    fn share(&self, ip: IpAddr, half: u32) -> Option<Arc<Share>> {
        let mut shares = self.shares.locked();
        // Forget the addresses without a call now and then.
        if shares.len() > 1000 {
            shares.retain(|_, s| Arc::strong_count(s) > 1);
        }
        let share = shares.entry(ip).or_insert_with(|| Arc::new(Share { bars: Arc::new(Semaphore::new(half as usize)) }));
        // One is the map's own.
        (Arc::strong_count(share) <= MAX_CALLS).then(|| share.clone())
    }
}

/// An answer this short is handed over whole: its room is free at once.
const SMALL_BODY: usize = 256 * 1024;
const PIECE: usize = 64 * 1024;

/// The body of an answer, with its room held until it is sent. A visitor that stops reading is let go after `stall`:
/// the answer ends with an error, never as if it were complete.
pub fn body(json: Vec<u8>, room: Option<Room>, stall: Duration) -> Body {
    let Some(room) = room.filter(|_| json.len() > SMALL_BODY) else {
        return Body::from(json);
    };
    // None marks the end of a whole answer.
    let (tx, rx) = tokio::sync::mpsc::channel::<Option<Bytes>>(1);
    tokio::spawn(async move {
        let _room = room;
        let mut left = Bytes::from(json);
        while !left.is_empty() {
            let piece = left.split_to(left.len().min(PIECE));
            // Not taken in time, or the visitor is gone.
            if !matches!(tokio::time::timeout(stall, tx.send(Some(piece))).await, Ok(Ok(()))) {
                return;
            }
        }
        let _ = tokio::time::timeout(stall, tx.send(None)).await;
    });
    let pieces = futures_util::stream::unfold(Some(rx), |rx| async move {
        let mut rx = rx?;
        match rx.recv().await {
            Some(Some(piece)) => Some((Ok(piece), Some(rx))),
            Some(None) => None,
            None => Some((Err(std::io::Error::other("the answer was not taken in time")), None)),
        }
    });
    // Fused: the compression asks once more after the end, which an ended unfold answers with a panic.
    Body::from_stream(pieces.fuse())
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOON: Duration = Duration::from_millis(100);

    fn ip(n: u8) -> Option<IpAddr> {
        Some(IpAddr::from([10, 0, 0, n]))
    }

    /// A browser takes the answers compressed, and the compression polls a body again after its end.
    #[tokio::test]
    async fn a_long_answer_may_be_asked_again_after_its_end() {
        let rooms = HistoryRoom::new(1000);
        let room = rooms.enter(ip(1), 10).await;
        assert!(room.is_some());
        let mut sent = body(vec![b'x'; SMALL_BODY + PIECE + 1], room, Duration::from_secs(5)).into_data_stream();
        let mut len = 0;
        while let Some(piece) = sent.next().await {
            len += piece.unwrap().len();
        }
        assert_eq!(len, SMALL_BODY + PIECE + 1);
        assert!(sent.next().await.is_none() && sent.next().await.is_none());
    }

    /// The windows of the app's lookback tables (src/data/datafeed.ts), of an alert's replay (32 days of minutes) and
    /// the whole daily history fit in one answer.
    #[test]
    fn the_usual_windows_of_the_app_are_one_answer() {
        for (secs, days) in [(1, 1), (5, 1), (10, 2), (15, 2), (30, 3), (45, 3)] {
            assert!(days <= max_days(secs), "{secs}S");
        }
        for (mins, days) in [(1, 5), (5, 10), (15, 30), (30, 60), (60, 90), (120, 180), (240, 252), (1, 32), (1, 200)] {
            assert!(days <= max_days(mins * 60), "{mins}m");
        }
        assert!(daily_bars("NASDAQ:AAPL") > 7560 && daily_bars("economics:DFF") > 26_000 && daily_bars("é") == MAX_DAYS);
    }

    #[test]
    fn no_answer_holds_more_than_its_most() {
        for secs in [0, 1, 5, 7, 10, 45, 60, 300, 86_400, u32::MAX] {
            let days = max_days(secs);
            assert!(days >= 1 && (days as u64 + 1) * day_bars(secs) as u64 <= MAX_ANSWER_BARS as u64, "{secs}");
            assert_eq!(bars_of(u32::MAX, secs), MAX_ANSWER_BARS);
        }
        assert_eq!((tail_bars(f64::MAX, 0), tail_bars(-5.0, 1), tail_bars(30.0, 10)), (MAX_ANSWER_BARS, 1, 4));
        // The sessions of one seconds answer, each a request to the gateway.
        assert!([1, 60, 57_600, u32::MAX].iter().all(|&mult| max_days(second_size(mult)) <= 207));
        // The largest answers fit in an address's half, whose calls leave room for another's.
        const { assert!(MAX_ANSWER_BARS <= MAX_BARS / 2) };
    }

    #[tokio::test]
    async fn an_address_waits_for_its_own_room_and_leaves_the_others_theirs() {
        let room = HistoryRoom::new(600);
        let a = room.enter_within(ip(1), 200, SOON).await.unwrap();
        assert!(room.enter_within(ip(1), 200, SOON).await.is_none(), "400 of its 300");
        let b = room.enter_within(ip(1), 100, SOON).await.unwrap();
        // Another address still gets its half, then the server is full for everyone.
        let c = room.enter_within(ip(2), 300, SOON).await.unwrap();
        assert!(room.enter_within(ip(3), 1, SOON).await.is_none());
        drop(a);
        let d = room.enter_within(ip(3), 200, SOON).await.unwrap();
        drop((b, c, d));
        assert_eq!(room.all.available_permits(), 600);
        // More than an address may hold: its whole half, not a wait without end.
        assert!(room.enter_within(ip(1), 5000, SOON).await.is_some());
        assert!(HistoryRoom::new(0).enter_within(ip(1), 5000, SOON).await.is_some(), "no limit");
    }

    #[tokio::test]
    async fn an_address_has_a_bounded_number_of_calls() {
        let room = HistoryRoom::new(600_000);
        let mut held = Vec::new();
        for _ in 0..MAX_CALLS {
            held.push(room.enter_within(ip(1), 1, SOON).await.unwrap());
        }
        assert!(room.enter_within(ip(1), 1, SOON).await.is_none());
        assert!(room.enter_within(ip(2), 1, SOON).await.is_some());
        held.pop();
        assert!(room.enter_within(ip(1), 1, SOON).await.is_some());
    }

    #[tokio::test]
    async fn the_room_is_held_until_the_answer_is_sent() {
        let room = HistoryRoom::new(100);
        let json: Vec<u8> = (0..1_000_000u32).map(|i| i as u8).collect();
        let mut sent = body(json.clone(), room.enter(None, 50).await, Duration::from_secs(5)).into_data_stream();
        let mut got = sent.next().await.unwrap().unwrap().to_vec();
        assert_eq!(room.all.available_permits(), 50);
        while let Some(piece) = sent.next().await {
            got.extend_from_slice(&piece.unwrap());
        }
        assert!(got == json);
        tokio::time::sleep(SOON).await;
        assert_eq!(room.all.available_permits(), 100);
    }

    #[tokio::test]
    async fn a_visitor_that_stops_reading_gives_its_room_back() {
        let room = HistoryRoom::new(100);
        let mut stuck = body(vec![b'1'; 1_000_000], room.enter(None, 50).await, Duration::from_millis(50)).into_data_stream();
        let _ = stuck.next().await.unwrap().unwrap();
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(room.all.available_permits(), 100);
        // What it reads later ends with an error, not as a whole answer.
        let mut last = None;
        while let Some(piece) = stuck.next().await {
            last = Some(piece);
        }
        assert!(last.unwrap().is_err());
        // One that closes the connection: at once.
        drop(body(vec![b'1'; 1_000_000], room.enter(None, 50).await, Duration::from_secs(60)));
        tokio::time::sleep(SOON).await;
        assert_eq!(room.all.available_permits(), 100);
    }
}
