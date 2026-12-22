/*
 * "Protect position" in the order ticket: the draft's price is the position's average price (trading-ui.ts
 * editPosition), seldom a whole number of ticks (several fills, a commission in the average cost) and sometimes far
 * from the market. The order price rules (#370) are not for it: the stop loss is sent.
 */
import { createRoot } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { TradingPosition } from "../../../data/trading/types";

const PANE = 7;
const world = vi.hoisted(() => ({
  position: null as unknown,
  last: 200,
  brackets: [] as unknown[][],
}));

vi.mock("../../../bindings", () => ({ events: {}, commands: {} }));
vi.mock("../../../data/trading/broker", () => {
  const caps = {
    orderTypes: ["market", "limit", "stop", "stopLimit"],
    brackets: true,
    positionBrackets: true,
    partialClose: true,
    modifyOrders: true,
    stopOrdersBothSides: false,
    stopLimitOrdersBothSides: false,
    strictLimitPrice: false,
    orderPreview: false,
    exitLevels: false,
    maxExitLevels: 8,
  };
  const instrument = { qtyMin: null, qtyStep: null, qtyMax: null, pointValue: 1, fields: [], durations: [], marginRate: null };
  return {
    broker: {
      quote: () => ({ symbol: "NASDAQ:AAPL", bid: world.last, ask: world.last + 0.01, last: world.last, minTick: 0.01 }),
      currency: () => "USD",
      tradability: () => ({ ok: true, reason: "ok", title: "", text: "" }),
      balance: () => 10000,
      instrument: () => instrument,
      capabilities: () => caps,
      orders: () => [],
      positions: () => [world.position],
      position: () => world.position,
      activePane: () => 7,
      symbol: () => "NASDAQ:AAPL",
      setPositionBrackets: (...a: unknown[]) => (world.brackets.push(a), "sent"),
      setPositionExitLevels: () => "sent",
    },
  };
});

import { tradingUi } from "../../../data/trading/trading-ui";
import { createTicketModel } from "../ticket-model";

const long = (avgPrice: number): TradingPosition => ({ id: "265598", symbol: "NASDAQ:AAPL", side: "buy", qty: 100, avgPrice, pl: 0, takeProfit: null, stopLoss: null });

/** Protect position: the ticket on `pos`, a stop loss typed, Confirm. */
function protect(pos: TradingPosition, stopLoss: string) {
  world.position = pos;
  world.brackets.length = 0;
  tradingUi.editPosition(pos, PANE);
  tradingUi.patchDraft({ slOn: true, stopLoss });
  // The root is left alone: disposing it needs a document (the ticket resets the cursor).
  const model = createRoot(() => createTicketModel());
  model.submit();
  return { error: model.errorText(), sent: world.brackets.slice() };
}

describe("Protect position: the stop loss of an open position", () => {
  it("is sent for a position whose average price is on the tick", () => {
    world.last = 200;
    const r = protect(long(200.12), "195.00");
    expect(r.error).toBeNull();
    expect(r.sent).toEqual([[null, 195, PANE, "265598"]]);
  });

  it("is sent for a position whose average price is between two ticks", () => {
    world.last = 200;
    // 60 shares at 200.12 and 40 at 200.13, or an average cost with the commission in it.
    const r = protect(long(200.124), "195.00");
    expect(r.error).toBeNull();
    expect(r.sent).toEqual([[null, 195, PANE, "265598"]]);
  });

  it("is sent for a long position bought far above the market", () => {
    // Bought at 200, now 90: the stop loss is what the user needs.
    world.last = 90;
    const r = protect(long(200), "85.00");
    expect(r.error).toBeNull();
    expect(r.sent).toEqual([[null, 85, PANE, "265598"]]);
  });
});
