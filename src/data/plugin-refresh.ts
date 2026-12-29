/*
 * What a window reads again when the data plugins change: the symbols answered unknown, the symbols' descriptions and
 * sessions, the requests waiting to retry, and the charts whose symbol is now described otherwise. Each window of the
 * desktop app listens (started by the window, see window/shell/app-hosts.ts).
 */
import { events } from "../bindings";
import { emitAppEvent } from "./app-events";
import { wakeRetries } from "./connection";
import { forgetTickerInfo } from "./datafeed";
import { affects, type Affects } from "./plugin-events";
import { servedExchanges } from "./plugin-exchanges";
import { recoverPluginSymbols, refreshPluginSessions } from "./session/symbol-sessions";
import { forgetUnknownSymbols } from "./unknown-symbols";

const reloadCharts = () => emitAppEvent("chart-reload-data");

/** A data plugin that connects again may describe its symbols otherwise (an update: #340's bar grid): the window
 *  reads their sessions again and reloads its charts when one changed. The requests waiting for a plugin that was
 *  not connected yet (restored charts and watchlists at start, #371) are asked again at once, and the symbols asked
 *  for before their plugin served them are read from it (#409). */
function refreshAfterPluginsChanged(): void {
  forgetUnknownSymbols();
  forgetTickerInfo();
  wakeRetries();
  void refreshPluginSessions().then((changed) => changed && reloadCharts());
  void recoverPluginSymbols(servedExchanges, reloadCharts);
}

/** A data plugin reloaded its reference data (#400): the window forgets what it kept of those symbols alone. */
function refreshAfterSymbolInfoChanged(which: Affects): void {
  const wereUnknown = forgetUnknownSymbols(which);
  forgetTickerInfo(which);
  // A chart of a symbol the plugin answered unknown (it was waiting for its login, #423) failed to load: it loads
  // again now that the plugin knows it.
  if (wereUnknown) reloadCharts();
  void refreshPluginSessions(which).then((changed) => changed && reloadCharts());
  void recoverPluginSymbols(servedExchanges, reloadCharts, which);
}

/** Starts listening to the plugins' changes (the desktop app); returns the stop. */
export function startPluginRefresh(): () => void {
  const stops = [
    events.pluginsChanged.listen(() => refreshAfterPluginsChanged()),
    events.pluginSymbolInfoChanged.listen(({ payload }) => refreshAfterSymbolInfoChanged(affects(payload))),
  ];
  return () => stops.forEach((stop) => void stop.then((f) => f()));
}
