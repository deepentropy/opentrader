import { describe, expect, it } from "vitest";
import { ReplayAccount, DEFAULT_REPLAY_SETTINGS, normalizeReplaySettings, type ReplaySettings } from "../replay-account";
import { DEFAULT_REPLAY_RULES, refuseOrder, tradingDay, type ReplayRules, type RuleContext } from "../replay-rules";
import { DEFAULT_SYMBOL, type Bar } from "../../../backtester/types";
import type { OrderRequest } from "../types";

const HOUR = 3600;
// Monday 04/05/2026 10:00 New York (14:00 UTC).
const T0 = 1_777_903_200;
const bar = (i: number, open: number, high: number, low: number, close: number): Bar => ({ time: T0 + i * HOUR, open, high, low, close, volume: 1 });

// A forex-like symbol: 5 decimals, quantity in units, 1 unit = 1 USD per price point.
const FX = { ...DEFAULT_SYMBOL, mintick: 0.00001, qtyStep: 1000, pointValue: 1, timezone: "America/New_York" };

const req = (p: Partial<OrderRequest>): OrderRequest => ({
  symbol: "FX:EURUSD",
  side: "buy",
  type: "market",
  qty: 100_000,
  limitPrice: null,
  stopPrice: null,
  takeProfit: null,
  stopLoss: null,
  ...p,
});

const settings = (s: Partial<ReplaySettings> = {}, rules: Partial<ReplayRules> = {}): ReplaySettings => ({
  ...DEFAULT_REPLAY_SETTINGS,
  initialCapital: 100_000,
  ...s,
  rules: { ...DEFAULT_REPLAY_RULES, ...rules },
});

const last = <T,>(xs: T[]): T | undefined => xs[xs.length - 1];

const account = (s: ReplaySettings, close = 1.1) => new ReplayAccount("FX:EURUSD", FX, s, "USD", bar(0, close, close + 0.0005, close - 0.0005, close));

describe("ReplayAccount spread", () => {
  it("buys at the ask and sells at the bid", () => {
    const a = account(settings({ spreadTicks: 10 })); // 1 pip
    expect(a.ask).toBeCloseTo(1.1001, 10);
    a.place(req({}));
    expect(a.position()?.avgPrice).toBeCloseTo(1.1001, 10);
    // Marked at the bid: the spread is the open loss.
    expect(a.position()?.pl).toBeCloseTo(-10, 6);
    a.closePosition();
    expect(a.report().trades[0].profit).toBeCloseTo(-10, 6);
  });

  it("values a short at the ask", () => {
    const a = account(settings({ spreadTicks: 10 }));
    a.place(req({ side: "sell" }));
    expect(a.position()).toMatchObject({ side: "sell", avgPrice: 1.1 });
    expect(a.position()?.pl).toBeCloseTo(-10, 6);
  });

  it("fills a buy limit when the ask reaches it, not the bid", () => {
    const a = account(settings({ spreadTicks: 10 }));
    a.place(req({ type: "limit", limitPrice: 1.095 }));
    // The bid low touches 1.0950: the ask is 1.0951, above the limit.
    a.update(bar(1, 1.1, 1.1002, 1.095, 1.099));
    expect(a.position()).toBeNull();
    a.update(bar(2, 1.099, 1.0992, 1.0949, 1.096));
    expect(a.position()?.avgPrice).toBeCloseTo(1.095, 10);
  });

  it("stops a short out when the ask reaches its stop loss", () => {
    const a = account(settings({ spreadTicks: 10 }));
    a.place(req({ side: "sell", stopLoss: 1.102 }));
    // The bid high 1.1019: the ask 1.1020 reaches the stop.
    a.update(bar(1, 1.1, 1.1019, 1.0995, 1.1005));
    expect(a.position()).toBeNull();
    const t = a.report().trades[0];
    expect(t.exit.price).toBeCloseTo(1.102, 10);
    expect(t.profit).toBeCloseTo(-200, 6);
  });

  it("stops a long out on the bid", () => {
    const a = account(settings({ spreadTicks: 10 }));
    a.place(req({ stopLoss: 1.098 })); // bought at 1.1001
    a.update(bar(1, 1.1, 1.1005, 1.0981, 1.099));
    expect(a.position()).not.toBeNull();
    a.update(bar(2, 1.099, 1.0995, 1.098, 1.0985));
    expect(a.position()).toBeNull();
    expect(a.report().trades[0].profit).toBeCloseTo(-210, 6);
  });

  it("is off by default: bid = ask", () => {
    const a = account(settings());
    expect(a.ask).toBe(a.last);
    a.place(req({}));
    expect(a.position()?.avgPrice).toBe(1.1);
  });
});

