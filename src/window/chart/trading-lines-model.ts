import { translateWith } from "../../i18n/translator";
import { localNumber } from "../../i18n/format";
/*
 * Texts and prices of the chart trading lines (Bar Replay trading): chip
 * labels, the dialog summaries, tick snapping, the default bracket of a
 * position and the order request a dragged line sends.
 */
import { parentPosition, type ExitLevel, type OrderRequest, type TradingExecution, type TradingOrder, type TradingPosition } from "../../data/trading/types";

/** Default bracket distances in ticks (the order ticket's). */
export const TP_TICKS = 75;
export const SL_TICKS = 25;

const TYPE_TEXT: Record<TradingOrder["type"], string> = {
  market: "Market",
  limit: "Limit",
  stop: "Stop",
  stopLimit: "Stop Limit",
};

/** "Market", "Limit", "Stop", "Stop Limit". */
export function orderTypeText(t: TradingOrder["type"]): string {
  return TYPE_TEXT[t];
}

/** Decimals of a price tick (0.01 → 2, 0.25 → 2, 1 → 0). */
export function tickDecimals(tick: number): number {
  if (!Number.isFinite(tick) || tick <= 0) return 2;
  const s = String(tick);
  if (s.includes("e-")) return Number(s.split("e-")[1]);
  return s.includes(".") ? s.split(".")[1].length : 0;
}

/** A price of a line or a summary, in the interface language's marks ("1 234,50"). */
export function fmtPrice(v: number, tick: number): string {
  return localNumber(v.toFixed(Math.max(2, tickDecimals(tick))));
}

export function fmtQty(v: number): string {
  return localNumber(Number.isInteger(v) ? String(v) : String(Number(v.toFixed(8))));
}

/** Nearest tick level. */
export function snapToTick(p: number, tick: number): number {
  if (!Number.isFinite(tick) || tick <= 0) return p;
  return Number((Math.round(p / tick) * tick).toFixed(tickDecimals(tick)));
}

/** The price a line of `o` sits at: the stop of stop orders, else the limit. */
export function orderLinePrice(o: TradingOrder): number | null {
  if (o.kind === "tp") return o.limitPrice;
  if (o.kind === "sl") return o.stopPrice;
  // A stop-limit whose stop was reached works as its limit.
  if (o.type === "stopLimit" && o.stopTriggered) return o.limitPrice;
  return o.type === "stop" || o.type === "stopLimit" ? o.stopPrice : o.limitPrice;
}

/** A stop-limit order waiting for its stop shows its limit price on a
 *  dotted line of its own (reference app). */
export const hasLimitLine = (o: TradingOrder) => o.kind === "order" && o.type === "stopLimit" && !o.stopTriggered && o.limitPrice !== null;

/** A line of an order: its main line (the stop of a stop-limit until the
 *  stop is reached) or the limit line of a stop-limit. Key "<id>" or
 *  "<id>#limit". */
export type OrderLine = { key: string; id: string; limit: boolean };

/** The lines of `list` in drawing order (reference app: the last placed on
 *  top): the position's brackets, then each order followed by its own
 *  brackets. A line already in `prev` (by key) is reused as it is. */
export function orderLines(list: TradingOrder[], prev: ReadonlyMap<string, OrderLine>): OrderLine[] {
  const seq = (o: TradingOrder) => Number(o.kind === "order" ? o.id : o.parentId) || 0;
  const rank = (o: TradingOrder) => (parentPosition(o.parentId) !== null ? -1 : seq(o));
  const out: OrderLine[] = [];
  const add = (key: string, id: string, limit: boolean) => out.push(prev.get(key) ?? { key, id, limit });
  for (const { o } of list
    .map((o, i) => ({ o, i }))
    .sort((a, b) => rank(a.o) - rank(b.o) || (a.o.kind === "order" ? -1 : 0) - (b.o.kind === "order" ? -1 : 0) || a.i - b.i)) {
    add(o.id, o.id, false);
    if (hasLimitLine(o)) add(`${o.id}#limit`, o.id, true);
  }
  return out;
}

/** Order chip text: "Buy limit", "Sell stop limit"; brackets "Take profit" /
 *  "Stop loss" (reference app). */
export function orderChipText(o: TradingOrder): string {
  if (o.kind === "tp") return "Take profit";
  if (o.kind === "sl") return "Stop loss";
  return `${o.side === "buy" ? "Buy" : "Sell"} ${TYPE_TEXT[o.type].toLowerCase()}`;
}

