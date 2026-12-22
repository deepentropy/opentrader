//! The history commands size their window from the caller's `days` / `span_days`: the walk through the calendar stops
//! at the year 2000, so its memory must not follow that number. Measured as the largest single allocation of the call.
use chrono::NaiveDate;
use opentrader_core::data::calendar::SessionCalendar;
use opentrader_core::data::session::{Subsession, SymbolSession};
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};

/// The largest single allocation asked for since the last reset.
static LARGEST: AtomicUsize = AtomicUsize::new(0);

struct Counting;

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        LARGEST.fetch_max(layout.size(), Ordering::Relaxed);
        System.alloc(layout)
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        System.dealloc(ptr, layout)
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        LARGEST.fetch_max(new_size, Ordering::Relaxed);
        System.realloc(ptr, layout, new_size)
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

fn us_calendar() -> SessionCalendar {
    SessionCalendar::new(&SymbolSession {
        timezone: "America/New_York".into(),
        session: "0930-1600".into(),
        subsessions: vec![Subsession::new("regular", "Regular", "0930-1600")],
        holidays: String::new(),
        corrections: String::new(),
        pricescale: 100,
        minmov: 1,
        variable_tick_size: String::new(),
        intervals: Vec::new(),
        bar_origin: None,
        point_value: None,
    })
}

/// The walk stops at the year 2000 whatever is asked: its memory must not follow the caller's number.
#[test]
fn a_huge_day_count_asks_for_no_huge_buffer() {
    let cal = us_calendar();
    let end = NaiveDate::from_ymd_opt(2026, 12, 22).unwrap();
    // What the walk can return at most: every weekday since 01/01/2000.
    let all = cal.trading_days_before(end, 20_000);
    assert!(all.len() < 10_000, "{} trading days since 2000", all.len());

    LARGEST.store(0, Ordering::Relaxed);
    let days = cal.trading_days_before(end, u32::MAX as usize);
    let largest = LARGEST.load(Ordering::Relaxed);
    assert_eq!(days.len(), all.len(), "the same dates, the count asked is beyond the calendar");
    assert!(
        largest < 64 * 1024 * 1024,
        "one call reserved {} MiB for {} dates ({} bytes)",
        largest / (1024 * 1024),
        days.len(),
        days.len() * std::mem::size_of::<NaiveDate>(),
    );
}
