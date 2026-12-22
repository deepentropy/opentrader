/*
 * Paper trading account of one chart in Bar Replay: the reference app runs the
 * replay orders through its strategy broker emulator and shows a strategy
 * report, so this is the backtester's Broker fed with the replayed updates.
 *
 *   - market orders fill at once at the last replayed price (the close of the
 *     last update): bid = ask = that price;
 *   - limit / stop orders, and the take profit / stop loss brackets, are
 *     checked along the path of each later update (open, nearer extreme, other
 *     extreme, close; a gap fills at the open), as strategy orders on a bar;
 *   - a stop-limit order becomes a limit order once an update reaches its stop
 *     price; the limit works from the next update;
 *   - the brackets of an order go to the position when it fills; the position
 *     brackets close the whole position (one-cancels-other);
 *   - exit levels (#330): each level is a strategy exit of its own quantity
 *     with its take profit and stop loss; the levels of an order go to the
 *     position when it fills; a level that fills is gone, the others stay;
 *   - commissions are the strategy ones (percent of the value, per contract,
 *     per order); no slippage, no margin;
 *   - with a spread (settings.spreadTicks) the bars are bids: buy orders deal at
 *     the ask, a spread above them (the backtester's `spread` property);
 *   - stopLossFirst: a bar that reaches both brackets of the position fills the
 *     stop loss (the backtester's `adverseFirst` property);
 *   - risk rules (settings.rules, see replay-rules.ts) refuse the orders that
 *     break them, and close the position when a loss limit is reached.
 *
 * Every command is logged with the update it was given on, so new settings
 * (capital, commission) rebuild the account from the same orders.
 */
import { Broker } from "../../backtester/broker";
import { backtestReport } from "../../backtester/run";
import {
  DEFAULT_PROPERTIES,
  type BacktestReport,
  type Bar,
  type FilledOrder,
  type StrategyProperties,
  type SymbolInfo,
} from "../../backtester/types";
import type { ExitLevel, OrderRequest, OrderType, Side, TradingEvent, TradingExecution, TradingOrder, TradingPosition } from "./types";
import { ORDER_LABEL } from "./types";
import {
  DEFAULT_REPLAY_RULES,
  LIMIT_REACHED_ACCOUNT,
  LIMIT_REACHED_DAY,
  STOP_REQUIRED,
  legsRisk,
  limitReached,
  normalizeRules,
  refuseOrder,
  rulesActive,
  tradingDay,
  type Leg,
  type ReplayRules,
  type RuleContext,
} from "./replay-rules";
import { translate } from "../../i18n/translator";

export type CommissionType = "percent" | "cash_per_contract" | "cash_per_order";

/** "Trading on historical data" settings. `currency` "NONE" = the chart's. */
export type ReplaySettings = {
  initialCapital: number;
  currency: string;
  commissionType: CommissionType;
  commissionValue: number;
  /** Ask minus bid, in ticks: the bars are bids and buy orders deal at the ask. 0: none (bid = ask). */
  spreadTicks: number;
  /** A bar that reaches both the stop loss and the take profit fills the stop loss. */
  stopLossFirst: boolean;
  /** Risk rules (all off by default). */
  rules: ReplayRules;
};

export const DEFAULT_REPLAY_SETTINGS: ReplaySettings = {
  initialCapital: 1_000_000,
  currency: "NONE",
  commissionType: "percent",
  commissionValue: 0,
  spreadTicks: 0,
  stopLossFirst: false,
  rules: DEFAULT_REPLAY_RULES,
};

/** Settings saved by an older version: the new ones at their defaults. */
export function normalizeReplaySettings(s: Partial<ReplaySettings> | null | undefined): ReplaySettings {
  const spread = Number(s?.spreadTicks);
  return {
    ...DEFAULT_REPLAY_SETTINGS,
    ...(s ?? {}),
    spreadTicks: Number.isFinite(spread) && spread > 0 ? Math.round(spread) : 0,
    stopLossFirst: s?.stopLossFirst === true,
    rules: normalizeRules(s?.rules),
  };
}

/** Order comments (the "Order type" column of the list of trades). */
const COMMENT: Record<OrderType, string> = {
  market: "market order",
  limit: "limit order",
  stop: "stop order",
  stopLimit: "stop-limit order",
};
const TP_COMMENT = "Bracket Take Profit";
const SL_COMMENT = "Bracket Stop Loss";

/** A saved account: its first bar, the replayed updates and the commands
 *  given on them (ReplayAccount.snapshot / restore). */
export type ReplayAccountSnapshot = {
  symbol: string;
  sym: SymbolInfo;
  settings: ReplaySettings;
  currency: string;
  bars: Bar[];
  log: { at: number; cmd: unknown }[];
};

type Cmd =
  | { op: "place"; req: OrderRequest }
  | { op: "modify"; id: string; req: OrderRequest }
  | { op: "cancel"; id: string }
  | { op: "close"; qty: number | null }
  | { op: "reverse" }
  | { op: "brackets"; tp: number | null; sl: number | null }
  | { op: "levels"; levels: ExitLevel[] }
  | { op: "flatten" };

