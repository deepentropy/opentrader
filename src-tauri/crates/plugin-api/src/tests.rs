//! The shapes, the error codes and the method names against the reference messages (plugins/fixtures). The app's tests
//! build with `window`, a plugin's without: each form of what is written has its tests here.
use crate::broker::*;
use crate::fixtures::{answered, case, cases, fixture, lost, normal, rewritten, sent};
use crate::{codes, methods};

const NONE: [&str; 0] = [];

#[test]
fn every_state_reads_whole() {
    let f = fixture("broker.state");
    for c in cases(&f).iter().filter(|c| c["name"] != "broker pages") {
        assert_eq!(lost(&sent(c), &rewritten::<BrokerState>(&sent(c))), NONE, "{}", c["name"]);
    }
    // A page that doesn't read is left out, the others stay.
    let pages = sent(case(&f, "broker pages"));
    assert_eq!(lost(&pages, &rewritten::<BrokerState>(&pages)), ["pages"]);
    let kept = rewritten::<BrokerState>(&pages)["pages"].clone();
    assert_eq!(kept.as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap()).collect::<Vec<_>>(), ["holdings", "funds"]);
    let asked = answered(case(&fixture("broker.getState"), "as the Interactive Brokers plugin answers")).unwrap();
    assert_eq!(lost(&asked, &rewritten::<BrokerState>(&asked)), NONE);
}

#[test]
fn events_instruments_and_previews_read_whole() {
    for c in cases(&fixture("broker.event")) {
        assert_eq!(lost(&sent(c), &rewritten::<BrokerEvent>(&sent(c))), NONE, "{}", c["name"]);
    }
    for a in cases(&fixture("broker.instrument")).iter().filter_map(answered) {
        assert_eq!(lost(&a, &rewritten::<Instrument>(&a)), NONE, "{a}");
    }
    for a in cases(&fixture("broker.previewOrder")).iter().filter_map(answered) {
        assert_eq!(lost(&a, &rewritten::<OrderPreview>(&a)), NONE, "{a}");
    }
}

/// The order ticket goes out as the window gave it: the fixtures' orders are what the app writes, as they stand.
#[test]
fn orders_go_out_as_the_fixtures_have_them() {
    for method in [methods::BROKER_PLACE, methods::BROKER_PREVIEW_ORDER] {
        for c in cases(&fixture(method)) {
            assert_eq!(normal(&rewritten::<OrderTicket>(&sent(c))), normal(&sent(c)), "{}", c["name"]);
        }
    }
    // `broker.modify` is the ticket with the order's id.
    for c in cases(&fixture(methods::BROKER_MODIFY)) {
        let mut params = rewritten::<OrderTicket>(&sent(c));
        params["orderId"] = sent(c)["orderId"].clone();
        assert_eq!(normal(&params), normal(&sent(c)), "{}", c["name"]);
    }
    let levels = sent(case(&fixture(methods::BROKER_SET_POSITION_BRACKETS), "exit levels"))["exitLevels"].clone();
    assert_eq!(normal(&rewritten::<Vec<ExitLevel>>(&levels)), normal(&levels));
}

/// The window gets every field of a state. What it gets that the Interactive Brokers plugin does not send is each
/// field a plugin leaves out when it has nothing to say.
#[cfg(feature = "window")]
#[test]
fn the_window_gets_these_fields_the_ibkr_plugin_does_not_send() {
    let state = sent(case(&fixture("broker.state"), "as the Interactive Brokers plugin sends it"));
    assert_eq!(
        lost(&rewritten::<BrokerState>(&state), &state),
        [
            "capabilities.durations[].default",
            "capabilities.durations[].orderTypes",
            "capabilities.exitLevels",
            "capabilities.maxExitLevels",
            "capabilities.stopLimitOrdersBothSides",
            "capabilities.stopOrdersBothSides",
            "capabilities.strictLimitPrice",
            "capabilities.ticketFields[].default",
            "capabilities.ticketFields[].exit",
            "capabilities.ticketFields[].options",
            "capabilities.ticketFields[].orderTypes",
            "orders[].exitLevels",
            "orders[].fields",
            "pages",
            "positions[].exitLevels",
        ]
    );
    let f = fixture("broker.event");
    let placed = sent(case(&f, "a market order placed, as the Interactive Brokers plugin sends it"));
    assert_eq!(lost(&rewritten::<BrokerEvent>(&placed), &placed), ["message"]);
    let f = fixture("broker.instrument");
    let future = answered(case(&f, "a future with one venue, as the Interactive Brokers plugin answers")).unwrap();
    assert_eq!(lost(&rewritten::<Instrument>(&future), &future), ["durations", "marginRate", "qtyMax", "ticketFields"]);
    let stock = answered(case(&f, "a stock with several venues, as the Interactive Brokers plugin answers")).unwrap();
    assert_eq!(
        lost(&rewritten::<Instrument>(&stock), &stock),
        ["durations", "marginRate", "qtyMax", "ticketFields[].default", "ticketFields[].exit", "ticketFields[].options", "ticketFields[].orderTypes"]
    );
}

