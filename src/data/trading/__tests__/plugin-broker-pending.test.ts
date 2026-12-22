/*
 * Changes sent to a broker plugin before its state shows the ones sent before. Every command carries both the take
 * profit and the stop loss (an order's, its prices too), and the state follows the answer: the second command must keep
 * the first one's change, unless the broker refused it, and the window never shows or sends again a price the broker
 * does not have.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TradingEvent } from "../types";

type Answer = { status: "ok"; data?: unknown } | { status: "error"; error: string };
type Call = { args: unknown[]; answer: (a: Answer) => void };
const world = vi.hoisted(() => ({
  version: 1,
  connected: true,
  position: null as Record<string, unknown> | null,
  order: null as Record<string, unknown> | null,
  brackets: [] as unknown[],
  modifies: [] as unknown[],
  cancels: [] as unknown[],
  closes: [] as unknown[],
}));
const asked = vi.hoisted(() => (list: unknown[]) => (...args: unknown[]) => new Promise((answer) => list.push({ args, answer })));

vi.mock("../../../bindings", () => ({
  events: {},
  commands: {
    brokerSetActive: () =>
      Promise.resolve({
        status: "ok",
        data: {
          version: world.version++,
          brokers: [],
          active: "ibkr",
          activeName: "Interactive Brokers",
          pluginConnected: world.connected,
          dataExchange: null,
          dataExchanges: [],
          tradingEnabled: true,
          notices: [],
          state: world.connected
            ? { connected: true, positionMode: "netting", account: { id: "DU1", currency: "USD", isDemo: true }, positions: world.position ? [world.position] : [], orders: world.order ? [world.order] : [], executions: [] }
            : null,
        },
      }),
    brokerResolveSymbol: () => Promise.resolve({ status: "ok", data: "AAPL" }),
    brokerSetPositionBrackets: asked(world.brackets),
    brokerModify: asked(world.modifies),
    brokerCancel: asked(world.cancels),
    brokerClosePosition: asked(world.closes),
  },
}));

import { broker } from "../broker";
import { moveOrder } from "../../../window/trading/order-actions";
import { GRACE_MS } from "../pending-changes";
import { pluginBroker } from "../plugin-broker";

const PANE = 7;
const POSITION = { id: "265598", ticker: "AAPL", side: "buy", qty: 100, avgPrice: 200, takeProfit: 210, stopLoss: 195 };
const ORDER = { id: "17:12", ticker: "AAPL", side: "buy", type: "limit", qty: 50, filledQty: 0, limitPrice: 190, stopPrice: null, takeProfit: 205, stopLoss: 185, status: "working" };
const OK: Answer = { status: "ok" };
const refusal = (error: string): Answer => ({ status: "error", error });

const events: TradingEvent[] = [];
const settle = () => vi.advanceTimersByTimeAsync(1);
/** A `broker.state` with these changes. */
async function state(change: { position?: Record<string, unknown> | null; order?: Record<string, unknown> | null } = {}) {
  if (change.position !== undefined) world.position = change.position && { ...world.position, ...change.position };
  if (change.order !== undefined) world.order = change.order && { ...world.order, ...change.order };
  await pluginBroker.setActive("ibkr");
  await settle();
}
const calls = (list: unknown[]) => list as Call[];
async function answer(list: unknown[], i: number, a: Answer) {
  calls(list)[i].answer(a);
  await settle();
}
const exitsSent = () => calls(world.brackets).map((c) => c.args.slice(1, 3));
const line = (id: string) => pluginBroker.orders(PANE).find((o) => o.id === id)!;
const drag = (id: string, price: number) => moveOrder(line(id), price, false, PANE, 0.01);
const shown = () => {
  const p = pluginBroker.position(PANE)!;
  return [p.takeProfit, p.stopLoss];
};

let off = () => {};
beforeEach(async () => {
  vi.useFakeTimers();
  for (const l of [world.brackets, world.modifies, world.cancels, world.closes]) l.length = 0;
  pluginBroker.registerChart(PANE, () => "NASDAQ:AAPL");
  // A lost connection drops what the last test left on its way.
  world.connected = false;
  await state();
  world.connected = true;
  world.position = { ...POSITION };
  world.order = { ...ORDER };
  await state();
  pluginBroker.trades(PANE); // asks the chart's ticker
  await settle();
  events.length = 0;
  off = pluginBroker.onEvent((e) => events.push(e));
});
afterEach(() => {
  off();
  vi.useRealTimers();
});