type Working = {
  id: string;
  side: Side;
  type: OrderType;
  qty: number;
  limit: number | null;
  stop: number | null;
  tp: number | null;
  sl: number | null;
  /** Exit levels in place of tp / sl (null: none). */
  levels: Level[] | null;
  /** Stop-limit: the stop was reached, the limit works. */
  triggered: boolean;
  /** Stop-limit reached on the way with its limit at or beyond the stop: it
   *  fills at the stop, as a stop order (see planStopLimits). */
  asStop: boolean;
};

/** An exit level as the account keeps it: its id names its strategy exit and its bracket lines. */
type Level = { id: string; qty: number; tp: number | null; sl: number | null };

const POSITION_ID = "position";
/** Broker ids: placed orders, their brackets, the position brackets, closes. */
const orderKey = (id: string) => `O${id}`;
const bracketKey = (id: string) => `B${id}`;
const POS_KEY = "P";
/** The strategy exit of a level of an order / of the position. */
const levelKey = (id: string, level: string) => `B${id}#${level}`;
const posLevelKey = (level: string) => `P#${level}`;

export class ReplayAccount {
  readonly bars: Bar[];
  private broker!: Broker;
  private equity: number[] = [];
  private log: { at: number; cmd: Cmd }[] = [];
  private working = new Map<string, Working>();
  private seq = 0;
  private closeSeq = 0;
  private posTp: number | null = null;
  private posSl: number | null = null;
  /** The position's exit levels (null: none). */
  private posLevels: Level[] | null = null;
  /** The strategy exits of levels sent to the broker, to cancel the ones no longer wanted. */
  private levelKeys = new Set<string>();
  private levelSeq = 0;
  /** filledOrders already turned into executions / events. */
  private seen = 0;
  /** Sign of the position the brackets belong to. */
  private posSide = 0;
  private quiet = false;
  private out: TradingEvent[] = [];
  /** A loss limit reached: no new order for the rest of the trading day `lockedDay`, or for good. */
  private locked: "day" | "account" | null = null;
  private lockedDay = 0;

  constructor(
    readonly symbol: string,
    readonly sym: SymbolInfo,
    private settingsValue: ReplaySettings,
    /** Account currency (the settings one, else the symbol's). */
    private currencyValue: string,
    /** The last bar shown when the account opens: the first price. */
    first: Bar,
  ) {
    this.settingsValue = normalizeReplaySettings(settingsValue);
    this.bars = [first];
    this.reset();
  }

  get settings(): ReplaySettings {
    return this.settingsValue;
  }

  get currency(): string {
    return this.currencyValue;
  }

  private props(): StrategyProperties {
    const s = this.settingsValue;
    return {
      ...DEFAULT_PROPERTIES,
      initialCapital: s.initialCapital,
      currency: this.currencyValue,
      commissionType: s.commissionType,
      commissionValue: s.commissionValue,
      pyramiding: 1,
      marginLong: 0,
      marginShort: 0,
      spread: this.spread,
      adverseFirst: s.stopLossFirst,
    };
  }

  /** Ask minus bid (a price). */
  get spread(): number {
    return this.settingsValue.spreadTicks * this.sym.mintick;
  }

  private get rules(): ReplayRules {
    return this.settingsValue.rules;
  }

  private reset() {
    this.broker = new Broker(this.bars, this.props(), this.sym);
    this.equity = new Array(this.bars.length).fill(this.settingsValue.initialCapital);
    this.working.clear();
    this.seq = 0;
    this.closeSeq = 0;
    this.posTp = null;
    this.posSl = null;
    this.posLevels = null;
    this.levelKeys.clear();
    this.levelSeq = 0;
    this.posSide = 0;
    this.seen = 0;
    this.locked = null;
    this.lockedDay = 0;
  }

  /** New settings: the same orders again from the first update. */
  applySettings(s: ReplaySettings, currency = this.currencyValue) {
    this.settingsValue = normalizeReplaySettings(s);
    this.currencyValue = currency;
    const bars = this.bars.splice(1);
    const log = this.log;
    this.log = [];
    this.reset();
    this.replayHistory(bars, log);
  }

  /** Run the updates after the first bar and the commands given on them
   *  again, without events (settings changed, saved replay continued). */
  private replayHistory(bars: Bar[], log: { at: number; cmd: Cmd }[]) {
    this.quiet = true;
    try {
      let k = 0;
      const run = (at: number) => {
        while (k < log.length && log[k].at === at) {
          this.log.push(log[k]);
          this.exec(log[k++].cmd);
        }
      };
      run(0);
      for (let i = 0; i < bars.length; i++) {
        this.pushBar(bars[i]);
        run(i + 1);
      }
    } finally {
      this.quiet = false;
      this.out = [];
    }
  }

  /** Everything needed to build the account again ("Save this replay"). */
  snapshot(): ReplayAccountSnapshot {
    return {
      symbol: this.symbol,
      sym: this.sym,
      settings: this.settingsValue,
      currency: this.currencyValue,
      bars: this.bars.slice(),
      log: this.log.slice(),
    };
  }

  /** An account as it was saved (a saved replay continued). */
  static restore(snap: ReplayAccountSnapshot): ReplayAccount {
    const acc = new ReplayAccount(snap.symbol, snap.sym, normalizeReplaySettings(snap.settings), snap.currency, snap.bars[0]);
    acc.replayHistory(snap.bars.slice(1), snap.log as { at: number; cmd: Cmd }[]);
    return acc;
  }

  // ------------------------------------------------------------ reads

  /** The last replayed price: the bid. */
  get last(): number {
    return this.broker.roundPrice(this.bars[this.bars.length - 1].close);
  }

