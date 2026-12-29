/*
 * New York session clock for the screener.
 *
 * The daily state file is stamped with the New York date of its last close
 * (`asof`). Joining it with the live snapshot needs the New York date of
 * each snapshot row, so UTC stamps are mapped to America/New_York with the
 * US DST rule in force since 2007 (second Sunday of March 02:00 local to
 * first Sunday of November 02:00 local).
 */
use crate::data::trading_calendar;
use chrono::{DateTime, Datelike, Duration, NaiveDate, TimeZone, Utc};

fn nth_sunday(year: i32, month: u32, n: u32) -> NaiveDate {
    let first = NaiveDate::from_ymd_opt(year, month, 1).expect("valid month start");
    let offset = (7 - first.weekday().num_days_from_sunday()) % 7;
    first + Duration::days((offset + (n - 1) * 7) as i64)
}

/// UTC offset of New York at `utc`, in hours (-4 in summer time, -5 else).
pub fn ny_offset_hours(utc: DateTime<Utc>) -> i64 {
    let year = utc.year();
    // DST starts 02:00 EST (07:00 UTC) and ends 02:00 EDT (06:00 UTC).
    let start = Utc
        .from_utc_datetime(&nth_sunday(year, 3, 2).and_hms_opt(7, 0, 0).expect("valid time"));
    let end = Utc
        .from_utc_datetime(&nth_sunday(year, 11, 1).and_hms_opt(6, 0, 0).expect("valid time"));
    if utc >= start && utc < end {
        -4
    } else {
        -5
    }
}

/// New York calendar date of a UNIX-milliseconds stamp.
pub fn ny_date_ms(ms: f64) -> Option<NaiveDate> {
    let utc = DateTime::<Utc>::from_timestamp_millis(ms as i64)?;
    Some((utc + Duration::hours(ny_offset_hours(utc))).date_naive())
}

/// 00:00 New York of `date`, as UNIX seconds (the time of a daily bar).
/// Summer time never changes at midnight, so the offset at noon holds.
pub fn ny_midnight_sec(date: NaiveDate) -> Option<f64> {
    let noon = date.and_hms_opt(12, 0, 0)?.and_utc();
    Some((date.and_hms_opt(0, 0, 0)?.and_utc() - Duration::hours(ny_offset_hours(noon))).timestamp() as f64)
}

/// The trading day before `date`.
pub fn prev_trading_day(date: NaiveDate) -> Option<NaiveDate> {
    trading_calendar::trading_days_before(date - Duration::days(1), 1).first().copied()
}

/// The last trading day on or before `date`.
pub fn trading_day_on_or_before(date: NaiveDate) -> Option<NaiveDate> {
    trading_calendar::trading_days_before(date, 1).first().copied()
}

/// The last regular session that has closed at `utc` (16:00 New York).
pub fn last_closed_session(utc: DateTime<Utc>) -> Option<NaiveDate> {
    let local = utc + Duration::hours(ny_offset_hours(utc));
    let today = local.date_naive();
    let on_or_before = trading_day_on_or_before(today)?;
    if on_or_before == today && local.time() < chrono::NaiveTime::from_hms_opt(16, 0, 0)? {
        prev_trading_day(today)
    } else {
        Some(on_or_before)
    }
}

