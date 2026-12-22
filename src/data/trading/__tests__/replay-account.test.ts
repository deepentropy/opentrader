import { describe, expect, it } from "vitest";
import { ReplayAccount, DEFAULT_REPLAY_SETTINGS } from "../replay-account";
import { DEFAULT_SYMBOL, type Bar } from "../../../backtester/types";
import type { OrderRequest } from "../types";

const DAY = 86400;
const T0 = 1_776_902_400; // 23/04/2026 00:00 UTC
const bar = (i: number, open: number, high: number, low: number, close: number): Bar => ({ time: T0 + i * DAY, open, high, low, close, volume: 1 });

const req = (p: Partial<OrderRequest>): OrderRequest => ({
  symbol: "NASDAQ:QQQ",
  side: "buy",
  type: "market",
  qty: 1,
  limitPrice: null,
  stopPrice: null,
  takeProfit: null,
  stopLoss: null,
  ...p,
});

const account = (close = 651.42) =>
  new ReplayAccount("NASDAQ:QQQ", { ...DEFAULT_SYMBOL, qtyStep: 0.01 }, DEFAULT_REPLAY_SETTINGS, "USD", bar(0, 650, 656.92, 645.52, close));

describe("ReplayAccount", () => {
  it("fills a market order at once at the last price", () => {
    const a = account();
    a.place(req({}));
    expect(a.position()).toMatchObject({ side: "buy", qty: 1, avgPrice: 651.42 });
    expect(a.executions()).toMatchObject([{ side: "buy", qty: 1, price: 651.42, time: T0 }]);
    // Reference: "Market order placed on …" then "Market order executed on …".
    expect(a.takeEvents()).toEqual([
      { kind: "placed", label: "Market", side: "buy", qty: 1, price: null, symbol: "NASDAQ:QQQ" },
      { kind: "executed", label: "Market", side: "buy", qty: 1, price: null, symbol: "NASDAQ:QQQ" },
    ]);
  });

  it("closes the position at the next replayed close (reference: +12.46, +1.91 %)", () => {
    const a = account();
    a.place(req({}));
    a.update(bar(1, 658.51, 664.51, 656.53, 663.88));
    expect(a.position()?.pl).toBeCloseTo(12.46, 6);
    a.closePosition();
    expect(a.position()).toBeNull();
    const r = a.report();
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0].profit).toBeCloseTo(12.46, 6);
    expect(r.trades[0].profitPercent * 100).toBeCloseTo(1.91, 2);
    expect(r.trades[0].entry.signal).toBe("Buy market order");
    expect(r.trades[0].exit.signal).toBe("Close position");
    expect(r.performance.all.netProfit).toBeCloseTo(12.46, 6);
  });

  it("fills a limit order along a later update, at its price", () => {
    const a = account();
    a.place(req({ type: "limit", limitPrice: 640 }));
    expect(a.orders()).toMatchObject([{ kind: "order", type: "limit", limitPrice: 640 }]);
    a.update(bar(1, 650, 655, 641, 645));
    expect(a.position()).toBeNull();
    a.update(bar(2, 645, 646, 638, 642));
    expect(a.position()).toMatchObject({ qty: 1, avgPrice: 640 });
    expect(a.orders()).toEqual([]);
  });

  it("fills a gapped stop at the open", () => {
    const a = account(650);
    a.place(req({ type: "stop", stopPrice: 655 }));
    a.update(bar(1, 660, 662, 659, 661));
    expect(a.position()?.avgPrice).toBe(660);
  });

  it("moves the brackets of an order to the position, and closes it at the take profit", () => {
    const a = account(651.42);
    a.place(req({ type: "limit", limitPrice: 640, takeProfit: 640.75, stopLoss: 639.75 }));
    expect(a.orders().map((o) => o.kind)).toEqual(["order", "tp", "sl"]);
    // Fills at 640 on the way down (open nearer the high: high first), the close stays between the brackets.
    a.update(bar(1, 645, 645.5, 640, 640.5));
    expect(a.position()).toMatchObject({ avgPrice: 640, takeProfit: 640.75, stopLoss: 639.75 });
    expect(a.orders().map((o) => `${o.kind}:${o.parentId}`)).toEqual(["tp:position", "sl:position"]);
    a.update(bar(2, 640.5, 641, 640.2, 640.9));
    expect(a.position()).toBeNull();
    const r = a.report();
    expect(r.trades[0].exit.signal).toBe("Bracket Take Profit");
    expect(r.trades[0].exit.price).toBe(640.75);
    expect(a.orders()).toEqual([]);
  });

  it("position brackets: stop loss closes the whole position", () => {
    const a = account(100);
    a.place(req({ qty: 3 }));
    a.setPositionBrackets(110, 95);
    a.update(bar(1, 99, 100, 94, 96));
    expect(a.position()).toBeNull();
    expect(a.report().trades[0].exit).toMatchObject({ signal: "Bracket Stop Loss", price: 95 });
    expect(a.takeEvents().map((e) => `${e.kind} ${e.label}`)).toEqual(["placed Market", "executed Market", "placed Take Profit", "placed Stop Loss", "executed Stop Loss"]);
  });

  it("stop-limit gapped through its stop fills at the open (reference: stop 702.23, limit 709.25, open 705.29)", () => {
    const a = account(701.53);
    a.place(req({ type: "stopLimit", stopPrice: 702.23, limitPrice: 709.25 }));
    a.update(bar(1, 705.29, 713.15, 703.79, 713.15));
    expect(a.position()?.avgPrice).toBe(705.29);
    expect(a.report().trades[0].entry.signal).toBe("Buy stop-limit order");
  });

  it("stop-limit reached on the way with the limit beyond the stop fills at the stop", () => {
    const a = account(100);
    a.place(req({ type: "stopLimit", stopPrice: 102, limitPrice: 103 }));
    a.update(bar(1, 100.5, 104, 100, 103.5));
    expect(a.position()?.avgPrice).toBe(102);
  });

  it("stop-limit gapped beyond its limit waits for the price to come back", () => {
    const a = account(100);
    a.place(req({ type: "stopLimit", stopPrice: 102, limitPrice: 103 }));
    a.update(bar(1, 105, 106, 103.5, 104));
    expect(a.position()).toBeNull();
    a.update(bar(2, 104, 104.5, 102.5, 103));
    expect(a.position()?.avgPrice).toBe(103);
  });

  it("stop-limit: a limit before the stop works once the stop is reached", () => {
    const a = account(100);
    a.place(req({ type: "stopLimit", stopPrice: 105, limitPrice: 104 }));
    a.update(bar(1, 101, 106, 100.5, 105.5));
    expect(a.position()).toBeNull();
    a.update(bar(2, 105.5, 106, 103.5, 104.5));
    expect(a.position()?.avgPrice).toBe(104);
  });

  it.each([
    ["buy", 105, 103, bar(1, 100, 106, 99, 102)],
    ["buy", 105, 103, bar(1, 100, 105.5, 90, 95)],
    ["sell", 95, 97, bar(1, 100, 101, 94, 98)],
  ] as const)("stop-limit (%s, stop %d, limit %d): an open at or beyond the limit does not fill it before its stop", (side, stopPrice, limitPrice, update) => {
    const a = account(100);
    a.place(req({ side, type: "stopLimit", stopPrice, limitPrice }));
    a.update(update);
    expect(a.position()).toMatchObject({ side, avgPrice: limitPrice });
  });

  it("stop-limit: a limit the path reaches only before the stop does not fill in that update", () => {
    const a = account(100);
    a.place(req({ type: "stopLimit", stopPrice: 105, limitPrice: 103 }));
    a.update(bar(1, 100, 106, 99, 105.5));
    expect(a.position()).toBeNull();
    expect(a.orders()[0].stopTriggered).toBe(true);
  });

  it("cancels an order and its brackets", () => {
    const a = account(100);
    const id = a.place(req({ type: "limit", limitPrice: 90, stopLoss: 85 }))!;
    a.takeEvents();
    a.cancel(id);
    expect(a.orders()).toEqual([]);
    expect(a.takeEvents().map((e) => `${e.kind} ${e.label}`)).toEqual(["cancelled Limit", "cancelled Stop Loss"]);
    a.update(bar(1, 95, 96, 80, 82));
    expect(a.position()).toBeNull();
  });

  it("reverses and partially closes the position", () => {
    const a = account(100);
    a.place(req({ qty: 2 }));
    a.reverse();
    expect(a.position()).toMatchObject({ side: "sell", qty: 2 });
    // Reference: one market order of twice the position, "Reverse position order".
    expect(a.executions().slice(-1)[0]).toMatchObject({ side: "sell", qty: 4 });
    expect(a.report().trades[1].entry.signal).toBe("Reverse position order");
    a.closePosition(1);
    expect(a.position()).toMatchObject({ side: "sell", qty: 1 });
    expect(a.report().trades.map((t) => t.exit.signal)).toContain("Close position (partial)");
  });

  it("flatten cancels the orders and closes the position", () => {
    const a = account(100);
    a.place(req({}));
    a.place(req({ type: "limit", limitPrice: 90 }));
    a.flatten();
    expect(a.position()).toBeNull();
    expect(a.orders()).toEqual([]);
    expect(a.hasExecutions).toBe(true);
  });

  it("new settings rebuild the account from the same orders", () => {
    const a = account(100);
    a.place(req({ qty: 10 }));
    a.update(bar(1, 100, 112, 99, 110));
    a.closePosition();
    expect(a.netProfit).toBeCloseTo(100, 6);
    a.applySettings({ ...DEFAULT_REPLAY_SETTINGS, commissionType: "cash_per_order", commissionValue: 5 });
    expect(a.netProfit).toBeCloseTo(90, 6);
    expect(a.takeEvents()).toEqual([]);
    expect(a.report().equity).toHaveLength(2);
  });

  it("settings changed twice keep the orders", () => {
    const a = account(100);
    a.place(req({ qty: 10 }));
    a.update(bar(1, 100, 112, 99, 110));
    a.applySettings({ ...DEFAULT_REPLAY_SETTINGS, commissionType: "cash_per_order", commissionValue: 5 });
    a.applySettings({ ...DEFAULT_REPLAY_SETTINGS, commissionType: "cash_per_order", commissionValue: 1 });
    expect(a.position()?.qty).toBe(10);
  });

  it("a snapshot builds the same account again (saved replay)", () => {
    const a = account(100);
    a.place(req({ qty: 2 }));
    a.place(req({ type: "limit", limitPrice: 95, takeProfit: 99 }));
    a.update(bar(1, 100, 101, 94, 96));
    a.update(bar(2, 96, 100, 95, 99.5));
    const b = ReplayAccount.restore(JSON.parse(JSON.stringify(a.snapshot())));
    expect(b.position()).toEqual(a.position());
    expect(b.orders()).toEqual(a.orders());
    expect(b.executions()).toEqual(a.executions());
    expect(b.netProfit).toBeCloseTo(a.netProfit, 9);
    expect(b.takeEvents()).toEqual([]);
    // It goes on like the original.
    a.update(bar(3, 99.5, 101, 99, 100));
    b.update(bar(3, 99.5, 101, 99, 100));
    expect(b.position()).toEqual(a.position());
  });
});