describe("ReplayAccount stop loss first", () => {
  // Long at 1.1000, TP 1.1020, SL 1.0980; the open is nearer the high: the reference path goes up first.
  const both = bar(1, 1.1005, 1.1025, 1.0975, 1.1);
  const run = (stopLossFirst: boolean) => {
    const a = account(settings({ stopLossFirst }));
    a.place(req({ takeProfit: 1.102, stopLoss: 1.098 }));
    a.update(both);
    return a.report().trades[0];
  };

  it("fills the take profit when the open is nearer the high (reference path)", () => {
    expect(run(false).exit.price).toBeCloseTo(1.102, 10);
  });

  it("fills the stop loss with stopLossFirst", () => {
    expect(run(true).exit.price).toBeCloseTo(1.098, 10);
  });
});

describe("ReplayAccount risk rules", () => {
  it("requires a stop loss", () => {
    const a = account(settings({}, { requireStopLoss: true }));
    expect(a.place(req({}))).toBeNull();
    expect(a.takeEvents()).toMatchObject([{ kind: "rejected", message: "A stop loss is required" }]);
    expect(a.place(req({ stopLoss: 1.098 }))).not.toBeNull();
  });

  it("limits the risk per trade, commission included, and says the quantity that fits", () => {
    // 20 pips on 100,000 = 200 USD, plus 2 x 3.5 commission.
    const a = account(settings({ commissionType: "cash_per_order", commissionValue: 3.5 }, { maxRiskPerTrade: 150 }));
    expect(a.place(req({ stopLoss: 1.098 }))).toBeNull();
    expect(a.takeEvents()[0].message).toBe("Risk 207.00 is above 150.00 per trade (at most 71000)");
    expect(a.place(req({ qty: 71_000, stopLoss: 1.098 }))).not.toBeNull();
  });

  it("asks for a minimum reward:risk", () => {
    const a = account(settings({}, { minRewardRisk: 2 }));
    expect(a.place(req({ stopLoss: 1.098, takeProfit: 1.103 }))).toBeNull();
    expect(a.takeEvents()[0].message).toBe("Reward:risk 1.50 is below 2");
    expect(a.place(req({ stopLoss: 1.098, takeProfit: 1.104 }))).not.toBeNull();
  });

  it("limits the spread to a percent of the stop distance", () => {
    const a = account(settings({ spreadTicks: 10 }, { maxSpreadPercentOfStop: 15 }));
    // Bought at 1.1001, stop 5 pips away: the spread is 20 % of it.
    expect(a.place(req({ stopLoss: 1.0996 }))).toBeNull();
    expect(a.takeEvents()[0].message).toBe("The spread is 20.0 % of the stop loss distance (at most 15 %)");
    expect(a.place(req({ stopLoss: 1.0991 }))).not.toBeNull();
  });

  it("limits the open position and orders, and the trades of a day", () => {
    const a = account(settings({}, { maxOpenOrders: 2, maxTradesPerDay: 3 }));
    expect(a.place(req({ type: "limit", limitPrice: 1.09 }))).not.toBeNull();
    expect(a.place(req({ type: "limit", limitPrice: 1.08 }))).not.toBeNull();
    expect(a.place(req({ type: "limit", limitPrice: 1.07 }))).toBeNull();
    expect(last(a.takeEvents())?.message).toBe("At most 2 open position and orders");
    a.cancel("1");
    a.cancel("2");
    a.place(req({}));
    a.closePosition();
    a.place(req({ side: "sell" }));
    a.closePosition();
    // Two filled today and one working: a fourth is refused.
    expect(a.place(req({ type: "limit", limitPrice: 1.09 }))).not.toBeNull();
    a.takeEvents();
    expect(a.place(req({ type: "limit", limitPrice: 1.08 }))).toBeNull();
    expect(last(a.takeEvents())?.message).toBe("At most 3 trades a day");
  });

  it("keeps new risk inside what is left of the daily loss limit", () => {
    const a = account(settings({}, { dailyLossLimit: 300 }));
    // 200 at risk in the position: 100 left.
    a.place(req({ stopLoss: 1.098 }));
    expect(a.place(req({ type: "limit", limitPrice: 1.09, stopLoss: 1.088 }))).toBeNull();
    expect(last(a.takeEvents())?.message).toBe("Risk 200.00 is above the 100.00 left of the daily loss limit (at most 50000)");
    expect(a.place(req({ type: "limit", limitPrice: 1.09, stopLoss: 1.088, qty: 50_000 }))).not.toBeNull();
  });

  it("stops the day at the daily loss limit and trades again the next day (17:00 New York)", () => {
    const a = account(settings({}, { dailyLossLimit: 300, dayStart: 17 * 60 }));
    a.place(req({ stopLoss: 1.098 }));
    a.update(bar(1, 1.1, 1.1, 1.0975, 1.0985)); // stopped: -200
    expect(a.lockedBy).toBeNull();
    a.place(req({ qty: 50_000, stopLoss: 1.096 })); // 1.0985 - 1.0960 = 25 pips x 50,000 = 125 > 100 left
    expect(last(a.takeEvents())?.message).toMatch(/left of the daily loss limit/);
    a.place(req({ qty: 40_000, stopLoss: 1.096 })); // 100: fits
    a.update(bar(2, 1.0985, 1.0986, 1.0955, 1.096));
    // -300 in the day: locked, nothing open.
    expect(a.lockedBy).toBe("day");
    expect(a.position()).toBeNull();
    expect(a.place(req({ stopLoss: 1.09 }))).toBeNull();
    expect(last(a.takeEvents())?.message).toBe("Daily loss limit reached: no new orders until the next trading day");
    // 16:00 New York (bar 6): still the same trading day; 17:00 (bar 7) the next one.
    a.update(bar(6, 1.096, 1.097, 1.095, 1.096));
    expect(a.lockedBy).toBe("day");
    a.update(bar(7, 1.096, 1.097, 1.095, 1.096));
    expect(a.lockedBy).toBeNull();
    expect(a.place(req({ stopLoss: 1.094 }))).not.toBeNull();
  });

  it("needs a stop loss for the daily loss limit", () => {
    const a = account(settings({}, { dailyLossLimit: 300 }));
    expect(a.place(req({}))).toBeNull();
    expect(last(a.takeEvents())?.message).toBe("A stop loss is required by the daily loss limit");
  });

  it("closes what is left when a gap through the stop loss passes the daily limit", () => {
    const a = account(settings({}, { dailyLossLimit: 300 }));
    a.place(req({ stopLoss: 1.098 }));
    a.place(req({ side: "sell", type: "limit", limitPrice: 1.11, qty: 50_000, stopLoss: 1.111 }));
    // Opens at 1.0960, below the stop: filled there, -400.
    a.update(bar(1, 1.096, 1.0965, 1.0955, 1.096));
    expect(a.lockedBy).toBe("day");
    expect(a.orders()).toEqual([]);
    expect(a.takeEvents().some((e) => e.label === "Risk rules")).toBe(true);
  });

  it("closes the account for good at the max drawdown", () => {
    const a = account(settings({}, { maxDrawdown: 500 }));
    a.place(req({ qty: 200_000, stopLoss: 1.098 })); // 400 at risk
    a.update(bar(1, 1.097, 1.0975, 1.0965, 1.097)); // gap: -600
    expect(a.lockedBy).toBe("account");
    a.update(bar(30, 1.0975, 1.098, 1.097, 1.0975));
    expect(a.lockedBy).toBe("account");
    expect(a.place(req({ qty: 1000, stopLoss: 1.09 }))).toBeNull();
  });

  it("always lets an order reduce the position", () => {
    const a = account(settings({}, { dailyLossLimit: 300, requireStopLoss: true }));
    a.place(req({ stopLoss: 1.098 }));
    expect(a.place(req({ side: "sell", qty: 50_000 }))).not.toBeNull();
    expect(a.position()?.qty).toBe(50_000);
  });

  it("keeps the stop loss of the position and refuses a wider one beyond the limit", () => {
    const a = account(settings({}, { requireStopLoss: true, maxRiskPerTrade: 250 }));
    a.place(req({ stopLoss: 1.098, takeProfit: 1.104 }));
    a.takeEvents();
    a.setPositionBrackets(1.104, null);
    expect(a.position()?.stopLoss).toBe(1.098);
    expect(last(a.takeEvents())?.message).toBe("A stop loss is required");
    a.setPositionBrackets(1.104, 1.097); // 300 at risk
    expect(a.position()?.stopLoss).toBe(1.098);
    a.setPositionBrackets(1.104, 1.0985); // tighter: fine
    expect(a.position()?.stopLoss).toBe(1.0985);
  });

  it("refuses a change of a working order that breaks the rules", () => {
    const a = account(settings({}, { maxRiskPerTrade: 250 }));
    const id = a.place(req({ type: "limit", limitPrice: 1.09, stopLoss: 1.088 }))!;
    a.modify(id, req({ type: "limit", limitPrice: 1.09, stopLoss: 1.085 }));
    expect(a.orders().find((o) => o.id === id)?.stopLoss).toBe(1.088);
    expect(last(a.takeEvents())?.kind).toBe("rejected");
  });

  it("rebuilds the same account from its orders when the settings change", () => {
    const a = account(settings({}, { dailyLossLimit: 300 }));
    a.place(req({ stopLoss: 1.098 }));
    a.update(bar(1, 1.096, 1.0965, 1.0955, 1.096)); // gap: -400
    expect(a.lockedBy).toBe("day");
    a.applySettings(settings({ commissionType: "cash_per_order", commissionValue: 1 }, { dailyLossLimit: 300 }));
    expect(a.lockedBy).toBe("day");
    a.applySettings(settings({}, { dailyLossLimit: 500 }));
    expect(a.lockedBy).toBeNull();
    expect(a.report().trades).toHaveLength(1);
  });
});

