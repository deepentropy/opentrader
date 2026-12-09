import { describe, expect, it } from "vitest";
import { addsToCloud, combineRaw, fromCloud, isSynced, toCloud } from "../keys";

/**
 * The saved keys that stay on their computer, by reason. A key the code saves is either carried by account sync
 * (keys.ts) or listed here: a new key is put on one side or the other on purpose.
 */
const STAYS: Record<string, string[]> = {
  "sign-in, sync and statistics of this computer": [
    "ot:community:token", "ot:sync:device", "ot:sync:enabled", "ot:sync:state", "ot:analytics-enabled", "ot:analytics-id", "ot:analytics-ip-consent",
    "ot:web-client", "ot:_migrated:v1",
  ],
  "windows, tabs and what they show": [
    "ot:tabs:", "ot:active-tab:", "ot:detach:", "ot:closed-stack", "ot:shell", "ot:tab-link", "ot:link-groups", "ot:replay-link", "ot:layout-sync",
    "ot:oakscript:currentScript", "ot:oakscript:detachedWindow", "ot:journal:active", "ot:journal:open", "ot:screener:shown:v1", "ot:screener:type:v1",
    "ot:screener:kind:v1", "ot:screener:draft:v1", "ot:screener:draft-etf:v1", "ot:screener:script:v1", "ot:community:draft",
  ],
  "panel places, sizes and views": [
    "ot:rail:width", "ot:rail:detailHeight", "ot:rail:detailCollapsed", "ot:right-rail:layout", "ot:watchlist:col-widths", "ot:drawing-panel-visible",
    "ot:drawing-toolbar-pos", "ot:favorite-tools-pos", "ot:favorite-tools-visible", "ot:oakscript:panelOpen", "ot:oakscript:panelHeight",
    "ot:oakscript:panelMinimized", "ot:oakscript:consoleOpen", "ot:oakscript:openSort", "ot:lab:editorWidth", "ot:lab:panelWidth",
    "ot:assistant:mode", "ot:assistant:width", "ot:screener:open", "ot:screener:width", "ot:screener:height", "ot:screener:mode",
    "ot:screener:overlay-width", "ot:screener:placement", "ot:strategy-tester:collapsed", "ot:strategy-tester:height", "ot:strategy-tester:view",
    "ot:strategy-tester:equity", "ot:strategy-tester:margin-axis", "ot:alerts:list-view:v1", "ot:alerts:log-view:v1", "ot:community:sort",
    "ot:community:home-sort", "ot:community:source", "ot:symbol-search:category", "ot:symbol-search:type-filter", "ot:interval-menu-view-state",
    "ot:compare-settings:tab", "ot:strategy-settings:tab", "ot:goto-dialog-tab", "ot:goto-last-date", "ot:last-single-value-type",
    "ot:drawing-sync-last", "ot:themes-prefs",
  ],
  "hints and questions already answered here": [
    "ot:app-onboarding", "ot:live-beta-told", "ot:live-beta-reminded", "ot:replay-highlight-counter", "ot:replay-jump-hint-closed",
    "ot:replay-mode-change-hide-confirm", "ot:screener:script:replace-ask", "ot:oakscript:releaseNotesSeen", "ot:oakscript:heavyClosed",
    "ot:order-ticket:tip-count",
  ],
  "sounds, notifications and what fired here": ["ot:alert-settings:v1", "ot:alert-fires:v1", "ot:alert-webhooks:v1", "ot:watchlist:list-alert-fired:v1"],
  "trading, as set up on this computer": [
    "ot:trading:app-prefs", "ot:trading:hide-account-values", "ot:trading:table:", "ot:order-ticket:prefs", "ot:order-ticket:presets",
    "ot:order-ticket:mode", "ot:order-ticket:tab", "ot:order-ticket:width", "ot:order-ticket:show-preview", "ot:order-ticket:sl-enables-risk",
    "ot:order-ticket:dom-prices", "ot:order-ticket:dom-steps", "ot:replay-trading:view",
  ],
  "plugins, imported files and results computed here": [
    "ot:plugin-toasts:position", "ot:local-folders", "ot:local-series-hours", "ot:lab:runs", "ot:assistant:chats:v1",
  ],
  "replaced by another key": ["ot:watchlist:notes:v1"],
};

const stays = Object.values(STAYS).flat();
const staysHere = (key: string): boolean => stays.some((k) => (k.endsWith(":") ? key.startsWith(k) : key === k));

