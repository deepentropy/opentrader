/*
 * Plugin broker (#315): the account of the broker plugin the user connected (src-tauri/src/plugins/broker.rs), read
 * the way the order ticket, the chart trading lines, the DOM and the toasts read the replay broker.
 *
 * The plugin speaks its broker's tickers; each chart's symbol is mapped to one (`broker_resolve_symbol`), and a
 * chart shows the position and orders of its ticker. A hedging account's positions show each on its own line, with
 * its own take profit / stop loss and close, and none reverses (the reference app's individual positions, #446); the
 * order ticket and the DOM read them as one net position. Commands go to the plugin and answer later: a refusal comes
 * back as a rejected-order toast.
 */
import { createEffect, createRoot, createSignal } from "solid-js";
import { commands, events, type BrokerState, type OrderPreview, type BrokerStatus, type Execution, type Order, type OrderTicket, type Position as WirePosition } from "../../bindings";
import type { Finite } from "../datafeed-rest";
import { getTickerInfo } from "../datafeed";
import { onTradeTick } from "../datafeed-live";
import { cachedSymbolSessions } from "../session";
import { strategyTester } from "../strategy-tester-store";
import { translate } from "../../i18n/translator";
import { ticketDurationPref, ticketFieldPrefs } from "./ticket-prefs";
import { ANY_INSTRUMENT, capabilitiesOf, fieldsFor, instrumentOf, pickDuration, type Instrument, type TradingCapabilities } from "./capabilities";
import { applyDepth, type DepthBook } from "./depth-book";
import { leftOf, wholeOf } from "./order-total";
import { changesOf, createPendingChanges, GRACE_MS } from "./pending-changes";
import { qtyMessage } from "./qty-message";
import {
  ORDER_LABEL,
  parentPosition,
  positionParent,
  type Broker,
  type ExitLevel,
  type OrderRequest,
  type Side,
  type Tradability,
  type TradingEvent,
  type TradingExecution,
  type TradingOrder,
  type TradingPosition,
  type TradingQuote,
} from "./types";
import { isTauri } from "../runtime";
import { exchangeOf } from "../symbol-name";

const POSITION_ID = "position";

// The plugin's numbers come as JSON numbers: never null (see `Finite`).
type Position = Finite<WirePosition, "qty" | "avgPrice">;
type Fill = Finite<Execution, "qty" | "price" | "timeMs">;
type Working = Finite<Order, "qty" | "filledQty">;
export type { Position as BrokerPosition, Working as BrokerOrder, Fill as BrokerFill };
type State = Omit<BrokerState, "positions" | "orders" | "executions"> & { positions: Position[]; orders: Working[]; executions: Fill[] };

/** What a command sets on a position, and on an order (`whole`: its whole quantity). */
type Exits = { takeProfit: number | null; stopLoss: number | null; exitLevels: ExitLevel[] | null };
type OrderValues = Exits & { whole: number; limitPrice: number | null; stopPrice: number | null };

const exitSide = (s: Side): Side => (s === "buy" ? "sell" : "buy");