  get ask(): number {
    return this.broker.roundPrice(this.last + this.spread);
  }

  /** A loss limit of the rules was reached: "day" until the next trading day, "account" for good. */
  get lockedBy(): "day" | "account" | null {
    return this.locked;
  }

  get lastTime(): number {
    return this.bars[this.bars.length - 1].time;
  }

  get positionQty(): number {
    return this.broker.positionSize;
  }

  get netProfit(): number {
    return this.broker.netProfit;
  }

  get hasExecutions(): boolean {
    return this.broker.filledOrders.length > 0;
  }

  position(): TradingPosition | null {
    const q = this.broker.positionSize;
    if (q === 0) return null;
    return {
      id: POSITION_ID,
      symbol: this.symbol,
      side: q > 0 ? "buy" : "sell",
      qty: Math.abs(q),
      avgPrice: this.broker.positionAvgPrice,
      pl: this.broker.openProfitAt(this.last),
      takeProfit: this.posTp,
      stopLoss: this.posSl,
      ...(this.posLevels ? { exitLevels: this.posLevels.map(toExitLevel) } : {}),
    };
  }

  /** Working orders with their brackets, then the position brackets. */
  orders(): TradingOrder[] {
    const out: TradingOrder[] = [];
    const exitSide = (s: Side): Side => (s === "buy" ? "sell" : "buy");
    for (const w of this.working.values()) {
      out.push({
        id: w.id,
        symbol: this.symbol,
        side: w.side,
        type: w.type,
        qty: w.qty,
        limitPrice: w.limit,
        stopPrice: w.stop,
        kind: "order",
        parentId: null,
        takeProfit: w.tp,
        stopLoss: w.sl,
        stopTriggered: w.type === "stopLimit" ? w.triggered : undefined,
        ...(w.levels ? { exitLevels: w.levels.map(toExitLevel) } : {}),
      });
      if (w.tp !== null) out.push(this.bracket(`${w.id}:tp`, exitSide(w.side), w.qty, "tp", w.tp, w.id));
      if (w.sl !== null) out.push(this.bracket(`${w.id}:sl`, exitSide(w.side), w.qty, "sl", w.sl, w.id));
      for (const l of w.levels ?? []) out.push(...this.levelBrackets(w.id, exitSide(w.side), l));
    }
    const p = this.position();
    if (p) {
      if (this.posTp !== null) out.push(this.bracket(`${POSITION_ID}:tp`, exitSide(p.side), p.qty, "tp", this.posTp, POSITION_ID));
      if (this.posSl !== null) out.push(this.bracket(`${POSITION_ID}:sl`, exitSide(p.side), p.qty, "sl", this.posSl, POSITION_ID));
      for (const l of this.posLevels ?? []) out.push(...this.levelBrackets(POSITION_ID, exitSide(p.side), l));
    }
    return out;
  }

  /** The take profit / stop loss lines of a level: "<parent>:tp:<level>". */
  private levelBrackets(parent: string, side: Side, l: Level): TradingOrder[] {
    const out: TradingOrder[] = [];
    if (l.tp !== null) out.push({ ...this.bracket(`${parent}:tp:${l.id}`, side, l.qty, "tp", l.tp, parent), levelId: l.id });
    if (l.sl !== null) out.push({ ...this.bracket(`${parent}:sl:${l.id}`, side, l.qty, "sl", l.sl, parent), levelId: l.id });
    return out;
  }

  private bracket(id: string, side: Side, qty: number, kind: "tp" | "sl", price: number, parentId: string): TradingOrder {
    return {
      id,
      symbol: this.symbol,
      side,
      type: kind === "tp" ? "limit" : "stop",
      qty,
      limitPrice: kind === "tp" ? price : null,
      stopPrice: kind === "sl" ? price : null,
      kind,
      parentId,
      takeProfit: null,
      stopLoss: null,
    };
  }

  executions(): TradingExecution[] {
    return this.broker.filledOrders.map((f, i) => ({
      id: String(i + 1),
      symbol: this.symbol,
      side: f.buy ? "buy" : "sell",
      qty: f.qty,
      price: f.price,
      time: f.time / 1000,
    }));
  }

  report(): BacktestReport {
    return backtestReport(this.bars, this.broker, this.equity.slice(), performance.now());
  }

  /** Events since the last call (toasts). */
  takeEvents(): TradingEvent[] {
    const e = this.out;
    this.out = [];
    return e;
  }

  // ------------------------------------------------------------ commands

  place(req: OrderRequest): string | null {
    return this.run({ op: "place", req }) as string | null;
  }
  modify(id: string, req: OrderRequest) {
    this.run({ op: "modify", id, req });
  }
  cancel(id: string) {
    this.run({ op: "cancel", id });
  }
  /** Close the position (`qty` null: all of it). */
  closePosition(qty: number | null = null) {
    this.run({ op: "close", qty });
  }
  reverse() {
    this.run({ op: "reverse" });
  }
  setPositionBrackets(tp: number | null, sl: number | null) {
    this.run({ op: "brackets", tp, sl });
  }
  /** The position's exit levels (#330), in place of its take profit / stop loss; none: no exits. */
  setPositionExitLevels(levels: ExitLevel[]) {
    this.run({ op: "levels", levels });
  }
  /** End of the session: orders cancelled, position closed. */
  flatten() {
    this.run({ op: "flatten" });
  }

