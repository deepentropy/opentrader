/*
 * Provider-neutral data types — the shapes every `DataProvider` speaks and the
 * frontend bindings consume. Commands, the provider trait, and any later
 * provider import from here rather than from a transport module.
 *
 * The definitions live in the transport modules (`market_rest`,
 * `market_stream`); this module re-exports them under a neutral path so
 * import sites stay transport-agnostic.
 */
pub use crate::data::market_rest::{
    Candle, DividendEvent, FilingList, FilingQuery, FilingText, Fundamentals, NewsItem, RevenueBreakdown, Snapshot, SplitEvent,
    SymbolSearchResult, TickerInfo,
};
pub use crate::data::market_stream::{
    ChartAggregate, ChartQuote, ChartTrade, LiveTicks, MarketTier, SecondAggregate, SubscribeMsg, TradeTick, WsHandle,
};

/// The unit a bar size counts in. Weeks and months are built from days.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum Timespan {
    Second,
    Minute,
    Day,
}

impl Timespan {
    /// The name the commands and the cache folders spell it with.
    pub fn as_str(self) -> &'static str {
        match self {
            Timespan::Second => "second",
            Timespan::Minute => "minute",
            Timespan::Day => "day",
        }
    }

    /// Seconds of one bar of `mult` of this unit (a day counts whole, whatever `mult`).
    pub fn bar_seconds(self, mult: u32) -> u64 {
        match self {
            Timespan::Second => mult.max(1) as u64,
            Timespan::Minute => mult.max(1) as u64 * 60,
            Timespan::Day => 86_400,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Timespan;

    #[test]
    fn a_timespan_travels_as_its_lowercase_name() {
        for (unit, name) in [(Timespan::Second, "second"), (Timespan::Minute, "minute"), (Timespan::Day, "day")] {
            assert_eq!(serde_json::to_value(unit).unwrap(), serde_json::json!(name));
            assert_eq!(serde_json::from_value::<Timespan>(serde_json::json!(name)).unwrap(), unit);
            assert_eq!(unit.as_str(), name);
        }
        assert!(serde_json::from_value::<Timespan>(serde_json::json!("week")).is_err());
    }

    #[test]
    fn a_bar_lasts_its_multiple_of_the_unit() {
        assert_eq!(Timespan::Second.bar_seconds(15), 15);
        assert_eq!(Timespan::Minute.bar_seconds(5), 300);
        assert_eq!(Timespan::Minute.bar_seconds(0), 60);
        assert_eq!(Timespan::Day.bar_seconds(3), 86_400);
    }
}
