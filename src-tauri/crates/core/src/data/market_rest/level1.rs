//! A symbol's last bid and ask (`quote/<T>`): what a level 1 window shows before the stream's next quote. The answer
//! is `{"quote":{"t":ms,"bid":…,"bidSize":…,"ask":…,"askSize":…,"bidExchange":…,"askExchange":…}}`, `null` when the
//! symbol has none; a delayed
//! caller gets the quote of 15 minutes ago.
use super::{get_json, seg, SnapQuote};
use crate::data::gateway::ApiError;
use crate::data::market_stream::ticker_of;
use serde::Deserialize;

#[derive(Deserialize)]
struct Answer {
    quote: Option<Row>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    t: Option<f64>,
    bid: Option<f64>,
    ask: Option<f64>,
    bid_size: Option<f64>,
    ask_size: Option<f64>,
    #[serde(default)]
    bid_exchange: Option<String>,
    #[serde(default)]
    ask_exchange: Option<String>,
}

/// The last quote of `symbol`; none when it has neither a bid nor an ask.
pub async fn fetch_quote(symbol: &str) -> Result<Option<SnapQuote>, ApiError> {
    let answer: Answer = get_json("quote", &format!("quote/{}", seg(&ticker_of(symbol))), &[]).await?;
    Ok(answer.quote.map(quote_of).filter(|q| q.bid.is_some() || q.ask.is_some()))
}

fn quote_of(r: Row) -> SnapQuote {
    let price = |v: Option<f64>| v.filter(|p| p.is_finite() && *p > 0.0);
    SnapQuote { time: r.t.unwrap_or(0.0), bid: price(r.bid), ask: price(r.ask), bid_size: r.bid_size, ask_size: r.ask_size, bid_exchange: r.bid_exchange, ask_exchange: r.ask_exchange }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_gives_its_bid_and_ask() {
        let a: Answer = serde_json::from_str(r#"{"quote":{"t":1000,"bid":10.5,"bidSize":3,"ask":0,"askSize":null}}"#).unwrap();
        let q = quote_of(a.quote.unwrap());
        assert_eq!((q.time, q.bid, q.ask, q.bid_size, q.ask_size), (1000.0, Some(10.5), None, Some(3.0), None));
        let none: Answer = serde_json::from_str(r#"{"quote":null}"#).unwrap();
        assert!(none.quote.is_none());
    }
}
