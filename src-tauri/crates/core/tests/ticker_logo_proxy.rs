//! The ticker logo proxy (`ticker-icon://` on the desktop, `/api/ticker-icon/<url>` on the web server) serves the
//! logos of the gateway's market API and nothing else, however the address is written.
//!
//! No request leaves this test: the process has no gateway token, so an accepted address stops at "No gateway token";
//! the proxy also points at a closed local port.
use opentrader_core::data::gateway::{BASE, MARKET};
use opentrader_core::data::market_rest::fetch_icon;
use opentrader_core::net::{set_proxy, ProxyProtocol, ProxySettings};
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};

fn enc(u: &str) -> String {
    utf8_percent_encode(u, NON_ALPHANUMERIC).to_string()
}

#[tokio::test]
async fn only_logo_addresses_are_asked() {
    std::env::remove_var("OPENTRADER_GATEWAY_TOKEN");
    assert!(opentrader_core::data::gateway::token().is_none(), "this test must run without a gateway token");
    // Nothing may reach the network: port 9 (discard) on the loopback is closed.
    set_proxy(&ProxySettings { enabled: true, protocol: ProxyProtocol::Http, host: "127.0.0.1".into(), port: "9".into(), ..Default::default() })
        .unwrap();

    // What the existing unit test checks: refused by the prefix rule.
    let outside = fetch_icon(&enc(&format!("{BASE}/history/v1/daily/AAPL"))).await.unwrap_err().to_string();
    assert!(outside.contains("refusing"), "{outside}");

    // The same address, written from inside the market API.
    let sneaky = format!("{MARKET}/../../history/v1/daily/AAPL");
    // Where the HTTP client sends it.
    assert_eq!(reqwest::Url::parse(&sneaky).unwrap().as_str(), format!("{BASE}/history/v1/daily/AAPL"));

    for url in [sneaky, format!("{MARKET}/%2e%2e/%2e%2e/history/v1/daily/AAPL"), format!("{MARKET}/logos/../../../v2/aggs/ticker/AAPL/prev")] {
        let err = fetch_icon(&enc(&url)).await.unwrap_err().to_string();
        assert!(err.contains("refusing"), "{url} went on to the request: {err}");
    }

    // The addresses the gateway writes are asked (and stop at the missing token).
    for ticker in ["AAPL", "BRK.B", "BCpC"] {
        let err = fetch_icon(&enc(&format!("{MARKET}/logos/{ticker}"))).await.unwrap_err().to_string();
        assert!(!err.contains("refusing"), "{ticker}: {err}");
    }
}
