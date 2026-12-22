/*
 * Random sessions of the replay account (fixed seeds): every order type, brackets, exit levels, changes, cancels,
 * partial closes and reversals on random updates. What must always hold:
 *   - the fills net to the position;
 *   - every exit shown is on the closing side; a take profit / stop loss is for the whole position, the levels
 *     together for at most the position, and the position has one or the other;
 *   - an exit shown is live: an update through its price fills it (checked on a copy of the account), and none is
 *     left behind the price after an update;
 *   - nothing is left on a flat position, and no order the account does not show fills;
 *   - the session opens again from its snapshot as it was.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_REPLAY_SETTINGS, ReplayAccount } from "../replay-account";
import { DEFAULT_SYMBOL, type Bar } from "../../../backtester/types";
import type { ExitLevel, OrderRequest, OrderType, Side, TradingOrder } from "../types";

const SEEDS = 60;
const STEPS = 30;
const T0 = 1_776_902_400;

function random(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const net = (a: ReplayAccount) => a.executions().reduce((s, e) => s + (e.side === "buy" ? e.qty : -e.qty), 0);
const copy = (a: ReplayAccount) => ReplayAccount.restore(structuredClone(a.snapshot()));

/** Exit `x` fills at `price`: a sell's take profit and a buy's stop loss wait above the price, the others below. */
const reaches = (x: TradingOrder, price: number) => {
  const level = (x.limitPrice ?? x.stopPrice)!;
  return (x.side === "sell") === (x.kind === "tp") ? price >= level - 1e-9 : price <= level + 1e-9;
};

function check(a: ReplayAccount) {
  const p = a.position();
  const size = p?.qty ?? 0;
  expect(net(a)).toBeCloseTo(p?.side === "sell" ? -size : size, 6);
  const exits = a.orders().filter((o) => o.parentId === "position");
  if (!p) {
    expect(exits).toEqual([]);
    return;
  }
  const levels = p.exitLevels ?? [];
  expect(levels.length > 0 && (p.takeProfit !== null || p.stopLoss !== null)).toBe(false);
  expect(levels.reduce((s, l) => s + l.qty, 0)).toBeLessThanOrEqual(size + 1e-6);
  for (const o of exits) {
    expect(o.side).toBe(p.side === "buy" ? "sell" : "buy");
    if (!o.levelId) expect(o.qty).toBe(size);
    // Live: with the working orders out of the way, an update that jumps to its price fills it for its quantity.
    const b = copy(a);
    for (const w of b.orders()) if (w.kind === "order") b.cancel(w.id);
    const before = b.executions().length;
    const at = (o.limitPrice ?? o.stopPrice)!;
    b.update({ time: b.lastTime + 60, open: at, high: at, low: at, close: at, volume: 1 });
    const filled = b.executions().slice(before).reduce((s, e) => s + e.qty, 0);
    const reached = exits.filter((x) => reaches(x, at));
    const wanted = o.levelId ? levels.filter((l) => reached.some((x) => x.levelId === l.id)).reduce((s, l) => s + l.qty, 0) : size;
    expect(filled).toBeCloseTo(wanted, 6);
  }
}

function session(seed: number, step: number) {
  const rnd = random(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(rnd() * list.length)];
  const tick = (v: number) => Math.round(v * 100) / 100;
  const near = (d: number) => tick(a.last + (rnd() - 0.5) * 2 * d);
  const qty = () => (1 + Math.floor(rnd() * 8)) * step;
  const first: Bar = { time: T0, open: 100, high: 100, low: 100, close: 100, volume: 1 };
  const a = new ReplayAccount("X", { ...DEFAULT_SYMBOL, qtyStep: step }, DEFAULT_REPLAY_SETTINGS, "USD", first);

  const levels = (side: Side, entry: number): ExitLevel[] =>
    Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => {
      const up = side === "buy" ? 1 : -1;
      return { qty: qty(), takeProfit: rnd() < 0.8 ? tick(entry + up * rnd() * 4) : null, stopLoss: rnd() < 0.8 ? tick(entry - up * rnd() * 4) : null };
    });
  const request = (): OrderRequest => {
    const side = pick(["buy", "sell"] as const);
    const type = pick<OrderType>(["market", "limit", "stop", "stopLimit"]);
    const limitPrice = type === "limit" || type === "stopLimit" ? near(3) : null;
    const stopPrice = type === "stop" || type === "stopLimit" ? near(3) : null;
    const entry = limitPrice ?? stopPrice ?? a.last;
    const up = side === "buy" ? 1 : -1;
    const exits = rnd();
    return {
      symbol: "X",
      side,
      type,
      qty: qty(),
      limitPrice,
      stopPrice,
      takeProfit: exits < 0.4 ? tick(entry + up * rnd() * 4) : null,
      stopLoss: exits > 0.2 && exits < 0.6 ? tick(entry - up * rnd() * 4) : null,
      ...(exits > 0.75 ? { exitLevels: levels(side, entry) } : {}),
    };
  };
  const command = () => {
    const p = a.position();
    const shown = a.orders();
    const k = rnd();
    if (k < 0.45) a.place(request());
    else if (k < 0.55 && shown.length) a.cancel(pick(shown).id);
    else if (k < 0.65) {
      const w = shown.filter((o) => o.kind === "order");
      if (w.length) {
        const o = pick(w);
        a.modify(o.id, { ...request(), side: o.side, type: o.type });
      }
    } else if (p && k < 0.72) a.closePosition(rnd() < 0.7 ? qty() : null);
    else if (p && k < 0.79) a.reverse();
    else if (p && k < 0.9) a.setPositionBrackets(rnd() < 0.7 ? near(4) : null, rnd() < 0.7 ? near(4) : null);
    else if (p) a.setPositionExitLevels(levels(p.side, a.last));
  };

  for (let i = 1; i <= STEPS; i++) {
    if (rnd() < 0.7) command();
    check(a);
    const open = near(0.5);
    const close = near(2);
    a.update({ time: T0 + i * 60, open, high: tick(Math.max(open, close) + rnd()), low: tick(Math.min(open, close) - rnd()), close, volume: 1 });
    check(a);
    // An exit the update went through has filled.
    expect(a.orders().filter((o) => o.parentId === "position" && reaches(o, a.last))).toEqual([]);
  }
  const b = copy(a);
  expect([b.position(), b.orders(), b.executions()]).toEqual([a.position(), a.orders(), a.executions()]);
  a.flatten();
  expect(a.position()).toBeNull();
  expect(a.orders()).toEqual([]);
  // Flat with no order left: nothing fills any more.
  const fills = a.executions().length;
  a.update({ time: a.lastTime + 60, open: a.last, high: a.last * 2, low: 1, close: a.last, volume: 1 });
  expect(a.executions()).toHaveLength(fills);
}

describe("ReplayAccount: random sessions", () => {
  it.each([1, 0.01])("the fills, the position and its exits agree (quantity step %d)", (step) => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      try {
        session(seed, step);
      } catch (e) {
        throw new Error(`seed ${seed}, step ${step}: ${(e as Error).message}`);
      }
    }
  });
});
