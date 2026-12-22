/*
 * Limits of a public server (web demo):
 *
 *   - API calls per visitor IP: a token bucket (OPENTRADER_RATE_PER_MIN calls
 *     a minute on average, bursts of OPENTRADER_RATE_BURST); over it the call
 *     answers 429.
 *   - API calls of one address under way at once (MAX_CALLS), from before
 *     their body is read until their answer is sent; over it, 429.
 *   - Visitors connected at once (OPENTRADER_MAX_CLIENTS): a new tab over the
 *     cap gets 503 "too many visitors" on its events connection, and the page
 *     says so.
 *   - Visitors connected at once from one address
 *     (OPENTRADER_MAX_CLIENTS_PER_ADDRESS): the same answer. An office or a
 *     school shares one address, so it is a fifth of all the places, not a
 *     few.
 *   - Distinct symbols streamed for all visitors together
 *     (OPENTRADER_MAX_LIVE_SYMBOLS): a chart or watchlist subscription that
 *     would add symbols over it answers 503 (the bars still load, without
 *     live updates).
 *
 * 0 = no limit. The visitor IP is the proxy's `CF-Connecting-IP` /
 * `X-Forwarded-For` when present, else the connection's address. An IPv6
 * visitor owns a whole /64: it counts as one address.
 */
use axum::http::HeaderMap;
use opentrader_core::sync::LockExt;
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Instant;

pub const TOO_MANY_VISITORS: &str = "too many visitors";
/// Commands and logos of one address under way at once, waiting ones included: several full pages of charts loading.
pub const MAX_CALLS: usize = 128;
/// The code tells the page to try again (src/data/connection.ts).
pub const TOO_MANY_CALLS: &str = "too many requests at once, try again in a moment (RATE_LIMITED)";

pub struct Limits {
    /// Calls a second (refill) and bucket size; rate 0 = unlimited.
    rate: f64,
    burst: f64,
    pub max_clients: usize,
    pub max_live_symbols: usize,
    buckets: Mutex<HashMap<IpAddr, (f64, Instant)>>,
}

fn env_usize(name: &str, default: usize) -> usize {
    std::env::var(name).ok().and_then(|v| v.trim().parse().ok()).unwrap_or(default)
}

impl Limits {
    pub fn new(per_min: usize, burst: usize, max_clients: usize, max_live_symbols: usize) -> Self {
        Self {
            rate: per_min as f64 / 60.0,
            burst: burst.max(1) as f64,
            max_clients,
            max_live_symbols,
            buckets: Mutex::new(HashMap::new()),
        }
    }

    pub fn from_env() -> Self {
        Self::new(
            env_usize("OPENTRADER_RATE_PER_MIN", 600),
            env_usize("OPENTRADER_RATE_BURST", 120),
            env_usize("OPENTRADER_MAX_CLIENTS", 500),
            env_usize("OPENTRADER_MAX_LIVE_SYMBOLS", 2000),
        )
    }

    /// One API call from `ip`: false when over its rate.
    pub fn allow(&self, ip: IpAddr) -> bool {
        self.allow_at(ip, Instant::now())
    }

    fn allow_at(&self, ip: IpAddr, now: Instant) -> bool {
        if self.rate <= 0.0 {
            return true;
        }
        let mut map = self.buckets.locked();
        // Forget idle visitors now and then (a full bucket is the same as none).
        if map.len() > 10_000 {
            let full = self.burst / self.rate;
            map.retain(|_, (_, t)| now.duration_since(*t).as_secs_f64() < full);
        }
        let (tokens, at) = map.entry(ip).or_insert((self.burst, now));
        *tokens = (*tokens + now.duration_since(*at).as_secs_f64() * self.rate).min(self.burst);
        *at = now;
        if *tokens < 1.0 {
            return false;
        }
        *tokens -= 1.0;
        true
    }
}

/// How many things (open connections...) each address holds at once.
pub struct PerAddress {
    max: usize,
    held: Arc<Mutex<HashMap<IpAddr, usize>>>,
}

/// One of them, given back when dropped.
pub struct Place(Option<(IpAddr, Arc<Mutex<HashMap<IpAddr, usize>>>)>);

impl PerAddress {
    /// At most `max` for each address (0 = no limit).
    pub fn new(max: usize) -> Self {
        Self { max, held: Arc::default() }
    }

    /// The visitors connected from one address.
    pub fn clients_from_env() -> Self {
        Self::new(env_usize("OPENTRADER_MAX_CLIENTS_PER_ADDRESS", 100))
    }

    /// One more for `ip`; `None` when it holds the most.
    pub fn enter(&self, ip: Option<IpAddr>) -> Option<Place> {
        let Some(ip) = ip.filter(|_| self.max > 0) else { return Some(Place(None)) };
        let mut held = self.held.locked();
        let n = held.entry(ip).or_default();
        if *n >= self.max {
            return None;
        }
        *n += 1;
        Some(Place(Some((ip, self.held.clone()))))
    }
}