export const pluginBroker = createRoot(() => {
  const [status, setStatus] = createSignal<BrokerStatus | null>(null);
  const [version, setVersion] = createSignal(0);
  const bump = () => setVersion((v) => v + 1);
  const listeners = new Set<(e: TradingEvent) => void>();
  /** Chart → its symbol (registered by each chart's trading lines). */
  const charts = new Map<number, () => string | undefined>();
  /** Chart symbol → the broker's ticker (null: not traded there); "pending" while asked. */
  const tickers = new Map<string, string | null | "pending">();
  const bidAsk = new Map<string, { bid: number | null; ask: number | null; last: number | null }>();
  const lastPrice = new Map<string, number>();
  /** Broker ticker → its order book (`broker.depth`), while the DOM shows it. */
  const books = new Map<string, DepthBook>();
  /** Order book updates: read by the DOM only, so a busy book doesn't recompute the rest of the trading UI. */
  const [bookVersion, setBookVersion] = createSignal(0);
  /** The DOM tabs open: the focused chart's book is asked while there is one. */
  const [depthViews, setDepthViews] = createSignal(0);
  const metas = new Map<string, { description: string; iconUrl: string | null; stock: boolean } | "loading">();
  /** Broker ticker → how it trades (`broker_instrument`); "pending" while asked. */
  const instruments = new Map<string, Instrument | "pending">();
  /** The tickers whose instrument gave no point value: the symbol's own is used (#345). */
  const noPointValue = new Set<string>();

  const findOrder = (id: string) => account()?.orders.find((o) => o.id === id) ?? null;
  const findPosition = (id: string) => account()?.positions.find((p) => p.id === id) ?? null;
  const exitsOf = (x: Position | Working): Exits => ({ takeProfit: x.takeProfit ?? null, stopLoss: x.stopLoss ?? null, exitLevels: levelsOf(x.exitLevels) });
  const valuesOf = (o: Working): OrderValues => ({ ...exitsOf(o), whole: o.qty, limitPrice: o.limitPrice ?? null, stopPrice: o.stopPrice ?? null });
  /** The changes sent and not in the account's state yet: what the window shows and the next command starts from. */
  const positionChanges = createPendingChanges<Exits>({
    current: (id) => {
      const p = findPosition(id);
      return p && exitsOf(p);
    },
    changed: bump,
  });
  const orderChanges = createPendingChanges<OrderValues>({
    current: (id) => {
      const o = findOrder(id);
      return o && valuesOf(o);
    },
    changed: bump,
  });
  /** The orders being cancelled: no change is sent for them any more. */
  const cancelling = new Set<string>();

  const take = (s: BrokerStatus) => {
    const prev = status();
    if (prev && s.version < prev.version) return;
    // Another broker, or the same reconnected: its tickers are asked again, and the previous broker's bid / ask
    // (keyed by its own tickers, often the same names) must not show as the new one's.
    if (!prev || prev.active !== s.active || prev.pluginConnected !== s.pluginConnected) {
      tickers.clear();
      bidAsk.clear();
      books.clear();
      instruments.clear();
      noPointValue.clear();
    }
    setStatus(s);
    // Commands on their way are the last connection's and account's only.
    const session = (x: BrokerStatus | null) => `${x?.active}|${x?.pluginConnected}|${!!x?.state?.connected}|${x?.state?.account?.id}`;
    if (session(prev) !== session(s)) {
      const lost = translate("The broker plugin is not connected. Check it in Settings > Plugins.");
      positionChanges.clear(lost);
      orderChanges.clear(lost);
      cancelling.clear();
    } else {
      // A position closed or turned over (a netting account gives it the same id): the exits sent for it are not the
      // new one's, on the other side of the market.
      for (const p of prev?.state?.positions ?? []) {
        const now = findPosition(p.id);
        if (now?.side !== p.side) positionChanges.forget(p.id, now ? translate("The position reversed") : translate("The position closed"));
      }
      positionChanges.seen();
      orderChanges.seen();
    }
    bump();
  };
  if (isTauri()) {
    void events.brokerStatus.listen((e) => take(e.payload));
    void commands.brokerStatus().then(take);
    // Its symbols changed: a continuous future may trade as its next contract.
    void events.pluginSymbolInfoChanged.listen(() => {
      tickers.clear();
      bump();
    });
    void events.brokerOrderEvent.listen((e) => {
      const ev = e.payload.event;
      emit({
        kind: ev.kind as TradingEvent["kind"],
        label: ORDER_LABEL[ev.type],
        symbol: chartSymbolOf(ev.ticker),
        side: ev.side,
        qty: ev.qty ?? 0,
        price: ev.price ?? null,
        message: ev.message ?? undefined,
      });
    });
    void events.brokerQuote.listen((e) => {
      const q = e.payload;
      bidAsk.set(q.ticker, { bid: q.bid ?? null, ask: q.ask ?? null, last: q.last ?? null });
      bump();
    });
    void events.brokerDepth.listen((e) => {
      const d = e.payload;
      if (!watchedDepth.includes(d.ticker)) return;
      books.set(d.ticker, applyDepth(books.get(d.ticker), d));
      setBookVersion((v) => v + 1);
    });
    void onTradeTick((t) => {
      lastPrice.set(t.symbol.toUpperCase(), t.price);
      if (t.symbol.toUpperCase() === (activeSymbol() ?? "").toUpperCase()) bump();
    });
  }

  /** Asks before an order goes to a live account (window/trading/confirm.tsx sets it). */
  let confirmLive: ((text: string, send: () => void) => void) | null = null;
  const isLive = () => account()?.account?.isDemo === false;
  /** Send at once on a demo account; on a live one, after the user confirmed. */
  const guarded = (text: string, send: () => void) => (isLive() && confirmLive ? confirmLive(text, send) : send());
  const summary = (req: OrderRequest, symbol: string) => {
    const price = req.type === "market" ? "" : ` @ ${req.limitPrice ?? req.stopPrice ?? ""}`;
    return `${req.side === "buy" ? translate("Buy") : translate("Sell")} ${ORDER_LABEL[req.type]} ${req.qty} ${symbol}${price}`;
  };

  const emit = (e: TradingEvent) => {
    for (const fn of listeners) fn(e);
  };

  const connected = () => {
    const s = status();
    return !!s && !!s.active && s.pluginConnected && !!s.state?.connected;
  };
  const account = () => (status()?.state ?? null) as State | null;

  /** The focused chart. */
  const activePane = (): number | null => {
    version();
    const id = Number(strategyTester.activeChartId());
    return Number.isFinite(id) && charts.has(id) ? id : null;
  };
  const symbolOf = (paneId: number | null): string | null => (paneId === null ? null : charts.get(paneId)?.() ?? null);
  const activeSymbol = () => symbolOf(activePane());

  /** The broker's ticker of a chart symbol: null when not traded, undefined while asked. */
  const tickerOf = (symbol: string | null): string | null | undefined => {
    version();
    if (!symbol || !connected()) return null;
    const key = symbol.toUpperCase();
    const known = tickers.get(key);
    if (known === "pending") return undefined;
    if (known !== undefined) return known;
    tickers.set(key, "pending");
    void commands.brokerResolveSymbol(symbol).then((r) => {
      tickers.set(key, r.status === "ok" ? r.data : null);
      bump();
    });
    return undefined;
  };
  /** The chart symbol of a broker ticker: a chart showing it, else the ticker. */
  const chartSymbolOf = (ticker: string): string => {
    for (const [key, t] of tickers) if (t === ticker) return key;
    return ticker;
  };

  const meta = (symbol: string) => {
    const m = metas.get(symbol);
    if (m && m !== "loading") return m;
    if (!m) {
      metas.set(symbol, "loading");
      void getTickerInfo(symbol)
        .then((i) => metas.set(symbol, { description: i.name ?? symbol, iconUrl: i.iconUrl ?? null, stock: i.symbolType === "stock" }))
        .catch(() => metas.set(symbol, { description: symbol, iconUrl: null, stock: false }))
        .finally(bump);
    }
    return null;
  };

  const tradabilityOf = (paneId: number | null): Tradability => {
    version();
    const s = status();
    if (!s?.active) return { ok: false, reason: "launch", title: translate("Connect a broker"), text: translate("Connect a broker plugin from the Trade menu to trade.") };
    if (!s.pluginConnected)
      return { ok: false, reason: "launch", title: translate("Broker not connected"), text: translate("The broker plugin is not connected. Check it in Settings > Plugins.") };
    // The plugin runs but says it is not logged in to its broker (its last `broker.state`).
    if (!s.state?.connected)
      return { ok: false, reason: "launch", title: translate("Broker not connected"), text: translate("The broker plugin is not logged in to its broker. Check its log and settings in Settings > Plugins.") };
    const sym = symbolOf(paneId);
    if (!sym) return { ok: false, reason: "launch", title: "", text: translate("Select a chart to trade its symbol.") };
    const t = tickerOf(sym);
    if (t === undefined) return { ok: false, reason: "loading", title: "", text: "" };
    if (t === null) return { ok: false, reason: "symbol", title: "", text: translate("This broker does not trade the chart's symbol. Map it in Settings > Plugins.") };
    if (!s.tradingEnabled) return { ok: false, reason: "symbol", title: translate("Trading is off"), text: translate("Turn trading on in the Trade menu to place orders.") };
    return { ok: true, reason: "ok", title: "", text: "" };
  };

  const positionsOf = (paneId: number): Position[] => {
    const t = tickerOf(symbolOf(paneId));
    return t ? (account()?.positions ?? []).filter((p) => p.ticker === t) : [];
  };

  /** A hedging account: several positions of a ticker, each closed and protected on its own. */
  const hedging = () => account()?.positionMode === "hedging";

  const toPosition = (p: Position, symbol: string): TradingPosition => {
    const exits = positionChanges.view(p.id, exitsOf(p));
    const levels = levelsOf(exits.exitLevels);
    return {
      id: p.id,
      symbol,
      side: p.side,
      qty: p.qty,
      avgPrice: p.avgPrice,
      pl: p.unrealizedPnl ?? 0,
      takeProfit: exits.takeProfit,
      stopLoss: exits.stopLoss,
      ...(levels ? { exitLevels: levels } : {}),
    };
  };

  /** The chart's position: the account's position on its ticker, netted in a hedging account. */
  const position = (paneId: number): TradingPosition | null => {
    version();
    const list = positionsOf(paneId);
    if (!list.length) return null;
    const symbol = symbolOf(paneId) ?? list[0].ticker;
    if (list.length === 1) return toPosition(list[0], symbol);
    const signed = list.reduce((a, p) => a + (p.side === "buy" ? p.qty : -p.qty), 0);
    if (signed === 0) return null;
    const same = list.filter((p) => (p.side === "buy") === signed > 0);
    const qty = same.reduce((a, p) => a + p.qty, 0);
    const avg = same.reduce((a, p) => a + p.avgPrice * p.qty, 0) / qty;
    const pl = list.reduce((a, p) => a + (p.unrealizedPnl ?? 0), 0);
    return { id: `net:${list[0].ticker}`, symbol, side: signed > 0 ? "buy" : "sell", qty: Math.abs(signed), avgPrice: avg, pl, takeProfit: null, stopLoss: null };
  };

  /** The positions the chart draws: each of a hedging account's (#446), else its one position. */
  const positions = (paneId: number): TradingPosition[] => {
    version();
    if (!hedging()) {
      const p = position(paneId);
      return p ? [p] : [];
    }
    const list = positionsOf(paneId);
    const symbol = symbolOf(paneId) ?? list[0]?.ticker ?? "";
    return list.map((p) => toPosition(p, symbol));
  };

  /** The account's position a command is for: `id`, else the chart's one position. */
  const targetPosition = (paneId: number, id?: string | null): Position | null => {
    const list = positionsOf(paneId);
    if (id) return list.find((p) => p.id === id) ?? null;
    return list.length === 1 ? list[0] : null;
  };

  /** A plugin's exit levels (#330), each with an id the lines and cancels name (its own, else its place). */
  const levelsOf = (list: { id?: string | null; qty?: number | null; takeProfit?: number | null; stopLoss?: number | null }[] | null | undefined): ExitLevel[] | null => {
    const out = (list ?? []).map((l, i) => ({ id: l.id || String(i + 1), qty: l.qty ?? 0, takeProfit: l.takeProfit ?? null, stopLoss: l.stopLoss ?? null })).filter((l) => l.qty > 0);
    return out.length ? out : null;
  };

  const toOrder = (o: Working, symbol: string): TradingOrder => {
    const v = orderChanges.view(o.id, valuesOf(o));
    const levels = levelsOf(v.exitLevels);
    return {
      id: o.id,
      symbol,
      side: o.side,
      type: o.type,
      qty: leftOf(v.whole, o.filledQty ?? 0),
      filledQty: o.filledQty ?? 0,
      limitPrice: v.limitPrice,
      stopPrice: v.stopPrice,
      kind: "order",
      parentId: null,
      takeProfit: v.takeProfit,
      stopLoss: v.stopLoss,
      ...(levels ? { exitLevels: levels } : {}),
    };
  };
  /** The take profit / stop loss lines of each exit level: "<parent>:tp:<level>". */
  const levelBrackets = (parent: string, symbol: string, side: Side, levels: ExitLevel[] | undefined): TradingOrder[] =>
    (levels ?? []).flatMap((l) => [
      ...(l.takeProfit !== null ? [{ ...bracket(`${parent}:tp:${l.id}`, symbol, side, l.qty, "tp", l.takeProfit, parent), levelId: l.id }] : []),
      ...(l.stopLoss !== null ? [{ ...bracket(`${parent}:sl:${l.id}`, symbol, side, l.qty, "sl", l.stopLoss, parent), levelId: l.id }] : []),
    ]);
  const bracket = (id: string, symbol: string, side: Side, qty: number, kind: "tp" | "sl", price: number, parentId: string): TradingOrder => ({
    id,
    symbol,
    side,
    type: kind === "tp" ? "limit" : "stop",
    qty,
    limitPrice: kind === "tp" ? price : null,
    stopPrice: kind === "sl" ? price : null,
    kind,
    parentId,
    takeProfit: null,
    stopLoss: null,
  });

  /** The chart's working orders with their brackets, then the position's brackets (as the replay broker lists them). */
  const orders = (paneId: number): TradingOrder[] => {
    version();
    const t = tickerOf(symbolOf(paneId));
    if (!t) return [];
    const symbol = symbolOf(paneId) ?? t;
    const out: TradingOrder[] = [];
    for (const o of account()?.orders ?? []) {
      if (o.ticker !== t || !["working", "placing", "inactive"].includes(o.status ?? "working")) continue;
      const w = toOrder(o, symbol);
      out.push(w);
      if (w.takeProfit !== null) out.push(bracket(`${w.id}:tp`, symbol, exitSide(w.side), w.qty, "tp", w.takeProfit, w.id));
      if (w.stopLoss !== null) out.push(bracket(`${w.id}:sl`, symbol, exitSide(w.side), w.qty, "sl", w.stopLoss, w.id));
      out.push(...levelBrackets(w.id, symbol, exitSide(w.side), w.exitLevels));
    }
    // A hedging account's positions each have their own brackets ("position@<id>"); else the one position's.
    const list = hedging() ? positions(paneId) : [position(paneId)].filter((p): p is TradingPosition => !!p && !p.id.startsWith("net:"));
    for (const p of list) {
      const parent = hedging() ? positionParent(p.id) : POSITION_ID;
      if (p.takeProfit !== null) out.push(bracket(`${parent}:tp`, symbol, exitSide(p.side), p.qty, "tp", p.takeProfit, parent));
      if (p.stopLoss !== null) out.push(bracket(`${parent}:sl`, symbol, exitSide(p.side), p.qty, "sl", p.stopLoss, parent));
      out.push(...levelBrackets(parent, symbol, exitSide(p.side), p.exitLevels));
    }
    return out;
  };

  const executions = (paneId: number): TradingExecution[] => {
    version();
    const t = tickerOf(symbolOf(paneId));
    if (!t) return [];
    const symbol = symbolOf(paneId) ?? t;
    return (account()?.executions ?? [])
      .filter((x) => x.ticker === t)
      .map((x) => ({ id: x.id, symbol, side: x.side, qty: x.qty, price: x.price, time: Math.floor(x.timeMs / 1000) }));
  };

  /** A command's refusal, as the toast of a rejected order. */
  const refused = (req: { symbol: string; side: Side; type: OrderRequest["type"]; qty: number; price?: number | null }, message: string) =>
    emit({ kind: "rejected", label: ORDER_LABEL[req.type], symbol: req.symbol, side: req.side, qty: req.qty, price: req.price ?? null, message });

  /** How a broker ticker trades: asked once per connection; anything goes until the answer. */
  const instrumentOfTicker = (ticker: string): Instrument => {
    version();
    const known = instruments.get(ticker);
    const caps = instrumentOf(null, account()?.capabilities?.ticketFields, account()?.capabilities?.durations);
    if (known && known !== "pending")
      return { ...known, fields: known.fields.length ? known.fields : caps.fields, durations: known.durations.length ? known.durations : caps.durations };
    if (!known && isTauri()) {
      instruments.set(ticker, "pending");
      void commands.brokerInstrument(ticker).then((r) => {
        if (r.status === "ok") {
          instruments.set(ticker, instrumentOf(r.data, null));
          if (!(r.data.pointValue != null && r.data.pointValue > 0)) noPointValue.add(ticker);
        } else instruments.delete(ticker);
        bump();
      });
    }
    return { ...ANY_INSTRUMENT, fields: caps.fields, durations: caps.durations };
  };
  /** The symbol is one of the broker plugin's own data symbols: its point value counts the same quantities. */
  const ownSymbol = (symbol: string): boolean => {
    const st = status();
    const ex = symbol.split(":")[0].toUpperCase();
    return !!st && (st.dataExchange?.toUpperCase() === ex || st.dataExchanges.some((e) => e.toUpperCase() === ex));
  };
  const instrumentOfPane = (paneId: number | null): Instrument => {
    const symbol = symbolOf(paneId);
    const t = tickerOf(symbol);
    if (!t || !symbol) return ANY_INSTRUMENT;
    const i = instrumentOfTicker(t);
    // No point value from the broker: the plugin's symbol gives it (a future counted in contracts, #345).
    if ((noPointValue.has(t) || instruments.get(t) === "pending") && ownSymbol(symbol)) {
      const pv = cachedSymbolSessions(symbol)?.pointValue;
      if (pv && pv !== i.pointValue) return { ...i, pointValue: pv };
    }
    return i;
  };

  /** The order's ticket fields (those its type and exits take): each field's value picked, else the last one picked,
   *  else its default. */
  const fieldsOf = (ticker: string, req: OrderRequest, picked: Record<string, string> | undefined): Record<string, string> => {
    const out: Record<string, string> = {};
    const last = ticketFieldPrefs();
    for (const f of fieldsFor(instrumentOfTicker(ticker).fields, req.type, req.takeProfit !== null, req.stopLoss !== null)) {
      const ok = (v: string | undefined) => (v !== undefined && f.options.some((o) => o.value === v) ? v : undefined);
      out[f.id] = ok(picked?.[f.id]) ?? ok(last[f.id]) ?? f.default;
    }
    return out;
  };

  /** A new order's time in force (#349): the one picked, else the last one picked, else the broker's default. */
  const durationOf = (ticker: string, req: OrderRequest): string | null =>
    pickDuration(instrumentOfTicker(ticker).durations, req.type, req.duration, ticketDurationPref());

  const ticketOf = (req: OrderRequest, ticker: string, fields: Record<string, string>, duration: string | null | undefined): OrderTicket => ({
    ticker,
    side: req.side,
    type: req.type,
    qty: req.qty,
    limitPrice: req.limitPrice,
    stopPrice: req.stopPrice,
    takeProfit: req.takeProfit,
    stopLoss: req.stopLoss,
    fields,
    // Left out when the broker declares none: it keeps its own.
    ...(duration ? { duration } : {}),
    ...(req.confirmId ? { confirmId: req.confirmId } : {}),
    // The plugin's level ids stay its own: the app sends quantities and prices only.
    ...(req.exitLevels?.length ? { exitLevels: req.exitLevels.map((l) => ({ qty: l.qty, takeProfit: l.takeProfit, stopLoss: l.stopLoss })) } : {}),
  });

  /** An order quantity the broker would refuse (not whole lots…): refused here, with the quantities it takes. */
  const badQty = (req: OrderRequest, ticker: string, symbol: string, qty = req.qty): boolean => {
    const msg = qtyMessage(qty, instrumentOfTicker(ticker));
    if (msg) refused({ ...req, symbol, price: req.limitPrice ?? req.stopPrice }, msg);
    return msg !== null;
  };

  /** An order goes to the focused chart's ticker: a request made for another symbol (a ticket opened on a position of
   *  a symbol no chart shows) is not sent there. */
  const otherSymbol = (req: OrderRequest, r: { ticker: string; symbol: string }): boolean => {
    const asked = req.symbol.toUpperCase();
    return asked !== r.symbol.toUpperCase() && tickers.get(asked) !== r.ticker;
  };

  const ready = (paneId: number | null): { ticker: string; symbol: string } | null => {
    if (!tradabilityOf(paneId).ok) return null;
    const symbol = symbolOf(paneId)!;
    return { ticker: tickerOf(symbol)!, symbol };
  };

  /** Exit levels a request sets, each with an id for its lines until the plugin's own come. */
  const namedLevels = (list: ExitLevel[] | undefined): ExitLevel[] | null => (list?.length ? list.map((l, i) => (l.id ? l : { ...l, id: `new${i + 1}` })) : null);

  /** A command's refusal, null once accepted. */
  const refusalOf = (p: Promise<{ status: "ok" } | { status: "error"; error: string }>) => p.then((r) => (r.status === "error" ? r.error : null));

  /** Set a position's exits to `target`, the whole of them: a leg the user left has the value the window shows. */
  const setExits = (p: Position, target: Exits, req: Parameters<typeof refused>[0]) => {
    const shown = positionChanges.view(p.id, exitsOf(p));
    positionChanges.send(
      p.id,
      changesOf(shown, target),
      exitsOf(p),
      (v) => {
        const levels = v.exitLevels?.length ? v.exitLevels.map((l) => ({ qty: l.qty, takeProfit: l.takeProfit, stopLoss: l.stopLoss })) : null;
        return refusalOf(commands.brokerSetPositionBrackets(p.id, levels ? null : v.takeProfit, levels ? null : v.stopLoss, levels));
      },
      (message) => refused(req, message),
    );
  };

  /** Cancel an order: the changes still waiting for it go with it. */
  const cancelOrder = (id: string, symbol: string) => {
    const o = findOrder(id);
    orderChanges.dropUnsent(id);
    cancelling.add(id);
    void refusalOf(commands.brokerCancel(id)).then((error) => {
      if (error === null) {
        // Still working after a while: not cancelled after all.
        setTimeout(() => cancelling.delete(id), GRACE_MS);
        return;
      }
      cancelling.delete(id);
      refused({ symbol, side: o?.side ?? "buy", type: o?.type ?? "limit", qty: o?.qty ?? 0 }, error);
    });
  };

  /** A request that leaves a working order as it is. */
  const requestOf = (w: TradingOrder): OrderRequest => ({
    symbol: w.symbol,
    side: w.side,
    type: w.type,
    qty: w.qty,
    filledQty: w.filledQty,
    limitPrice: w.limitPrice,
    stopPrice: w.stopPrice,
    takeProfit: w.takeProfit,
    stopLoss: w.stopLoss,
    ...(w.exitLevels ? { exitLevels: w.exitLevels } : {}),
  });

  const report = (p: Promise<{ status: "ok" } | { status: "error"; error: string }>, req: Parameters<typeof refused>[0]) =>
    void p.then((r) => {
      if (r.status === "error") refused(req, r.error);
    });

  // The bid / ask of the focused chart's ticker (`broker.quote`), asked again when it changes.
  let watched = "";
  createEffect(() => {
    const t = connected() ? tickerOf(activeSymbol()) : null;
    // A plugin that connected again is asked again.
    const next = `${status()?.active}|${status()?.pluginConnected}|${t ?? ""}`;
    if (next === watched) return;
    watched = next;
    if (isTauri() && status()?.pluginConnected) void commands.brokerWatchQuotes(t ? [t] : []);
  });

  // The order book of the focused chart's ticker (`broker.depth`), while a DOM tab shows it. A book no longer watched
  // is dropped: it would be stale when watched again.
  let watchedDepth: string[] = [];
  let depthKey = "";
  createEffect(() => {
    const t = connected() && depthViews() > 0 ? tickerOf(activeSymbol()) : null;
    const next = `${status()?.active}|${status()?.pluginConnected}|${t ?? ""}`;
    if (next === depthKey) return;
    depthKey = next;
    watchedDepth = t ? [t] : [];
    for (const k of [...books.keys()]) if (k !== t) books.delete(k);
    setBookVersion((v) => v + 1);
    if (isTauri() && status()?.pluginConnected) void commands.brokerWatchDepth(watchedDepth);
  });

  const api = {
    version,
    status,
    /** The connected broker's account state (positions, orders, executions). */
    account,
    connected,
    /** The window may trade on this chart through the plugin broker (connected, its symbol traded). */
    trades: (paneId: number): boolean => {
      version();
      return connected() && !!tickerOf(symbolOf(paneId));
    },
    /** A chart and its symbol (the trading lines of each chart register it). */
    registerChart(paneId: number, symbol: () => string | undefined): () => void {
      charts.set(paneId, symbol);
      bump();
      return () => {
        charts.delete(paneId);
        bump();
      };
    },

    activePane,
    tradability: () => tradabilityOf(activePane()),
    /** What the broker supports (`broker.state.capabilities`). */
    capabilities: (): TradingCapabilities => {
      version();
      return capabilitiesOf(account()?.capabilities);
    },
    /** How the focused chart's (or `paneId`'s) ticker trades: quantity step and minimum, point value, ticket fields. */
    instrument: (paneId?: number | null): Instrument => instrumentOfPane(paneId ?? activePane()),
    /** What the ticket calls an order's time in force (`orders[].duration`): the broker's label, else its id. */
    durationLabel: (ticker: string, id: string | null | undefined): string => {
      if (!id) return "";
      return instrumentOfTicker(ticker).durations.find((d) => d.id === id)?.label ?? id;
    },
    /** Ask the plugin for its whole state again (the ticket or the account manager opened). */
    refresh: () => {
      if (isTauri() && status()?.pluginConnected) void commands.brokerRefreshState();
    },
    symbol: activeSymbol,
    description: (symbol: string) => {
      version();
      return meta(symbol)?.description ?? symbol;
    },
    iconUrl: (symbol: string) => {
      version();
      return meta(symbol)?.iconUrl ?? null;
    },
    isStock: (symbol: string) => {
      version();
      return meta(symbol)?.stock ?? false;
    },
    quote: (): TradingQuote | null => {
      version();
      const sym = activeSymbol();
      if (!sym) return null;
      const t = tickerOf(sym);
      const q = t ? bidAsk.get(t) : undefined;
      const last = q?.last ?? lastPrice.get(sym.toUpperCase()) ?? q?.bid ?? null;
      if (last === null && !q) return null;
      return { symbol: sym, bid: q?.bid ?? last, ask: q?.ask ?? last, last: last ?? q?.bid ?? q?.ask ?? null, minTick: cachedSymbolSessions(sym)?.mintick ?? 0.01 };
    },
    /** The focused chart's order book, null while the broker sent none. */
    depth: (): DepthBook | null => {
      bookVersion();
      const t = tickerOf(activeSymbol());
      return (t && books.get(t)) || null;
    },
    /** A DOM tab shows the order book: asked of the plugin until the returned function is called. */
    watchDepth(): () => void {
      setDepthViews((n) => n + 1);
      let done = false;
      return () => {
        if (done) return;
        done = true;
        setDepthViews((n) => n - 1);
      };
    },
    currency: (_paneId?: number | null): string => {
      version();
      return account()?.account?.currency || "USD";
    },
    balance: (): number => {
      version();
      const a = account()?.account;
      return a?.balance ?? a?.equity ?? 0;
    },
    /** The account's free margin, null when the broker doesn't report it. */
    marginFree: (): number | null => {
      version();
      return account()?.account?.marginFree ?? null;
    },
    position,
    positions,
    orders,
    executions,
    /** A position may be reversed: not in a hedging account, where the opposite order would open a position of its
     *  own (the reference app refuses it on an account of several positions). */
    canReverse: (): boolean => {
      version();
      return !hedging();
    },

    /** What the broker says of an order before it is sent (`broker.previewOrder`): its preview, or why there is none. */
    async preview(req: OrderRequest): Promise<OrderPreview | string> {
      const r = ready(activePane());
      if (!r) return tradabilityOf(activePane()).text;
      if (otherSymbol(req, r)) return translate("Select a chart to trade its symbol.");
      const fields = fieldsOf(r.ticker, req, req.fields);
      const res = await commands.brokerPreviewOrder(ticketOf(req, r.ticker, fields, durationOf(r.ticker, req)));
      return res.status === "ok" ? res.data : res.error;
    },
    place(req: OrderRequest): string | null {
      const r = ready(activePane());
      if (!r) return null;
      if (otherSymbol(req, r)) {
        refused({ ...req, price: req.limitPrice ?? req.stopPrice }, translate("Select a chart to trade its symbol."));
        return "sent";
      }
      if (badQty(req, r.ticker, r.symbol)) return "sent";
      const fields = fieldsOf(r.ticker, req, req.fields);
      const duration = durationOf(r.ticker, req);
      guarded(summary(req, r.symbol), () => report(commands.brokerPlace(ticketOf(req, r.ticker, fields, duration)), { ...req, symbol: r.symbol, price: req.limitPrice ?? req.stopPrice }));
      return "sent";
    },
    modify(id: string, req: OrderRequest, paneId = activePane() ?? undefined): string | null {
      const r = ready(paneId ?? null);
      if (!r) return null;
      // Being cancelled: the change would put it back, or come too late.
      if (cancelling.has(id)) return null;
      const order = findOrder(id);
      if (order && order.ticker !== r.ticker) {
        // The chart moved to another symbol since: its ticker is not the order's.
        refused({ ...req, price: req.limitPrice ?? req.stopPrice }, translate("Select a chart to trade its symbol."));
        return "sent";
      }
      // The broker takes the whole quantity; the request's is what is left to fill.
      const filled = req.filledQty ?? order?.filledQty ?? 0;
      const whole = wholeOf(req.qty, filled);
      if (badQty(req, r.ticker, r.symbol, whole)) return "sent";
      // A modified order keeps the fields and the time in force it was placed with.
      const fields = req.fields ?? order?.fields ?? {};
      const duration = req.duration ?? order?.duration;
      const target: OrderValues = { whole, limitPrice: req.limitPrice, stopPrice: req.stopPrice, takeProfit: req.takeProfit, stopLoss: req.stopLoss, exitLevels: namedLevels(req.exitLevels) };
      const changes = order ? changesOf(orderChanges.view(id, valuesOf(order)), target) : target;
      const send = () => {
        if (cancelling.has(id)) return;
        orderChanges.send(
          id,
          changes,
          target,
          ({ whole: qty, exitLevels, ...prices }) => {
            const ticket = ticketOf({ ...req, ...prices, qty, exitLevels: exitLevels ?? undefined }, r.ticker, fields, duration);
            return refusalOf(commands.brokerModify(id, { ...ticket, filledQty: findOrder(id)?.filledQty ?? filled }));
          },
          (message) => refused({ ...req, symbol: r.symbol, price: req.limitPrice ?? req.stopPrice }, message),
        );
      };
      guarded(summary(req, r.symbol), send);
      return "sent";
    },
    cancel(id: string, paneId = activePane() ?? undefined): string | null {
      const pane = paneId ?? null;
      const symbol = symbolOf(pane) ?? "";
      // A bracket line: its order's or the position's take profit / stop loss goes; a level's line, its whole level.
      const [, base = id, leg, level] = /^(.*):(tp|sl)(?::([^:]+))?$/.exec(id) ?? [];
      const posId = parentPosition(base);
      const pos = () => (pane !== null && posId !== null ? (posId ? positions(pane).find((p) => p.id === posId) ?? null : position(pane)) : null);
      if ((leg === "tp" || leg === "sl") && level) {
        const rest = (list: ExitLevel[] | undefined) => (list ?? []).filter((l) => l.id !== level);
        if (posId !== null) {
          const p = pos();
          if (p) api.setPositionExitLevels(rest(p.exitLevels), paneId, posId || null);
          return "sent";
        }
        const o = findOrder(base);
        if (o && pane !== null) {
          const w = toOrder(o, symbol);
          api.modify(o.id, { ...requestOf(w), takeProfit: null, stopLoss: null, exitLevels: rest(w.exitLevels) }, paneId);
        }
        return "sent";
      }
      if (leg === "tp" || leg === "sl") {
        if (posId !== null) {
          const p = pos();
          if (p) api.setPositionBrackets(leg === "tp" ? null : p.takeProfit, leg === "sl" ? null : p.stopLoss, paneId, posId || null);
          return "sent";
        }
        const o = findOrder(base);
        if (o && pane !== null) {
          const w = toOrder(o, symbol);
          api.modify(o.id, { ...requestOf(w), ...(leg === "tp" ? { takeProfit: null } : { stopLoss: null }) }, paneId);
        }
        return "sent";
      }
      cancelOrder(id, symbol);
      return "sent";
    },
    /** Cancel the chart's working orders and the position's exits, those of one side or all: one command for the exits
     *  of an order or a position, not one per line. */
    cancelAll(side: Side | null, paneId: number) {
      const lines = orders(paneId).filter((o) => !side || o.side === side);
      const whole = new Set(lines.filter((o) => o.kind === "order").map((o) => o.id));
      for (const id of whole) api.cancel(id, paneId);
      // Cancelling an order takes its brackets along. An order's or a position's exits are all on one side.
      const parents = new Set(lines.flatMap((o) => (o.parentId !== null && !whole.has(o.parentId) ? [o.parentId] : [])));
      for (const parent of parents) {
        const posId = parentPosition(parent);
        if (posId !== null) {
          api.setPositionBrackets(null, null, paneId, posId || null);
          continue;
        }
        const w = orders(paneId).find((o) => o.id === parent);
        if (w) api.modify(parent, { ...requestOf(w), takeProfit: null, stopLoss: null, exitLevels: undefined }, paneId);
      }
    },
    /** Close the chart's position (`qty` null: all of it): position `positionId` of a hedging account, else every
     *  position of the ticker. */
    closePosition(qty: number | null = null, paneId = activePane() ?? undefined, positionId: string | null = null): string | null {
      if (paneId === undefined) return null;
      const list = positionId ? positionsOf(paneId).filter((p) => p.id === positionId) : positionsOf(paneId);
      const symbol = symbolOf(paneId) ?? "";
      for (const p of list) {
        if (qty === null) positionChanges.dropUnsent(p.id);
        report(commands.brokerClosePosition(p.id, list.length === 1 ? qty : null), { symbol, side: exitSide(p.side), type: "market", qty: p.qty });
      }
      return list.length ? "sent" : null;
    },
    /** Close and open the other way: a market order of twice the position. */
    reverse(paneId = activePane() ?? undefined): string | null {
      if (paneId === undefined) return null;
      const p = position(paneId);
      const r = ready(paneId);
      if (!p || !r || hedging()) return null;
      const req: OrderRequest = { symbol: r.symbol, side: exitSide(p.side), type: "market", qty: p.qty * 2, limitPrice: null, stopPrice: null, takeProfit: null, stopLoss: null };
      const fields = fieldsOf(r.ticker, req, undefined);
      guarded(summary(req, r.symbol), () => {
        positionChanges.dropUnsent(p.id);
        report(commands.brokerPlace(ticketOf(req, r.ticker, fields, durationOf(r.ticker, req))), { ...req, price: null });
      });
      return "sent";
    },
    /** The take profit / stop loss of position `positionId`, else of the chart's one position. */
    setPositionBrackets(tp: number | null, sl: number | null, paneId = activePane() ?? undefined, positionId: string | null = null): string | null {
      if (paneId === undefined) return null;
      const p = targetPosition(paneId, positionId);
      if (!p) return null;
      setExits(p, { takeProfit: tp, stopLoss: sl, exitLevels: null }, { symbol: symbolOf(paneId) ?? p.ticker, side: exitSide(p.side), type: tp !== null ? "limit" : "stop", qty: p.qty, price: tp ?? sl });
      return "sent";
    },
    /** The position's exit levels (#330), in place of its take profit / stop loss; none: no exits. */
    setPositionExitLevels(levels: ExitLevel[], paneId = activePane() ?? undefined, positionId: string | null = null): string | null {
      if (paneId === undefined) return null;
      const p = targetPosition(paneId, positionId);
      if (!p) return null;
      const exits = { takeProfit: null, stopLoss: null, exitLevels: namedLevels(levels) };
      setExits(p, exits, { symbol: symbolOf(paneId) ?? p.ticker, side: exitSide(p.side), type: "limit", qty: p.qty, price: null });
      return "sent";
    },
    onEvent(fn: (e: TradingEvent) => void): () => void {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    setLiveConfirm(fn: (text: string, send: () => void) => void) {
      confirmLive = fn;
    },

    // ── Account manager ─────────────────────────────────────────────────
    /** The chart symbol of a broker ticker: the plugin's own symbol, or a chart's that trades it. */
    chartSymbolFor(ticker: string): string | null {
      const st = status();
      if (st?.dataExchange) return `${st.dataExchange}:${ticker}`;
      // A plugin serving several exchanges names its own symbols whole ("NSE:RELIANCE").
      if (ticker.includes(":") && st?.dataExchanges.includes(exchangeOf(ticker).toUpperCase())) return ticker;
      const s = chartSymbolOf(ticker);
      return s.includes(":") ? s : null;
    },
    /** The focused chart trades this ticker: a new order of the ticket goes to it. */
    focusedOn: (ticker: string): boolean => tickerOf(activeSymbol()) === ticker,
    cancelOrder(id: string) {
      const o = findOrder(id);
      cancelOrder(id, o ? chartSymbolOf(o.ticker) : "");
    },
    /** Close a position of the account manager (`qty` null: all of it). */
    closePositionById(id: string, qty: number | null = null) {
      const p = findPosition(id);
      if (qty === null) positionChanges.dropUnsent(id);
      report(commands.brokerClosePosition(id, qty), { symbol: p ? chartSymbolOf(p.ticker) : "", side: p ? exitSide(p.side) : "sell", type: "market", qty: qty ?? p?.qty ?? 0 });
    },
    /** The chart that can protect or reverse a position: one that shows its ticker, where it is the only position or
     *  drawn on its own (a hedging account). */
    positionPane(p: Position): { position: TradingPosition; paneId: number } | null {
      version();
      for (const [paneId, sym] of charts) {
        const s = sym();
        if (!s || tickerOf(s) !== p.ticker) continue;
        const pos = hedging() ? positions(paneId).find((x) => x.id === p.id) : positionsOf(paneId).length === 1 ? position(paneId) : null;
        if (pos) return { position: pos, paneId };
      }
      return null;
    },
    /** An order the ticket can modify: a chart shows its ticker. */
    editable(o: Working): { order: TradingOrder; paneId: number } | null {
      version();
      for (const [paneId, sym] of charts) {
        const s = sym();
        if (s && tickerOf(s) === o.ticker) return { order: toOrder(o, s), paneId };
      }
      return null;
    },

    // ── Connection (Trade menu) ──────────────────────────────────────────
    setActive: (id: string | null) => commands.brokerSetActive(id).then((r) => (r.status === "ok" ? take(r.data) : undefined)),
    setTradingEnabled: (on: boolean) => commands.brokerSetTradingEnabled(on).then((r) => (r.status === "ok" ? take(r.data) : undefined)),
    selectAccount: (account: string) => void commands.brokerSelectAccount(account),
  };
  return api;
}) satisfies Broker;

export type PluginBroker = typeof pluginBroker;
