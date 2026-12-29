//! The reference messages (plugins/fixtures, one file per method), for the tests that check a side of the wire against
//! them: read with that side's readers, or compared with what it writes.
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::BTreeSet;

/// The file of a method (`"broker.place"`), or `"errors"`, `"methods"`.
pub fn fixture(name: &str) -> Value {
    let path = format!("{}/../../../plugins/fixtures/{name}.json", env!("CARGO_MANIFEST_DIR"));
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

/// The fields of `whole` that `kept` lacks or holds another value for, as paths without the rows' numbers
/// (`orders[].fields`), each once.
pub fn lost(whole: &Value, kept: &Value) -> Vec<String> {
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

/// `v` read as `T` and written again.
pub fn rewritten<T: DeserializeOwned + Serialize>(v: &Value) -> Value {
    let read: T = serde_json::from_value(v.clone()).unwrap_or_else(|e| panic!("{v}: {e}"));
    serde_json::to_value(read).unwrap()
}