/** Every "ot:" key written in the app's code (not in its tests). */
function keysOfTheCode(): Map<string, string> {
  const sources = import.meta.glob(["../../../**/*.{ts,tsx}", "!../../../**/__tests__/**", "!../../../i18n/**", "!../../../bindings.ts"], {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>;
  const found = new Map<string, string>();
  for (const [file, text] of Object.entries(sources)) {
    for (const m of text.matchAll(/["'`](ot:[A-Za-z0-9:_.-]+)/g)) if (!found.has(m[1])) found.set(m[1], file);
  }
  return found;
}

describe("what account sync carries", () => {
  it("has every saved key either synced or kept on its computer on purpose", () => {
    const undecided = [...keysOfTheCode()].filter(([key]) => !isSynced(key) && !staysHere(key)).map(([key, file]) => `${key} (${file})`);
    expect(undecided).toEqual([]);
  });

  it("keeps no key on both sides", () => {
    expect(stays.filter((k) => isSynced(k))).toEqual([]);
  });

  it("carries the settings, the watchlists and the user's work", () => {
    for (const key of [
      "ot:app-settings", "ot:theme", "ot:language", "ot:timezone", "ot:chart-settings-defaults", "ot:chart-settings-templates", "ot:indicator-templates",
      "ot:favorite-indicators", "ot:favorite-intervals", "ot:favorite-tools", "ot:magnet-mode", "ot:layout-autosave", "ot:tab-title-parts",
      "ot:watchlist:lists:v1", "ot:watchlist:settings", "ot:symbol-flags", "ot:notes:v1", "ot:recent-symbols:search", "ot:layouts",
      "ot:drawings:NASDAQ:AAPL", "ot:oakscript:scripts", "ot:oakscript:script:abc", "ot:alerts:v1", "ot:screener:screens:v1", "ot:journal:lists",
    ]) {
      expect(isSynced(key), key).toBe(true);
    }
  });

  it("leaves the downloads folder, a path of this computer, out of the app settings", () => {
    const here = JSON.stringify({ zoom: 1.1, downloadFolder: "C:/Users/me/Downloads" });
    expect(JSON.parse(toCloud("ot:app-settings", here)!)).toEqual({ zoom: 1.1 });
    const other = JSON.stringify({ zoom: 1.25 });
    expect(JSON.parse(fromCloud("ot:app-settings", other, here)!)).toEqual({ zoom: 1.25, downloadFolder: "C:/Users/me/Downloads" });
    expect(JSON.parse(fromCloud("ot:app-settings", other, null)!)).toEqual({ zoom: 1.25, downloadFolder: "" });
  });

  it("carries a removed key and a value that is not JSON as they are", () => {
    expect(toCloud("ot:theme", null)).toBeNull();
    expect(fromCloud("ot:theme", null, "dark")).toBeNull();
    expect(toCloud("ot:magnet-mode", "strong")).toBe("strong");
    expect(fromCloud("ot:magnet-mode", "weak", "strong")).toBe("weak");
  });
});

describe("the same watchlist on two computers", () => {
  const KEY = "ot:watchlist:lists:v1";
  const row = (ticker: string) => ({ ticker, short: ticker });
  const saved = (groups: Record<string, string[]>, extras: string[] = [], more: object[] = []) =>
    JSON.stringify({
      lists: [{ id: "default", name: "Watchlist", groups: Object.entries(groups).map(([name, rows]) => ({ name, rows: rows.map(row) })), extras: extras.map(row) }, ...more],
    });
  const shape = (raw: string) => {
    const l = JSON.parse(raw).lists[0];
    return { extras: l.extras.map((r: { ticker: string }) => r.ticker), ...Object.fromEntries(l.groups.map((g: { name: string; rows: { ticker: string }[] }) => [g.name, g.rows.map((r) => r.ticker)])) };
  };

  it("keeps the symbols and sections of both", () => {
    const here = saved({ INDEX: ["SPY", "QQQ"], MINE: ["NYSE:DIS"] }, ["AAPL", "NASDAQ:NFLX"]);
    const account = saved({ INDEX: ["SPY", "IWM"] }, ["NASDAQ:AAPL", "ADBE"]);
    expect(shape(combineRaw(KEY, here, account))).toEqual({ extras: ["NASDAQ:AAPL", "ADBE", "NASDAQ:NFLX"], INDEX: ["SPY", "IWM", "QQQ"], MINE: ["NYSE:DIS"] });
  });

  it("leaves out a section the account renamed, and keeps this computer's other lists", () => {
    const here = saved({ OLD: ["SPY"] }, [], [{ id: "w2", name: "Mine", groups: [], extras: [row("TSLA")] }]);
    const out = JSON.parse(combineRaw(KEY, here, saved({ NEW: ["SPY"] })));
    expect(out.lists.map((l: { id: string }) => l.id)).toEqual(["default", "w2"]);
    expect(out.lists[0].groups.map((g: { name: string }) => g.name)).toEqual(["NEW"]);
  });

  it("stops at the size limit of a list", () => {
    const many = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
    const out = JSON.parse(combineRaw(KEY, saved({}, many("B", 50)), saved({}, many("A", 990))));
    expect(out.lists[0].extras).toHaveLength(1000);
  });

  it("asks nothing of a computer whose list the account's already covers", () => {
    expect(addsToCloud(KEY, saved({ INDEX: ["SPY"] }, ["AAPL"]), saved({ INDEX: ["SPY", "QQQ"] }, ["NASDAQ:AAPL", "NFLX"]))).toBe(false);
    expect(addsToCloud(KEY, saved({ INDEX: ["SPY"] }, ["DIS"]), saved({ INDEX: ["SPY", "QQQ"] }, ["AAPL"]))).toBe(true);
    expect(addsToCloud("ot:theme", '"light"', '"dark"')).toBe(false);
    expect(addsToCloud("ot:layouts", '[{"id":"L2"}]', '[{"id":"L1"}]')).toBe(true);
  });
});