describe("ReplayAccount exit levels (#330)", () => {
  const levels = [
    { qty: 1, takeProfit: 105, stopLoss: 95 },
    { qty: 2, takeProfit: 110, stopLoss: 90 },
  ];

  it("an order's levels go to the position; each level closes its own quantity, the others stay", () => {
    const a = account(100);
    a.place(req({ type: "limit", limitPrice: 99, qty: 3, exitLevels: levels }));
    expect(a.orders().map((o) => `${o.kind}:${o.levelId ?? ""}:${o.qty}`)).toEqual(["order::3", "tp:1:1", "sl:1:1", "tp:2:2", "sl:2:2"]);
    expect(a.orders()[0].exitLevels?.map((l) => l.qty)).toEqual([1, 2]);
    a.update(bar(1, 100, 100.5, 98.5, 100));
    expect(a.position()).toMatchObject({ qty: 3, avgPrice: 99, takeProfit: null, stopLoss: null });
    expect(a.position()?.exitLevels?.map((l) => [l.qty, l.takeProfit, l.stopLoss])).toEqual([
      [1, 105, 95],
      [2, 110, 90],
    ]);
    expect(a.orders().every((o) => o.parentId === "position")).toBe(true);
    // The first level's take profit: one unit goes, the second level stays on the two left.
    a.update(bar(2, 100, 106, 99.5, 104));
    expect(a.position()).toMatchObject({ qty: 2 });
    expect(a.position()?.exitLevels?.map((l) => l.qty)).toEqual([2]);
    a.update(bar(3, 104, 104.5, 89, 92));
    expect(a.position()).toBeNull();
    expect(a.orders()).toEqual([]);
    expect(a.report().trades.map((t) => [t.exit.signal, t.exit.price])).toEqual([
      ["Bracket Take Profit", 105],
      ["Bracket Stop Loss", 90],
    ]);
  });

  it("sets, changes and cancels the position's levels; one take profit / stop loss replaces them", () => {
    const a = account(100);
    a.place(req({ qty: 3 }));
    a.setPositionBrackets(120, 80);
    a.setPositionExitLevels(levels);
    expect(a.position()).toMatchObject({ takeProfit: null, stopLoss: null });
    const ids = a.position()!.exitLevels!.map((l) => l.id);
    // A level's line cancelled: the whole level goes.
    a.cancel(`position:sl:${ids[0]}`);
    expect(a.position()?.exitLevels?.map((l) => l.qty)).toEqual([2]);
    a.setPositionBrackets(120, null);
    expect(a.position()).toMatchObject({ takeProfit: 120, stopLoss: null });
    expect(a.position()?.exitLevels).toBeUndefined();
    a.setPositionExitLevels([]);
    expect(a.orders().map((o) => o.kind)).toEqual(["tp"]);
  });

  it("a working order's level is modified and cancelled", () => {
    const a = account(100);
    const id = a.place(req({ type: "limit", limitPrice: 99, qty: 3, exitLevels: levels }))!;
    a.modify(id, req({ type: "limit", limitPrice: 98, qty: 3, exitLevels: [{ qty: 3, takeProfit: 104, stopLoss: 96 }] }));
    expect(a.orders().filter((o) => o.levelId).map((o) => `${o.kind}:${o.qty}:${o.limitPrice ?? o.stopPrice}`)).toEqual(["tp:3:104", "sl:3:96"]);
    const lvl = a.orders()[0].exitLevels![0].id;
    a.cancel(`${id}:tp:${lvl}`);
    expect(a.orders().map((o) => o.kind)).toEqual(["order"]);
    // Filled without levels: no exits on the position.
    a.update(bar(1, 99, 99.5, 97, 98.5));
    expect(a.position()).toMatchObject({ qty: 3, takeProfit: null, stopLoss: null });
    expect(a.orders()).toEqual([]);
  });

  it("a snapshot keeps the levels", () => {
    const a = account(100);
    a.place(req({ qty: 3 }));
    a.setPositionExitLevels(levels);
    const b = ReplayAccount.restore(JSON.parse(JSON.stringify(a.snapshot())));
    expect(b.position()).toEqual(a.position());
    expect(b.orders()).toEqual(a.orders());
  });
});

