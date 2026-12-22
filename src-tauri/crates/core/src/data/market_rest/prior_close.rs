//! Close of the session before the last completed one, for the whole
//! market at once: the baseline of a closed session's change.
use super::get_json;
use crate::data::gateway::{ApiError, ErrorCode};
use chrono::{Datelike, Duration as ChronoDuration, NaiveDate, Weekday};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use tokio::sync::Mutex;

// ── Prior-session close (whole-market daily bars) ────────────────────────
//
// A *closed* session's daily % change is (close − prior-session close) /
// prior-session close, but the snapshot only carries the single most-recent
// `prev` bar. Rather than one bars call per ticker, pull the whole market for
// one date in a single `daily/<date>` call and reuse it across every ticker.

/// A `daily/<date>` answer: one entry per ticker in every array; empty arrays
/// on a day without a session.
#[derive(Deserialize)]
struct DailyAnswer {
    #[serde(default)]
    tickers: Vec<String>,
    #[serde(default)]
    c: Vec<Option<f64>>,
}

/// All US-stock closes for one calendar date → `{ ticker: close }`, or `None`
/// when the date had no session (weekend / holiday / not-yet-published) or is
/// not in the plan; the error of a failed lookup. A ticker without a close is left out.
async fn fetch_daily_closes(date: NaiveDate) -> Result<Option<HashMap<String, f64>>, ApiError> {
    let answer: Result<DailyAnswer, ApiError> =
        get_json("whole-market daily bars", &format!("daily/{date}"), &[("adjusted", "true".into()), ("market", "all".into())]).await;
    let answer = match answer {
        Ok(a) => a,
        Err(e) => {
            eprintln!("[market_rest] {e}");
            return if matches!(e.code, ErrorCode::NotEntitled | ErrorCode::NotFound) { Ok(None) } else { Err(e) };
        }
    };
    let closes: HashMap<String, f64> = answer
        .tickers
        .into_iter()
        .zip(answer.c)
        .filter_map(|(t, c)| Some((t, c?)))
        .collect();
    Ok((!closes.is_empty()).then_some(closes))
}

/// Process-wide memo of the baseline close map, keyed by the day it was resolved
/// for. The `tokio::Mutex` held across the awaits also coalesces concurrent
/// callers onto a single resolution.
#[allow(clippy::type_complexity)]
pub(super) static PRIOR_CLOSES: OnceLock<Mutex<Option<(NaiveDate, Arc<HashMap<String, f64>>)>>> =
    OnceLock::new();

/// Closes of the session *before* the most recent completed one — the baseline
/// for a closed/pre-open session's daily % change. Walks back from yesterday
/// (skipping weekends) until two sessions return data; the second is the
/// baseline. Resolved at most once per calendar day; empty (and asked again by
/// the next call) when a day could not be read.
pub(super) async fn prior_session_closes() -> Arc<HashMap<String, f64>> {
    let memo = PRIOR_CLOSES.get_or_init(|| Mutex::new(None));
    let today = crate::clock::utc().date_naive();
    let mut guard = memo.lock().await;
    if let Some((as_of, closes)) = guard.as_ref() {
        if *as_of == today {
            return closes.clone();
        }
    }
    let closes = Arc::new(baseline(today, fetch_daily_closes).await.unwrap_or_default());
    if !closes.is_empty() {
        *guard = Some((today, closes.clone()));
    }
    closes
}

/// The second session with data before `today`, newest first. `None` when there is none within 8 days, or when a day
/// could not be read: taking it for a day without session would give the session before the baseline.
async fn baseline<F, Fut>(today: NaiveDate, fetch: F) -> Option<HashMap<String, f64>>
where
    F: Fn(NaiveDate) -> Fut,
    Fut: std::future::Future<Output = Result<Option<HashMap<String, f64>>, ApiError>>,
{
    let mut sessions = 0;
    for back in 1..=8 {
        let day = today - ChronoDuration::days(back);
        if matches!(day.weekday(), Weekday::Sat | Weekday::Sun) {
            continue;
        }
        if let Some(closes) = fetch(day).await.ok()? {
            // The first is the most recent completed session, the second the baseline.
            sessions += 1;
            if sessions == 2 {
                return Some(closes);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn d(day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 12, day).unwrap()
    }

    /// The day of the baseline on `today`, each session's closes holding its own day of the month; `no_session` and
    /// `failing` days.
    async fn baseline_day(today: NaiveDate, no_session: &[NaiveDate], failing: &[NaiveDate]) -> Option<f64> {
        let fetch = |day: NaiveDate| async move {
            if failing.contains(&day) {
                return Err(ApiError::transport("whole-market daily bars", "request failed: timeout"));
            }
            Ok((!no_session.contains(&day)).then(|| HashMap::from([("AAPL".to_string(), day.day() as f64)])))
        };
        baseline(today, fetch).await.map(|c| c["AAPL"])
    }

    #[tokio::test]
    async fn the_baseline_is_the_session_before_the_last_one() {
        // Tuesday 22/12: Monday is the last session, Friday the baseline.
        assert_eq!(baseline_day(d(22), &[], &[]).await, Some(18.0));
        // Monday 28/12 after Christmas: Thursday 24, then Wednesday 23.
        assert_eq!(baseline_day(d(28), &[d(25)], &[]).await, Some(23.0));
    }

    #[tokio::test]
    async fn a_day_that_could_not_be_read_is_not_a_day_without_session() {
        // Monday's closes fail once: no baseline (asked again), not Thursday's.
        assert_eq!(baseline_day(d(22), &[], &[d(21)]).await, None);
        assert_eq!(baseline_day(d(22), &[], &[d(18)]).await, None);
        // A day further back than needed is not asked.
        assert_eq!(baseline_day(d(22), &[], &[d(17)]).await, Some(18.0));
    }
}
