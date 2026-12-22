/*
 * Scan: filter, sort and page the in-memory table. The request mirrors
 * the reference app's `/scan` grammar (columns, filter clauses, sort, range) so
 * the frontend maps the reference app filters 1:1. Runs synchronously on a snapshot of the
 * table (13k rows: a few milliseconds).
 */
use crate::screener::fields::{Field, Val};
use crate::screener::table::{Row, Table};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;

#[derive(Deserialize, specta::Type, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScanRequest {
    /// Field ids returned in each row's `d`, in this order.
    pub columns: Vec<String>,
    /// Clauses, all must hold.
    pub filter: Vec<Clause>,
    pub sort: Option<SortSpec>,
    /// Rows `[from, to)` of the sorted matches.
    pub range: (u32, u32),
    /// Restrict the universe to these tickers (watchlist scope).
    pub tickers: Option<Vec<String>>,
}

#[derive(Deserialize, specta::Type, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SortSpec {
    /// A field id, or "name" for the ticker.
    pub sort_by: String,
    pub sort_order: SortOrder,
}

#[derive(Deserialize, specta::Type, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum SortOrder {
    Asc,
    Desc,
}

#[derive(Deserialize, specta::Type, Clone, Debug)]
pub struct Clause {
    pub left: String,
    pub operation: Op,
    pub right: Operand,
}

#[derive(Deserialize, specta::Type, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Op {
    #[serde(rename = "greater")]
    Greater,
    #[serde(rename = "egreater")]
    EGreater,
    #[serde(rename = "less")]
    Less,
    #[serde(rename = "eless")]
    ELess,
    #[serde(rename = "equal")]
    Equal,
    #[serde(rename = "nequal")]
    NEqual,
    /// `[lo, hi]` for numbers, or a list of texts.
    #[serde(rename = "in_range")]
    InRange,
    #[serde(rename = "not_in_range")]
    NotInRange,
    /// `[field, pct]`: left > field * (1 + pct / 100).
    #[serde(rename = "above%")]
    AbovePct,
    /// `[field, pct]`: left < field * (1 - pct / 100).
    #[serde(rename = "below%")]
    BelowPct,
    /// `[field, lo, hi]`: field * lo <= left <= field * hi.
    #[serde(rename = "in_range%")]
    InRangePct,
    #[serde(rename = "not_in_range%")]
    NotInRangePct,
}

/// A number, a text (a field id when one matches, else a literal) or a list.
#[derive(Deserialize, specta::Type, Clone, Debug)]
#[serde(untagged)]
pub enum Operand {
    Num(f64),
    Text(String),
    List(Vec<Operand>),
}

#[derive(Serialize, specta::Type, Clone, Debug, PartialEq)]
#[serde(untagged)]
pub enum Cell {
    Num(f64),
    Text(String),
}

#[derive(Serialize, specta::Type, Debug)]
pub struct ScanRow {
    /// Ticker.
    pub s: String,
    /// Values in `columns` order.
    pub d: Vec<Option<Cell>>,
}

#[derive(Serialize, specta::Type, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub total_count: u32,
    pub rows: Vec<ScanRow>,
    pub version: u32,
    pub updated_ms: Option<f64>,
    /// New York date (YYYY-MM-DD) of the daily state, `None` when absent.
    pub state_asof: Option<String>,
}

/// A clause's right side, resolved once per request.
enum Rhs {
    Num(f64),
    Field(Field),
    Text(String),
}

enum Compiled {
    Cmp(Field, Op, Rhs),
    NumRange(Field, bool, Rhs, Rhs),
    TextSet(Field, bool, Vec<String>),
    Pct(Field, Op, Rhs, f64, f64),
}

fn rhs(o: &Operand) -> Result<Rhs, String> {
    match o {
        Operand::Num(n) => Ok(Rhs::Num(*n)),
        Operand::Text(s) => Ok(Field::parse(s).map(Rhs::Field).unwrap_or_else(|| Rhs::Text(s.clone()))),
        Operand::List(_) => Err("nested list operand".into()),
    }
}

fn num(o: &Operand) -> Result<f64, String> {
    match o {
        Operand::Num(n) => Ok(*n),
        _ => Err("expected a number".into()),
    }
}

fn compile(c: &Clause) -> Result<Compiled, String> {
    let left = Field::parse(&c.left).ok_or_else(|| format!("unknown field {}", c.left))?;
    let list = |min: usize| match &c.right {
        Operand::List(v) if v.len() >= min => Ok(v),
        _ => Err(format!("{:?} needs a list of {min}", c.operation)),
    };
    Ok(match c.operation {
        Op::Greater | Op::EGreater | Op::Less | Op::ELess | Op::Equal | Op::NEqual => {
            Compiled::Cmp(left, c.operation, rhs(&c.right)?)
        }
        Op::InRange | Op::NotInRange => {
            let neg = c.operation == Op::NotInRange;
            let v = list(1)?;
            if left.is_text() {
                let set = v
                    .iter()
                    .filter_map(|o| match o {
                        Operand::Text(s) => Some(s.clone()),
                        _ => None,
                    })
                    .collect();
                Compiled::TextSet(left, neg, set)
            } else {
                let v = list(2)?;
                Compiled::NumRange(left, neg, rhs(&v[0])?, rhs(&v[1])?)
            }
        }
        Op::AbovePct | Op::BelowPct => {
            let v = list(2)?;
            Compiled::Pct(left, c.operation, rhs(&v[0])?, num(&v[1])?, 0.0)
        }
        Op::InRangePct | Op::NotInRangePct => {
            let v = list(3)?;
            Compiled::Pct(left, c.operation, rhs(&v[0])?, num(&v[1])?, num(&v[2])?)
        }
    })
}

