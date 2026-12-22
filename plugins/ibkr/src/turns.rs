/*
 * One trading request of a ticker at a time. A position's exits are several orders at the broker: changing them reads
 * the working ones, cancels them and places others, with waits in between. Two such requests at once would both start
 * from the same orders and leave exits that no longer cancel each other.
 *
 * A request takes its place (`queue`) as it is read from the app, so they run in the order the user made them; it waits
 * for its turn (`come`) in its own task. Requests of other tickers are not held up.
 */
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Waker};
use std::time::Duration;
use tokio::sync::OwnedMutexGuard;

/// Held while a request runs.
pub type Held = OwnedMutexGuard<()>;

/// A request's place in the queue of its ticker.
pub enum Turn {
    Now(Held),
    After(Pin<Box<dyn Future<Output = Held> + Send>>),
}

#[derive(Default)]
pub struct Turns(Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>);

impl Turns {
    /// Take the next place for `ticker`.
    pub fn queue(&self, ticker: &str) -> Turn {
        let lock = self.0.lock().unwrap_or_else(|e| e.into_inner()).entry(ticker.to_string()).or_default().clone();
        let mut wait: Pin<Box<dyn Future<Output = Held> + Send>> = Box::pin(lock.lock_owned());
        // The lock serves its waiters in the order they first asked: ask now, not when the request's task starts.
        match wait.as_mut().poll(&mut Context::from_waker(Waker::noop())) {
            Poll::Ready(held) => Turn::Now(held),
            Poll::Pending => Turn::After(wait),
        }
    }
}

impl Turn {
    /// Wait for the turn, at most `limit`: a request is refused rather than run long after the user made it.
    pub async fn come(self, limit: Duration) -> Result<Held, String> {
        match self {
            Turn::Now(held) => Ok(held),
            Turn::After(wait) => tokio::time::timeout(limit, wait)
                .await
                .map_err(|_| "IB is still working on the previous change of this symbol's orders: try again".to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LONG: Duration = Duration::from_secs(5);

    #[tokio::test(flavor = "multi_thread")]
    async fn requests_of_a_ticker_run_one_at_a_time_in_their_order() {
        let turns = Turns::default();
        let log = Arc::new(Mutex::new(Vec::new()));
        let mut tasks = Vec::new();
        for i in 0..20 {
            let turn = turns.queue("AAPL");
            let log = log.clone();
            tasks.push(tokio::spawn(async move {
                // The first ones start last: the order is the queue's, not the tasks'.
                tokio::time::sleep(Duration::from_millis(20 - i)).await;
                let _held = turn.come(LONG).await.unwrap();
                log.lock().unwrap().push((i, "starts"));
                tokio::time::sleep(Duration::from_millis(1)).await;
                log.lock().unwrap().push((i, "ends"));
            }));
        }
        for t in tasks {
            t.await.unwrap();
        }
        let want: Vec<_> = (0..20).flat_map(|i| [(i, "starts"), (i, "ends")]).collect();
        assert_eq!(*log.lock().unwrap(), want);
    }

    #[tokio::test]
    async fn another_ticker_is_not_held_up() {
        let turns = Turns::default();
        let _aapl = turns.queue("AAPL").come(LONG).await.unwrap();
        assert!(turns.queue("MSFT").come(Duration::from_millis(1)).await.is_ok());
    }

    #[tokio::test]
    async fn a_turn_that_does_not_come_is_refused_and_leaves_the_queue() {
        let turns = Turns::default();
        let first = turns.queue("AAPL").come(LONG).await.unwrap();
        let second = turns.queue("AAPL");
        let third = turns.queue("AAPL");
        assert!(second.come(Duration::from_millis(5)).await.is_err());
        drop(first);
        assert!(third.come(LONG).await.is_ok());
    }
}