  private run(cmd: Cmd): unknown {
    this.log.push({ at: this.bars.length - 1, cmd });
    return this.exec(cmd);
  }

  private exec(cmd: Cmd): unknown {
    switch (cmd.op) {
      case "place":
        return this.execPlace(cmd.req);
      case "modify":
        return this.execModify(cmd.id, cmd.req);
      case "cancel":
        return this.execCancel(cmd.id);
      case "close":
        return this.execClose(cmd.qty);
      case "reverse":
        return this.execReverse();
      case "brackets":
        return this.execBrackets(cmd.tp, cmd.sl);
      case "levels":
        return this.execLevels(cmd.levels);
      case "flatten":
        for (const id of [...this.working.keys()]) this.execCancel(id);
        return this.execClose(null);
    }
  }

  private emit(e: Omit<TradingEvent, "symbol">) {
    if (!this.quiet) this.out.push({ ...e, symbol: this.symbol });
  }

  private execPlace(req: OrderRequest): string | null {
    const qty = this.qty(req.qty);
    if (qty <= 0) {
      this.emit({ kind: "rejected", label: ORDER_LABEL[req.type], side: req.side, qty: req.qty, price: null, message: "Invalid quantity" });
      return null;
    }
    const id = String(++this.seq);
    const w: Working = {
      id,
      side: req.side,
      type: req.type,
      qty,
      limit: req.type === "limit" || req.type === "stopLimit" ? this.price(req.limitPrice) : null,
      stop: req.type === "stop" || req.type === "stopLimit" ? this.price(req.stopPrice) : null,
      tp: req.exitLevels?.length || req.takeProfit === null ? null : this.price(req.takeProfit),
      sl: req.exitLevels?.length || req.stopLoss === null ? null : this.price(req.stopLoss),
      levels: this.levelsOf(req.exitLevels),
      triggered: false,
      asStop: false,
    };
    const refused = this.refuse(w);
    if (refused) {
      this.seq--;
      this.emit({ kind: "rejected", label: ORDER_LABEL[req.type], side: req.side, qty, price: null, message: refused });
      return null;
    }
    if (req.type === "market") {
      this.working.set(id, w);
      this.emit({ kind: "placed", label: ORDER_LABEL.market, side: w.side, qty, price: null });
      this.submit(w);
      this.fillNow();
      // Not filled (no funds): rejected, not left to fill later.
      if (this.working.has(id)) {
        this.working.delete(id);
        this.broker.cancel(orderKey(id));
        this.broker.cancel(bracketKey(id));
        this.emit({ kind: "rejected", label: ORDER_LABEL.market, side: w.side, qty, price: null });
        return null;
      }
      return id;
    }
    // A stop-limit whose stop is already reached starts as a limit order.
    if (w.type === "stopLimit" && w.stop !== null && (w.side === "buy" ? this.last >= w.stop : this.last <= w.stop)) w.triggered = true;
    this.working.set(id, w);
    this.submit(w);
    this.emit({ kind: "placed", label: ORDER_LABEL[w.type], side: w.side, qty, price: this.orderPrice(w) });
    this.emitBrackets(w, "placed");
    return id;
  }

  private execModify(id: string, req: OrderRequest) {
    const w = this.working.get(id);
    if (!w) return;
    const qty = this.qty(req.qty);
    if (qty <= 0) return;
    const next: Working = { ...w, qty };
    if (w.type === "limit" || w.type === "stopLimit") next.limit = this.price(req.limitPrice ?? w.limit);
    if (w.type === "stop" || w.type === "stopLimit") next.stop = this.price(req.stopPrice ?? w.stop);
    next.levels = this.levelsOf(req.exitLevels);
    next.tp = next.levels || req.takeProfit === null ? null : this.price(req.takeProfit);
    next.sl = next.levels || req.stopLoss === null ? null : this.price(req.stopLoss);
    const refused = this.refuse(next, w.id);
    if (refused) {
      this.emit({ kind: "rejected", label: ORDER_LABEL[w.type], side: w.side, qty, price: this.orderPrice(next), message: refused });
      return;
    }
    Object.assign(w, next);
    this.submit(w);
    this.emit({ kind: "modified", label: ORDER_LABEL[w.type], side: w.side, qty, price: this.orderPrice(w) });
  }

  private execCancel(id: string) {
    // A bracket: "<order id>:tp" / "position:sl"...; a level's: "<order id>:tp:<level>", the whole level goes
    // (its take profit and stop loss are one exit, reference "Cancel exit level").
    const [parent, leg, level] = id.split(":");
    if ((leg === "tp" || leg === "sl") && level) {
      if (parent === POSITION_ID) {
        if (this.posLevels) this.execLevels(this.posLevels.filter((l) => l.id !== level).map(toExitLevel));
        return;
      }
      const w = this.working.get(parent);
      const l = w?.levels?.find((x) => x.id === level);
      if (!w || !l) return;
      const rest = w.levels!.filter((x) => x !== l);
      w.levels = rest.length ? rest : null;
      this.submitBrackets(w);
      this.emitLevel(l, w.side === "buy" ? "sell" : "buy", "cancelled");
      return;
    }
    if (leg === "tp" || leg === "sl") {
      if (parent === POSITION_ID) {
        this.execBrackets(leg === "tp" ? null : this.posTp, leg === "sl" ? null : this.posSl);
        return;
      }
      const w = this.working.get(parent);
      if (!w) return;
      const price = leg === "tp" ? w.tp : w.sl;
      if (leg === "tp") w.tp = null;
      else w.sl = null;
      this.submitBrackets(w);
      if (price !== null) this.emit({ kind: "cancelled", label: leg === "tp" ? "Take Profit" : "Stop Loss", side: w.side === "buy" ? "sell" : "buy", qty: w.qty, price });
      return;
    }
    const w = this.working.get(id);
    if (!w) return;
    this.working.delete(id);
    this.broker.cancel(orderKey(id));
    this.broker.cancel(bracketKey(id));
    this.submitLevels(id, null);
    this.emit({ kind: "cancelled", label: ORDER_LABEL[w.type], side: w.side, qty: w.qty, price: this.orderPrice(w) });
    this.emitBrackets(w, "cancelled");
  }

