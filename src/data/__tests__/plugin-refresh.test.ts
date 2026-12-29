import { beforeEach, describe, expect, it, vi } from "vitest";

// What the window keeps of the plugins' symbols, each call written down in order.
const calls: string[] = [];
let wereUnknown = false;
let sessionsChanged = false;
const scope = (which?: (s: string) => boolean) => (which ? (which("NSE:TCS") ? "NSE" : "other") : "all");

const listeners: Record<string, (e: { payload: unknown }) => void> = {};
const stopped: string[] = [];
const listen = (name: string) => (fn: (e: { payload: unknown }) => void) => {
  listeners[name] = fn;
  return Promise.resolve(() => void stopped.push(name));
};
vi.mock("../../bindings", () => ({
  commands: {},
  events: { pluginsChanged: { listen: listen("plugins") }, pluginSymbolInfoChanged: { listen: listen("symbolInfo") } },
}));
vi.mock("../app-events", () => ({ emitAppEvent: (name: string) => void calls.push(`event ${name}`) }));
vi.mock("../connection", () => ({ wakeRetries: () => void calls.push("wake") }));
vi.mock("../datafeed", () => ({ forgetTickerInfo: (which?: (s: string) => boolean) => void calls.push(`info ${scope(which)}`) }));
vi.mock("../plugin-exchanges", () => ({ servedExchanges: () => Promise.resolve(new Set<string>()) }));
vi.mock("../unknown-symbols", () => ({
  forgetUnknownSymbols: (which?: (s: string) => boolean) => {
    calls.push(`unknown ${scope(which)}`);
    return wereUnknown;
  },
}));
vi.mock("../session/symbol-sessions", () => ({
  refreshPluginSessions: (which?: (s: string) => boolean) => {
    calls.push(`sessions ${scope(which)}`);
    return Promise.resolve(sessionsChanged);
  },
  recoverPluginSymbols: (_served: unknown, _onRecovered: unknown, which?: (s: string) => boolean) => {
    calls.push(`recover ${scope(which)}`);
    return Promise.resolve();
  },
}));

const { startPluginRefresh } = await import("../plugin-refresh");
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("what a window reads again when the data plugins change", () => {
  beforeEach(() => {
    calls.length = 0;
    stopped.length = 0;
    wereUnknown = false;
    sessionsChanged = false;
  });

  it("plugins changed: everything is asked again, and the charts load again only when a session changed", async () => {
    startPluginRefresh();
    listeners.plugins({ payload: null });
    await settle();
    expect(calls).toEqual(["unknown all", "info all", "wake", "sessions all", "recover all"]);

    calls.length = 0;
    sessionsChanged = true;
    listeners.plugins({ payload: null });
    await settle();
    expect(calls[calls.length - 1]).toBe("event chart-reload-data");
  });

  it("a plugin reloaded its symbols: those alone are forgotten, no retry is woken", async () => {
    startPluginRefresh();
    listeners.symbolInfo({ payload: { exchanges: ["NSE"], symbols: null } });
    await settle();
    expect(calls).toEqual(["unknown NSE", "info NSE", "sessions NSE", "recover NSE"]);
  });

  it("a symbol the plugin answered unknown loads again at once", async () => {
    startPluginRefresh();
    wereUnknown = true;
    listeners.symbolInfo({ payload: { exchanges: [], symbols: ["BSE:INFY"] } });
    expect(calls).toEqual(["unknown other", "info other", "event chart-reload-data", "sessions other", "recover other"]);
  });

  it("the stop ends both listeners", async () => {
    startPluginRefresh()();
    await settle();
    expect(stopped.sort()).toEqual(["plugins", "symbolInfo"]);
  });
});