fn value_num(t: &Table, row: &Row, r: &Rhs) -> Option<f64> {
    match r {
        Rhs::Num(n) => Some(*n),
        Rhs::Field(f) => match f.eval(t, row)? {
            Val::Num(n) => Some(n),
            Val::Text(_) => None,
        },
        Rhs::Text(_) => None,
    }
}

fn holds(t: &Table, row: &Row, c: &Compiled) -> bool {
    match c {
        Compiled::Cmp(f, op, r) => {
            let Some(lv) = f.eval(t, row) else { return false };
            match lv {
                Val::Num(l) => {
                    let Some(rv) = value_num(t, row, r) else { return false };
                    match op {
                        Op::Greater => l > rv,
                        Op::EGreater => l >= rv,
                        Op::Less => l < rv,
                        Op::ELess => l <= rv,
                        Op::Equal => l == rv,
                        Op::NEqual => l != rv,
                        _ => false,
                    }
                }
                Val::Text(l) => {
                    let rv = match r {
                        Rhs::Text(s) => Some(s.as_str()),
                        Rhs::Field(f) => match f.eval(t, row) {
                            Some(Val::Text(s)) => Some(s),
                            _ => None,
                        },
                        Rhs::Num(_) => None,
                    };
                    match (op, rv) {
                        (Op::Equal, Some(r)) => l == r,
                        (Op::NEqual, Some(r)) => l != r,
                        _ => false,
                    }
                }
            }
        }
        Compiled::NumRange(f, neg, lo, hi) => {
            let (Some(Val::Num(l)), Some(lo), Some(hi)) =
                (f.eval(t, row), value_num(t, row, lo), value_num(t, row, hi))
            else {
                return false;
            };
            (lo <= l && l <= hi) != *neg
        }
        Compiled::TextSet(f, neg, set) => match f.eval(t, row) {
            Some(Val::Text(l)) if f.is_list() => l.split(',').any(|v| set.iter().any(|s| s == v)) != *neg,
            Some(Val::Text(l)) => set.iter().any(|s| s == l) != *neg,
            _ => false,
        },
        Compiled::Pct(f, op, base, a, b) => {
            let (Some(Val::Num(l)), Some(base)) = (f.eval(t, row), value_num(t, row, base)) else {
                return false;
            };
            match op {
                Op::AbovePct => l > base * (1.0 + a / 100.0),
                Op::BelowPct => l < base * (1.0 - a / 100.0),
                Op::InRangePct => base * a <= l && l <= base * b,
                Op::NotInRangePct => !(base * a <= l && l <= base * b),
                _ => false,
            }
        }
    }
}

fn cell(v: Option<Val>) -> Option<Cell> {
    match v? {
        Val::Num(n) => Some(Cell::Num(n)),
        Val::Text(s) => Some(Cell::Text(s.to_string())),
    }
}

fn cmp_vals(a: Option<Val>, b: Option<Val>) -> Ordering {
    match (a, b) {
        (Some(Val::Num(x)), Some(Val::Num(y))) => x.partial_cmp(&y).unwrap_or(Ordering::Equal),
        (Some(Val::Text(x)), Some(Val::Text(y))) => x.cmp(y),
        _ => Ordering::Equal,
    }
}