/** Cancel order dialog line: "Buy Limit 1 @ 640.00"; a bracket "TP 1 @ 640.75" /
 *  "SL 1 @ 639.75" (reference app). */
export function orderSummary(o: TradingOrder, tick: number): string {
  const price = orderLinePrice(o);
  const at = price !== null && o.type !== "market" ? ` @ ${fmtPrice(price, tick)}` : "";
  if (o.kind !== "order") return `${o.kind === "tp" ? "TP" : "SL"} ${fmtQty(o.qty)}${at}`;
  return `${o.side === "buy" ? "Buy" : "Sell"} ${TYPE_TEXT[o.type]} ${fmtQty(o.qty)}${at}`;
}

/** Header of a line's context menu: "Buy 1 @640.00 Limit"; a bracket "Sell 1 @640.75 Take profit". */
export function orderMenuTitle(o: TradingOrder, tick: number): string {
  const price = orderLinePrice(o);
  const type = o.kind === "tp" ? "Take profit" : o.kind === "sl" ? "Stop loss" : TYPE_TEXT[o.type];
  return `${o.side === "buy" ? "Buy" : "Sell"} ${fmtQty(o.qty)}${price !== null ? ` @${fmtPrice(price, tick)}` : ""} ${type}`;
}

/** Cancel dialog title: "Cancel order", "Cancel take profit order", "Cancel stop loss order"; a level's line cancels
 *  its whole level: "Cancel exit level" (reference). */
export function cancelTitle(o: TradingOrder): string {
  if (o.levelId) return "Cancel exit level";
  return o.kind === "tp" ? "Cancel take profit order" : o.kind === "sl" ? "Cancel stop loss order" : "Cancel order";
}

/** Quantity on the position chip: negative for a short ("−1", reference app). */
export function positionQtyText(p: TradingPosition): string {
  return p.side === "sell" ? `−${fmtQty(p.qty)}` : fmtQty(p.qty);
}

/** Close position dialog line: "Long 1 @ 651.42". */
export function positionSummary(p: TradingPosition, tick: number): string {
  return `${p.side === "buy" ? "Long" : "Short"} ${fmtQty(p.qty)} @ ${fmtPrice(p.avgPrice, tick)}`;
}

/** Execution label: "1 @ 651.42". */
export function executionLabel(e: TradingExecution, tick: number): string {
  return `${fmtQty(e.qty)} @ ${fmtPrice(e.price, tick)}`;
}

/** Signed money text: "+12.46 USD" / "−3.10 USD". */
export function fmtPl(v: number, currency: string): string {
  const abs = Math.abs(v).toFixed(2);
  const sign = v > 0 ? "+" : v < 0 ? "−" : "";
  return localNumber(`${sign}${abs} ${currency}`);
}

/** Colour of a P&L text (the reference app's rule): green in profit, red in
 *  loss, the line's own colour at zero (null). A money P&L is judged on its
 *  cents, so a shown "0.00" stays neutral. */
export function plTone(v: number, cents = false): "profit" | "loss" | null {
  const x = cents ? Math.round(v * 100) / 100 : v;
  return x > 0 ? "profit" : x < 0 ? "loss" : null;
}

/** Take profit / stop loss of a position at the ticket's default distance. */
export function defaultBracket(p: TradingPosition, kind: "tp" | "sl", tick: number): number {
  const sign = p.side === "buy" ? 1 : -1;
  const dist = (kind === "tp" ? TP_TICKS : -SL_TICKS) * tick * sign;
  return snapToTick(p.avgPrice + dist, tick);
}

/**
 * Profit and loss text of a line (Chart settings → Trading → Profit and loss
 * value): `perUnit` = the price move in the trade's favour per unit, `qty`
 * units, from `base`. Money "+5.00 USD" / "0.00 USD" / "−5.00 USD", ticks
 * "+500 ticks", percent "+0.76%".
 */
export function plText(perUnit: number, qty: number, base: number, kind: 'money' | 'ticks' | 'percent', tick: number, currency: string): string {
  if (kind === 'money') return fmtPl(perUnit * qty, currency);
  const v = kind === 'ticks' ? Math.round(perUnit / tick) : base ? (perUnit / base) * 100 : 0;
  const sign = v > 0 ? '+' : v < 0 ? '−' : '';
  return kind === 'ticks' ? translateWith("{0}{1} ticks", sign, Math.abs(v)) : localNumber(`${sign}${Math.abs(v).toFixed(2)}%`);
}

/** Take profit / stop loss of a working order at the ticket's default
 *  distance from its price (buy: above / below). */
