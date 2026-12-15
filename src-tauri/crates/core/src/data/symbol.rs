/*
 * Symbol identity — "EXCHANGE:TICKER", the full name the frontend keeps for
 * every chart, watchlist row and alert. Commands receive the full name and
 * hand providers both parts, so a provider listing the same ticker on two
 * exchanges (NSE:RELIANCE, BSE:RELIANCE) can tell them apart. Live events
 * carry the full name back.
 */

/// One symbol: its exchange ("" for a bare ticker) and the provider ticker.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SymbolRef {
    pub exchange: String,
    pub ticker: String,
}

/// Mark between a ticker and the last session of a closed listing of it
/// ("DRAM~20170623": Dataram Corp, the security that used DRAM until
/// 23/06/2017, data/listings.rs). No ticker holds it, so every lookup by
/// ticker (quotes, live bars, fundamentals) finds nothing for such a symbol.
pub const CLOSED_MARK: char = '~';

/// The symbol of the closed listing of `ticker` (app spelling) that ended on `last`.
pub fn closed_ticker(ticker: &str, last: chrono::NaiveDate) -> String {
    format!("{ticker}{CLOSED_MARK}{}", last.format("%Y%m%d"))
}

/// "DRAM~20170623" → ("DRAM", 23/06/2017); `None` for any other ticker.
pub fn split_closed(ticker: &str) -> Option<(&str, chrono::NaiveDate)> {
    let (base, last) = ticker.rsplit_once(CLOSED_MARK)?;
    let last = chrono::NaiveDate::parse_from_str(last, "%Y%m%d").ok().filter(|_| last.len() == 8)?;
    could_be_ticker(base).then_some((base, last))
}

/// See `SymbolRef::could_be_ticker`; also takes the source's spelling ("BACpB").
pub fn could_be_ticker(t: &str) -> bool {
    t.len() <= 20
        && t.starts_with(|c: char| c.is_ascii_alphanumeric())
        && t.chars().any(|c| c.is_ascii_alphabetic())
        && t.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '/'))
}

impl SymbolRef {
    /// "NASDAQ:AAPL" → (NASDAQ, AAPL); a bare "AAPL" → ("", AAPL). Uppercased.
    pub fn parse(symbol: &str) -> Self {
        let s = symbol.trim().to_uppercase();
        match s.split_once(':') {
            Some((exchange, ticker)) => Self { exchange: exchange.to_string(), ticker: ticker.to_string() },
            None => Self { exchange: String::new(), ticker: s },
        }
    }

    /// The ticker can name a listed security: letters, digits and `.` `-` `/`
    /// (share classes, preferreds, units), starting with a letter or a digit
    /// and holding a letter. A word with a space or a quote, or a number (a
    /// table's cells uploaded as a watchlist, #355), is never asked for.
    pub fn could_be_ticker(&self) -> bool {
        could_be_ticker(&self.ticker)
    }

    /// A closed listing ("NASDAQ:DRAM~20170623"): the symbol it used
    /// ("NASDAQ:DRAM") and its last session.
    pub fn closed(&self) -> Option<(SymbolRef, chrono::NaiveDate)> {
        let (base, last) = split_closed(&self.ticker)?;
        Some((SymbolRef { exchange: self.exchange.clone(), ticker: base.to_string() }, last))
    }

    /// The full name ("NASDAQ:AAPL"; the bare ticker when no exchange).
    pub fn full(&self) -> String {
        if self.exchange.is_empty() {
            self.ticker.clone()
        } else {
            format!("{}:{}", self.exchange, self.ticker)
        }
    }
}

impl std::fmt::Display for SymbolRef {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.full())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_full_and_bare() {
        let s = SymbolRef::parse("nse:reliance");
        assert_eq!((s.exchange.as_str(), s.ticker.as_str()), ("NSE", "RELIANCE"));
        assert_eq!(s.full(), "NSE:RELIANCE");
        let b = SymbolRef::parse("AAPL");
        assert_eq!((b.exchange.as_str(), b.ticker.as_str()), ("", "AAPL"));
        assert_eq!(b.full(), "AAPL");
    }

    #[test]
    fn closed_listing_names() {
        let last = chrono::NaiveDate::from_ymd_opt(2017, 6, 23).unwrap();
        assert_eq!(closed_ticker("DRAM", last), "DRAM~20170623");
        let s = SymbolRef::parse("nasdaq:dram~20170623");
        assert_eq!(s.closed(), Some((SymbolRef::parse("NASDAQ:DRAM"), last)));
        assert_eq!(split_closed("BAC/PB~20170623"), Some(("BAC/PB", last)));
        // No lookup by ticker takes it; a malformed date is no closed listing.
        assert!(!s.could_be_ticker());
        for t in ["DRAM", "DRAM~2017", "DRAM~20171340", "~20170623", "DRAM~2017-06-23"] {
            assert_eq!(split_closed(t), None, "{t}");
        }
    }

    #[test]
    fn tells_tickers_from_table_cells() {
        for t in ["AAPL", "BRK.B", "BAC/PB", "NASDAQ:MSFT", "X:BTCUSD", "C3IS", "DE40", "4DS"] {
            assert!(SymbolRef::parse(t).could_be_ticker(), "{t}");
        }
        for t in ["-2.5939832", "-", "7103565945", "\"PRICE", "AMERICAN DEPOSITARY SHARES", "(1)", "%", "", "SHARE)"] {
            assert!(!SymbolRef::parse(t).could_be_ticker(), "{t}");
        }
    }
}
