//! The method names (plugins/PROTOCOL.md). Requests have an answer, notifications none.

// Always available.
/// plugin → app, request: the first message of a connection.
pub const HELLO: &str = "hello";
/// plugin → app, request.
pub const PING: &str = "ping";
/// plugin → app, notification.
pub const LOG: &str = "log";
/// app → plugin, notification.
pub const PLUGIN_CONFIGURE: &str = "plugin.configure";
/// plugin → app, notification.
pub const PLUGIN_PROMPT: &str = "plugin.prompt";
/// app → plugin, notification.
pub const PLUGIN_PROMPT_ANSWER: &str = "plugin.promptAnswer";
/// plugin → app, notification.
pub const PLUGIN_PROMPT_DONE: &str = "plugin.promptDone";
/// plugin → app, notification.
pub const PLUGIN_TOAST: &str = "plugin.toast";
/// app → plugin, notification.
pub const PLUGIN_CLOCK: &str = "plugin.clock";

// Data plugins. App → plugin, requests.
pub const DATA_SEARCH: &str = "data.search";
pub const DATA_SYMBOL_INFO: &str = "data.symbolInfo";
pub const DATA_BARS: &str = "data.bars";
pub const DATA_TICKS: &str = "data.ticks";
pub const DATA_EVENTS: &str = "data.events";
// App → plugin, notifications.
pub const DATA_SUBSCRIBE: &str = "data.subscribe";
pub const DATA_WATCH_TICKS: &str = "data.watchTicks";
// Plugin → app, notifications.
pub const DATA_SERVER_TIME: &str = "data.serverTime";
pub const DATA_SYMBOL_INFO_CHANGED: &str = "data.symbolInfoChanged";
pub const DATA_QUOTE: &str = "data.quote";
pub const DATA_TICK: &str = "data.tick";
pub const DATA_WATCHLISTS: &str = "data.watchlists";
pub const DATA_SCRIPTS: &str = "data.scripts";
pub const DATA_EVENTS_CHANGED: &str = "data.eventsChanged";

// Broker plugins. App → plugin, requests.
pub const BROKER_GET_STATE: &str = "broker.getState";
pub const BROKER_RESOLVE_SYMBOL: &str = "broker.resolveSymbol";
pub const BROKER_INSTRUMENT: &str = "broker.instrument";
pub const BROKER_SELECT_ACCOUNT: &str = "broker.selectAccount";
pub const BROKER_PLACE: &str = "broker.place";
pub const BROKER_PREVIEW_ORDER: &str = "broker.previewOrder";
pub const BROKER_MODIFY: &str = "broker.modify";
pub const BROKER_CANCEL: &str = "broker.cancel";
pub const BROKER_CLOSE_POSITION: &str = "broker.closePosition";
pub const BROKER_SET_POSITION_BRACKETS: &str = "broker.setPositionBrackets";
// App → plugin, notifications.
pub const BROKER_WATCH_QUOTE: &str = "broker.watchQuote";
pub const BROKER_WATCH_DEPTH: &str = "broker.watchDepth";
// Plugin → app, notifications.
pub const BROKER_STATE: &str = "broker.state";
pub const BROKER_EVENT: &str = "broker.event";
pub const BROKER_NOTICE: &str = "broker.notice";
pub const BROKER_QUOTE: &str = "broker.quote";
pub const BROKER_DEPTH: &str = "broker.depth";