export function defaultOrderBracket(o: TradingOrder, kind: "tp" | "sl", tick: number): number | null {
  const price = orderLinePrice(o);
  if (price === null) return null;
  const sign = o.side === "buy" ? 1 : -1;
  const dist = (kind === "tp" ? TP_TICKS : -SL_TICKS) * tick * sign;
  return snapToTick(price + dist, tick);
}

/** A price label on the axis: its line's y, and whether it cannot move (the
 *  series' last price label). */
export type AxisItem = { y: number; fixed?: boolean };

/**
 * Label positions on the price axis that do not overlap (`h` px each), the
 * way the reference app lays out its labels: touching labels form a stack, in
 * price order, centred on their lines, or around a fixed label (which keeps
 * its place). Returns the y of each item, in the input order.
 */
export function stackLabels(items: AxisItem[], h: number): number[] {
  // At the same price a label goes above the fixed one (the position over the last price).
  const order = items.map((it, i) => ({ ...it, i })).sort((a, b) => a.y - b.y || (a.fixed ? 1 : 0) - (b.fixed ? 1 : 0));
  type Cluster = { members: typeof order; top: number };
  const place = (c: Cluster) => {
    const k = c.members.findIndex((m) => m.fixed);
    if (k >= 0) c.top = c.members[k].y - k * h;
    else c.top = c.members.reduce((s, m) => s + m.y, 0) / c.members.length - ((c.members.length - 1) * h) / 2;
  };
  let clusters: Cluster[] = order.map((m) => ({ members: [m], top: m.y }));
  for (let guard = 0; guard < items.length + 1; guard++) {
    let merged = false;
    const next: Cluster[] = [];
    for (const c of clusters) {
      const prev = next[next.length - 1];
      if (prev && prev.top + prev.members.length * h > c.top + 1e-9) {
        prev.members.push(...c.members);
        place(prev);
        merged = true;
      } else next.push(c);
    }
    clusters = next;
    if (!merged) break;
  }
  const out = new Array<number>(items.length);
  for (const c of clusters) c.members.forEach((m, k) => (out[m.i] = c.top + k * h));
  return out;
}

/** The request that keeps order `o` and sets its line price to `price`. */
export function requestWithPrice(o: TradingOrder, price: number | null, patch: Partial<OrderRequest> = {}): OrderRequest {
  const base: OrderRequest = {
    symbol: o.symbol,
    side: o.side,
    type: o.type,
    qty: o.qty,
    limitPrice: o.limitPrice,
    stopPrice: o.stopPrice,
    takeProfit: o.takeProfit,
    stopLoss: o.stopLoss,
    ...(o.filledQty !== undefined ? { filledQty: o.filledQty } : {}),
    // A modified order keeps its exit levels (#330).
    ...(o.exitLevels?.length ? { exitLevels: o.exitLevels } : {}),
  };
  if (price !== null) {
    if (o.type === "stop" || o.type === "stopLimit") base.stopPrice = price;
    else base.limitPrice = price;
  }
  return { ...base, ...patch };
}

/**
 * The exit levels of an order or a position of `qty` once a level is added on the chart (#330, "Multiple exit
 * levels"): its one take profit / stop loss becomes the first level, and the new level takes the quantity no level
 * protects yet, else half of the largest level (whole `step`s). The levels never protect more than the quantity: each
 * is an exit of its own part. Null when no part is left to give it.
 */
export function withNewLevel(
  qty: number,
  current: { exitLevels?: ExitLevel[]; takeProfit: number | null; stopLoss: number | null },
  add: { takeProfit: number; stopLoss: number },
  step: number,
): ExitLevel[] | null {
  const levels: ExitLevel[] = current.exitLevels?.length
    ? current.exitLevels.map((l) => ({ qty: l.qty, takeProfit: l.takeProfit, stopLoss: l.stopLoss }))
    : current.takeProfit !== null || current.stopLoss !== null
      ? [{ qty, takeProfit: current.takeProfit, stopLoss: current.stopLoss }]
      : [];
  const whole = (v: number) => Number((Math.floor(v / step + 1e-9) * step).toFixed(10));
  const free = whole(qty - levels.reduce((a, l) => a + l.qty, 0));
  if (free >= step) return [...levels, { qty: free, ...add }];
  const big = levels.reduce<ExitLevel | null>((m, l) => (!m || l.qty > m.qty ? l : m), null);
  const half = big ? whole(big.qty / 2) : 0;
  if (!big || half < step) return null;
  big.qty = Number((big.qty - half).toFixed(10));
  return [...levels, { qty: half, ...add }];
}
