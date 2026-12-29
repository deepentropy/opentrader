/*
 * The Plugin API's reference messages (plugins/fixtures, one file per method) against the app's side of the wire:
 * what a plugin writes reads here without losing a field, and what the app writes is a fixture as it stands, field for
 * field (a field left out stays out, a null stays a null). A plugin checks the same files from its side
 * (plugins/ibkr/src/fixtures.rs), so a shape cannot change on one side alone.
 */
use super::broker::*;
use super::hub::{Hello, BUSY, UNKNOWN_METHOD, UNKNOWN_SYMBOL};
use super::manifest::Capability;
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;

fn fixture(name: &str) -> Value {
    let path = format!("{}/../../../plugins/fixtures/{name}.json", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{path}: {e}"))
}

fn cases(f: &Value) -> &Vec<Value> {
    f["cases"].as_array().expect("cases")
}

fn case<'a>(f: &'a Value, name: &str) -> &'a Value {
    cases(f).iter().find(|c| c["name"] == name).unwrap_or_else(|| panic!("no case {name}"))
}

/// What a case sends: a request's or a notification's params.
fn sent(c: &Value) -> Value {
    c.get("request").or_else(|| c.get("message")).map(|m| m["params"].clone()).expect("a request or a message")
}

/// A request's result; none when the case answers an error.
fn answered(c: &Value) -> Option<Value> {
    c["answer"].get("result").cloned()
}

/// Numbers as the wire means them: 100 and 100.0 are one value.
fn normal(v: &Value) -> Value {
    match v {
        Value::Number(n) => json!(n.as_f64()),
        Value::Array(a) => Value::Array(a.iter().map(normal).collect()),
        Value::Object(o) => Value::Object(o.iter().map(|(k, v)| (k.clone(), normal(v))).collect()),
        other => other.clone(),
    }
}

/// The fields of `whole` that `kept` lacks or holds another value for, as paths without the rows' numbers
/// (`orders[].fields`), each once.
fn lost(whole: &Value, kept: &Value) -> Vec<String> {
    fn walk(whole: &Value, kept: Option<&Value>, path: String, out: &mut BTreeSet<String>) {
        match (whole, kept) {
            (Value::Object(w), Some(Value::Object(k))) => {
                for (key, v) in w {
                    let at = if path.is_empty() { key.clone() } else { format!("{path}.{key}") };
                    walk(v, k.get(key), at, out);
                }
            }
            (Value::Array(w), Some(Value::Array(k))) if w.len() == k.len() => {
                for (i, v) in w.iter().enumerate() {
                    walk(v, k.get(i), format!("{path}[]"), out);
                }
            }
            (w, Some(k)) if normal(w) == normal(k) => {}
            _ => {
                out.insert(path);
            }
        }
    }
    let mut out = BTreeSet::new();
    walk(whole, Some(kept), String::new(), &mut out);
    out.into_iter().collect()
}

/// `v` read as `T` and written again: what the window gets of a plugin's message, what a plugin gets of the window's.
fn rewritten<T: DeserializeOwned + Serialize>(v: &Value) -> Value {
    let read: T = serde_json::from_value(v.clone()).unwrap_or_else(|e| panic!("{v}: {e}"));
    serde_json::to_value(read).unwrap()
}

const NONE: [&str; 0] = [];

#[test]
fn every_state_reads_whole() {
    let f = fixture("broker.state");
    let broken = |name: &str| lost(&sent(case(&f, name)), &rewritten::<BrokerState>(&sent(case(&f, name))));
    for c in cases(&f).iter().filter(|c| c["name"] != "broker pages") {
        assert_eq!(lost(&sent(c), &rewritten::<BrokerState>(&sent(c))), NONE, "{}", c["name"]);
    }
    // A page that doesn't read is left out, the others stay.
    assert_eq!(broken("broker pages"), ["pages"]);
    let pages = rewritten::<BrokerState>(&sent(case(&f, "broker pages")))["pages"].clone();
    assert_eq!(pages.as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap()).collect::<Vec<_>>(), ["holdings", "funds"]);
    let asked = answered(case(&fixture("broker.getState"), "as the Interactive Brokers plugin answers")).unwrap();
    assert_eq!(lost(&asked, &rewritten::<BrokerState>(&asked)), NONE);
}

/// The window gets every field of a state, the plugin's own or not. What it gets that the Interactive Brokers plugin
/// does not send is each field the plugin's copy of the shapes lacks or leaves out when it has nothing to say.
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
    for method in ["broker.place", "broker.previewOrder"] {
        for c in cases(&fixture(method)) {
            assert_eq!(normal(&rewritten::<OrderTicket>(&sent(c))), normal(&sent(c)), "{}", c["name"]);
        }
    }
    // `broker.modify` is the ticket with the order's id.
    for c in cases(&fixture("broker.modify")) {
        let mut params = rewritten::<OrderTicket>(&sent(c));
        params["orderId"] = sent(c)["orderId"].clone();
        assert_eq!(normal(&params), normal(&sent(c)), "{}", c["name"]);
    }
    let levels = sent(case(&fixture("broker.setPositionBrackets"), "exit levels"))["exitLevels"].clone();
    assert_eq!(normal(&rewritten::<Vec<ExitLevel>>(&levels)), normal(&levels));
}

#[test]
fn the_hello_reads() {
    let f = fixture("hello");
    let hello = |name: &str| serde_json::from_value::<Hello>(sent(case(&f, name))).unwrap();
    assert_eq!(hello("accepted"), Hello { plugin: "example".into(), version: "1.0.0".into(), api: 3 });
    assert_eq!(hello("without a version"), Hello { plugin: "example".into(), version: String::new(), api: 1 });
}

#[test]
fn the_error_codes_are_the_fixtures() {
    let f = fixture("errors");
    let code = |name: &str| f["errors"].as_array().unwrap().iter().find(|e| e["name"] == name).unwrap_or_else(|| panic!("no error {name}"))["code"].as_i64().unwrap();
    assert_eq!(UNKNOWN_METHOD, code("unknown method"));
    assert_eq!(UNKNOWN_SYMBOL, code("unknown symbol"));
    assert_eq!(BUSY, code("busy"));
}

/// A plugin is asked and heard only on the methods of what it provides: each method's capability is its fixture's.
#[test]
fn each_method_needs_what_its_fixture_says() {
    let f = fixture("methods");
    for m in f["methods"].as_array().unwrap() {
        let method = m["method"].as_str().unwrap();
        let provides: Option<Capability> = serde_json::from_value(m["provides"].clone()).unwrap();
        assert_eq!(Capability::of_method(method), provides, "{method}");
        // Each method but the bare ones has its file of cases.
        assert_eq!(fixture(method)["method"], method);
        assert_eq!((fixture(method)["from"].clone(), fixture(method)["kind"].clone()), (m["from"].clone(), m["kind"].clone()), "{method}");
    }
}
