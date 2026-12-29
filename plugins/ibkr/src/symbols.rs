/*
 * The app's chart symbols ("NYSE:BRK.B") and the broker's contracts (symbol "BRK B", primary exchange "NYSE").
 *
 * The plugin's ticker for a contract is the broker's own name of it: the symbol for a stock ("AAPL", "BRK B"), the
 * local symbol for anything else ("ESZ6", "EUR.USD", an option's OCC code), so a stock and its options held together
 * stay apart. `broker.resolveSymbol` answers with the same string, which is how the app matches positions and orders
 * to its charts.
 */
use ibapi::contracts::{Contract, ContractDetails, SecurityType};

/// The primary exchanges an app exchange prefix may stand for (most likely first); empty when the app's prefix is
/// not a US stock exchange.
pub fn broker_exchanges(app: &str) -> &'static [&'static str] {
    match app.to_ascii_uppercase().as_str() {
        "NASDAQ" => &["NASDAQ"],
        "NYSE" => &["NYSE"],
        // The app files NYSE American and NYSE Arca under one prefix.
        "AMEX" => &["ARCA", "AMEX"],
        "CBOE" => &["BATS"],
        "IEX" => &["IEX"],
        "OTC" => &["PINK"],
        _ => &[],
    }
}

/// "BRK.B" → "BRK B" (the broker separates share classes with a space).
pub fn broker_ticker(ticker: &str) -> String {
    ticker.trim().to_ascii_uppercase().replace(['.', '/'], " ")
}

/// The exchange prefix of "EXCHANGE:TICKER", if any.
pub fn exchange_of(symbol: &str) -> Option<&str> {
    symbol.split_once(':').map(|(ex, _)| ex).filter(|ex| !ex.is_empty())
}

/// The plugin's ticker of a contract (see the top of this file).
pub fn ticker_of(c: &Contract) -> String {
    let symbol = c.symbol.as_str().trim();
    if c.security_type == SecurityType::Stock || c.local_symbol.trim().is_empty() {
        symbol.to_string()
    } else {
        c.local_symbol.trim().to_string()
    }
}

/// The lookup of a contract by its id alone: the library's defaults (a stock, on SMART) would find no future or forex
/// pair.
pub fn by_id(id: i32) -> Contract {
    Contract { contract_id: id, security_type: SecurityType::Other(String::new()), exchange: "".into(), currency: "".into(), ..Default::default() }
}

/// The contract's own listing among a lookup's answers: a future also comes on the broker's algo venue ("QBALGO"),
/// sometimes first. The venues it lists start with the main one.
pub fn main_listing<'a>(found: impl IntoIterator<Item = &'a ContractDetails>) -> Option<&'a ContractDetails> {
    let found: Vec<_> = found.into_iter().collect();
    found.iter().copied().find(|d| on_main_venue(d)).or(found.first().copied())
}

pub fn on_main_venue(d: &ContractDetails) -> bool {
    d.valid_exchanges.first().is_some_and(|e| e.as_str() == d.contract.exchange.as_str())
}

/// The date of an expiry as the broker describes it, without the time some contracts carry after it
/// ("20270319 08:30:00 US/Central", "20270319-13:30:00").
fn expiry_date(expiry: &str) -> &str {
    expiry.trim().split([' ', '-']).next().unwrap_or_default()
}

/// The contract to send orders and market data requests with: stocks route SMART, other contracts keep their exchange.
/// An expiry goes back as its date alone: some IB Gateway / TWS refuse the time they described it with (10372).
pub fn routed(mut c: Contract) -> Contract {
    c.last_trade_date_or_contract_month = expiry_date(&c.last_trade_date_or_contract_month).to_string();
    if c.security_type == SecurityType::Stock || c.exchange.as_str().is_empty() {
        c.exchange = "SMART".into();
    }
    c
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tickers() {
        assert_eq!(broker_ticker("BRK.B"), "BRK B");
        assert_eq!(broker_ticker(" aapl "), "AAPL");
        assert_eq!(exchange_of("NYSE:BRK.B"), Some("NYSE"));
        assert_eq!(exchange_of("AAPL"), None);
        assert_eq!(broker_exchanges("amex"), &["ARCA", "AMEX"]);
        assert!(broker_exchanges("FX").is_empty());
    }

    #[test]
    fn contract_tickers() {
        let mut stock = Contract::stock("BRK B").build();
        stock.local_symbol = "BRK B".into();
        assert_eq!(ticker_of(&stock), "BRK B");
        let mut option = Contract::stock("AAPL").build();
        option.security_type = SecurityType::Option;
        option.local_symbol = "AAPL  261120C00150000".into();
        assert_eq!(ticker_of(&option), "AAPL  261120C00150000");
        option.local_symbol.clear();
        assert_eq!(ticker_of(&option), "AAPL");
    }

    #[test]
    fn routing() {
        let mut stock = Contract::stock("AAPL").build();
        stock.exchange = "NASDAQ".into();
        assert_eq!(routed(stock).exchange.as_str(), "SMART");
        let mut future = Contract::stock("ES").build();
        future.security_type = SecurityType::Future;
        future.exchange = "CME".into();
        assert_eq!(routed(future).exchange.as_str(), "CME");
    }

    #[test]
    fn a_future_is_taken_on_its_own_exchange() {
        let row = |exchange: &str, valid: &[&str]| ContractDetails {
            contract: Contract { exchange: exchange.into(), security_type: SecurityType::Future, ..Default::default() },
            valid_exchanges: valid.iter().map(|e| e.to_string()).collect(),
            ..Default::default()
        };
        let venue = |rows: &[ContractDetails]| main_listing(rows).map(|d| d.contract.exchange.as_str().to_string());
        let gold = ["COMEX", "QBALGO"];
        assert_eq!(venue(&[row("QBALGO", &gold), row("COMEX", &gold)]).as_deref(), Some("COMEX"));
        assert_eq!(venue(&[row("COMEX", &gold), row("QBALGO", &gold)]).as_deref(), Some("COMEX"));
        assert_eq!(venue(&[row("CME", &[])]).as_deref(), Some("CME"));
        assert_eq!(venue(&[]), None);
    }

    #[test]
    fn an_id_is_looked_up_alone() {
        let c = by_id(840227399);
        assert_eq!((c.contract_id, c.security_type.as_str(), c.exchange.as_str(), c.currency.as_str()), (840227399, "", "", ""));
    }

    #[test]
    fn expiries_are_sent_as_dates() {
        for (described, sent) in [
            ("20270319 08:30:00 US/Central", "20270319"),
            ("20270319-13:30:00", "20270319"),
            ("20270319 10:15:00 GB-Eire", "20270319"),
            ("20270319", "20270319"),
            ("202703", "202703"),
            ("", ""),
        ] {
            let c = Contract { security_type: SecurityType::Future, last_trade_date_or_contract_month: described.into(), ..Default::default() };
            assert_eq!(routed(c).last_trade_date_or_contract_month, sent, "{described}");
        }
    }
}