describe("a position's exits changed twice before the next state", () => {
  it("both cancelled: both are gone", async () => {
    pluginBroker.cancel("position:tp", PANE);
    pluginBroker.cancel("position:sl", PANE);
    expect(shown()).toEqual([null, null]);
    await answer(world.brackets, 0, OK);
    expect(exitsSent()).toEqual([[null, 195], [null, null]]);
  });

  it("two drags: sent one after the other, the second with the first's price", async () => {
    drag("position:tp", 212);
    drag("position:sl", 197);
    expect(shown()).toEqual([212, 197]);
    expect(exitsSent()).toEqual([[212, 195]]);
    await answer(world.brackets, 0, OK);
    expect(exitsSent()).toEqual([[212, 195], [212, 197]]);
    // Both accepted, and a state from before them still comes in: the lines stay.
    await answer(world.brackets, 1, OK);
    await state();
    expect(shown()).toEqual([212, 197]);
    await state({ position: { takeProfit: 212, stopLoss: 197 } });
    // Caught up: from here on the broker's own changes show.
    await state({ position: { takeProfit: 215 } });
    expect(shown()).toEqual([215, 197]);
    expect(events).toEqual([]);
  });

  it("the same line dragged again while the first drag is under way: the last price only", async () => {
    drag("position:sl", 196);
    drag("position:sl", 197);
    drag("position:sl", 198);
    await answer(world.brackets, 0, OK);
    expect(exitsSent()).toEqual([[210, 196], [210, 198]]);
  });

  it("one cancelled then the other dragged: the cancelled one stays gone", async () => {
    pluginBroker.cancel("position:tp", PANE);
    drag("position:sl", 197);
    await answer(world.brackets, 0, OK);
    expect(exitsSent()).toEqual([[null, 195], [null, 197]]);
  });

  it.each(["The price is too far", "ibkr did not answer in time"])("the first refused (%s): its price is neither shown nor sent again", async (error) => {
    drag("position:tp", 212);
    drag("position:sl", 197);
    await answer(world.brackets, 0, refusal(error));
    expect(shown()).toEqual([210, 197]);
    expect(exitsSent()).toEqual([[212, 195], [210, 197]]);
    expect(events).toMatchObject([{ kind: "rejected", message: error, price: 212 }]);
    await answer(world.brackets, 1, refusal(error));
    expect(shown()).toEqual([210, 195]);
  });

  it("the broker's own value wins: a price put on its tick, or a yes that changed nothing", async () => {
    drag("position:tp", 212.004);
    await answer(world.brackets, 0, OK);
    await state({ position: { takeProfit: 212 } });
    expect(shown()).toEqual([212, 195]);
    drag("position:sl", 197);
    await answer(world.brackets, 1, OK);
    expect(shown()).toEqual([212, 197]);
    await vi.advanceTimersByTimeAsync(GRACE_MS + 10);
    expect(shown()).toEqual([212, 195]);
  });

  it("the connection lost: nothing is kept, what waited is refused and not sent", async () => {
    drag("position:tp", 212);
    drag("position:sl", 197);
    world.connected = false;
    await state();
    expect(events).toMatchObject([{ kind: "rejected", price: 212 }]);
    await answer(world.brackets, 0, refusal("The broker plugin is not connected"));
    world.connected = true;
    await state();
    pluginBroker.trades(PANE); // the new connection asks the chart's ticker again
    await settle();
    expect(exitsSent()).toEqual([[212, 195]]);
    expect(shown()).toEqual([210, 195]);
    // And a new change starts from the state.
    drag("position:sl", 196);
    expect(exitsSent()[1]).toEqual([210, 196]);
  });

  it("the position turned over in between: its exits are not for the new one, neither waiting nor accepted", async () => {
    await state({ position: { takeProfit: null, stopLoss: null } });
    pluginBroker.setPositionBrackets(212, null, PANE);
    pluginBroker.setPositionBrackets(212, 197, PANE);
    await state({ position: { side: "sell" } });
    expect(events).toMatchObject([{ kind: "rejected", message: "The position reversed" }]);
    await answer(world.brackets, 0, OK);
    expect(exitsSent()).toEqual([[212, null]]);
    expect(shown()).toEqual([null, null]);
    pluginBroker.setPositionBrackets(null, 220, PANE);
    expect(exitsSent()[1]).toEqual([null, 220]);
  });

  it("the position closed by a fill in between: what waited is refused", async () => {
    drag("position:tp", 212);
    drag("position:sl", 197);
    await state({ position: null });
    await answer(world.brackets, 0, OK);
    expect(exitsSent()).toHaveLength(1);
    expect(events).toMatchObject([{ kind: "rejected", message: "The position closed" }]);
  });

  it("the position closed whole: a change still waiting is not sent after it", async () => {
    drag("position:tp", 212);
    drag("position:sl", 197);
    pluginBroker.closePosition(null, PANE);
    expect(world.closes).toHaveLength(1);
    await answer(world.brackets, 0, OK);
    expect(exitsSent()).toHaveLength(1);
  });
});

