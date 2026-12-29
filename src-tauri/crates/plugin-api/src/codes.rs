//! The error codes of an answer (plugins/PROTOCOL.md, "Requests"): JSON-RPC's own, and the Plugin API's.

/// The line is not JSON.
pub const PARSE_ERROR: i64 = -32700;
/// The method is not served. The app does without an optional request (`broker.getState`, `data.events`…).
pub const UNKNOWN_METHOD: i64 = -32601;
/// The request's params do not read.
pub const BAD_PARAMS: i64 = -32602;
/// Anything else: the message is shown to the user.
pub const FAILED: i64 = -32000;
/// The app's answer to a `hello` it refuses, before it closes the connection.
pub const REFUSED: i64 = -32001;
/// A symbol the plugin doesn't know (an expired contract, a renamed ticker).
pub const UNKNOWN_SYMBOL: i64 = -32004;
/// The plugin's source is busy (rate limited): the app asks again later.
pub const BUSY: i64 = -32005;
