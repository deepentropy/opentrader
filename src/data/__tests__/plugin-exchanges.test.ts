import { expect, it, vi } from "vitest";
import type { PluginInfo } from "../../bindings";

vi.mock("../../bindings", () => ({ commands: {} }));

import { exchangesOf, ownersOf, servedAsBefore, sourceOf } from "../plugin-exchanges";

const plugin = (over: object, manifest: object) =>
  ({ enabled: true, connected: true, off: [], ...over, manifest: { provides: ["datafeed"], exchange: null, exchanges: [], ...manifest } }) as unknown as PluginInfo;

it("lists the exchanges of the connected data plugins", () => {
  expect([
    ...exchangesOf([
      plugin({}, { exchange: "NT8" }),
      plugin({}, { exchanges: ["nse", "BSE"] }),
      plugin({ connected: false }, { exchange: "OFF1" }),
      plugin({ enabled: false }, { exchange: "OFF2" }),
      plugin({ off: ["datafeed"] }, { exchange: "OFF3", provides: ["datafeed", "broker"] }),
      plugin({}, { exchange: "OFF4", provides: ["broker"] }),
    ]),
  ]).toEqual(["NT8", "NSE", "BSE"]);
});

const owned = (id: string, serving: string[], manifest: object = {}, over: object = {}) =>
  ({ ...plugin(over, { id, ...manifest }), serving }) as unknown as PluginInfo;

it("names the plugin each exchange goes to, and every exchange a data plugin names (#428)", () => {
  const o = ownersOf([
    owned("old", [], { exchanges: ["NSE", "BSE"] }, { enabled: false }),
    owned("new", ["NSE"], { exchange: "nse" }),
    owned("broker", [], { exchange: "BRK", provides: ["broker"] }),
  ]);
  expect([...o.owner]).toEqual([["NSE", "new"]]);
  expect([...o.named].sort()).toEqual(["BSE", "NSE"]);
  expect(sourceOf(o, "nse:SBIN")).toBe("new");
  expect(sourceOf(o, "NASDAQ:AAPL")).toBe("");
});

it("a recent symbol stays while the source it was picked from serves it (#428)", () => {
  const o = ownersOf([owned("old", [], { exchanges: ["NSE", "BSE"] }, { enabled: false }), owned("new", ["NSE"], { exchange: "NSE" })]);
  expect(servedAsBefore(o, "NSE:SBIN", "new")).toBe(true);
  // Picked from the plugin turned off: its exchange went to another one.
  expect(servedAsBefore(o, "NSE:SBIN", "old")).toBe(false);
  // Picked from a plugin removed since: its exchange went back to the app's own source.
  expect(servedAsBefore(o, "MT5:EURUSD", "mt5")).toBe(false);
  expect(servedAsBefore(o, "NASDAQ:AAPL", "")).toBe(true);
  // Saved before sources were kept: dropped only when a plugin names its exchange and none serves it.
  expect(servedAsBefore(o, "BSE:SBIN", undefined)).toBe(false);
  expect(servedAsBefore(o, "NSE:SBIN", undefined)).toBe(true);
  expect(servedAsBefore(o, "NASDAQ:AAPL", undefined)).toBe(true);
});
