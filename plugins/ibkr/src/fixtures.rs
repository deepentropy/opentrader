/*
 * The Plugin API's reference messages (plugins/fixtures, one file per method) against the plugin's side of the wire:
 * what the plugin writes is a fixture as it stands, field for field (a field left out stays out, a null stays a null),
 * and what the app writes reads here. The shapes are the app's own (src-tauri/crates/plugin-api), which checks them
 * against the same files.
 */
use crate::ib::Ibkr;
use crate::rpc::{self, Out};
use crate::state::{ExecRow, OrdRow, PosRow, Tables};
use crate::wire::*;
use ibapi::orders::{OcaType, OrderState, TimeInForce};
use opentrader_plugin_api::fixtures::{answered, case, cases, fixture, normal, rewritten, sent};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};

/// `T` writes `v` as it stands.
fn writes<T: DeserializeOwned + Serialize>(v: &Value) {
    assert_eq!(normal(&rewritten::<T>(v)), normal(v));
}

fn order(key: &str, order_id: i32, ticker: &str, contract_id: i32, side: Side, order_type: OrderType, price: f64, status: OrderStatus) -> OrdRow {
    let (limit, stop) = match order_type {
        OrderType::Market => (None, None),
        OrderType::Stop => (None, Some(price)),
        _ => (Some(price), None),
    };
    OrdRow {
        key: key.into(),
        order_id,
        perm_id: 0,
        client_id: 17,
        parent_id: 0,
        parent_perm: 0,
        oca_group: String::new(),
        oca_type: OcaType::None,
        account: "DU1234567".into(),
        contract_id,
        ticker: ticker.into(),
        side,
        order_type,
        qty: 100.0,
        filled: 0.0,
        limit,
        stop,
        avg_fill: None,
        status,
        tif: TimeInForce::GoodTillCanceled,
        outside_rth: false,
        exchange: "SMART".into(),
        message: None,
        mine: true,
        detached: false,
        updated_ms: 1_730_600_000_000.0 + order_id as f64 * 1000.0,
    }
}

/// An account with a position protected by its two exits, a working bracket, a rejected order and a fill.
fn tables() -> Tables {
    let mut t = Tables::default();
    t.connected = true;
    t.accounts = vec!["DU1234567".into(), "DU7654321".into()];
    t.account = Some("DU1234567".into());
    for (key, value) in [("NetLiquidation", "100250.5"), ("TotalCashValue", "81300"), ("InitMarginReq", "4737.5"), ("AvailableFunds", "95513"), ("BuyingPower", "382052"), ("Cushion", "0.9527"), ("DayTradesRemaining", "-1")] {
        t.values.insert((key.into(), "USD".into()), value.into());
    }
    t.pnl = (Some(12.5), Some(250.5));
    t.positions.insert(265598, PosRow { contract_id: 265598, ticker: "AAPL".into(), qty: 100.0, avg_price: 187.0, last: Some(189.5), unrealized: Some(250.0), realized: None });
    t.positions.insert(272093, PosRow { contract_id: 272093, ticker: "MSFT".into(), qty: -50.0, avg_price: 410.0, last: None, unrealized: None, realized: Some(12.5) });
    let exit = |key: &str, id: i32, order_type, price| OrdRow { oca_group: "OT-EXIT-265598-1730600000000".into(), oca_type: OcaType::ReduceWithBlock, ..order(key, id, "AAPL", 265598, Side::Sell, order_type, price, OrderStatus::Working) };
    let leg = |key: &str, id: i32, order_type, price| OrdRow { parent_id: 3, status: OrderStatus::Inactive, ..order(key, id, "NVDA", 4815747, Side::Sell, order_type, price, OrderStatus::Inactive) };
    for r in [
        exit("17:1", 1, OrderType::Limit, 195.0),
        exit("17:2", 2, OrderType::Stop, 185.0),
        OrdRow { filled: 40.0, avg_fill: Some(131.9), tif: TimeInForce::Day, ..order("17:3", 3, "NVDA", 4815747, Side::Buy, OrderType::Limit, 132.0, OrderStatus::Working) },
        leg("17:4", 4, OrderType::Limit, 140.0),
        leg("17:5", 5, OrderType::Stop, 125.0),
        OrdRow { message: Some("Order rejected - reason: outside trading hours".into()), tif: TimeInForce::Day, ..order("17:6", 6, "MSFT", 272093, Side::Buy, OrderType::Market, 0.0, OrderStatus::Rejected) },
    ] {
        t.orders.insert(r.key.clone(), r);
    }
    let exec = Execution { id: "0000e0d5.1".into(), order_id: Some("17:3".into()), ticker: "NVDA".into(), side: Side::Buy, qty: 40.0, price: 131.9, time_ms: 1_730_600_003_500.0, commission: Some(1.0), realized_pnl: None };
    t.executions.insert(exec.id.clone(), ExecRow { exec, account: "DU1234567".into(), perm_id: 0 });
    t
}