describe("a position's exit levels changed twice", () => {
  const LEVELS = [
    { id: "1", qty: 50, takeProfit: 210, stopLoss: 195 },
    { id: "2", qty: 50, takeProfit: 220, stopLoss: 190 },
  ];
  const levelsSent = (i: number) => (calls(world.brackets)[i].args[3] as { takeProfit: number; stopLoss: number }[] | null)?.map((l) => [l.takeProfit, l.stopLoss]);

  it("both kept; when the first is refused, the second made from it is refused too", async () => {
    await state({ position: { takeProfit: null, stopLoss: null, exitLevels: LEVELS } });
    drag("position:tp:1", 212);
    drag("position:sl:2", 191);
    await answer(world.brackets, 0, OK);
    expect(levelsSent(1)).toEqual([[212, 195], [220, 191]]);
    await answer(world.brackets, 1, OK);
    await state({ position: { exitLevels: [{ ...LEVELS[0], id: "8", takeProfit: 212 }, { ...LEVELS[1], id: "9", stopLoss: 191 }] } });
    drag("position:tp:8", 213);
    drag("position:sl:9", 192);
    await answer(world.brackets, 2, refusal("No"));
    expect(world.brackets).toHaveLength(3);
    expect(events.map((e) => e.message)).toEqual(["No", "No"]);
    expect(pluginBroker.position(PANE)!.exitLevels!.map((l) => [l.takeProfit, l.stopLoss])).toEqual([[212, 195], [220, 191]]);
  });
});

describe("a position's exit level added while another is changed", () => {
  it("each level keeps lines of its own", async () => {
    const two = { id: "2", qty: 50, takeProfit: 220, stopLoss: 190 };
    await state({ position: { takeProfit: null, stopLoss: null, exitLevels: [two] } });
    pluginBroker.setPositionExitLevels([two, { qty: 50, takeProfit: 230, stopLoss: 185 }], PANE);
    const ids = pluginBroker.orders(PANE).filter((o) => o.levelId).map((o) => o.id);
    expect(new Set(ids).size).toBe(4);
  });
});

describe("a working order changed twice", () => {
  const sent = () => calls(world.modifies).map((c) => c.args[1] as { qty: number; filledQty: number; limitPrice: number; takeProfit: number | null; stopLoss: number | null });

  it("its take profit then its stop loss cancelled: both are gone", async () => {
    pluginBroker.cancel("17:12:tp", PANE);
    pluginBroker.cancel("17:12:sl", PANE);
    await answer(world.modifies, 0, OK);
    expect(sent()[1]).toMatchObject({ limitPrice: 190, takeProfit: null, stopLoss: null });
  });

  it("its price then its stop loss dragged: the price is not put back, unless it was refused", async () => {
    drag("17:12", 191);
    drag("17:12:sl", 186);
    await answer(world.modifies, 0, OK);
    expect(sent()[1]).toMatchObject({ limitPrice: 191, takeProfit: 205, stopLoss: 186 });
    await answer(world.modifies, 1, OK);
    await state({ order: { limitPrice: 191, stopLoss: 186 } });
    drag("17:12", 192);
    drag("17:12:sl", 187);
    await answer(world.modifies, 2, refusal("No"));
    expect(sent()[3]).toMatchObject({ limitPrice: 191, stopLoss: 187 });
    expect(line("17:12").limitPrice).toBe(191);
  });

  it("filled in part in between: the whole quantity stays, the filled part is what the state says", async () => {
    drag("17:12", 191);
    drag("17:12:sl", 186);
    await state({ order: { filledQty: 20 } });
    await answer(world.modifies, 0, OK);
    expect(sent().map((t) => [t.qty, t.filledQty])).toEqual([[50, 0], [50, 20]]);
    expect(line("17:12").qty).toBe(30);
  });

  it("cancelled: no change is sent any more, waiting or new; a refused cancel lets it be changed again", async () => {
    drag("17:12", 191);
    drag("17:12:sl", 186);
    pluginBroker.cancel("17:12", PANE);
    drag("17:12:tp", 206);
    await answer(world.modifies, 0, OK);
    expect(sent()).toHaveLength(1);
    await answer(world.cancels, 0, refusal("Too late to cancel"));
    expect(events).toMatchObject([{ kind: "rejected", message: "Too late to cancel" }]);
    drag("17:12:tp", 206);
    expect(sent()[1]).toMatchObject({ limitPrice: 191, takeProfit: 206, stopLoss: 185 });
  });
});

describe("the DOM's CXL All", () => {
  it("cancels the orders, and the position's exits in one command", () => {
    broker.cancelAll(null, PANE);
    expect(calls(world.cancels).map((c) => c.args[0])).toEqual(["17:12"]);
    expect(world.modifies).toHaveLength(0);
    expect(calls(world.brackets).map((c) => c.args)).toEqual([["265598", null, null, null]]);
  });

  it("of one side: the exits of the other side's order go in one command, the order stays", () => {
    broker.cancelAll("sell", PANE);
    expect(world.cancels).toHaveLength(0);
    expect(calls(world.modifies).map((c) => c.args[1])).toMatchObject([{ limitPrice: 190, takeProfit: null, stopLoss: null }]);
    expect(calls(world.brackets).map((c) => c.args)).toEqual([["265598", null, null, null]]);
  });
});
