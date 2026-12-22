/*
 * The order ticket on a working order: Confirm acts only when `changed()` says the order differs from the working one
 * (OrderTicket.tsx), so each field the ticket edits must count.
 */
import { createRoot } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TradingOrder } from "../../../data/trading/types";

const PANE = 7;
const LIMIT: TradingOrder = {
  id: "8813",
  symbol: "FX:EURUSD",
  side: "sell",
  type: "limit",
  qty: 1000,
  limitPrice: 1.095,
  stopPrice: null,
  kind: "order",
  parentId: null,
  takeProfit: 1.085,
  stopLoss: 1.1,
};
const STOP: TradingOrder = { ...LIMIT, type: "stop", limitPrice: null, stopPrice: 1.088, takeProfit: null, stopLoss: null };
const STOP_LIMIT: TradingOrder = { ...STOP, type: "stopLimit", limitPrice: 1.0879 };
const world = vi.hoisted(() => ({ order: null as unknown, modified: [] as unknown[][] }));

vi.mock("../../../bindings", () => ({ events: {}, commands: {} }));
vi.mock("../../../data/trading/broker", async () => {
  const { ALL_CAPABILITIES, ANY_INSTRUMENT } = await import("../../../data/trading/capabilities");
  return {
    broker: {
      quote: () => ({ symbol: "FX:EURUSD", bid: 1.09, ask: 1.0901, last: 1.09, minTick: 0.0001 }),
      currency: () => "USD",
      tradability: () => ({ ok: true, reason: "ok", title: "", text: "" }),
      balance: () => 10000,
      instrument: () => ANY_INSTRUMENT,
      capabilities: () => ALL_CAPABILITIES,
      orders: () => [world.order],
      positions: () => [],
      position: () => null,
      activePane: () => 7,
      symbol: () => "FX:EURUSD",
      modify: (...a: unknown[]) => (world.modified.push(a), "sent"),
    },
  };
});

import { tradingUi } from "../../../data/trading/trading-ui";
import { createTicketModel } from "../ticket-model";

/** The ticket opened on `order`, with `patch` typed into it. */
function ticketOn(order: TradingOrder, patch: Record<string, unknown>) {
  world.order = order;
  tradingUi.editOrder(order, PANE);
  tradingUi.patchDraft(patch);
  // The root is left alone: disposing it needs a document (the ticket resets the cursor).
  return createRoot(() => createTicketModel());
}

beforeEach(() => {
  world.modified.length = 0;
});

describe("order ticket: a modified order differs from the working one", () => {
  it.each([
    ["limit", LIMIT],
    ["stop", STOP],
    ["stop limit", STOP_LIMIT],
  ])("a %s order is unchanged as opened", (_, order) => {
    expect(ticketOn(order, {}).changed()).toBe(false);
  });

  it.each<[string, TradingOrder, Record<string, unknown>]>([
    ["a new limit price", LIMIT, { limitPrice: "1.0960" }],
    ["a new stop price", STOP, { stopPrice: "1.0870" }],
    ["a new limit of a stop limit", STOP_LIMIT, { limitPrice: "1.0875" }],
    ["a new quantity", LIMIT, { qty: "2000" }],
    ["a moved take profit", LIMIT, { takeProfit: "1.0800" }],
    ["a removed take profit", LIMIT, { tpOn: false, takeProfit: "" }],
    ["a moved stop loss", LIMIT, { stopLoss: "1.0990" }],
    ["a removed stop loss", LIMIT, { slOn: false, stopLoss: "" }],
    ["an added stop loss", STOP, { slOn: true, stopLoss: "1.0990" }],
    ["added exit levels", STOP, { levels: [{ qty: "500", tp: "1.0800", sl: "1.0990" }] }],
  ])("sees %s", (_, order, patch) => {
    expect(ticketOn(order, patch).changed()).toBe(true);
  });

  it("a fill since the ticket opened is no change, and the quantity sent stays tied to what was filled then", () => {
    const half: TradingOrder = { ...LIMIT, qty: 600, filledQty: 400 };
    ticketOn(half, {});
    world.order = { ...half, qty: 500, filledQty: 500 };
    expect(createRoot(() => createTicketModel()).changed()).toBe(false);
    tradingUi.patchDraft({ limitPrice: "1.0960" });
    createRoot(() => createTicketModel()).submit();
    expect(world.modified[0]).toMatchObject(["8813", { qty: 600, filledQty: 400, limitPrice: 1.096 }, PANE]);
  });

  it("Confirm sends the new price with the rest of the order as it was", () => {
    ticketOn(LIMIT, { limitPrice: "1.0960" }).submit();
    expect(world.modified).toHaveLength(1);
    expect(world.modified[0]).toMatchObject(["8813", { side: "sell", type: "limit", qty: 1000, limitPrice: 1.096, takeProfit: 1.085, stopLoss: 1.1 }, PANE]);
  });
});
