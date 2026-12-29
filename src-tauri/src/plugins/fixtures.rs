//! The Plugin API's reference messages (plugins/fixtures, one file per method), for the tests that read them with the
//! app's own readers.
use serde_json::{json, Value};

pub fn fixture(name: &str) -> Value {
    let path = format!("{}/../plugins/fixtures/{name}.json", env!("CARGO_MANIFEST_DIR"));
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("{path}: {e}"))
}

pub fn cases(f: &Value) -> &Vec<Value> {
    f["cases"].as_array().expect("cases")
}

pub fn case<'a>(f: &'a Value, name: &str) -> &'a Value {
    cases(f).iter().find(|c| c["name"] == name).unwrap_or_else(|| panic!("no case {name}"))
}

/// What a case sends: a request's or a notification's params.
pub fn sent(c: &Value) -> Value {
    c.get("request").or_else(|| c.get("message")).map(|m| m["params"].clone()).expect("a request or a message")
}

/// A request's result; none when the case answers an error.
pub fn answered(c: &Value) -> Option<Value> {
    c["answer"].get("result").cloned()
}

/// Numbers as the wire means them: 100 and 100.0 are one value.
pub fn normal(v: &Value) -> Value {
    match v {
        Value::Number(n) => json!(n.as_f64()),
        Value::Array(a) => Value::Array(a.iter().map(normal).collect()),
        Value::Object(o) => Value::Object(o.iter().map(|(k, v)| (k.clone(), normal(v))).collect()),
        other => other.clone(),
    }
}
