/*
 * A hedging account's positions of one ticker (#446): the chart draws each on its own line with its own take profit /
 * stop loss, its commands go to that position, and none reverses; the ticket and the DOM still read one net position.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => ({ brackets: [] as unknown[][], closes: [] as unknown[][] }));
const ok = <T>(data?: T) => Promise.resolve({ status: "ok" as const, data: data as T });

vi.mock("../../../bindings", () => ({
  events: {},
  commands: {
    brokerSetActive: () =>
      ok({
        version: 1,
        brokers: [],
        active: "mt5",
        activeName: "MetaTrader 5",
        pluginConnected: true,
        dataExchange: null,
        dataExchanges: [],
        tradingEnabled: true,
        notices: [],
        state: {
          connected: true,
          positionMode: "hedging",
          account: { id: "1", currency: "USD", isDemo: true },
          positions: [
            { id: "11", ticker: "XAUUSD", side: "buy", qty: 59, avgPrice: 3638.58, unrealizedPnl: 107.38, stopLoss: 3637.29 },
            { id: "12", ticker: "XAUUSD", side: "buy", qty: 41, avgPrice: 3640.03, unrealizedPnl: 15.17, takeProfit: 3650, stopLoss: 3638.18 },
          ],
          orders: [],
          executions: [],
        },
      }),
    brokerResolveSymbol: () => ok("XAUUSD"),
    brokerSetPositionBrackets: (...a: unknown[]) => (sent.brackets.push(a), ok()),
    brokerClosePosition: (...a: unknown[]) => (sent.closes.push(a), ok()),
  },
}));

import { pluginBroker } from "../plugin-broker";

const PANE = 7;

beforeAll(async () => {
  pluginBroker.registerChart(PANE, () => "FX:XAUUSD");
  await pluginBroker.setActive("mt5");
  pluginBroker.trades(PANE); // asks the chart's ticker
  await new Promise((r) => setTimeout(r, 0));
});

describe("hedging account positions (#446)", () => {
  it("draws each position on its own line, with its own brackets", () => {
    const list = pluginBroker.positions(PANE);
    expect(list.map((p) => [p.id, p.qty, p.avgPrice, p.stopLoss])).toEqual([
      ["11", 59, 3638.58, 3637.29],
      ["12", 41, 3640.03, 3638.18],
    ]);
    const brackets = pluginBroker.orders(PANE).map((o) => [o.id, o.parentId, o.kind, o.qty, o.limitPrice ?? o.stopPrice]);
    expect(brackets).toEqual([
      ["position@11:sl", "position@11", "sl", 59, 3637.29],
      ["position@12:tp", "position@12", "tp", 41, 3650],
      ["position@12:sl", "position@12", "sl", 41, 3638.18],
    ]);
  });

  it("keeps one net position for the ticket and the DOM, and offers no reverse", () => {
    const net = pluginBroker.position(PANE)!;
    expect(net.qty).toBe(100);
    expect(net.avgPrice).toBeCloseTo(3639.1745, 4);
    expect(pluginBroker.canReverse()).toBe(false);
    expect(pluginBroker.reverse(PANE)).toBeNull();
  });

  it("sends a bracket, a cancelled bracket and a close to their own position", () => {
    sent.brackets.length = 0;
    sent.closes.length = 0;
    pluginBroker.setPositionBrackets(3660, 3637.29, PANE, "11");
    pluginBroker.cancel("position@12:sl", PANE);
    pluginBroker.closePosition(null, PANE, "12");
    expect(sent.brackets).toEqual([
      ["11", 3660, 3637.29, null],
      ["12", 3650, null, null],
    ]);
    expect(sent.closes).toEqual([["12", null]]);
  });

  it("finds each position's chart for the account manager's Protect position", () => {
    const pos = pluginBroker.account()!.positions[1];
    expect(pluginBroker.positionPane(pos)?.position.id).toBe("12");
  });
});