#[test]
fn the_state_goes_out_as_the_fixture_has_it() {
    let f = fixture("broker.state");
    let ibkr = sent(case(&f, "as the Interactive Brokers plugin sends it"));
    assert_eq!(normal(&serde_json::to_value(tables().snapshot()).unwrap()), normal(&ibkr));
    // The same state is the answer of broker.getState.
    assert_eq!(answered(case(&fixture("broker.getState"), "as the Interactive Brokers plugin answers")), Some(ibkr));
    // The first state, before the broker is reached.
    let first = serde_json::to_value(Tables::default().snapshot()).unwrap();
    assert_eq!(normal(&first), normal(&sent(case(&f, "not connected, as the Interactive Brokers plugin sends it"))));
}

#[test]
fn events_and_instruments_go_out_as_the_fixtures_have_them() {
    let f = fixture("broker.event");
    for c in cases(&f).iter().filter(|c| c["name"].as_str().unwrap().contains("Interactive Brokers")) {
        writes::<BrokerEvent>(&sent(c));
    }
    let placed = order("17:7", 7, "AAPL", 265598, Side::Buy, OrderType::Market, 0.0, OrderStatus::Working).event("placed", None);
    assert_eq!(normal(&serde_json::to_value(placed).unwrap()), normal(&sent(case(&f, "a market order placed, as the Interactive Brokers plugin sends it"))));
    let f = fixture("broker.instrument");
    for c in cases(&f).iter().filter(|c| c["name"].as_str().unwrap().contains("Interactive Brokers")) {
        writes::<Instrument>(&answered(c).unwrap());
    }
    let routes = ["SMART".to_string(), "ARCA".to_string()];
    let stock = Instrument { qty_min: Some(1.0), qty_step: Some(1.0), point_value: Some(1.0), ticket_fields: Some([vec![crate::orders::routing_field(&routes)], crate::orders::ticket_fields()].concat()), ..Default::default() };
    assert_eq!(Some(normal(&serde_json::to_value(stock).unwrap())), answered(case(&f, "a stock with several venues, as the Interactive Brokers plugin answers")).as_ref().map(normal));
}

#[test]
fn a_preview_goes_out_as_the_fixture_has_it() {
    let f = fixture("broker.previewOrder");
    let state = OrderState {
        commission: Some(1.0),
        commission_currency: "USD".into(),
        initial_margin_before: Some(0.0),
        initial_margin_change: Some(262.38),
        initial_margin_after: Some(262.38),
        ..Default::default()
    };
    assert_eq!(Some(normal(&crate::orders::preview_of(&state, Vec::new()))), answered(case(&f, "as the Interactive Brokers plugin answers")).as_ref().map(normal));
}

#[test]
fn a_chart_quote_goes_out_as_the_fixture_has_it() {
    use ibapi::contracts::tick_types::TickType;
    use ibapi::market_data::realtime::{TickPrice, TickSize, TickTypes};
    let mut q = crate::datafeed::Live::new(chrono_tz::America::New_York, false);
    let price = |tick_type, price| TickTypes::Price(TickPrice { tick_type, price, ..Default::default() });
    for (tick, value) in [(TickType::Close, 99.0), (TickType::Open, 100.0), (TickType::High, 101.5), (TickType::Low, 99.5)] {
        q.apply(&price(tick, value), 999_970);
    }
    q.apply(&price(TickType::Last, 100.0), 999_980);
    q.apply(&TickTypes::Size(TickSize { tick_type: TickType::Volume, size: 500.0 }), 999_990);
    q.apply(&TickTypes::Size(TickSize { tick_type: TickType::Volume, size: 530.0 }), 999_995);
    q.apply(&price(TickType::Last, 101.0), 1_000_000);
    let sent_now = q.quote("AAPL", 1_000_000).unwrap();
    assert_eq!(normal(&sent_now), normal(&sent(case(&fixture("data.quote"), "as the Interactive Brokers plugin sends it"))));
}

