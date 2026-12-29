/*
 * New York time, by hand.
 *
 * The market's days and sessions are New York's: a UTC stamp is mapped to
 * America/New_York with the US rule in force since 2007 (summer time from the
 * second Sunday of March 02:00 local to the first Sunday of November 02:00
 * local), applied to every year. The time zone data is not used: it knows the
 * older rules, and would move the dates of bars before 2007 that are stored
 * and cached by this one.
 */
use crate::data::trading_calendar;
use chrono::{DateTime, Datelike, Duration, NaiveDate, NaiveDateTime, Timelike, Utc};
use std::ops::Range;

fn nth_sunday(year: i32, month: u32, n: u32) -> NaiveDate {
    let first = NaiveDate::from_ymd_opt(year, month, 1).expect("valid month start");
    let offset = (7 - first.weekday().num_days_from_sunday()) % 7;
    first + Duration::days((offset + (n - 1) * 7) as i64)
}

/// UTC offset of New York at `utc`, in hours (-4 in summer time, -5 else).
pub fn offset_hours(utc: DateTime<Utc>) -> i64 {
    let year = utc.year();
    // Summer time starts 02:00 EST (07:00 UTC) and ends 02:00 EDT (06:00 UTC).
    let start = nth_sunday(year, 3, 2).and_hms_opt(7, 0, 0).expect("valid time").and_utc();
    let end = nth_sunday(year, 11, 1).and_hms_opt(6, 0, 0).expect("valid time").and_utc();
    if utc >= start && utc < end {
        -4
    } else {
        -5
    }
}

/// The date and time New York reads at `utc`.
pub fn local(utc: DateTime<Utc>) -> NaiveDateTime {
    (utc + Duration::hours(offset_hours(utc))).naive_utc()
}

/// New York calendar date of UNIX seconds `sec`. A session's bars (04:00-20:00
/// New York) share this date, while their UTC date splits in winter
/// (19:00-20:00 New York = 00:00-01:00 UTC).
pub fn date(sec: i64) -> Option<NaiveDate> {
    Some(local(DateTime::from_timestamp(sec, 0)?).date())
}

/// New York calendar date of a UNIX-milliseconds stamp.
pub fn date_ms(ms: f64) -> Option<NaiveDate> {
    Some(local(DateTime::from_timestamp_millis(ms as i64)?).date())
}

/// 00:00 New York of `date`, as UNIX seconds (the time of a daily bar).
/// Summer time never changes at midnight, so the offset at noon holds.
pub fn midnight_sec(date: NaiveDate) -> Option<f64> {
    let noon = date.and_hms_opt(12, 0, 0)?.and_utc();
    Some((date.and_hms_opt(0, 0, 0)?.and_utc() - Duration::hours(offset_hours(noon))).timestamp() as f64)
}