describe("replay rules helpers", () => {
  it("counts the forex day from 17:00 New York", () => {
    const at = (h: number) => tradingDay("America/New_York", 17 * 60, T0 + (h - 10) * HOUR);
    expect(at(16)).toBe(at(10));
    expect(at(17)).toBe(at(10) + 1);
    expect(tradingDay("America/New_York", 0, T0)).toBe(at(10));
  });

  it("fills in the settings an older version saved", () => {
    const s = normalizeReplaySettings({ initialCapital: 5000, currency: "NONE", commissionType: "percent", commissionValue: 0 } as ReplaySettings);
    expect(s).toMatchObject({ initialCapital: 5000, spreadTicks: 0, stopLossFirst: false, rules: DEFAULT_REPLAY_RULES });
  });

  it("lets everything through with the rules off", () => {
    const ctx: RuleContext = {
      rules: DEFAULT_REPLAY_RULES,
      costs: { commissionType: "percent", commissionValue: 0, pointValue: 1 },
      spread: 0,
      initialCapital: 1000,
      realized: -5000,
      realizedToday: -5000,
      openRisk: 1e9,
      tradesToday: 99,
      workingOrders: 99,
      hasPosition: true,
      locked: null,
    };
    expect(refuseOrder(ctx, 1, [{ qty: 1e9, tp: null, sl: null }], 1)).toBeNull();
  });
});
