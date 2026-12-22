/*
 * Risk rules of a Bar Replay paper account, as a prop firm or a trading plan sets them. Each rule is off at 0 (or
 * false); with every rule off the account trades as it always did.
 *
 *   - maxRiskPerTrade: the loss of a new order at its stop loss (commission of both fills included) is at most this
 *     much cash;
 *   - dailyLossLimit: the remaining budget of the trading day is the limit, less the day's realized loss (a profit
 *     does not widen it), less the risk of the open position and the working orders at their stop losses; a new
 *     order must fit in it. When the day's realized result plus the open profit reaches minus the limit, the
 *     orders are cancelled, the position is closed and no new order is taken until the next trading day;
 *   - maxDrawdown: the same with the whole account: its balance may not fall more than this below the initial
 *     capital (a static drawdown); reaching it closes the account for good;
 *   - maxTradesPerDay: orders filled in the trading day plus the working ones;
 *   - maxOpenOrders: the open position plus the working orders;
 *   - minRewardRisk: the take profit is at least this many times the stop loss distance from the entry;
 *   - maxSpreadPercentOfStop: the spread is at most this percent of the stop loss distance;
 *   - requireStopLoss: every new order, and the open position, has a stop loss.
 *
 * The trading day starts at `dayStart` (minutes after midnight in the symbol's time zone): 17:00 New York is the
 * forex day.
 *
 * An order that reduces the open position (and does not reverse it) is never refused.
 */
import { localDay } from "../session/zone";
import { translate, translateWith } from "../../i18n/translator";
import type { CommissionType } from "../../backtester/types";

export const STOP_REQUIRED = "A stop loss is required";
export const LOCKED_DAY = "Daily loss limit reached: no new orders until the next trading day";
export const LOCKED_ACCOUNT = "Max drawdown reached: the account is closed for trading";
export const LIMIT_REACHED_DAY = "Daily loss limit reached: orders cancelled, position closed, no new orders until the next trading day";
export const LIMIT_REACHED_ACCOUNT = "Max drawdown reached: orders cancelled, position closed, the account is closed for trading";

export type ReplayRules = {
  /** Start of the trading day: minutes after midnight in the symbol's time zone (1020 = 17:00). */
  dayStart: number;
  maxRiskPerTrade: number;
  dailyLossLimit: number;
  maxDrawdown: number;
  maxTradesPerDay: number;
  maxOpenOrders: number;
  minRewardRisk: number;
  maxSpreadPercentOfStop: number;
  requireStopLoss: boolean;
};

export const DEFAULT_REPLAY_RULES: ReplayRules = {
  dayStart: 0,
  maxRiskPerTrade: 0,
  dailyLossLimit: 0,
  maxDrawdown: 0,
  maxTradesPerDay: 0,
  maxOpenOrders: 0,
  minRewardRisk: 0,
  maxSpreadPercentOfStop: 0,
  requireStopLoss: false,
};

/** Rules saved by an older version (or none): the missing ones off. */
export function normalizeRules(r: Partial<ReplayRules> | null | undefined): ReplayRules {
  const out = { ...DEFAULT_REPLAY_RULES };
  for (const k of Object.keys(out) as (keyof ReplayRules)[]) {
    const v = r?.[k];
    if (k === "requireStopLoss") out.requireStopLoss = v === true;
    else if (typeof v === "number" && Number.isFinite(v) && v >= 0) (out[k] as number) = v;
  }
  out.dayStart = Math.min(1439, Math.floor(out.dayStart));
  return out;
}

export function rulesActive(r: ReplayRules): boolean {
  return (
    r.requireStopLoss ||
    r.maxRiskPerTrade > 0 ||
    r.dailyLossLimit > 0 ||
    r.maxDrawdown > 0 ||
    r.maxTradesPerDay > 0 ||
    r.maxOpenOrders > 0 ||
    r.minRewardRisk > 0 ||
    r.maxSpreadPercentOfStop > 0
  );
}

/** The trading day of UNIX-seconds `sec`: the local day of the time shifted so that `dayStart` is midnight (17:00
 *  New York belongs to the next day's date). */
export function tradingDay(timeZone: string, dayStart: number, sec: number): number {
  return localDay(timeZone, sec + ((1440 - dayStart) % 1440) * 60);
}

/** One exit of an order or of the position: its quantity, take profit and stop loss. */
export type Leg = { qty: number; tp: number | null; sl: number | null };

export type Costs = { commissionType: CommissionType; commissionValue: number; pointValue: number };

/** Commission of one fill of `qty` at `price` (the strategy commission types). */
export function fillCommission(c: Costs, qty: number, price: number): number {
  switch (c.commissionType) {
    case "percent":
      return (c.commissionValue / 100) * Math.abs(price) * qty * c.pointValue;
    case "cash_per_contract":
      return c.commissionValue * qty;
    case "cash_per_order":
      return c.commissionValue;
  }
}

/** The loss of exits `legs` from `entry` at their stop losses, the commission of both fills included; Infinity when
 *  a leg has none. */
export function legsRisk(c: Costs, entry: number, legs: Leg[]): number {
  let risk = 0;
  for (const l of legs) {
    if (l.sl === null) return Infinity;
    risk += Math.abs(entry - l.sl) * l.qty * c.pointValue + fillCommission(c, l.qty, entry) + fillCommission(c, l.qty, l.sl);
  }
  return risk;
}