  private execClose(qty: number | null) {
    const pos = this.broker.positionSize;
    if (pos === 0) return;
    const all = Math.abs(pos);
    const q = qty === null ? all : Math.min(this.qty(qty), all);
    if (q <= 0) return;
    const partial = q < all;
    const side: Side = pos > 0 ? "sell" : "buy";
    this.emit({ kind: "placed", label: ORDER_LABEL.market, side, qty: q, price: null });
    this.broker.order(`C${++this.closeSeq}`, side === "buy" ? "long" : "short", {
      qty: q,
      comment: partial ? "Close position (partial)" : "Close position",
    });
    this.fillNow();
  }

  private execReverse() {
    const pos = this.broker.positionSize;
    if (pos === 0) return;
    const side: Side = pos > 0 ? "sell" : "buy";
    this.emit({ kind: "placed", label: ORDER_LABEL.market, side, qty: Math.abs(pos) * 2, price: null });
    this.broker.order(`R${++this.closeSeq}`, side === "buy" ? "long" : "short", {
      qty: Math.abs(pos) * 2,
      comment: "Reverse position order",
    });
    this.fillNow();
  }

  private execBrackets(tp: number | null, sl: number | null) {
    const pos = this.broker.positionSize;
    if (pos === 0) return;
    const side: Side = pos > 0 ? "sell" : "buy";
    const qty = Math.abs(pos);
    const next = { tp: tp !== null ? this.price(tp) : null, sl: sl !== null ? this.price(sl) : null };
    const refused = this.refuseExits([{ qty, tp: next.tp, sl: next.sl }]);
    if (refused) {
      this.emit({ kind: "rejected", label: "Stop Loss", side, qty, price: next.sl, message: refused });
      return;
    }
    const legs: ["tp" | "sl", number | null, number | null][] = [
      ["tp", this.posTp, next.tp],
      ["sl", this.posSl, next.sl],
    ];
    this.posTp = next.tp;
    this.posSl = next.sl;
    // One take profit / stop loss in place of the levels.
    if (this.posLevels && (next.tp !== null || next.sl !== null)) {
      for (const l of this.posLevels) this.emitLevel(l, side, "cancelled");
      this.posLevels = null;
    }
    this.submitPositionBrackets();
    for (const [leg, before, after] of legs) {
      const label = leg === "tp" ? "Take Profit" : "Stop Loss";
      if (before === null && after !== null) this.emit({ kind: "placed", label, side, qty, price: after });
      else if (before !== null && after === null) this.emit({ kind: "cancelled", label, side, qty, price: before });
      else if (before !== null && after !== null && before !== after) this.emit({ kind: "modified", label, side, qty, price: after });
    }
  }

  private execLevels(levels: ExitLevel[]) {
    const pos = this.broker.positionSize;
    if (pos === 0) return;
    const side: Side = pos > 0 ? "sell" : "buy";
    const before = this.posLevels ?? [];
    const asked = (levels ?? []).filter((l) => this.qty(l.qty) > 0 && (l.takeProfit !== null || l.stopLoss !== null));
    if (asked.length) {
      const refused = this.refuseExits(asked.map((l) => ({ qty: this.qty(l.qty), tp: this.price(l.takeProfit), sl: this.price(l.stopLoss) })));
      if (refused) {
        this.emit({ kind: "rejected", label: "Stop Loss", side, qty: Math.abs(pos), price: null, message: refused });
        return;
      }
    }
    const next = this.levelsOf(levels);
    // The levels replace the position's take profit / stop loss.
    if (next) {
      if (this.posTp !== null) this.emit({ kind: "cancelled", label: "Take Profit", side, qty: Math.abs(pos), price: this.posTp });
      if (this.posSl !== null) this.emit({ kind: "cancelled", label: "Stop Loss", side, qty: Math.abs(pos), price: this.posSl });
      this.posTp = null;
      this.posSl = null;
    }
    this.posLevels = next;
    this.submitPositionBrackets();
    // Toasts: a level as it was is not told again; one that went is cancelled, a new or changed one placed.
    const same = (a: Level, b: Level) => a.qty === b.qty && a.tp === b.tp && a.sl === b.sl;
    for (const l of before) if (!next?.some((n) => same(n, l))) this.emitLevel(l, side, "cancelled");
    for (const l of next ?? []) if (!before.some((b) => same(b, l))) this.emitLevel(l, side, "placed");
  }

