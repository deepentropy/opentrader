/*
 * Bar Replay's paper account takes the orders of its own symbol only: a ticket opened on another symbol (a position of
 * the connected broker) is refused, not filled on the focused chart.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

const PANE = 3;
vi.mock("../../../bindings", () => ({ events: {}, commands: {} }));
vi.mock("../../replay", () => ({
  isPaneInReplay: (id: number) => id === 3,
  replayActivePane: () => 3,
  replayEnabled: () => true,
  replayFinished: () => false,
  setReplayActivePane: () => {},
  setReplayFinishHook: () => {},
  setReplayResetHook: () => {},
  setReplayTradingSave: () => {},
}));
vi.mock("../../datafeed", () => ({
  getTickerInfo: () => Promise.resolve({ name: "Apple", currency: "USD", symbolType: "stock" }),
  isEconomicSymbol: () => false,
  isLocalSymbol: () => false,
}));
vi.mock("../../session", () => ({ symbolSessions: () => Promise.resolve({ mintick: 0.01, pointValue: 1 }), cachedSymbolSessions: () => null }));

import { replayBroker } from "../replay-broker";
import type { OrderRequest, TradingEvent } from "../types";

const ORDER: OrderRequest = { symbol: "NASDAQ:AAPL", side: "buy", type: "market", qty: 1, limitPrice: null, stopPrice: null, takeProfit: null, stopLoss: null };

beforeAll(async () => {
  replayBroker.paneStarted(PANE, "NASDAQ:AAPL", { time: 1_776_902_400, open: 100, high: 100, low: 100, close: 100, volume: 1 });
  await new Promise((r) => setTimeout(r, 0));
});

describe("an order of the replay account", () => {
  it("is refused for another symbol than the chart's", () => {
    const events: TradingEvent[] = [];
    const off = replayBroker.onEvent((e) => events.push(e));
    expect(replayBroker.place({ ...ORDER, symbol: "NASDAQ:MSFT" })).toBeNull();
    off();
    expect(events).toMatchObject([{ kind: "rejected", symbol: "NASDAQ:MSFT", message: "Select a chart to trade its symbol." }]);
    expect(replayBroker.position(PANE)).toBeNull();
  });

  it("fills for the chart's symbol", () => {
    expect(replayBroker.place(ORDER)).not.toBeNull();
    expect(replayBroker.position(PANE)).toMatchObject({ side: "buy", qty: 1 });
  });
});