/// The request's own mistakes (an unknown field, a wrong operand) are invalid input.
pub fn run(t: &Table, req: &ScanRequest) -> crate::error::Result<ScanResult> {
    use crate::error::Error;
    let clauses = req.filter.iter().map(compile).collect::<Result<Vec<_>, _>>().map_err(Error::invalid)?;
    let columns = req
        .columns
        .iter()
        .map(|c| Field::parse(c).ok_or_else(|| Error::invalid(format!("unknown field {c}"))))
        .collect::<Result<Vec<_>, _>>()?;
    let scope: Option<std::collections::HashSet<String>> =
        req.tickers.as_ref().map(|v| v.iter().map(|s| s.to_uppercase()).collect());

    let mut hits: Vec<&Row> = t
        .rows
        .iter()
        .filter(|r| scope.as_ref().is_none_or(|s| s.contains(&r.m.ticker)))
        .filter(|r| clauses.iter().all(|c| holds(t, r, c)))
        .collect();

    // Ticker order unless a field sort is asked; rows without a value go last
    // in both directions, ties keep ticker order.
    hits.sort_by(|a, b| a.m.ticker.cmp(&b.m.ticker));
    if let Some(sort) = &req.sort {
        let desc = sort.sort_order == SortOrder::Desc;
        if sort.sort_by == "name" || sort.sort_by == "ticker-view-sort" {
            if desc {
                hits.reverse();
            }
        } else {
            let f = Field::parse(&sort.sort_by).ok_or_else(|| Error::invalid(format!("unknown sort field {}", sort.sort_by)))?;
            let mut keyed: Vec<(Option<Val>, &Row)> = hits.iter().map(|r| (f.eval(t, r), *r)).collect();
            keyed.sort_by(|(a, _), (b, _)| match (a.is_some(), b.is_some()) {
                (true, false) => Ordering::Less,
                (false, true) => Ordering::Greater,
                _ => {
                    let o = cmp_vals(*a, *b);
                    if desc {
                        o.reverse()
                    } else {
                        o
                    }
                }
            });
            hits = keyed.into_iter().map(|(_, r)| r).collect();
        }
    }

    let total = hits.len();
    let (from, to) = (req.range.0 as usize, (req.range.1 as usize).min(total));
    let rows = hits
        .get(from.min(total)..to.max(from.min(total)))
        .unwrap_or(&[])
        .iter()
        .map(|r| ScanRow { s: r.m.ticker.clone(), d: columns.iter().map(|f| cell(f.eval(t, r))).collect() })
        .collect();
    Ok(ScanResult {
        total_count: total as u32,
        rows,
        version: t.version,
        updated_ms: t.updated_ms,
        state_asof: t.state_asof().map(|d| d.to_string()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::market_rest::{MarketRow, RefTicker};
    use crate::screener::state::{StateFile, STATE_VERSION};
    use chrono::NaiveDate;
    use std::collections::HashMap;
    use std::sync::Arc;

    fn mrow(t: &str, last: f64, vol: f64, live: bool, updated: &str) -> MarketRow {
        let ms = chrono::DateTime::parse_from_rfc3339(updated).unwrap().timestamp_millis() as f64;
        MarketRow {
            ticker: t.into(),
            last,
            change: 0.0,
            change_percent: 0.0,
            open: last,
            high: last * 1.02,
            low: last * 0.98,
            volume: vol,
            prev_close: Some(last),
            live,
            updated_ms: ms,
            ext: Default::default(),
        }
    }

    fn table(state: Option<StateFile>) -> Table {
        // Tue 29/09/2026 16:30 New York (20:30 UTC): live rows show the 29th.
        let rows = vec![
            mrow("AAA", 10.0, 1000.0, true, "2026-09-29T20:30:00Z"),
            mrow("BBB", 4.0, 5000.0, true, "2026-09-29T20:30:00Z"),
            mrow("CCC", 50.0, 10.0, true, "2026-09-29T20:30:00Z"),
        ];
        let refs = vec![RefTicker {
            ticker: "AAA".into(),
            name: "Aaa Inc".into(),
            kind: "stock".into(),
            exchange: "NASDAQ".into(),
            currency: "usd".into(),
            market: "stocks".into(),
            primary: None,
        }];
        Table::build(7, rows, Arc::new(refs), state.map(Arc::new))
    }

    fn state(asof: (i32, u32, u32)) -> StateFile {
        let mut num = HashMap::new();
        num.insert("EMA50".to_string(), vec![Some(9.0), Some(5.0), None].into_iter().collect());
        num.insert("SMA5".to_string(), vec![Some(9.5), Some(4.5), None].into_iter().collect());
        num.insert("SMA5|next".to_string(), vec![Some(40.0), Some(16.0), None].into_iter().collect());
        num.insert("shares".to_string(), vec![Some(100.0), None, None].into_iter().collect());
        let mut text = HashMap::new();
        text.insert("sector".to_string(), [Some("Finance"), Some("Energy"), None].into_iter().collect());
        StateFile {
            version: STATE_VERSION,
            asof: NaiveDate::from_ymd_opt(asof.0, asof.1, asof.2).unwrap(),
            tickers: vec!["AAA".to_string(), "BBB".into(), "CCC".into()].into(),
            num,
            text,
        }
    }

    fn req(filter: Vec<Clause>, sort: Option<(&str, SortOrder)>) -> ScanRequest {
        ScanRequest {
            columns: vec!["close".into(), "EMA50".into(), "description".into()],
            filter,
            sort: sort.map(|(f, o)| SortSpec { sort_by: f.into(), sort_order: o }),
            range: (0, 100),
            tickers: None,
        }
    }

    fn clause(left: &str, op: Op, right: Operand) -> Clause {
        Clause { left: left.into(), operation: op, right }
    }

    fn tickers(r: &ScanResult) -> Vec<&str> {
        r.rows.iter().map(|r| r.s.as_str()).collect()
    }

    #[test]
    fn list_field_matches_any_of_its_values() {
        let mut st = state((2026, 9, 29));
        st.text.insert("indexes".to_string(), [Some("SPX,NDX"), Some("RUT"), None].into_iter().collect());
        let t = table(Some(st));
        let set = |v: &[&str]| Operand::List(v.iter().map(|s| Operand::Text(s.to_string())).collect());
        let r = run(&t, &req(vec![clause("indexes", Op::InRange, set(&["NDX", "RUT"]))], Some(("name", SortOrder::Asc)))).unwrap();
        assert_eq!(tickers(&r), vec!["AAA", "BBB"]);
        let r = run(&t, &req(vec![clause("indexes", Op::InRange, set(&["SP"]))], None)).unwrap();
        assert_eq!(r.total_count, 0);
        let mut cols = req(vec![clause("indexes", Op::InRange, set(&["SPX"]))], None);
        cols.columns = vec!["indexes".into()];
        let r = run(&t, &cols).unwrap();
        assert_eq!(r.rows[0].d[0], Some(Cell::Text("SPX,NDX".into())));
    }

    #[test]
    fn session_day_is_the_shown_session_as_a_daily_bar_time() {
        // A traded row shows the New York day of its update; a quiet row the last session before today.
        let rows = vec![mrow("AAA", 10.0, 1000.0, true, "2026-09-29T20:30:00Z"), mrow("BBB", 4.0, 0.0, false, "2026-09-25T20:00:00Z")];
        let t = Table::build(1, rows, Arc::new(vec![]), None);
        let mut r = req(vec![], Some(("name", SortOrder::Asc)));
        r.columns = vec!["session_day".into()];
        let r = run(&t, &r).unwrap();
        let day = |y, m, d| NaiveDate::from_ymd_opt(y, m, d).unwrap().and_hms_opt(0, 0, 0).unwrap().and_utc().timestamp() as f64;
        // 00:00 New York in summer time: 04:00 UTC.
        assert_eq!(r.rows[0].d[0], Some(Cell::Num(day(2026, 9, 29) + 4.0 * 3600.0)));
        let quiet = match r.rows[1].d[0] {
            Some(Cell::Num(v)) => v,
            ref other => panic!("no session day: {other:?}"),
        };
        // The quiet row's session is a trading day before today.
        assert!(quiet < chrono::Utc::now().timestamp() as f64 && quiet >= day(2026, 9, 29));
    }

    #[test]
    fn extended_hours_fields_from_the_feed_values() {
        use crate::data::market_rest::ExtHours;
        let mut a = mrow("AAA", 10.0, 1000.0, true, "2026-09-29T20:30:00Z");
        a.ext = ExtHours {
            pre_open: Some(8.4),
            pre_close: Some(8.8),
            pre_volume: Some(500.0),
            pre_base: Some(8.0),
            post_close: Some(10.5),
            post_volume: Some(70.0),
            post_base: Some(10.0),
            hour_base: Some(12.5),
            h4_base: Some(8.0),
            reg_close: Some(10.2),
            ..Default::default()
        };
        // No feed values (the REST snapshot): every extended-hours field is empty.
        let b = mrow("BBB", 4.0, 5000.0, true, "2026-09-29T20:30:00Z");
        let t = Table::build(1, vec![a, b], Arc::new(vec![]), None);
        let mut r = req(vec![], Some(("name", SortOrder::Asc)));
        let fields = [
            "premarket_close", "premarket_change", "premarket_gap", "premarket_volume", "premarket_change_from_open",
            "postmarket_close", "postmarket_change", "postmarket_volume", "change|60", "change|240", "premarket_high",
        ];
        r.columns = fields.iter().map(|f| f.to_string()).collect();
        let r = run(&t, &r).unwrap();
        let num = |row: usize, i: usize| match r.rows[row].d[i] {
            Some(Cell::Num(v)) => Some((v * 1e6).round() / 1e6),
            _ => None,
        };
        let want = [Some(8.8), Some(10.0), Some(5.0), Some(500.0), Some(4.761905), Some(10.5), Some(5.0), Some(70.0), Some(-18.4), Some(27.5), None];
        for (i, w) in want.iter().enumerate() {
            assert_eq!(num(0, i), *w, "{}", fields[i]);
            assert_eq!(num(1, i), None, "{} without feed values", fields[i]);
        }
    }

    #[test]
    fn filters_sorts_and_pages() {
        let t = table(None);
        let r = run(&t, &req(vec![clause("close", Op::EGreater, Operand::Num(5.0))], Some(("volume", SortOrder::Desc)))).unwrap();
        assert_eq!(r.total_count, 2);
        assert_eq!(tickers(&r), vec!["AAA", "CCC"]);
        assert_eq!(r.rows[0].d[0], Some(Cell::Num(10.0)));
        assert_eq!(r.rows[0].d[2], Some(Cell::Text("Aaa Inc".into())));
        // No state: state fields are null, never an error.
        assert_eq!(r.rows[0].d[1], None);
        let mut paged = req(vec![], None);
        paged.range = (1, 2);
        let r = run(&t, &paged).unwrap();
        assert_eq!((r.total_count, tickers(&r)), (3, vec!["BBB"]));
    }

    #[test]
    fn state_steps_one_session() {
        // State at Mon 28/09, rows on Tue 29/09: one live step.
        let t = table(Some(state((2026, 9, 28))));
        let r = run(&t, &req(vec![clause("close", Op::EGreater, Operand::Text("EMA50".into()))], None)).unwrap();
        // AAA: EMA50 = 9 + 2/51 * (10 - 9); close 10 >= it. BBB: 5 + 2/51*(4-5) > 4. CCC: no state.
        assert_eq!(tickers(&r), vec!["AAA"]);
        match r.rows[0].d[1] {
            Some(Cell::Num(v)) => assert!((v - (9.0 + 2.0 / 51.0)).abs() < 1e-12),
            ref other => panic!("{other:?}"),
        }
        let sma = Field::parse("SMA5").unwrap();
        assert_eq!(sma.eval(&t, &t.rows[0]), Some(Val::Num((40.0 + 10.0) / 5.0)));
        let cap = Field::parse("market_cap_basic").unwrap();
        assert_eq!(cap.eval(&t, &t.rows[0]), Some(Val::Num(1000.0)));
    }

    #[test]
    fn week_month_and_rating_fields() {
        // AAA on 29/09: price 10, high 10.2, low 9.8, volume 1000.
        let with_values = |mut st: StateFile| {
            for (k, v) in [("Volatility.W", 3.0), ("Volatility.W|s", 8.0), ("Volatility.W|n", 3.0), ("volume|1W", 7000.0), ("volume|1W|next", 7000.0), ("Recommend.All", 0.6)] {
                st.num.insert(k.to_string(), vec![Some(v), None, None].into_iter().collect());
            }
            st
        };
        let t = table(Some(with_values(state((2026, 9, 28)))));
        let row = &t.rows[0];
        let v = |id: &str| Field::parse(id).unwrap().eval(&t, row);
        let Some(Val::Num(w)) = v("Volatility.W") else { panic!() };
        assert!((w - (8.0 + 100.0 * 0.4 / 9.8) / 4.0).abs() < 1e-12);
        assert_eq!(v("volume|1W"), Some(Val::Num(8000.0)));
        assert_eq!(v("Value.Traded|1W"), Some(Val::Num(80000.0)));
        // On the state's own day: the values at its close (turnover at the current price).
        let t = table(Some(with_values(state((2026, 9, 29)))));
        let v = |id: &str| Field::parse(id).unwrap().eval(&t, &t.rows[0]);
        assert_eq!(v("Volatility.W"), Some(Val::Num(3.0)));
        assert_eq!(v("Value.Traded|1W"), Some(Val::Num(70000.0)));
        assert_eq!(v("TechRating_1D"), Some(Val::Text("StrongBuy")));
        let set = Operand::List(vec![Operand::Text("Buy".into()), Operand::Text("StrongBuy".into())]);
        let r = run(&t, &req(vec![clause("TechRating_1D", Op::InRange, set)], None)).unwrap();
        assert_eq!(tickers(&r), vec!["AAA"]);
        let ids: Vec<String> = crate::screener::fields::catalog(&t).into_iter().filter(|f| f.available).map(|f| f.id).collect();
        assert!(ids.contains(&"TechRating_1D".to_string()) && ids.contains(&"Value.Traded|1W".to_string()));
        assert!(!ids.contains(&"Volatility.M".to_string()) && !ids.contains(&"AO".to_string()));
    }

    #[test]
    fn volume_change_fields() {
        // AAA on 29/09: volume 1000; D's volume 800 (S's previous session).
        let with_values = |mut st: StateFile| {
            for (k, v) in [("volume_change", 60.0), ("volume_change_abs", 300.0), ("volume_change|next", 800.0)] {
                st.num.insert(k.to_string(), vec![Some(v), None, None].into_iter().collect());
            }
            st
        };
        let t = table(Some(with_values(state((2026, 9, 28)))));
        let v = |id: &str| Field::parse(id).unwrap().eval(&t, &t.rows[0]);
        assert_eq!(v("volume_change"), Some(Val::Num(25.0)));
        assert_eq!(v("volume_change_abs"), Some(Val::Num(200.0)));
        // On the state's own day: the values at its close.
        let t = table(Some(with_values(state((2026, 9, 29)))));
        let v = |id: &str| Field::parse(id).unwrap().eval(&t, &t.rows[0]);
        assert_eq!(v("volume_change"), Some(Val::Num(60.0)));
        assert_eq!(v("volume_change_abs"), Some(Val::Num(300.0)));
        // Offered only once the served state holds them.
        let ids: Vec<String> = crate::screener::fields::catalog(&table(Some(state((2026, 9, 28))))).into_iter().filter(|f| f.available).map(|f| f.id).collect();
        assert!(!ids.contains(&"volume_change".to_string()));
    }

    #[test]
    fn change_from_open_and_last_trade_fields() {
        let mut a = mrow("AAA", 10.0, 1000.0, true, "2026-09-29T20:30:00Z");
        a.open = 9.5;
        let b = mrow("BBB", 4.0, 5000.0, true, "2026-09-28T20:30:00Z");
        let mut t = Table::build(1, vec![a, b], Arc::new(vec![]), None);
        // The latest session that opened: Tue 29/09; BBB last traded on Mon 28/09.
        t.session = NaiveDate::from_ymd_opt(2026, 9, 29);
        let v = |id: &str, i: usize| Field::parse(id).unwrap().eval(&t, &t.rows[i]);
        assert_eq!(v("change_from_open_abs", 0), Some(Val::Num(0.5)));
        assert_eq!((v("active_symbol", 0), v("active_symbol", 1)), (Some(Val::Num(1.0)), Some(Val::Num(0.0))));
        let r = run(&t, &req(vec![clause("active_symbol", Op::Equal, Operand::Num(0.0))], None)).unwrap();
        assert_eq!(tickers(&r), vec!["BBB"]);
    }

    #[test]
    fn ipo_price_performance_and_country() {
        // AAA: price 10, offered at 4.
        let mut st = state((2026, 9, 28));
        st.num.insert("f.ipo_price".to_string(), vec![Some(4.0), None, None].into_iter().collect());
        st.text.insert("f.country".to_string(), [Some("Canada"), None, None].into_iter().collect());
        let t = table(Some(st));
        let v = |id: &str| Field::parse(id).unwrap().eval(&t, &t.rows[0]);
        assert_eq!(v("f.ipo_price_perf"), Some(Val::Num(150.0)));
        assert_eq!(v("f.country"), Some(Val::Text("Canada")));
        assert_eq!(crate::screener::fields::text_values(&t, "f.country").unwrap(), vec!["Canada".to_string()]);
    }

    #[test]
    fn average_turnover_field() {
        // AAA on 29/09: price 10, volume 1000; the 9 bars before hold 81,000 of close x volume.
        let with_values = |mut st: StateFile| {
            for (k, v) in [("AvgValue.Traded_10d", 9000.0), ("AvgValue.Traded_10d|next", 81000.0)] {
                st.num.insert(k.to_string(), vec![Some(v), None, None].into_iter().collect());
            }
            st
        };
        let t = table(Some(with_values(state((2026, 9, 28)))));
        let v = |id: &str| Field::parse(id).unwrap().eval(&t, &t.rows[0]);
        assert_eq!(v("AvgValue.Traded_10d"), Some(Val::Num(9100.0)));
        let t = table(Some(with_values(state((2026, 9, 29)))));
        assert_eq!(Field::parse("AvgValue.Traded_10d").unwrap().eval(&t, &t.rows[0]), Some(Val::Num(9000.0)));
        let ids: Vec<String> = crate::screener::fields::catalog(&table(Some(state((2026, 9, 28))))).into_iter().filter(|f| f.available).map(|f| f.id).collect();
        assert!(!ids.contains(&"AvgValue.Traded_10d".to_string()));
    }

    #[test]
    fn fundamentals_and_their_price_ratios() {
        // AAA: price 10, 100 shares (market cap 1000).
        let mut st = state((2026, 9, 28));
        let col = |a: f64| vec![Some(a), None, None];
        for (k, v) in [("f.eps_dil_ttm", 2.0), ("f.eps_dil_growth_ttm_yoy", 25.0), ("f.revenue_ps_ttm", 4.0), ("f.total_debt_fq", 300.0), ("f.cash_fq", 100.0), ("f.ebitda_ttm", 240.0), ("f.div_indicated", 0.5), ("f.market_cap_1y", 500.0)] {
            st.num.insert(k.to_string(), col(v).into_iter().collect());
        }
        st.text.insert("f.fiscal_period".to_string(), [Some("Q3 2026"), None, None].into_iter().collect());
        let t = table(Some(st));
        let row = &t.rows[0];
        let v = |id: &str| Field::parse(id).unwrap().eval(&t, row);
        assert_eq!(v("f.eps_dil_ttm"), Some(Val::Num(2.0)));
        assert_eq!(v("f.fiscal_period"), Some(Val::Text("Q3 2026")));
        assert_eq!(v("f.pe"), Some(Val::Num(5.0)));
        assert_eq!(v("f.peg"), Some(Val::Num(0.2)));
        assert_eq!(v("f.ps"), Some(Val::Num(2.5)));
        assert_eq!(v("f.ev"), Some(Val::Num(1200.0)));
        assert_eq!(v("f.ev_ebitda"), Some(Val::Num(5.0)));
        assert_eq!(v("f.div_yield_indicated"), Some(Val::Num(5.0)));
        assert_eq!(v("f.market_cap_perf_1y"), Some(Val::Num(100.0)));
        // A ratio whose input is missing is null; a loss has no P/E.
        assert_eq!(v("f.pb"), None);
        assert_eq!(Field::parse("f.pe").unwrap().eval(&t, &t.rows[1]), None);
        // Offered: the fundamentals held and the ratios whose inputs are held.
        let ids: Vec<String> = crate::screener::fields::catalog(&t).into_iter().map(|f| f.id).collect();
        assert!(ids.contains(&"f.eps_dil_ttm".to_string()) && ids.contains(&"f.ev_ebitda".to_string()) && ids.contains(&"f.fiscal_period".to_string()));
        assert!(!ids.contains(&"f.pb".to_string()));
        // A fundamental the state does not hold (a screen saved by another version of the app) shows no value.
        let req = ScanRequest {
            columns: vec!["f.not_there".into(), "f.eps_dil_ttm".into()],
            filter: Vec::new(),
            sort: Some(SortSpec { sort_by: "f.not_there".into(), sort_order: SortOrder::Desc }),
            range: (0, 1),
            tickers: None,
        };
        assert_eq!(run(&t, &req).unwrap().rows[0].d, [None, Some(Cell::Num(2.0))]);
    }

    #[test]
    fn ratios_of_the_more_fundamentals() {
        // AAA: price 10, 100 shares (market cap 1000), EV 1200.
        let mut st = state((2026, 9, 28));
        let col = |a: f64| vec![Some(a), Some(-a), None];
        for (k, v) in [("f.eps_dil_ttm", 2.0), ("f.total_debt_fq", 300.0), ("f.cash_fq", 100.0), ("f.fcf_ttm", 60.0), ("f.gross_profit_ttm", 400.0), ("f.wc_ps_fq", 4.0), ("f.net_buyback_ttm", 20.0), ("f.ebitda_fy", 500.0), ("f.employees", 50.0)] {
            st.num.insert(k.to_string(), col(v).into_iter().collect());
        }
        let t = table(Some(st));
        let v = |id: &str, r: usize| Field::parse(id).unwrap().eval(&t, &t.rows[r]);
        assert_eq!(v("f.ev_fcf", 0), Some(Val::Num(20.0)));
        assert_eq!(v("f.ev_gross_profit", 0), Some(Val::Num(3.0)));
        assert_eq!(v("f.price_wc", 0), Some(Val::Num(2.5)));
        assert_eq!(v("f.earnings_yield", 0), Some(Val::Num(20.0)));
        assert_eq!(v("f.buyback_yield", 0), Some(Val::Num(2.0)));
        assert_eq!(v("f.ebitda_per_employee_fy", 0), Some(Val::Num(10.0)));
        // A negative free cash flow, gross profit or working capital has no ratio; a loss has a negative yield; no
        // employees, no per-employee value.
        assert_eq!(v("f.ev_fcf", 1), None);
        assert_eq!(v("f.price_wc", 1), None);
        assert!(matches!(v("f.earnings_yield", 1), Some(Val::Num(y)) if y < 0.0));
        assert_eq!(v("f.ebitda_per_employee_fy", 1), None);
        let ids: Vec<String> = crate::screener::fields::catalog(&t).into_iter().map(|f| f.id).collect();
        assert!(ids.contains(&"f.ev_fcf".to_string()) && ids.contains(&"f.ebitda_per_employee_fy".to_string()));
        assert!(!ids.contains(&"f.total_assets_per_employee_fy".to_string()));
    }

    #[test]
    fn state_of_the_same_day_is_used_as_is_and_old_state_is_dropped() {
        let t = table(Some(state((2026, 9, 29))));
        let ema = Field::parse("EMA50").unwrap();
        assert_eq!(ema.eval(&t, &t.rows[0]), Some(Val::Num(9.0)));
        let t = table(Some(state((2026, 9, 25))));
        assert_eq!(ema.eval(&t, &t.rows[0]), None);
    }

    #[test]
    fn text_sets_and_percent_bands() {
        let t = table(Some(state((2026, 9, 28))));
        let sectors = Operand::List(vec![Operand::Text("Energy".into()), Operand::Text("Tech".into())]);
        let r = run(&t, &req(vec![clause("sector", Op::InRange, sectors)], None)).unwrap();
        assert_eq!(tickers(&r), vec!["BBB"]);
        // close within 100%..103% of EMA50 (the reference app `in_range%`).
        let band = Operand::List(vec![Operand::Text("EMA50".into()), Operand::Num(1.0), Operand::Num(1.2)]);
        let r = run(&t, &req(vec![clause("close", Op::InRangePct, band)], None)).unwrap();
        assert_eq!(tickers(&r), vec!["AAA"]);
        let r = run(&t, &req(vec![clause("close", Op::InRange, Operand::List(vec![Operand::Num(3.0), Operand::Num(12.0)]))], None)).unwrap();
        assert_eq!(tickers(&r), vec!["AAA", "BBB"]);
    }

    #[test]
    fn text_values_are_distinct_and_sorted() {
        let t = table(Some(state((2026, 9, 28))));
        assert_eq!(crate::screener::fields::text_values(&t, "sector").unwrap(), vec!["Energy", "Finance"]);
        assert!(crate::screener::fields::text_values(&t, "close").is_err());
    }

    #[test]
    fn nulls_sort_last_both_ways() {
        let t = table(Some(state((2026, 9, 28))));
        for order in [SortOrder::Asc, SortOrder::Desc] {
            let r = run(&t, &req(vec![], Some(("EMA50", order)))).unwrap();
            assert_eq!(*tickers(&r).last().unwrap(), "CCC");
        }
    }

    #[test]
    fn unknown_fields_are_errors() {
        let t = table(None);
        assert!(run(&t, &req(vec![clause("nope", Op::Greater, Operand::Num(1.0))], None)).is_err());
    }

    /// Live: the whole market through the gateway, then a scan.
    /// `cargo test screener_live -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn screener_live_market_scan() {
        let t0 = std::time::Instant::now();
        let rows = crate::data::market_rest::fetch_market_snapshot().await.unwrap();
        let fetched = t0.elapsed();
        let n = rows.len();
        let t1 = std::time::Instant::now();
        let t = Table::build(1, rows, Arc::new(Vec::new()), None);
        let built = t1.elapsed();
        let t2 = std::time::Instant::now();
        let r = run(&t, &req(vec![clause("close", Op::EGreater, Operand::Num(5.0))], Some(("volume", SortOrder::Desc)))).unwrap();
        let scanned = t2.elapsed();
        println!("rows {n} fetch {fetched:?} build {built:?} scan {scanned:?} matches {} top {:?}", r.total_count, tickers(&r).iter().take(5).collect::<Vec<_>>());
        assert!(n > 5000);
    }
}

#[cfg(test)]
mod live_step {
    use super::*;
    use crate::screener::fields::Field;
    use crate::screener::state::StateFile;
    use std::sync::Arc;

    /// Env SCREENER_STATE: a state file path, or "gateway" for the live
    /// `/screener/v1/state` (the app's own fetch).
    pub(super) async fn load_state() -> StateFile {
        let src = std::env::var("SCREENER_STATE").unwrap();
        if src == "gateway" {
            return crate::screener::state::fetch(None, None).await.unwrap().expect("gateway serves the state");
        }
        serde_json::from_slice(&std::fs::read(src).unwrap()).unwrap()
    }

    /// Live step check: a state file built at D-1 (env SCREENER_STATE) plus the
    /// live snapshot of D, evaluated for the tickers in env SCREENER_TICKERS;
    /// writes a CSV to env SCREENER_OUT for .tmp/screener/code/check_state.py.
    #[tokio::test]
    #[ignore]
    async fn screener_live_step_csv() {
        let state: StateFile =
            load_state().await;
        let tickers: Vec<String> =
            std::env::var("SCREENER_TICKERS").unwrap().split(',').map(|s| s.to_string()).collect();
        let rows = crate::data::market_rest::fetch_market_snapshot().await.unwrap();
        let t = Table::build(1, rows, Arc::new(Vec::new()), Some(Arc::new(state)));
        let ids: Vec<&str> = crate::screener::fields::catalog(&t)
            .iter()
            .filter(|f| f.kind == "number")
            .map(|f| Box::leak(f.id.clone().into_boxed_str()) as &str)
            .collect();
        let fields: Vec<Field> = ids.iter().map(|i| Field::parse(i).unwrap()).collect();
        let mut out = format!("ticker,join,{}\n", ids.join(","));
        for row in t.rows.iter().filter(|r| tickers.contains(&r.m.ticker)) {
            let vals: Vec<String> = fields
                .iter()
                .map(|f| match f.eval(&t, row) {
                    Some(crate::screener::fields::Val::Num(n)) => format!("{n}"),
                    _ => String::new(),
                })
                .collect();
            out.push_str(&format!("{},{:?},{}\n", row.m.ticker, row.join, vals.join(",")));
        }
        std::fs::write(std::env::var("SCREENER_OUT").unwrap(), out).unwrap();
    }
}

#[cfg(test)]
mod live_popular {
    use super::live_step::load_state;
    use super::*;
    use std::sync::Arc;

    /// The reference app popular screen "Most capitalized" (market cap >= 10 B, sorted by
    /// market cap) on the live table + a state file (env SCREENER_STATE);
    /// tickers to env SCREENER_OUT.
    #[tokio::test]
    #[ignore]
    async fn screener_live_most_capitalized() {
        let state = load_state().await;
        let rows = crate::data::market_rest::fetch_market_snapshot().await.unwrap();
        let t = Table::build(1, rows, Arc::new(Vec::new()), Some(Arc::new(state)));
        let req = ScanRequest {
            columns: vec!["close".into(), "market_cap_basic".into()],
            filter: vec![Clause {
                left: "market_cap_basic".into(),
                operation: Op::EGreater,
                right: Operand::Num(1e10),
            }],
            sort: Some(SortSpec { sort_by: "market_cap_basic".into(), sort_order: SortOrder::Desc }),
            range: (0, 100000),
            tickers: None,
        };
        let t0 = std::time::Instant::now();
        let r = run(&t, &req).unwrap();
        println!("matches {} in {:?}", r.total_count, t0.elapsed());
        let list: Vec<String> = r.rows.into_iter().map(|r| r.s).collect();
        std::fs::write(std::env::var("SCREENER_OUT").unwrap(), list.join("\n")).unwrap();
    }
}