describe("ReplayAccount: the exits follow the position", () => {
  const sides = (a: ReplayAccount) => a.executions().map((e) => [e.side, e.qty, e.price]);

  it("Reverse with a take profit and a stop loss: one market order of twice the position, the old exits go", () => {
    const a = account(100);
    a.place(req({ qty: 100, takeProfit: 110, stopLoss: 90 }));
    a.takeEvents();
    a.reverse();
    expect(sides(a)).toEqual([["buy", 100, 100], ["sell", 200, 100]]);
    expect(a.position()).toMatchObject({ side: "sell", qty: 100, takeProfit: null, stopLoss: null });
    expect(a.takeEvents().map((e) => `${e.kind} ${e.label}`)).toEqual(["placed Market", "executed Market", "cancelled Take Profit", "cancelled Stop Loss"]);
    expect(a.orders()).toEqual([]);
  });

  it("Reverse with exit levels: they go too", () => {
    const a = account(100);
    a.place(req({ qty: 3, exitLevels: [{ qty: 1, takeProfit: 105, stopLoss: 95 }, { qty: 2, takeProfit: 110, stopLoss: 90 }] }));
    a.reverse();
    expect(a.position()).toMatchObject({ side: "sell", qty: 3 });
    expect(a.orders()).toEqual([]);
  });

  it("a market order of twice the position reverses it, with its own take profit only", () => {
    const a = account(100);
    a.place(req({ qty: 1, takeProfit: 110, stopLoss: 95 }));
    a.place(req({ side: "sell", qty: 2, takeProfit: 90 }));
    expect(sides(a)).toEqual([["buy", 1, 100], ["sell", 2, 100]]);
    expect(a.position()).toMatchObject({ side: "sell", qty: 1, takeProfit: 90, stopLoss: null });
  });

  it("a working stop that reverses the position puts its own brackets on the new one", () => {
    const a = account(100);
    a.place(req({ qty: 100, takeProfit: 110, stopLoss: 90 }));
    a.place(req({ side: "sell", type: "stop", qty: 200, stopPrice: 95, takeProfit: 80, stopLoss: 105 }));
    a.update(bar(1, 100, 101, 94, 96));
    expect(a.position()).toMatchObject({ side: "sell", qty: 100, avgPrice: 95, takeProfit: 80, stopLoss: 105 });
  });

  it("a level closes its quantity once, whatever the number of fills the position was built from", () => {
    const a = account(100);
    a.place(req({ qty: 3 }));
    a.place(req({ qty: 3 }));
    a.setPositionExitLevels([
      { qty: 2, takeProfit: 102, stopLoss: null },
      { qty: 4, takeProfit: 104, stopLoss: null },
    ]);
    expect(a.orders().map((o) => [o.kind, o.qty, o.limitPrice])).toEqual([["tp", 2, 102], ["tp", 4, 104]]);
    a.update(bar(1, 100, 103, 99.5, 102.5));
    expect(a.position()?.qty).toBe(4);
    a.update(bar(2, 102.5, 105, 102, 104.5));
    expect(a.position()).toBeNull();
    expect(a.netProfit).toBeCloseTo(2 * 2 + 4 * 4, 9);
  });

  it("an order's take profit / stop loss replaces the levels of the position it adds to", () => {
    const a = account(100);
    a.place(req({ qty: 5 }));
    a.setPositionExitLevels([
      { qty: 2, takeProfit: 110, stopLoss: 90 },
      { qty: 3, takeProfit: 112, stopLoss: 90 },
    ]);
    a.place(req({ qty: 3, type: "limit", limitPrice: 99, takeProfit: 108, stopLoss: 97 }));
    a.takeEvents();
    a.update(bar(1, 100, 100.5, 98.5, 99.5));
    expect(a.position()).toMatchObject({ qty: 8, takeProfit: 108, stopLoss: 97 });
    expect(a.position()?.exitLevels).toBeUndefined();
    expect(a.orders().map((o) => [o.id, o.qty])).toEqual([["position:tp", 8], ["position:sl", 8]]);
    expect(a.takeEvents().map((e) => `${e.kind} ${e.label} ${e.qty}`)).toEqual(["executed Limit 3", "cancelled Take Profit 2", "cancelled Stop Loss 2", "cancelled Take Profit 3", "cancelled Stop Loss 3"]);
    a.update(bar(2, 99.5, 99.8, 96, 96.5));
    expect(a.position()).toBeNull();
  });

  it("a partial close leaves no level larger than what is left of the position", () => {
    const a = account(100);
    a.place(req({ qty: 3, exitLevels: [{ qty: 2, takeProfit: 105, stopLoss: 95 }, { qty: 1, takeProfit: 110, stopLoss: 90 }] }));
    a.closePosition(2);
    expect(a.orders().map((o) => [o.kind, o.qty])).toEqual([["tp", 1], ["sl", 1]]);
    a.update(bar(1, 100, 100, 94, 96));
    expect(a.position()).toBeNull();
  });

  // The brackets of an order go to the position when it fills: one update or two, the stop closes the whole position.
  it.each([
    ["one update", [bar(1, 100, 100.2, 97.5, 97.8)]],
    ["two updates", [bar(1, 100, 100.2, 98.5, 98.8), bar(2, 98.8, 99, 97.5, 97.8)]],
  ])("an added order filled then stopped out in %s closes the position", (_, updates) => {
    for (const before of [null, 90]) {
      const a = account(100);
      a.place(req({ qty: 4, stopLoss: before }));
      a.place(req({ qty: 3, type: "limit", limitPrice: 99, takeProfit: 105, stopLoss: 98 }));
      for (const u of updates) a.update(u);
      expect(sides(a)).toEqual([["buy", 4, 100], ["buy", 3, 99], ["sell", 7, 98]]);
      expect(a.position()).toBeNull();
      expect(a.orders()).toEqual([]);
    }
  });

  it("a stop loss set after an added order's level was stopped out in the same update still fills", () => {
    const a = account(100);
    a.place(req({ qty: 4 }));
    a.place(req({ qty: 3, type: "limit", limitPrice: 99, exitLevels: [{ qty: 3, takeProfit: 105, stopLoss: 98 }] }));
    a.update(bar(1, 100, 100.2, 97.5, 97.8));
    expect(sides(a)).toEqual([["buy", 4, 100], ["buy", 3, 99], ["sell", 3, 98]]);
    // The level has filled: it is not shown on the 4 left.
    expect(a.position()).toMatchObject({ qty: 4 });
    expect(a.orders()).toEqual([]);
    a.closePosition(1);
    a.setPositionBrackets(null, 95);
    expect(a.position()).toMatchObject({ qty: 3, stopLoss: 95 });
    a.update(bar(2, 97.8, 98, 90, 91));
    expect(a.position()).toBeNull();
  });

  it("opens a session saved before the exits were orders, with the same result", () => {
    // Saved by 0.6.14.
    const order = { symbol: "X", limitPrice: null, stopPrice: null, takeProfit: null, stopLoss: null };
    const log = [
      { at: 0, cmd: { op: "place", req: { ...order, side: "buy", type: "limit", qty: 2, limitPrice: 99, takeProfit: 105, stopLoss: 95 } } },
      {
        at: 2,
        cmd: {
          op: "place",
          req: { ...order, side: "sell", type: "stopLimit", qty: 3, limitPrice: 101, stopPrice: 102, exitLevels: [{ qty: 1, takeProfit: 98, stopLoss: 106 }, { qty: 2, takeProfit: 95, stopLoss: 107 }] },
        },
      },
      { at: 4, cmd: { op: "cancel", id: "position:tp:2" } },
      { at: 4, cmd: { op: "close", qty: 1 } },
      { at: 4, cmd: { op: "brackets", tp: 90, sl: 110 } },
      { at: 4, cmd: { op: "place", req: { ...order, side: "buy", type: "limit", qty: 1, limitPrice: 80, takeProfit: 120 } } },
    ];
    const bars = [bar(0, 100, 100, 100, 100), bar(1, 100, 100.5, 98.5, 100), bar(2, 100, 106, 99.5, 104), bar(3, 104, 104.5, 101.5, 102.5), bar(4, 102.5, 103, 97.5, 98.5)];
    const settings = { ...DEFAULT_REPLAY_SETTINGS, commissionType: "cash_per_contract" as const, commissionValue: 0.1 };
    const a = ReplayAccount.restore({ symbol: "X", sym: { ...DEFAULT_SYMBOL, qtyStep: 0.01 }, settings, currency: "USD", bars, log });
    expect(sides(a)).toEqual([["buy", 2, 99], ["sell", 2, 105], ["sell", 3, 102], ["buy", 1, 98], ["buy", 1, 98.5]]);
    expect(a.position()).toMatchObject({ side: "sell", qty: 1, avgPrice: 102, takeProfit: 90, stopLoss: 110 });
    expect(a.orders().map((o) => o.id)).toEqual(["3", "3:tp", "position:tp", "position:sl"]);
    expect(a.netProfit).toBeCloseTo(18.6, 9);
  });
});