  /** Levels of a request, with new ids; none: null. Prices on the tick, quantities on the step. */
  private levelsOf(list: ExitLevel[] | undefined): Level[] | null {
    const out = (list ?? [])
      .map((l) => ({ id: String(++this.levelSeq), qty: this.qty(l.qty), tp: this.price(l.takeProfit), sl: this.price(l.stopLoss) }))
      .filter((l) => l.qty > 0 && (l.tp !== null || l.sl !== null));
    return out.length ? out : null;
  }

  private emitLevel(l: Level, side: Side, kind: "placed" | "cancelled") {
    if (l.tp !== null) this.emit({ kind, label: "Take Profit", side, qty: l.qty, price: l.tp });
    if (l.sl !== null) this.emit({ kind, label: "Stop Loss", side, qty: l.qty, price: l.sl });
  }

  // ------------------------------------------------------------ updates

  /** One replayed update (its own open / high / low / close path). */
  update(bar: Bar) {
    this.pushBar(bar);
  }

  private pushBar(bar: Bar) {
    this.bars.push(bar);
    const i = this.bars.length - 1;
    if (this.locked === "day" && this.dayOf(bar.time) !== this.lockedDay) this.locked = null;
    const later = this.planStopLimits(bar);
    this.broker.processBar(i);
    this.equity.push(this.broker.equity);
    this.settle();
    for (const w of later) {
      if (!this.working.has(w.id)) continue;
      w.triggered = true;
      this.submit(w);
    }
    // A stop-limit sent as a stop and not filled (no funds): a limit order again.
    for (const w of this.working.values()) {
      if (!w.asStop) continue;
      w.asStop = false;
      this.submit(w);
    }
    this.checkLimits();
  }

  // ------------------------------------------------------------ risk rules

  private dayOf(sec: number): number {
    return tradingDay(this.sym.timezone, this.rules.dayStart, sec);
  }

  private get today(): number {
    return this.dayOf(this.lastTime);
  }

  private get realizedToday(): number {
    const day = this.today;
    let s = 0;
    for (const t of this.broker.closedTrades) if (this.dayOf(t.exit.time / 1000) === day) s += t.profit;
    return s;
  }

  /** The exits of an order: its levels, or its take profit and stop loss. */
  private legsOf(w: Working): Leg[] {
    return w.levels ? w.levels.map((l) => ({ qty: l.qty, tp: l.tp, sl: l.sl })) : [{ qty: w.qty, tp: w.tp, sl: w.sl }];
  }

  private positionLegs(): Leg[] {
    const qty = Math.abs(this.broker.positionSize);
    return this.posLevels ? this.posLevels.map((l) => ({ qty: l.qty, tp: l.tp, sl: l.sl })) : [{ qty, tp: this.posTp, sl: this.posSl }];
  }

  /** The price order `w` fills at: the ask for a market buy, the bid for a market sell, else its price. */
  private entryOf(w: Working): number {
    if (w.type === "market") return w.side === "buy" ? this.ask : this.last;
    return (w.type === "stop" ? w.stop : w.limit) ?? this.last;
  }

  /** Loss at the stop losses of the position and of the working orders (`except` left out); a leg without one counts 0. */
  private openRisk(except?: string): number {
    const costs = this.costs;
    const finite = (v: number) => (Number.isFinite(v) ? v : 0);
    let risk = 0;
    if (this.broker.positionSize !== 0) {
      for (const l of this.positionLegs()) risk += finite(legsRisk(costs, this.broker.positionAvgPrice, [l]));
    }
    for (const w of this.working.values()) {
      if (w.id === except || this.reduces(w)) continue;
      for (const l of this.legsOf(w)) risk += finite(legsRisk(costs, this.entryOf(w), [l]));
    }
    return risk;
  }

  private get costs() {
    return { commissionType: this.settingsValue.commissionType, commissionValue: this.settingsValue.commissionValue, pointValue: this.sym.pointValue };
  }

  /** An order against the position that does not reverse it: always allowed. */
  private reduces(w: Working): boolean {
    const pos = this.broker.positionSize;
    return pos !== 0 && Math.sign(pos) !== (w.side === "buy" ? 1 : -1) && w.qty <= Math.abs(pos) + 1e-9;
  }

  private context(except?: string): RuleContext {
    const day = this.today;
    let filled = 0;
    for (const f of this.broker.filledOrders) if (f.id.startsWith("O") && this.dayOf(f.time / 1000) === day) filled++;
    const working = [...this.working.values()].filter((w) => w.id !== except);
    return {
      rules: this.rules,
      costs: this.costs,
      spread: this.spread,
      initialCapital: this.settingsValue.initialCapital,
      realized: this.broker.netProfit,
      realizedToday: this.realizedToday,
      openRisk: this.openRisk(except),
      tradesToday: filled + working.filter((w) => !this.reduces(w)).length,
      workingOrders: working.length,
      hasPosition: this.broker.positionSize !== 0,
      locked: this.locked,
    };
  }

  /** Why the rules refuse order `w` (`except`: the order it replaces), null when they do not. */
  private refuse(w: Working, except?: string): string | null {
    if (!rulesActive(this.rules) || this.reduces(w)) return null;
    return refuseOrder(this.context(except), this.entryOf(w), this.legsOf(w), this.sym.qtyStep);
  }

