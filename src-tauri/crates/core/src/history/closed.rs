//! The daily bars of a closed listing of a symbol ("NASDAQ:DRAM~20170623",
//! `SymbolRef::closed`): the security that used the symbol until that
//! session, alone. Its sessions come from the daily archive, and from the
//! recent source for the ones the archive does not hold yet; both are read
//! unadjusted and scaled by the splits executed inside the listing only (the
//! symbol's later splits are another security's). Daily bars only, like an
//! economic series: the archive has no intraday bars.
use super::adjustments::scale_by_splits;
use super::{calendar_of, clamp_to_floor, midnight};
use crate::data::provider::capabilities::BarFamily;
use crate::data::provider::Provider;
use crate::data::symbol::SymbolRef;
use crate::data::types::Candle;
use crate::error::{Error, Result};
use chrono::Duration;

/// The listing's bars, oldest first. Not found when the provider knows no
/// closed listing of the symbol ending on that session.
pub(super) async fn closed_daily(provider: &Provider, sym: &SymbolRef) -> Result<Vec<Candle>> {
    let Some((base, last)) = sym.closed() else {
        return Err(Error::invalid(format!("{sym} is no closed listing")));
    };
    let Some(first) = provider.closed_listing_start(&base, last).await else {
        return Err(Error::not_found(format!("no closed listing {sym}")));
    };
    let cal = calendar_of(provider, &base).await?;
    let mut bars = provider.daily_archive(&base, false).await?;
    let archived_to = bars.last().and_then(|b| cal.date_of(b.time as i64));
    // The last sessions of a listing closed after the archive's end.
    if archived_to.is_none_or(|d| d < last) {
        let from = archived_to.map_or(first, |d| (d + Duration::days(1)).max(first));
        if let Some((a, b)) = clamp_to_floor(BarFamily::Day, from, last).await {
            let after = archived_to.and_then(midnight).unwrap_or(f64::MIN);
            bars.extend(provider.daily_aggs(&base, a, b, false).await?.into_iter().filter(|c| c.time > after));
        }
    }
    bars.retain(|c| cal.date_of(c.time as i64).is_some_and(|d| d >= first && d <= last));
    if bars.is_empty() {
        return Err(Error::not_found(format!("no daily data for {sym}")));
    }
    let inside = |d: f64| midnight(first).is_some_and(|f| d > f) && midnight(last).is_some_and(|l| d <= l);
    let splits: Vec<_> = provider.executed_splits(&base).await?.into_iter().filter(|s| inside(s.date)).collect();
    scale_by_splits(&mut bars, &splits, &cal);
    Ok(bars)
}
