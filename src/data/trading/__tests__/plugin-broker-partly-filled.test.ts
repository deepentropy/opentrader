/*
 * A partly filled order modified through a broker plugin: the window shows and edits what is left of it, the plugin
 * gets the whole order (`qty`, as in `orders[].qty`) and what the window had seen filled (`filledQty`). A quantity
 * sent as what is left would cut the order at a broker that counts the whole (plugins/PROTOCOL.md).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Sent = [id: string, ticket: { qty: number; filledQty?: number; limitPrice: number | null; takeProfit: number | null }];
const world = vi.hoisted(() => ({ version: 1, connected: true, filled: 40, modifies: [] as unknown[] }));
const ok = <T>(data?: T) => Promise.resolve({ status: "ok" as const, data: data as T });

vi.mock("../../../bindings", () => ({
  events: {},
  commands: {
    brokerSetActive: () =>
      ok({
        version: world.version++,
        brokers: [],
        active: "ibkr",
        activeName: "Interactive Brokers",
        pluginConnected: world.connected,
        dataExchange: null,
        dataExchanges: [],
        tradingEnabled: true,
        notices: [],
        state: {
          connected: true,
          positionMode: "netting",
          account: { id: "DU1", currency: "USD", isDemo: true },
          positions: [],
          orders: [{ id: "17:12", ticker: "AAPL", side: "buy", type: "limit", qty: 100, filledQty: world.filled, limitPrice: 190, stopPrice: null, takeProfit: 205, stopLoss: 185, status: "working" }],
          executions: [],
        },
      }),
    brokerResolveSymbol: () => ok("AAPL"),
    brokerModify: (...a: unknown[]) => (world.modifies.push(a), ok()),
  },
}));

import { moveOrder } from "../../../window/trading/order-actions";
import { pluginBroker } from "../plugin-broker";
import type { TradingOrder } from "../types";

const PANE = 7;
const settle = () => new Promise((r) => setTimeout(r, 0));
const order = (): TradingOrder => pluginBroker.orders(PANE).find((o) => o.kind === "order")!;
const last = () => (world.modifies[world.modifies.length - 1] as Sent)[1];

beforeEach(async () => {
  world.filled = 40;
  world.modifies.length = 0;
  pluginBroker.registerChart(PANE, () => "NASDAQ:AAPL");
  // A lost connection drops what the last test left on its way.
  world.connected = false;
  await pluginBroker.setActive("ibkr");
  world.connected = true;
  await pluginBroker.setActive("ibkr");
  pluginBroker.trades(PANE); // asks the chart's ticker
  await settle();
});

describe("modifying an order of 100 with 40 filled", () => {
  it("shows the 60 left", () => {
    expect(order()).toMatchObject({ qty: 60, filledQty: 40 });
  });

  it("a dragged price keeps the whole order", () => {
    moveOrder(order(), 191, false, PANE, 0.01);
    expect(last()).toMatchObject({ qty: 100, filledQty: 40, limitPrice: 191 });
  });

  it("a removed take profit keeps the whole order", () => {
    pluginBroker.cancel("17:12:tp", PANE);
    expect(last()).toMatchObject({ qty: 100, filledQty: 40, takeProfit: null });
  });

  it("a new quantity is what is left to fill", () => {
    pluginBroker.modify("17:12", { ...order(), qty: 80 }, PANE);
    expect(last()).toMatchObject({ qty: 120, filledQty: 40 });
  });

  it("a fill between the drag's start and its end is not added to the order", async () => {
    const grabbed = order();
    world.filled = 50;
    await pluginBroker.setActive("ibkr");
    expect(order().qty).toBe(50);
    moveOrder(grabbed, 191, false, PANE, 0.01);
    expect(last().qty).toBe(100);
  });
});