  /** Why the rules refuse new exits of the position: no stop loss when one is required, or more risk than they allow. */
  private refuseExits(legs: Leg[]): string | null {
    const r = this.rules;
    if (!rulesActive(r) || this.broker.positionSize === 0) return null;
    if (r.requireStopLoss && legs.some((l) => l.sl === null)) return translate(STOP_REQUIRED);
    const avg = this.broker.positionAvgPrice;
    const before = legsRisk(this.costs, avg, this.positionLegs());
    const after = legsRisk(this.costs, avg, legs);
    if (after <= before + 1e-9) return null;
    // More risk: the per-trade and loss limits on the new exits, the position's own risk left out of the budget.
    const ctx = this.context();
    const own = Number.isFinite(before) ? before : 0;
    return refuseOrder(
      { ...ctx, rules: { ...r, maxOpenOrders: 0, maxTradesPerDay: 0, minRewardRisk: 0, maxSpreadPercentOfStop: 0 }, openRisk: ctx.openRisk - own },
      avg,
      legs,
      this.sym.qtyStep,
    );
  }

  /** After an update: a loss limit reached cancels the orders, closes the position and stops new orders. */
  private checkLimits() {
    const r = this.rules;
    if (this.locked === "account" || !(r.dailyLossLimit > 0 || r.maxDrawdown > 0)) return;
    const open = this.broker.openProfitAt(this.last);
    const equity = this.settingsValue.initialCapital + this.broker.netProfit + open;
    const reached = limitReached(r, this.realizedToday + open, equity, this.settingsValue.initialCapital);
    if (!reached || (reached === "day" && this.locked === "day")) return;
    this.locked = reached;
    this.lockedDay = this.today;
    const message = translate(reached === "account" ? LIMIT_REACHED_ACCOUNT : LIMIT_REACHED_DAY);
    this.emit({ kind: "rejected", label: "Risk rules", side: this.broker.positionSize < 0 ? "buy" : "sell", qty: Math.abs(this.broker.positionSize), price: null, message });
    this.exec({ op: "flatten" });
  }

  /**
   * Stop-limit orders this update reaches, filled in the same update as the
   * reference app does (a gap through the stop fills at the open when the limit
   * allows it). Buy (sell mirrored): an open at or beyond the stop starts the
   * limit order at the open; a stop reached on the way with the limit at or
   * beyond it fills at the stop (sent as a stop order); with the limit before
   * the stop, the limit works from the trigger: sent now when the rest of the
   * path (after the stop) reaches it (it fills at its price either way), else
   * after this update. Returns the orders to send after the update.
   */
  private planStopLimits(bar: Bar): Working[] {
    const later: Working[] = [];
    const upFirst = Math.abs(bar.high - bar.open) < Math.abs(bar.low - bar.open);
    for (const w of this.working.values()) {
      if (w.type !== "stopLimit" || w.triggered || w.stop === null || w.limit === null) continue;
      const buy = w.side === "buy";
      const stop = w.stop;
      const limit = w.limit;
      const gapped = buy ? bar.open >= stop : bar.open <= stop;
      const reached = buy ? bar.high >= stop : bar.low <= stop;
      if (!reached) continue;
      if (gapped) {
        w.triggered = true;
        this.submit(w);
        continue;
      }
      if (buy ? limit >= stop : limit <= stop) {
        w.triggered = true;
        w.asStop = true;
        this.submit(w);
        continue;
      }
      // After the stop: the other extreme when the stop's extreme comes first, then the close.
      const stopFirst = buy ? upFirst : !upFirst;
      const after = stopFirst ? (buy ? bar.low : bar.high) : bar.close;
      if (buy ? after <= limit : after >= limit) {
        w.triggered = true;
        this.submit(w);
      } else later.push(w);
    }
    return later;
  }

  /** Fill the market orders just given at the last price. */
  private fillNow() {
    this.broker.processClose(this.bars.length - 1);
    this.equity[this.equity.length - 1] = this.broker.equity;
    this.settle();
  }

  /** Turn the new fills into executions, events and bracket moves. */
  private settle() {
    const fills = this.broker.filledOrders;
    let moved = false;
    for (; this.seen < fills.length; this.seen++) {
      const f = fills[this.seen];
      moved = true;
      this.onFill(f);
    }
    if (!moved) return;
    const pos = this.broker.positionSize;
    if (pos === 0 || this.posSide !== Math.sign(pos)) {
      // Flat or reversed: the position brackets go.
      this.posLevels = null;
      if (this.posTp !== null || this.posSl !== null) {
        const side: Side = this.posSide > 0 ? "sell" : "buy";
        if (pos !== 0) {
          if (this.posTp !== null) this.emit({ kind: "cancelled", label: "Take Profit", side, qty: Math.abs(pos), price: this.posTp });
          if (this.posSl !== null) this.emit({ kind: "cancelled", label: "Stop Loss", side, qty: Math.abs(pos), price: this.posSl });
        }
        this.posTp = null;
        this.posSl = null;
      }
    }
    this.posSide = Math.sign(pos);
    this.submitPositionBrackets();
  }

