/*
 * Session clock for the screener.
 *
 * The daily state file is stamped with the New York date of its last close
 * (`asof`). Joining it with the live snapshot needs the session each instant
 * belongs to: the last one that has opened, the last one that has closed.
 */
use crate::data::{ny, trading_calendar};
use chrono::{DateTime, Duration, NaiveDate, NaiveTime, Utc};

/// The trading day before `date`.
pub fn prev_trading_day(date: NaiveDate) -> Option<NaiveDate> {
    trading_calendar::trading_days_before(date - Duration::days(1), 1).first().copied()
}

/// The last trading day on or before `date`.
pub fn trading_day_on_or_before(date: NaiveDate) -> Option<NaiveDate> {
    trading_calendar::trading_days_before(date, 1).first().copied()
}

/// The last trading day on which New York's clock has reached `time` at `utc`.
fn last_session_at(utc: DateTime<Utc>, time: NaiveTime) -> Option<NaiveDate> {
    let local = ny::local(utc);
    let today = local.date();
    let on_or_before = trading_day_on_or_before(today)?;
    if on_or_before == today && local.time() < time {
        prev_trading_day(today)
    } else {
        Some(on_or_before)
    }
}

/// The last regular session that has closed at `utc` (16:00 New York).
pub fn last_closed_session(utc: DateTime<Utc>) -> Option<NaiveDate> {
    last_session_at(utc, NaiveTime::from_hms_opt(16, 0, 0)?)
}

/// The last regular session that has opened at `utc` (09:30 New York): today's from the open on, else the one
/// before.
pub fn last_opened_session(utc: DateTime<Utc>) -> Option<NaiveDate> {
    last_session_at(utc, NaiveTime::from_hms_opt(9, 30, 0)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn utc(y: i32, m: u32, d: u32, h: u32, min: u32) -> DateTime<Utc> {
        Utc.from_utc_datetime(&NaiveDate::from_ymd_opt(y, m, d).unwrap().and_hms_opt(h, min, 0).unwrap())
    }

    #[test]
    fn last_closed_session_flips_at_the_close() {
        // Tue 29/09/2026: 19:59 UTC = 15:59 NY -> Mon 28; 20:00 UTC -> Tue 29.
        assert_eq!(last_closed_session(utc(2026, 9, 29, 19, 59)), NaiveDate::from_ymd_opt(2026, 9, 28));
        assert_eq!(last_closed_session(utc(2026, 9, 29, 20, 0)), NaiveDate::from_ymd_opt(2026, 9, 29));
        // Sun 27/09/2026 -> Fri 25.
        assert_eq!(last_closed_session(utc(2026, 9, 27, 15, 0)), NaiveDate::from_ymd_opt(2026, 9, 25));
    }

    #[test]
    fn last_opened_session_flips_at_the_open() {
        // Tue 29/09/2026: 13:29 UTC = 09:29 NY -> Mon 28; 13:30 UTC -> Tue 29. Thanksgiving 26/11/2026 -> Wed 25.
        assert_eq!(last_opened_session(utc(2026, 9, 29, 13, 29)), NaiveDate::from_ymd_opt(2026, 9, 28));
        assert_eq!(last_opened_session(utc(2026, 9, 29, 13, 30)), NaiveDate::from_ymd_opt(2026, 9, 29));
        assert_eq!(last_opened_session(utc(2026, 11, 26, 18, 0)), NaiveDate::from_ymd_opt(2026, 11, 25));
    }

    #[test]
    fn previous_trading_day_skips_weekend() {
        let mon = NaiveDate::from_ymd_opt(2026, 9, 28).unwrap();
        assert_eq!(prev_trading_day(mon), NaiveDate::from_ymd_opt(2026, 9, 25));
    }
}