/// A plugin writes the messages of the Interactive Brokers plugin as they stand: nothing added for the fields it has
/// nothing to say on.
#[cfg(not(feature = "window"))]
#[test]
fn a_plugin_leaves_out_what_it_has_nothing_to_say_on() {
    let f = fixture("broker.state");
    for name in ["as the Interactive Brokers plugin sends it", "not connected, as the Interactive Brokers plugin sends it"] {
        let state = sent(case(&f, name));
        assert_eq!(normal(&rewritten::<BrokerState>(&state)), normal(&state), "{name}");
    }
    let ibkr = |c: &&serde_json::Value| c["name"].as_str().unwrap().contains("Interactive Brokers");
    for c in cases(&fixture("broker.event")).iter().filter(ibkr) {
        assert_eq!(normal(&rewritten::<BrokerEvent>(&sent(c))), normal(&sent(c)), "{}", c["name"]);
    }
    for c in cases(&fixture("broker.instrument")).iter().filter(ibkr) {
        let a = answered(c).unwrap();
        assert_eq!(normal(&rewritten::<Instrument>(&a)), normal(&a), "{}", c["name"]);
    }
}

#[test]
fn the_error_codes_are_the_fixtures() {
    let f = fixture("errors");
    let listed: Vec<(i64, &str)> = f["errors"].as_array().unwrap().iter().map(|e| (e["code"].as_i64().unwrap(), e["name"].as_str().unwrap())).collect();
    assert_eq!(
        listed,
        [
            (codes::PARSE_ERROR, "parse error"),
            (codes::UNKNOWN_METHOD, "unknown method"),
            (codes::BAD_PARAMS, "bad parameters"),
            (codes::FAILED, "failed"),
            (codes::REFUSED, "hello refused"),
            (codes::UNKNOWN_SYMBOL, "unknown symbol"),
            (codes::BUSY, "busy"),
        ]
    );
}

#[test]
fn the_method_names_are_the_fixtures() {
    use methods::*;
    let mut ours = vec![
        HELLO, PING, LOG, PLUGIN_CONFIGURE, PLUGIN_PROMPT, PLUGIN_PROMPT_ANSWER, PLUGIN_PROMPT_DONE, PLUGIN_TOAST, PLUGIN_CLOCK,
        DATA_SEARCH, DATA_SYMBOL_INFO, DATA_BARS, DATA_TICKS, DATA_EVENTS, DATA_SUBSCRIBE, DATA_WATCH_TICKS,
        DATA_SERVER_TIME, DATA_SYMBOL_INFO_CHANGED, DATA_QUOTE, DATA_TICK, DATA_WATCHLISTS, DATA_SCRIPTS, DATA_EVENTS_CHANGED,
        BROKER_GET_STATE, BROKER_RESOLVE_SYMBOL, BROKER_INSTRUMENT, BROKER_SELECT_ACCOUNT, BROKER_PLACE, BROKER_PREVIEW_ORDER,
        BROKER_MODIFY, BROKER_CANCEL, BROKER_CLOSE_POSITION, BROKER_SET_POSITION_BRACKETS, BROKER_WATCH_QUOTE, BROKER_WATCH_DEPTH,
        BROKER_STATE, BROKER_EVENT, BROKER_NOTICE, BROKER_QUOTE, BROKER_DEPTH,
    ];
    let f = fixture("methods");
    let mut theirs: Vec<&str> = f["methods"].as_array().unwrap().iter().map(|m| m["method"].as_str().unwrap()).collect();
    ours.sort_unstable();
    theirs.sort_unstable();
    assert_eq!(ours, theirs);
    // Each has its file of cases, which says the same of it.
    for m in f["methods"].as_array().unwrap() {
        let file = fixture(m["method"].as_str().unwrap());
        assert_eq!((&file["method"], &file["from"], &file["kind"]), (&m["method"], &m["from"], &m["kind"]));
    }
}
