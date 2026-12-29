//! The hub's and the manifest's side of the reference messages (plugins/fixtures): the hello a plugin sends and the
//! capability each method needs. The shapes themselves are checked where they are defined (`opentrader_plugin_api`).
use super::hub::Hello;
use super::manifest::Capability;
use opentrader_plugin_api::fixtures::{case, fixture, sent};

#[test]
fn the_hello_reads() {
    let f = fixture("hello");
    let hello = |name: &str| serde_json::from_value::<Hello>(sent(case(&f, name))).unwrap();
    assert_eq!(hello("accepted"), Hello { plugin: "example".into(), version: "1.0.0".into(), api: 3 });
    assert_eq!(hello("without a version"), Hello { plugin: "example".into(), version: String::new(), api: 1 });
}

/// A plugin is asked and heard only on the methods of what it provides: each method's capability is its fixture's.
#[test]
fn each_method_needs_what_its_fixture_says() {
    for m in fixture("methods")["methods"].as_array().unwrap() {
        let method = m["method"].as_str().unwrap();
        let provides: Option<Capability> = serde_json::from_value(m["provides"].clone()).unwrap();
        assert_eq!(Capability::of_method(method), provides, "{method}");
    }
}