/** What a new order is checked against. */
export type RuleContext = {
  rules: ReplayRules;
  costs: Costs;
  /** Ask minus bid. */
  spread: number;
  initialCapital: number;
  /** Net profit of the closed trades, all of them and those closed in the trading day. */
  realized: number;
  realizedToday: number;
  /** Loss at the stop losses of the open position and the working orders (the order checked left out). */
  openRisk: number;
  /** Orders filled in the trading day and the working orders (the order checked left out). */
  tradesToday: number;
  workingOrders: number;
  hasPosition: boolean;
  locked: "day" | "account" | null;
};

const money = (v: number) => (Math.round(v * 100) / 100).toFixed(2);
const qtyText = (q: number) => String(Number(q.toFixed(8)));

/**
 * Why a new order (or a changed one) is refused, null when every rule lets it through. `entry` is the price it
 * fills at (the ask for a buy), `legs` its exits.
 */
export function refuseOrder(ctx: RuleContext, entry: number, legs: Leg[], qtyStep: number): string | null {
  const r = ctx.rules;
  if (ctx.locked === "account") return translate(LOCKED_ACCOUNT);
  if (ctx.locked === "day") return translate(LOCKED_DAY);
  if (r.maxOpenOrders > 0 && ctx.workingOrders + (ctx.hasPosition ? 1 : 0) + 1 > r.maxOpenOrders)
    return translateWith("At most {0} open position and orders", String(r.maxOpenOrders));
  if (r.maxTradesPerDay > 0 && ctx.tradesToday + 1 > r.maxTradesPerDay) return translateWith("At most {0} trades a day", String(r.maxTradesPerDay));
  const withStop = legs.filter((l) => l.sl !== null);
  if (r.requireStopLoss && withStop.length < legs.length) return translate(STOP_REQUIRED);
  const stopDistance = withStop.length ? Math.min(...withStop.map((l) => Math.abs(entry - (l.sl as number)))) : null;
  if (r.maxSpreadPercentOfStop > 0 && stopDistance !== null && ctx.spread > (r.maxSpreadPercentOfStop / 100) * stopDistance + 1e-12)
    return translateWith("The spread is {0} % of the stop loss distance (at most {1} %)", ((ctx.spread / stopDistance) * 100).toFixed(1), String(r.maxSpreadPercentOfStop));
  if (r.minRewardRisk > 0) {
    if (legs.some((l) => l.tp === null || l.sl === null)) return translateWith("A take profit and a stop loss are required (reward:risk at least {0})", String(r.minRewardRisk));
    const reward = legs.reduce((s, l) => s + Math.abs((l.tp as number) - entry) * l.qty, 0);
    const riskDist = legs.reduce((s, l) => s + Math.abs(entry - (l.sl as number)) * l.qty, 0);
    const rr = riskDist > 0 ? reward / riskDist : 0;
    if (rr < r.minRewardRisk - 1e-9) return translateWith("Reward:risk {0} is below {1}", rr.toFixed(2), String(r.minRewardRisk));
  }
  const risk = legsRisk(ctx.costs, entry, legs);
  const qty = legs.reduce((s, l) => s + l.qty, 0);
  /** The largest quantity whose risk fits `cash`, on the quantity step: the risk grows with the quantity, except a
   *  commission per order. */
  const fits = (cash: number) => {
    if (!Number.isFinite(risk) || qty <= 0) return null;
    const fixed = ctx.costs.commissionType === "cash_per_order" ? 2 * ctx.costs.commissionValue * legs.length : 0;
    const perUnit = (risk - fixed) / qty;
    const q = perUnit > 0 ? Math.floor((cash - fixed) / perUnit / qtyStep + 1e-9) * qtyStep : 0;
    return q;
  };
  /** `text` ("… {0} … {1}"), with the quantity that fits when there is one. */
  const tooMuch = (text: string, withQty: string, limit: number, cash: number) => {
    const q = fits(cash);
    return q ? translateWith(withQty, money(risk), money(limit), qtyText(q)) : translateWith(text, money(risk), money(limit));
  };
  if (r.maxRiskPerTrade > 0) {
    if (!Number.isFinite(risk)) return translate("A stop loss is required by the max risk per trade");
    if (risk > r.maxRiskPerTrade + 1e-9)
      return tooMuch("Risk {0} is above {1} per trade", "Risk {0} is above {1} per trade (at most {2})", r.maxRiskPerTrade, r.maxRiskPerTrade);
  }
  if (r.dailyLossLimit > 0) {
    if (!Number.isFinite(risk)) return translate("A stop loss is required by the daily loss limit");
    const budget = Math.max(0, r.dailyLossLimit + Math.min(0, ctx.realizedToday) - ctx.openRisk);
    if (risk > budget + 1e-9)
      return tooMuch("Risk {0} is above the {1} left of the daily loss limit", "Risk {0} is above the {1} left of the daily loss limit (at most {2})", budget, budget);
  }
  if (r.maxDrawdown > 0) {
    if (!Number.isFinite(risk)) return translate("A stop loss is required by the max drawdown");
    const room = Math.max(0, ctx.initialCapital + ctx.realized - (ctx.initialCapital - r.maxDrawdown) - ctx.openRisk);
    if (risk > room + 1e-9)
      return tooMuch("Risk {0} is above the {1} left of the max drawdown", "Risk {0} is above the {1} left of the max drawdown (at most {2})", room, room);
  }
  return null;
}

/** Which limit the account result reached, null when none: `dayResult` is the trading day's realized result plus
 *  the open profit, `balance` the initial capital plus the realized and open profit. */
export function limitReached(r: ReplayRules, dayResult: number, equity: number, initialCapital: number): "day" | "account" | null {
  if (r.maxDrawdown > 0 && equity <= initialCapital - r.maxDrawdown + 1e-9) return "account";
  if (r.dailyLossLimit > 0 && dayResult <= -r.dailyLossLimit + 1e-9) return "day";
  return null;
}