  private onFill(f: FilledOrder) {
    const side: Side = f.buy ? "buy" : "sell";
    if (f.id.startsWith("O")) {
      const w = this.working.get(f.id.slice(1));
      if (!w) return;
      this.working.delete(w.id);
      this.broker.cancel(bracketKey(w.id));
      const levels = w.levels;
      this.submitLevels(w.id, null);
      this.emit({ kind: "executed", label: ORDER_LABEL[w.type], side, qty: f.qty, price: w.type === "market" ? null : this.orderPrice(w) });
      // Its brackets (or levels) go to the position.
      if (w.tp !== null || w.sl !== null || levels) {
        const pos = this.broker.positionSize;
        if (pos !== 0 && Math.sign(pos) === (w.side === "buy" ? 1 : -1)) {
          if (levels) {
            this.posLevels = levels;
            this.posTp = null;
            this.posSl = null;
          }
          if (w.tp !== null) this.posTp = w.tp;
          if (w.sl !== null) this.posSl = w.sl;
          this.posSide = Math.sign(pos);
        }
      }
      return;
    }
    if (f.id === POS_KEY || f.id.startsWith("B") || f.id.startsWith("P#")) {
      const tp = f.type === "LIMIT";
      this.emit({ kind: "executed", label: tp ? "Take Profit" : "Stop Loss", side, qty: f.qty, price: f.price });
      if (f.id === POS_KEY) {
        this.posTp = null;
        this.posSl = null;
      }
      // A position level filled: that level is done, the others stay.
      if (f.id.startsWith("P#") && this.posLevels) {
        const id = f.id.slice(2);
        this.levelKeys.delete(f.id);
        const rest = this.posLevels.filter((l) => l.id !== id);
        this.posLevels = rest.length ? rest : null;
      }
      return;
    }
    // Close / reverse orders: market.
    this.emit({ kind: "executed", label: "Market", side, qty: f.qty, price: null });
  }

  private submit(w: Working) {
    const dir = w.side === "buy" ? "long" : "short";
    const comment = `${w.side === "buy" ? "Buy" : "Sell"} ${COMMENT[w.type]}`;
    if (w.type === "stopLimit" && !w.triggered) {
      // Waits for its stop (see pushBar): nothing at the broker yet.
      this.broker.cancel(orderKey(w.id));
    } else {
      const limit = w.type === "limit" || (w.type === "stopLimit" && !w.asStop) ? w.limit ?? undefined : undefined;
      const stop = w.type === "stop" || w.asStop ? w.stop ?? undefined : undefined;
      this.broker.order(orderKey(w.id), dir, { qty: w.qty, limit, stop, comment });
    }
    this.submitBrackets(w);
  }

  private submitBrackets(w: Working) {
    this.submitLevels(w.id, w.levels, orderKey(w.id));
    if (w.tp === null && w.sl === null) {
      this.broker.cancel(bracketKey(w.id));
      return;
    }
    this.broker.exit(bracketKey(w.id), {
      fromEntry: orderKey(w.id),
      limit: w.tp ?? undefined,
      stop: w.sl ?? undefined,
      commentProfit: TP_COMMENT,
      commentLoss: SL_COMMENT,
    });
  }

  /** The strategy exits of `levels` of an order (`fromEntry` its order key) or of the position (`parent` POSITION_ID):
   *  sent again whole, so their quantities are reserved in the levels' order; the ones no longer wanted cancelled. */
  private submitLevels(parent: string, levels: Level[] | null, fromEntry?: string) {
    const prefix = parent === POSITION_ID ? "P#" : `B${parent}#`;
    for (const k of [...this.levelKeys]) {
      if (!k.startsWith(prefix)) continue;
      this.broker.cancel(k);
      this.levelKeys.delete(k);
    }
    for (const l of levels ?? []) {
      const k = parent === POSITION_ID ? posLevelKey(l.id) : levelKey(parent, l.id);
      this.broker.exit(k, {
        ...(fromEntry ? { fromEntry } : {}),
        qty: l.qty,
        limit: l.tp ?? undefined,
        stop: l.sl ?? undefined,
        commentProfit: TP_COMMENT,
        commentLoss: SL_COMMENT,
      });
      this.levelKeys.add(k);
    }
  }

  private submitPositionBrackets() {
    this.submitLevels(POSITION_ID, this.broker.positionSize === 0 ? null : this.posLevels);
    if (this.broker.positionSize === 0 || (this.posTp === null && this.posSl === null)) {
      this.broker.cancel(POS_KEY);
      return;
    }
    this.broker.exit(POS_KEY, {
      limit: this.posTp ?? undefined,
      stop: this.posSl ?? undefined,
      commentProfit: TP_COMMENT,
      commentLoss: SL_COMMENT,
    });
  }

  private emitBrackets(w: Working, kind: "placed" | "cancelled") {
    const side: Side = w.side === "buy" ? "sell" : "buy";
    if (w.tp !== null) this.emit({ kind, label: "Take Profit", side, qty: w.qty, price: w.tp });
    if (w.sl !== null) this.emit({ kind, label: "Stop Loss", side, qty: w.qty, price: w.sl });
    for (const l of w.levels ?? []) this.emitLevel(l, side, kind);
  }

  private orderPrice(w: Working): number | null {
    return w.type === "stop" || w.type === "stopLimit" ? w.stop : w.limit;
  }

  private qty(q: number): number {
    const step = this.sym.qtyStep;
    return Math.floor(q / step + 1e-9) * step;
  }

  private price(p: number | null): number | null {
    return p === null ? null : this.broker.roundPrice(p);
  }
}

const toExitLevel = (l: Level): ExitLevel => ({ id: l.id, qty: l.qty, takeProfit: l.tp, stopLoss: l.sl });