describe("ReplayAccount: quantities on the 0.01 step", () => {
  it("every quantity of two decimals up to 10 fills whole, at market and at a limit", () => {
    const wrong: number[] = [];
    for (let k = 1; k <= 1000; k++) {
      const a = account(100);
      a.place(req({ qty: k / 100 }));
      a.place(req({ type: "limit", limitPrice: 99, qty: k / 100 }));
      a.update(bar(1, 100, 101, 98, 100));
      if (Math.abs((a.position()?.qty ?? 0) - k / 50) > 1e-9) wrong.push(k / 100);
    }
    expect(wrong).toEqual([]);
  });

  it("closes a position built from several fills whole, by hand, at the end of the session and at its stop loss", () => {
    for (const fills of [[2, 0.01], [0.01, 0.06], [0.1, 0.2], [0.7, 0.1, 0.3], [4.35, 1.1, 0.29]]) {
      const open = () => {
        const a = account(100);
        for (const qty of fills) a.place(req({ qty }));
        return a;
      };
      const byHand = open();
      byHand.closePosition();
      const typed = open();
      typed.closePosition(Number(fills.reduce((x, y) => x + y, 0).toFixed(2)));
      const atEnd = open();
      atEnd.flatten();
      const stopped = open();
      stopped.setPositionBrackets(null, 95);
      stopped.update(bar(1, 100, 100, 94, 96));
      for (const a of [byHand, typed, atEnd, stopped]) {
        expect(a.position()).toBeNull();
        expect(a.report().trades.filter((t) => t.open)).toEqual([]);
      }
      expect(typed.report().trades[0].exit.signal).toBe("Close position");
    }
  });

  it("reverses a position built from several fills", () => {
    const a = account(100);
    a.place(req({ qty: 0.1 }));
    a.place(req({ qty: 0.2 }));
    a.reverse();
    expect(a.position()?.side).toBe("sell");
    expect(a.position()?.qty).toBeCloseTo(0.3, 9);
  });
});