/// The last regular session that has opened at `utc` (09:30 New York): today's from the open on, else the one
/// before.
pub fn last_opened_session(utc: DateTime<Utc>) -> Option<NaiveDate> {
    let local = utc + Duration::hours(ny_offset_hours(utc));
    let today = local.date_naive();
    let on_or_before = trading_day_on_or_before(today)?;
    if on_or_before == today && local.time() < chrono::NaiveTime::from_hms_opt(9, 30, 0)? {
        prev_trading_day(today)
    } else {
        Some(on_or_before)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn utc(y: i32, m: u32, d: u32, h: u32, min: u32) -> DateTime<Utc> {
        Utc.from_utc_datetime(&NaiveDate::from_ymd_opt(y, m, d).unwrap().and_hms_opt(h, min, 0).unwrap())
    }

    #[test]
    fn dst_boundaries_2026() {
        // 2026: DST from Sun 08/03 07:00 UTC to Sun 01/11 06:00 UTC.
        assert_eq!(ny_offset_hours(utc(2026, 3, 8, 6, 59)), -5);
        assert_eq!(ny_offset_hours(utc(2026, 3, 8, 7, 0)), -4);
        assert_eq!(ny_offset_hours(utc(2026, 11, 1, 5, 59)), -4);
        assert_eq!(ny_offset_hours(utc(2026, 11, 1, 6, 0)), -5);
    }

    #[test]
    fn ny_midnight_in_summer_and_winter_time() {
        let d = |m, day| NaiveDate::from_ymd_opt(2026, m, day).unwrap();
        assert_eq!(ny_midnight_sec(d(9, 29)), Some(utc(2026, 9, 29, 4, 0).timestamp() as f64));
        assert_eq!(ny_midnight_sec(d(11, 3)), Some(utc(2026, 11, 3, 5, 0).timestamp() as f64));
    }

    #[test]
    fn ny_date_crosses_midnight() {
        // 29/09/2026 02:30 UTC is 28/09 22:30 in New York.
        let ms = utc(2026, 9, 29, 2, 30).timestamp_millis() as f64;
        assert_eq!(ny_date_ms(ms), NaiveDate::from_ymd_opt(2026, 9, 28));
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

    /// The New York date of an instant, by seconds and by milliseconds.
    fn dates(t: DateTime<Utc>) -> (Option<NaiveDate>, Option<NaiveDate>) {
        (trading_calendar::ny_date(t.timestamp()), ny_date_ms(t.timestamp_millis() as f64))
    }

    /// The rule written here by hand, the same every year: summer time from the second Sunday of March 07:00 UTC
    /// to the first Sunday of November 06:00 UTC. Each clock change is read a minute before and on the minute.
    #[test]
    fn clock_changes_follow_the_rule_of_every_year() {
        // Year, day of March, day of November.
        let changes = [
            (2000, 12, 5),
            (2005, 13, 6),
            (2007, 11, 4),
            (2010, 14, 7),
            (2015, 8, 1),
            (2020, 8, 1),
            (2021, 14, 7),
            (2024, 10, 3),
            (2026, 8, 1),
            (2027, 14, 7),
            (2032, 14, 7),
        ];
        for (y, march, november) in changes {
            let day = |m, d| NaiveDate::from_ymd_opt(y, m, d);
            let midnight = |t: DateTime<Utc>| Some(t.timestamp() as f64);
            // Spring: 01:59 in winter time (06:59 UTC) is followed by 03:00 in summer time.
            assert_eq!((ny_offset_hours(utc(y, 3, march, 6, 59)), ny_offset_hours(utc(y, 3, march, 7, 0))), (-5, -4), "{y}");
            // That Sunday starts in winter time (05:00 UTC), the Monday in summer time (04:00 UTC).
            assert_eq!(dates(utc(y, 3, march, 4, 59)), (day(3, march - 1), day(3, march - 1)), "{y}");
            assert_eq!(dates(utc(y, 3, march, 5, 0)), (day(3, march), day(3, march)), "{y}");
            assert_eq!(dates(utc(y, 3, march + 1, 3, 59)), (day(3, march), day(3, march)), "{y}");
            assert_eq!(dates(utc(y, 3, march + 1, 4, 0)), (day(3, march + 1), day(3, march + 1)), "{y}");
            // Midnight takes the offset of its day's noon: right on every day but the Sunday of the change (no
            // session), which reads an hour off.
            assert_eq!(ny_midnight_sec(day(3, march - 1).unwrap()), midnight(utc(y, 3, march - 1, 5, 0)), "{y}");
            assert_eq!(ny_midnight_sec(day(3, march).unwrap()), midnight(utc(y, 3, march, 4, 0)), "{y}");
            assert_eq!(ny_midnight_sec(day(3, march + 1).unwrap()), midnight(utc(y, 3, march + 1, 4, 0)), "{y}");
            // Autumn: 01:59 in summer time (05:59 UTC) is followed by 01:00 in winter time.
            assert_eq!((ny_offset_hours(utc(y, 11, november, 5, 59)), ny_offset_hours(utc(y, 11, november, 6, 0))), (-4, -5), "{y}");
            // That Sunday starts in summer time (04:00 UTC), the Monday in winter time (05:00 UTC).
            let eve = day(11, november).and_then(|d| d.pred_opt());
            assert_eq!(dates(utc(y, 11, november, 3, 59)), (eve, eve), "{y}");
            assert_eq!(dates(utc(y, 11, november, 4, 0)), (day(11, november), day(11, november)), "{y}");
            assert_eq!(dates(utc(y, 11, november + 1, 4, 59)), (day(11, november), day(11, november)), "{y}");
            assert_eq!(dates(utc(y, 11, november + 1, 5, 0)), (day(11, november + 1), day(11, november + 1)), "{y}");
            assert_eq!(ny_midnight_sec(eve.unwrap()), midnight(utc(y, 11, november, 4, 0) - Duration::days(1)), "{y}");
            assert_eq!(ny_midnight_sec(day(11, november).unwrap()), midnight(utc(y, 11, november, 5, 0)), "{y}");
            assert_eq!(ny_midnight_sec(day(11, november + 1).unwrap()), midnight(utc(y, 11, november + 1, 5, 0)), "{y}");
        }
    }

    /// From 2007 on, the rule is New York's own: every hour of twenty years reads as the time zone data says.
    /// Before 2007 the clocks changed in April and October, and the rule is applied all the same.
    #[test]
    fn rule_is_new_yorks_own_from_2007_on() {
        use chrono::Offset;
        use chrono_tz::America::New_York;
        let zone_offset = |t: DateTime<Utc>| i64::from(t.with_timezone(&New_York).offset().fix().local_minus_utc()) / 3600;
        let mut t = utc(2007, 1, 1, 0, 0);
        while t < utc(2027, 1, 1, 0, 0) {
            assert_eq!(ny_offset_hours(t), zone_offset(t), "{t}");
            let day = Some(t.with_timezone(&New_York).date_naive());
            assert_eq!(dates(t), (day, day), "{t}");
            t += Duration::hours(1);
        }
        // 20/03/2006: winter time in New York (summer time started on 2 April), summer time by the rule.
        let t = utc(2006, 3, 20, 12, 0);
        assert_eq!((ny_offset_hours(t), zone_offset(t)), (-4, -5));
        // 01/11/2006: winter time in New York (since 29 October), summer time by the rule (until 5 November).
        let t = utc(2006, 11, 1, 2, 0);
        assert_eq!(dates(t), (NaiveDate::from_ymd_opt(2006, 10, 31), NaiveDate::from_ymd_opt(2006, 10, 31)));
        assert_eq!(t.with_timezone(&New_York).date_naive(), NaiveDate::from_ymd_opt(2006, 10, 31).unwrap());
        assert_eq!((ny_offset_hours(t), zone_offset(t)), (-4, -5));
    }
}