/// True when `utc` is on a trading day, at a New York minute of the day
/// within `minutes` (09:30 to 16:00 is `570..960`).
pub fn in_window(utc: DateTime<Utc>, minutes: Range<u32>) -> bool {
    let local = local(utc);
    let day = local.date();
    !trading_calendar::trading_days_in_range(day, day).is_empty() && minutes.contains(&(local.hour() * 60 + local.minute()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    fn utc(y: i32, m: u32, d: u32, h: u32, min: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(y, m, d, h, min, 0).unwrap()
    }

    #[test]
    fn date_keeps_winter_post_market_on_its_session() {
        // 03/11/2025 19:30 New York (EST) = 04/11/2025 00:30 UTC.
        assert_eq!(date(utc(2025, 11, 4, 0, 30).timestamp()), NaiveDate::from_ymd_opt(2025, 11, 3));
        // 29/09/2026 19:59 New York (EDT) = 29/09/2026 23:59 UTC.
        assert_eq!(date(utc(2026, 9, 29, 23, 59).timestamp()), NaiveDate::from_ymd_opt(2026, 9, 29));
        // 08/03/2026 04:30 UTC is before the 07:00 UTC switch: 23:30 EST on 07/03.
        assert_eq!(date(utc(2026, 3, 8, 4, 30).timestamp()), NaiveDate::from_ymd_opt(2026, 3, 7));
    }

    #[test]
    fn dst_boundaries_2026() {
        // 2026: DST from Sun 08/03 07:00 UTC to Sun 01/11 06:00 UTC.
        assert_eq!(offset_hours(utc(2026, 3, 8, 6, 59)), -5);
        assert_eq!(offset_hours(utc(2026, 3, 8, 7, 0)), -4);
        assert_eq!(offset_hours(utc(2026, 11, 1, 5, 59)), -4);
        assert_eq!(offset_hours(utc(2026, 11, 1, 6, 0)), -5);
    }

    #[test]
    fn midnight_in_summer_and_winter_time() {
        let d = |m, day| NaiveDate::from_ymd_opt(2026, m, day).unwrap();
        assert_eq!(midnight_sec(d(9, 29)), Some(utc(2026, 9, 29, 4, 0).timestamp() as f64));
        assert_eq!(midnight_sec(d(11, 3)), Some(utc(2026, 11, 3, 5, 0).timestamp() as f64));
    }

    #[test]
    fn date_crosses_midnight() {
        // 29/09/2026 02:30 UTC is 28/09 22:30 in New York.
        let ms = utc(2026, 9, 29, 2, 30).timestamp_millis() as f64;
        assert_eq!(date_ms(ms), NaiveDate::from_ymd_opt(2026, 9, 28));
    }

    #[test]
    fn window_is_a_trading_day_and_new_york_minutes() {
        // Thu 12/11/2026, New York = UTC-5: 09:30 is 14:30 UTC.
        assert!(!in_window(utc(2026, 11, 12, 14, 29), 570..960));
        assert!(in_window(utc(2026, 11, 12, 14, 30), 570..960));
        assert!(!in_window(utc(2026, 11, 12, 21, 0), 570..960));
        // Sat 14/11/2026 and Thanksgiving 26/11/2026: no window.
        assert!(!in_window(utc(2026, 11, 14, 15, 0), 0..1440));
        assert!(!in_window(utc(2026, 11, 26, 15, 0), 0..1440));
        // Past midnight UTC, the day is still New York's Thursday.
        assert!(in_window(utc(2026, 11, 13, 1, 19), 240..1220));
    }

    /// The New York date of an instant, by seconds and by milliseconds.
    fn dates(t: DateTime<Utc>) -> (Option<NaiveDate>, Option<NaiveDate>) {
        (date(t.timestamp()), date_ms(t.timestamp_millis() as f64))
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
            assert_eq!((offset_hours(utc(y, 3, march, 6, 59)), offset_hours(utc(y, 3, march, 7, 0))), (-5, -4), "{y}");
            // That Sunday starts in winter time (05:00 UTC), the Monday in summer time (04:00 UTC).
            assert_eq!(dates(utc(y, 3, march, 4, 59)), (day(3, march - 1), day(3, march - 1)), "{y}");
            assert_eq!(dates(utc(y, 3, march, 5, 0)), (day(3, march), day(3, march)), "{y}");
            assert_eq!(dates(utc(y, 3, march + 1, 3, 59)), (day(3, march), day(3, march)), "{y}");
            assert_eq!(dates(utc(y, 3, march + 1, 4, 0)), (day(3, march + 1), day(3, march + 1)), "{y}");
            // Midnight takes the offset of its day's noon: right on every day but the Sunday of the change (no
            // session), which reads an hour off.
            assert_eq!(midnight_sec(day(3, march - 1).unwrap()), midnight(utc(y, 3, march - 1, 5, 0)), "{y}");
            assert_eq!(midnight_sec(day(3, march).unwrap()), midnight(utc(y, 3, march, 4, 0)), "{y}");
            assert_eq!(midnight_sec(day(3, march + 1).unwrap()), midnight(utc(y, 3, march + 1, 4, 0)), "{y}");
            // Autumn: 01:59 in summer time (05:59 UTC) is followed by 01:00 in winter time.
            assert_eq!((offset_hours(utc(y, 11, november, 5, 59)), offset_hours(utc(y, 11, november, 6, 0))), (-4, -5), "{y}");
            // That Sunday starts in summer time (04:00 UTC), the Monday in winter time (05:00 UTC).
            let eve = day(11, november).and_then(|d| d.pred_opt());
            assert_eq!(dates(utc(y, 11, november, 3, 59)), (eve, eve), "{y}");
            assert_eq!(dates(utc(y, 11, november, 4, 0)), (day(11, november), day(11, november)), "{y}");
            assert_eq!(dates(utc(y, 11, november + 1, 4, 59)), (day(11, november), day(11, november)), "{y}");
            assert_eq!(dates(utc(y, 11, november + 1, 5, 0)), (day(11, november + 1), day(11, november + 1)), "{y}");
            assert_eq!(midnight_sec(eve.unwrap()), midnight(utc(y, 11, november, 4, 0) - Duration::days(1)), "{y}");
            assert_eq!(midnight_sec(day(11, november).unwrap()), midnight(utc(y, 11, november, 5, 0)), "{y}");
            assert_eq!(midnight_sec(day(11, november + 1).unwrap()), midnight(utc(y, 11, november + 1, 5, 0)), "{y}");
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
            assert_eq!(offset_hours(t), zone_offset(t), "{t}");
            let day = Some(t.with_timezone(&New_York).date_naive());
            assert_eq!(dates(t), (day, day), "{t}");
            t += Duration::hours(1);
        }
        // 20/03/2006: winter time in New York (summer time started on 2 April), summer time by the rule.
        let t = utc(2006, 3, 20, 12, 0);
        assert_eq!((offset_hours(t), zone_offset(t)), (-4, -5));
        // 01/11/2006: winter time in New York (since 29 October), summer time by the rule (until 5 November).
        let t = utc(2006, 11, 1, 2, 0);
        assert_eq!(dates(t), (NaiveDate::from_ymd_opt(2006, 10, 31), NaiveDate::from_ymd_opt(2006, 10, 31)));
        assert_eq!(t.with_timezone(&New_York).date_naive(), NaiveDate::from_ymd_opt(2006, 10, 31).unwrap());
        assert_eq!((offset_hours(t), zone_offset(t)), (-4, -5));
    }
}