impl Drop for Place {
    fn drop(&mut self) {
        let Some((ip, held)) = &self.0 else { return };
        let mut held = held.locked();
        if let Some(n) = held.get_mut(ip) {
            *n -= 1;
            if *n == 0 {
                held.remove(ip);
            }
        }
    }
}

/// The request header the server writes the visitor's address in (`front`), over whatever the visitor sent there.
pub const ADDRESS: &str = "x-opentrader-address";

/// The address `front` wrote.
pub fn address(headers: &HeaderMap) -> Option<IpAddr> {
    headers.get(ADDRESS)?.to_str().ok()?.parse().ok()
}

/// The visitor's address: its IP, or the /64 of an IPv6 one.
pub fn client_ip(headers: &HeaderMap, peer: Option<SocketAddr>) -> Option<IpAddr> {
    visitor_ip(headers, peer).map(|ip| match ip.to_canonical() {
        IpAddr::V6(v6) => IpAddr::from((u128::from(v6) >> 64 << 64).to_be_bytes()),
        v4 => v4,
    })
}

/// The visitor's IP: the proxy's headers first, else the socket's.
fn visitor_ip(headers: &HeaderMap, peer: Option<SocketAddr>) -> Option<IpAddr> {
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(ip) = header("cf-connecting-ip").and_then(|v| v.trim().parse().ok()) {
        return Some(ip);
    }
    if let Some(ip) = header("x-forwarded-for").and_then(|v| v.split(',').next()).and_then(|v| v.trim().parse().ok()) {
        return Some(ip);
    }
    peer.map(|p| p.ip())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn token_bucket_refills() {
        let l = Limits::new(60, 3, 0, 0);
        let ip: IpAddr = "10.0.0.1".parse().unwrap();
        let t0 = Instant::now();
        assert!(l.allow_at(ip, t0));
        assert!(l.allow_at(ip, t0));
        assert!(l.allow_at(ip, t0));
        assert!(!l.allow_at(ip, t0));
        // 1 call a second: one more after a second.
        assert!(l.allow_at(ip, t0 + Duration::from_millis(1000)));
        assert!(!l.allow_at(ip, t0 + Duration::from_millis(1000)));
        // Another visitor has its own bucket.
        assert!(l.allow_at("10.0.0.2".parse().unwrap(), t0));
    }

    #[test]
    fn zero_rate_is_unlimited() {
        let l = Limits::new(0, 1, 0, 0);
        let ip: IpAddr = "10.0.0.1".parse().unwrap();
        for _ in 0..1000 {
            assert!(l.allow(ip));
        }
    }

    #[test]
    fn ip_from_proxy_headers() {
        let mut h = HeaderMap::new();
        let peer: SocketAddr = "127.0.0.1:5000".parse().unwrap();
        assert_eq!(client_ip(&h, Some(peer)), Some("127.0.0.1".parse().unwrap()));
        h.insert("x-forwarded-for", "203.0.113.9, 10.0.0.1".parse().unwrap());
        assert_eq!(client_ip(&h, Some(peer)), Some("203.0.113.9".parse().unwrap()));
        h.insert("cf-connecting-ip", "198.51.100.7".parse().unwrap());
        assert_eq!(client_ip(&h, Some(peer)), Some("198.51.100.7".parse().unwrap()));
        // The addresses of one IPv6 network are one visitor's.
        for (ip, seen) in [("2001:db8:1:2:aaaa::1", "2001:db8:1:2::"), ("2001:db8:1:2:ffff:1:2:3", "2001:db8:1:2::"), ("2001:db8:1:3::1", "2001:db8:1:3::"), ("::ffff:198.51.100.7", "198.51.100.7")] {
            h.insert("cf-connecting-ip", ip.parse().unwrap());
            assert_eq!(client_ip(&h, Some(peer)), Some(seen.parse().unwrap()));
        }
    }

    #[test]
    fn an_address_holds_a_bounded_number_of_places() {
        let places = PerAddress::new(2);
        let (a, b): (Option<IpAddr>, Option<IpAddr>) = (Some("10.0.0.1".parse().unwrap()), Some("10.0.0.2".parse().unwrap()));
        let first = places.enter(a).unwrap();
        let _second = places.enter(a).unwrap();
        assert!(places.enter(a).is_none());
        assert!(places.enter(b).is_some() && places.enter(None).is_some(), "another address, an unknown one");
        drop(first);
        assert!(places.enter(a).is_some());
        assert_eq!(places.held.locked().len(), 1, "an address without places is forgotten");
        let free = PerAddress::new(0);
        assert!((0..1000).map(|_| free.enter(a)).collect::<Vec<_>>().iter().all(Option::is_some));
    }
}