/// What the app sends reads here. The plugin declares neither exit levels nor a confirmation id, so the app sends it
/// none; one that came would be read and left unused.
#[test]
fn what_the_app_sends_reads() {
    for method in ["broker.place", "broker.previewOrder"] {
        for c in cases(&fixture(method)) {
            rpc::params::<OrderTicket>(method, sent(c)).unwrap();
        }
    }

    let modify = |name: &str| rpc::params::<crate::ModifyParams>("broker.modify", sent(case(&fixture("broker.modify"), name))).unwrap();
    let m = modify("a partly filled order");
    assert_eq!((m.order_id.as_str(), m.ticket.filled_qty, m.ticket.qty, m.ticket.stop_loss), ("17:42", Some(40.0), 120.0, Some(185.0)));
    assert_eq!((m.ticket.duration.as_deref(), m.ticket.fields.get("outsideRth").map(String::as_str)), (Some("gtc"), Some("true")));
    assert_eq!(modify("nothing filled").ticket.filled_qty, Some(0.0));
    assert_eq!(modify("an app older than filledQty").ticket.filled_qty, None);

    let f = fixture("broker.cancel");
    assert_eq!(rpc::params::<crate::OrderParams>("broker.cancel", sent(case(&f, "a working order"))).unwrap().order_id, "8813");
    let f = fixture("broker.closePosition");
    let close = |name: &str| rpc::params::<crate::CloseParams>("broker.closePosition", sent(case(&f, name))).unwrap();
    assert_eq!((close("the whole position").position_id.as_str(), close("the whole position").qty, close("a part").qty), ("8812", None, Some(400.0)));
    let f = fixture("broker.setPositionBrackets");
    let brackets = |name: &str| rpc::params::<crate::BracketParams>("broker.setPositionBrackets", sent(case(&f, name))).unwrap();
    let b = brackets("a take profit, no stop loss");
    assert_eq!((b.position_id.as_str(), b.take_profit, b.stop_loss), ("8812", Some(1.09), None));
    // The plugin declares no exit levels: it reads them to refuse the request, which has no prices of its own.
    let b = brackets("exit levels");
    assert_eq!((b.take_profit, b.stop_loss, b.exit_levels.len()), (None, None, 2));
    assert!(brackets("no exit left").exit_levels.is_empty());

    let f = fixture("broker.resolveSymbol");
    let r = rpc::params::<crate::ResolveParams>("broker.resolveSymbol", sent(case(&f, "traded"))).unwrap();
    assert_eq!((r.symbol.as_str(), r.ticker.as_deref()), ("NASDAQ:AAPL", Some("AAPL")));
    let f = fixture("broker.selectAccount");
    assert_eq!(rpc::params::<crate::AccountParams>("broker.selectAccount", sent(case(&f, "another account"))).unwrap().account, "51234567");
    let f = fixture("broker.instrument");
    assert_eq!(rpc::params::<crate::InstrumentParams>("broker.instrument", sent(case(&f, "every field"))).unwrap().ticker, "NIFTY25NOVFUT");
    for method in ["broker.watchQuote", "broker.watchDepth", "data.subscribe", "data.watchTicks"] {
        for c in cases(&fixture(method)) {
            let tickers = rpc::params::<crate::WatchParams>(method, sent(c)).unwrap().tickers;
            assert_eq!(json!(tickers), sent(c)["tickers"]);
        }
    }
    for c in cases(&fixture("plugin.configure")) {
        let settings = rpc::params::<crate::ConfigureParams>("plugin.configure", sent(c)).unwrap().settings;
        assert_eq!(json!(settings), sent(c)["settings"]);
    }
    let f = fixture("plugin.promptAnswer");
    let answer = |name: &str| rpc::params::<crate::PromptAnswerParams>("plugin.promptAnswer", sent(case(&f, name))).unwrap();
    assert_eq!((answer("answered").id.as_str(), answer("answered").value.as_deref(), answer("cancelled").value), ("p1", Some("123456"), None));
    let f = fixture("data.search");
    assert_eq!(rpc::params::<crate::SearchParams>("data.search", sent(case(&f, "matches"))).unwrap().query, "eur");
    let f = fixture("data.symbolInfo");
    assert_eq!(rpc::params::<crate::TickerParams>("data.symbolInfo", sent(case(&f, "forex"))).unwrap().ticker, "EURUSD");
    let f = fixture("data.bars");
    let b = rpc::params::<crate::BarsParams>("data.bars", sent(case(&f, "bars with volume"))).unwrap();
    assert_eq!((b.ticker.as_str(), b.resolution.as_str(), b.from, b.to, b.count_back), ("EURUSD", "5", 1730000000.0, 1730600000.0, Some(2000.0)));
    let f = fixture("data.ticks");
    let ticks = |name: &str| rpc::params::<crate::TicksParams>("data.ticks", sent(case(&f, name))).unwrap();
    let t = ticks("the newest before a time");
    assert_eq!((t.ticker.as_str(), t.from, t.to, t.count_back), ("EURUSD", None, 1730600123456.0, Some(20000.0)));
    assert_eq!(ticks("the first from a time").from, Some(1730600100000.0));
}

/// Every request the app sends has its name here, but those the plugin leaves to the app's fallback, which it answers
/// as the protocol says: unknown method.
#[tokio::test]
async fn the_requests_are_known_by_their_fixture_names() {
    let (out, _queue) = Out::channel();
    let ib = Ibkr::new(out);
    let mut unknown = Vec::new();
    for m in fixture("methods")["methods"].as_array().unwrap().iter().filter(|m| m["from"] == "app" && m["kind"] == "request") {
        let method = m["method"].as_str().unwrap();
        if matches!(crate::request(&ib, method, Value::Null, None).await, Err(e) if e.code == rpc::UNKNOWN_METHOD) {
            unknown.push(method.to_string());
        }
    }
    assert_eq!(unknown, ["data.events"]);
}
