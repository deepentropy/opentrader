/*
 * The Plugin API's wire (plugins/PROTOCOL.md): the shapes of its messages, its error codes and its method names, one
 * definition for the app and for the plugins written in Rust. A plugin takes it by path from a checkout of this
 * repository, so it holds only what the wire needs: serde, no runtime and none of the app's crates.
 *
 * plugins/fixtures holds the same messages as files, one per method: the reference for the plugins in other languages,
 * and what the tests of both sides read (`fixtures`).
 */
pub mod broker;
pub mod codes;
#[cfg(any(test, feature = "fixtures"))]
pub mod fixtures;
pub mod methods;

#[cfg(test)]
mod tests;
