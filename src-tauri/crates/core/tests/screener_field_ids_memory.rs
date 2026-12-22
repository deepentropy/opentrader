//! The field ids of a screener request (columns, filter operands, sort field) are the caller's text: an id no column has
//! is accepted (a screen saved by another version of the app) and leaves nothing in memory after the request.
use opentrader_core::screener::fields::Field;
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicIsize, Ordering};

struct Counting;
static LIVE: AtomicIsize = AtomicIsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        LIVE.fetch_add(l.size() as isize, Ordering::Relaxed);
        System.alloc(l)
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        LIVE.fetch_sub(l.size() as isize, Ordering::Relaxed);
        System.dealloc(p, l)
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, new: usize) -> *mut u8 {
        LIVE.fetch_add(new as isize - l.size() as isize, Ordering::Relaxed);
        System.realloc(p, l, new)
    }
}

#[global_allocator]
static ALLOC: Counting = Counting;

#[test]
fn parsing_field_ids_of_requests_keeps_no_memory() {
    // Warm up what is allocated once.
    let _ = Field::parse("f.pe");
    let _ = Field::parse("f.warm-up");
    let before = LIVE.load(Ordering::Relaxed);
    // 2,000 requests, each naming one column that does not exist (1 kB of text each).
    for i in 0..2000 {
        let id = format!("f.{i:0>1000}");
        assert!(Field::parse(&id).is_some());
    }
    let kept = LIVE.load(Ordering::Relaxed) - before;
    assert!(kept < 200_000, "{kept} bytes still held after parsing 2 MB of field ids");
}
