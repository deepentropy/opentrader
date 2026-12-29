/*
 * The trading front on a chart in Bar Replay, with the real replay broker behind it: what the paper account answers
 * where it differs from a broker plugin's (no order book, no margin, one position per chart) and the DOM's "CXL".
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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

import { broker } from "../broker";
import { replayBroker } from "../replay-broker";
import type { OrderRequest, TradingEvent } from "../types";

const SYMBOL = "NASDAQ:AAPL";
const order = (o: Partial<OrderRequest>): OrderRequest => ({ symbol: SYMBOL, side: "buy", type: "market", qty: 1, limitPrice: null, stopPrice: null, takeProfit: null, stopLoss: null, ...o });
/** The chart's lines, as "side kind price". */
const lines = () => broker.orders(PANE).map((o) => `${o.side} ${o.kind} ${o.limitPrice ?? o.stopPrice}`);

beforeAll(async () => {
  replayBroker.paneStarted(PANE, SYMBOL, { time: 1_776_902_400, open: 100, high: 100, low: 100, close: 100, volume: 1 });
  await new Promise((r) => setTimeout(r, 0));
});

beforeEach(() => {
  broker.cancelAll(null, PANE);
  broker.closePosition(null, PANE);
  expect(broker.orders(PANE)).toEqual([]);
  expect(broker.position(PANE)).toBeNull();
});

describe("the front on a chart in replay", () => {
  it("has no order book and no free margin", () => {
    expect(broker.depth()).toBeNull();
    expect(broker.marginFree()).toBeNull();
  });

  it("cancels the lines of one side: the orders of that side, and the exits of the other side's orders", () => {
    broker.place(order({ type: "limit", limitPrice: 90, takeProfit: 110, stopLoss: 80 }));
    broker.place(order({ side: "sell", type: "limit", limitPrice: 120 }));
    expect(lines()).toEqual(["buy order 90", "sell tp 110", "sell sl 80", "sell order 120"]);
    broker.cancelAll("sell", PANE);
    expect(lines()).toEqual(["buy order 90"]);
    broker.cancelAll("buy", PANE);
    expect(lines()).toEqual([]);
  });

  it("cancels every line once: an order takes its exits along", () => {
    broker.place(order({ type: "limit", limitPrice: 90, takeProfit: 110, stopLoss: 80 }));
    broker.place(order({ side: "sell", type: "limit", limitPrice: 120 }));
    const events: TradingEvent[] = [];
    const off = broker.onEvent((e) => events.push(e));
    broker.cancelAll(null, PANE);
    off();
    expect(lines()).toEqual([]);
    expect(events.map((e) => `${e.kind} ${e.side} ${e.label}`)).toEqual(["cancelled buy Limit", "cancelled sell Take Profit", "cancelled sell Stop Loss", "cancelled sell Limit"]);
  });

  it("closes and protects the chart's one position, whatever position is named", () => {
    broker.place(order({ qty: 4 }));
    expect(broker.positions(PANE)).toMatchObject([{ side: "buy", qty: 4 }]);
    broker.setPositionBrackets(110, 90, PANE, "p9");
    expect(broker.position(PANE)).toMatchObject({ takeProfit: 110, stopLoss: 90 });
    broker.setPositionExitLevels([{ qty: 4, takeProfit: 112, stopLoss: 88 }], PANE, "p9");
    expect(broker.position(PANE)?.exitLevels).toMatchObject([{ qty: 4, takeProfit: 112, stopLoss: 88 }]);
    broker.closePosition(1, PANE, "p9");
    expect(broker.position(PANE)).toMatchObject({ side: "buy", qty: 3 });
    broker.closePosition(null, PANE, "p9");
    expect(broker.position(PANE)).toBeNull();
  });
});
