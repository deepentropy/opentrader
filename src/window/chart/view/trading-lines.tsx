/*
 * Trading lines of a chart in Bar Replay (paper trading, replay broker): the
 * position line (reverse, TP / SL, quantity with the P&L, close), the working
 * order lines and the take profit / stop loss lines with their price labels on
 * the axis, and the execution arrows ("1 @ 651.42").
 *
 * DOM over the plot, re-projected on every view change (the chart's coord
 * epoch: scroll, zoom, price scale) and every broker change. The chips sit at
 * the right of the plot; a line runs from its chips to the price axis. As in
 * the reference app, lines a few ticks apart keep their chips on their own
 * line (the last placed on top) while the axis labels are stacked so none
 * hides another (the position label goes over the last price label). Orders
 * and the position without a take profit / stop loss carry dotted TP / SL
 * chips that add one at the ticket's default distance.
 * × asks first (Cancel order / Close position; not with one-click trading),
 * a chip of an order or a bracket drags the price (snapped to the tick), a
 * click on an order chip opens it in the order ticket.
 *
 * A broker plugin's lines offer only what it supports (#320): no drag or
 * Modify without order modification, no TP / SL chips without brackets.
 *
 * Chart settings → Trading (per chart): Positions and orders (reverse button),
 * Profit and loss value of the position / brackets (money, ticks, %),
 * Execution marks (labels), Extended price lines, Order and position
 * alignment; and the Buy / Sell buttons under the series legend (bid / ask =
 * the last replayed price, the spread between). One-click trading is
 * app-wide (trading-prefs.ts).
 */
import { For, Show, createEffect, createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import type { Time } from "lightweight-charts";
import { Icon } from "../../../components/Icon";
import { Tooltip } from "../../../components/Tooltip";
import { tradingPrefs } from "../../../data/trading/trading-prefs";
import { tradingAppearance, type TradingAppearance } from "../../header/chart-settings";
import { broker, brokerOf, focusPane, tradesOn } from "../../../data/trading/broker";
import { pluginBroker } from "../../../data/trading/plugin-broker";
import { ticketQty, tradingUi } from "../../../data/trading/trading-ui";
import { parentPosition, type TradingOrder, type TradingPosition } from "../../../data/trading/types";
import { cachedSymbolSessions } from "../../../data/session";
import { confirmCancelOrder, confirmClosePosition } from "../../trading/confirm";
import { BuySellPresetsButton, placePresetOrder } from "../../trading/OrderPresets";
import { QtyCalculator, QtyPill } from "../../trading/QtyCalculator";
import { moveOrder } from "../../trading/order-actions";
import { canAddOrderBrackets, canMove } from "../../../data/trading/capabilities";
import { Popover, PopDivider, PopItem } from "../../screener/Popover";
import { lastAtOrBefore } from "../time-search";
import {
  defaultBracket,
  defaultOrderBracket,
  executionLabel,
  fmtPl,
  fmtPrice,
  fmtQty,
  hasLimitLine,
  orderChipText,
  orderLines,
  orderLinePrice,
  orderMenuTitle,
  orderTypeText,
  type OrderLine,
  plText,
  plTone,
  positionQtyText,
  requestWithPrice,
  snapToTick,
  stackLabels,
  SL_TICKS,
  TP_TICKS,
  withNewLevel,
} from "../trading-lines-model";
import { type ChartCx } from "./context";
import { paneSizeOf } from "../axis-width";

/** Distance of the chips from the price axis (px). */
const RIGHT_OFFSET = 64;
/** Height of an axis label (px). */
const LABEL_H = 20;
const BLUE = "#2962ff";
const TP_COLOR = "#089981";
const SL_COLOR = "#ff9800";
const SELL_COLOR = "#f23645";

/** A P&L text's colour, over the line's: green in profit, red in loss. */
const toneClass = (tone: ReturnType<typeof plTone> | undefined) => ({ "is-profit": tone === "profit", "is-loss": tone === "loss" });
/** The replay broker projects no market order (reference app: none on the
 *  chart while the ticket is on Market, whatever "Project order for market
 *  orders" says; the setting adds Market to the project order's types). */
const MARKET_PROJECT = false;

export interface TradingLinesApi {
  /** `epoch`: the chart's coord epoch (view changes re-project the lines). */
  TradingLinesLayer: (props: { epoch: number }) => JSX.Element;
  /** Buy / Sell buttons of the chart (under the series legend). */
  TradingButtons: () => JSX.Element;
}

const DEFAULT_TRADING: TradingAppearance = tradingAppearance(undefined);

type Geom = {
  plotLeft: number;
  plotRight: number;
  hostW: number;
  top: number;
  height: number;
  axisLeft: boolean;
  axisW: number;
};

const ReverseIcon = () => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">
    <path fill="none" stroke="currentColor" stroke-width="1.4" d="M4.5 12V2.5M2 5l2.5-2.5L7 5M9.5 2v9.5M7 9l2.5 2.5L12 9" />
  </svg>
);
const CloseIcon = () => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
    <path fill="none" stroke="currentColor" stroke-width="1.3" d="m2 2 8 8m0-8-8 8" />
  </svg>
);
const ArrowIcon = (props: { down: boolean }) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 14" width="12" height="14" aria-hidden="true" style={{ transform: props.down ? "rotate(180deg)" : undefined }}>
    <path fill="none" stroke="currentColor" stroke-width="2" d="M6 13V2M1.5 6.5 6 2l4.5 4.5" />
  </svg>
);

export function createTradingLines(cx: ChartCx): TradingLinesApi {
  const paneId = cx.paneId;
  /** Trading shows on this chart: in replay, or traded through the connected broker plugin. */
  const on = () => tradesOn(paneId);
  // The plugin broker maps this chart's symbol to its ticker.
  onCleanup(pluginBroker.registerChart(paneId, () => cx.props.symbol));
  /** This chart's Trading settings. */
  const ta = (): TradingAppearance => cx.appearance().trading ?? DEFAULT_TRADING;
  const tick = () => cachedSymbolSessions(cx.props.symbol ?? "")?.mintick ?? broker.quote()?.minTick ?? 0.01;
  /** The positions drawn: each of a hedging account's on its own line (#446), else the chart's one position. */
  const positions = () => (on() && ta().positions ? broker.positions(paneId) : []);
  const orders = () => (on() && ta().positions ? broker.orders(paneId) : []);
  const executions = () => (on() && ta().executions ? broker.executions(paneId) : []);
  /** What this chart's broker supports (#320): the lines offer only that. */
  const caps = () => broker.capabilities(paneId);
  /** One-click trading (app-wide). */
  const oneClick = () => tradingPrefs.prefs().oneClick;
  /** Cancel / close: asked first, unless one-click trading is on. */
  const askCancel = (o: TradingOrder, run: () => void) => (oneClick() ? run() : confirmCancelOrder(o, run));
  const askClose = (p: TradingPosition, run: () => void) => (oneClick() ? run() : confirmClosePosition(p, run));
  /** A line being dragged: its order id and price. */
  const [drag, setDrag] = createSignal<{ id: string; price: number } | null>(null);

  /** Lines dropped at a new price the broker has not confirmed yet (#370), by line key: the line stays where it
   *  was dropped while its order still shows the price it had (`from`). A broker plugin answers after a round trip;
   *  a rejection, or no change within PENDING_MS, puts the line back at the order's price. */
  const [pending, setPending] = createSignal<ReadonlyMap<string, { price: number; from: number | null }>>(new Map());
  const PENDING_MS = 10_000;
  const dropPending = (key: string | null) =>
    setPending((m) => {
      if (key === null) return m.size ? new Map() : m;
      if (!m.has(key)) return m;
      const next = new Map(m);
      next.delete(key);
      return next;
    });
  const addPending = (key: string, price: number, from: number | null) => {
    const entry = { price, from };
    setPending((m) => new Map(m).set(key, entry));
    setTimeout(() => {
      if (pending().get(key) === entry) dropPending(key);
    }, PENDING_MS);
  };
  /** The price an order's line shows from the broker: `limit`, its stop-limit's limit line. */
  const brokerPrice = (o: TradingOrder, limit: boolean) => (limit ? o.limitPrice : orderLinePrice(o));
  // Confirmed (the order's price changed) or gone: the line shows the broker's price again.
  createEffect(() => {
    const m = pending();
    if (!m.size) return;
    const list = orders();
    for (const [key, p] of m) {
      const limit = key.endsWith("#limit");
      const o = list.find((x) => x.id === (limit ? key.slice(0, -"#limit".length) : key));
      if (!o || brokerPrice(o, limit) !== p.from) dropPending(key);
    }
  });
  onCleanup(broker.onEvent((e) => {
    if (e.kind === "rejected") dropPending(null);
  }));

  function TradingLinesLayer(props: { epoch: number }) {
    const geom = createMemo<Geom | null>(() => {
      void props.epoch;
      broker.version();
      cx.paneBoxes();
      cx.mainPaneEpoch();
      if (!on() || !cx.chart || !cx.series) return null;
      let plotW = 0;
      try { plotW = cx.chart.timeScale().width(); } catch { return null; }
      const plotLeft = cx.leftAxisWidth();
      const m = cx.mainPane();
      const box = cx.paneBoxes().find((b) => b.index === m);
      const axisLeft = cx.mainSide() === "left";
      return {
        plotLeft,
        plotRight: plotLeft + plotW,
        hostW: cx.host.clientWidth,
        top: box?.top ?? 0,
        height: box?.height ?? paneSizeOf(cx.chart, m).height,
        axisLeft,
        axisW: cx.firstAxisWidthOf(axisLeft ? "left" : "right"),
      };
    });

    /** y of a price in the layer, null outside the price pane. */
    const yOf = (price: number | null, g: Geom): number | null => {
      if (price === null || !cx.series) return null;
      const y = cx.series.priceToCoordinate(price);
      if (y === null || y < 0 || y > g.height) return null;
      return g.top + y;
    };

    const byId = createMemo(() => new Map(orders().map((o) => [o.id, o])));
    const posById = createMemo(() => new Map(positions().map((p) => [p.id, p])));
    /** Position rows by id: a row stays from one broker update to the next (a plugin updates on every quote). */
    const posIds = createMemo(() => positions().map((p) => p.id), [], { equals: (a, b) => a.length === b.length && a.every((x, i) => x === b[i]) });

    type Line = OrderLine;
    /** Each line keeps its object (its row) from one broker update to the
     *  next: a plugin updates on every quote, and a row rendered again would
     *  lose the drag going on in it (#370). */
    const lines = createMemo<Line[]>((prev) => orderLines(orders(), new Map(prev.map((l) => [l.key, l]))), [], {
      equals: (a, b) => a.length === b.length && a.every((l, i) => l === b[i]),
    });

    /** The price of a line (the dragged price while it is dragged, the dropped
     *  one until the broker confirms it). */
    const linePrice = (o: TradingOrder, limit = false): number | null => {
      const d = drag();
      const key = limit ? `${o.id}#limit` : o.id;
      if (d && d.id === key) return d.price;
      const at = brokerPrice(o, limit);
      const p = pending().get(key);
      return p && p.from === at ? p.price : at;
    };

    /** Price of the dragged line from a pointer y (client). */
    const priceAt = (clientY: number, g: Geom): number | null => {
      if (!cx.series) return null;
      const y = clientY - cx.host.getBoundingClientRect().top - g.top;
      const p = cx.series.coordinateToPrice(y);
      return p === null ? null : snapToTick(p, tick());
    };

    /** Send a dropped line's price; the line stays there until the broker
     *  answers. A price not valid for the order goes back at once (#370). */
    const commit = (o: TradingOrder, key: string, price: number, limit: boolean) => {
      if (moveOrder(o, price, limit, paneId, tick())) addPending(key, price, brokerPrice(o, limit));
    };

    /** Follow a press: `onMove` with the price under the pointer once it moved,
     *  `onUp(moved)` on release. Listened on the window: a chip rendered again
     *  during the drag (#370) loses the capture, and its release would be lost. */
    const track = (e: PointerEvent, g: Geom, onMove: (price: number) => void, onUp: (moved: boolean) => void) => {
      const el = e.currentTarget as HTMLElement;
      try { el.setPointerCapture(e.pointerId); } catch { /* synthetic event */ }
      const id = e.pointerId;
      const y0 = e.clientY;
      let moved = false;
      const move = (ev: PointerEvent) => {
        if (ev.pointerId !== id) return;
        if (!moved && Math.abs(ev.clientY - y0) < 3) return;
        moved = true;
        const p = priceAt(ev.clientY, g);
        if (p !== null) onMove(p);
      };
      const up = (ev: PointerEvent) => {
        if (ev.pointerId !== id) return;
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        onUp(moved);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    };

    /** Press on an order / bracket chip: a drag moves the price, a click
     *  opens the order in the ticket. */
    const onChipDown = (e: PointerEvent, o: TradingOrder, limit: boolean) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      // A broker that cannot modify it: no drag, and no Modify on a click.
      if (!canMove(caps(), o)) return;
      const g = geom();
      const start = linePrice(o, limit);
      if (!g || start === null) return;
      const key = limit ? `${o.id}#limit` : o.id;
      track(e, g, (price) => setDrag({ id: key, price }), (moved) => {
        const d = drag();
        setDrag(null);
        // The order as it is now: it may have been filled or changed during the drag.
        const now = byId().get(o.id);
        if (!now) return;
        if (moved) {
          if (d && d.price !== start) commit(now, key, d.price, limit);
        } else if (now.kind === "order") {
          tradingUi.editOrder(now, paneId);
        }
      });
    };

    /** A take profit / stop loss being dragged out of a dotted chip. */
    const [ghost, setGhost] = createSignal<{ kind: "tp" | "sl"; price: number } | null>(null);

    /** Press on a dotted TP / SL chip: dragged, the bracket goes where it is
     *  released; clicked, at the ticket's default distance. */
    const onBracketDown = (e: PointerEvent, kind: "tp" | "sl", set: (price: number | null) => void) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const g = geom();
      if (!g) return;
      track(e, g, (price) => setGhost({ kind, price }), (moved) => {
        const gh = ghost();
        setGhost(null);
        set(moved ? gh?.price ?? null : null);
      });
    };

    const stop = (e: Event) => e.stopPropagation();

    /** The position whose line's menu is open. */
    const menuPosition = () => {
      const id = menu()?.position;
      return id !== undefined ? posById().get(id) ?? null : null;
    };

    /** Right-click menu of a line (reference app): an order "<Side> <qty>
     *  @<price> <Type>" / Modify order / Cancel order; the position Protect
     *  position / Close position / Reverse position. */
    const [menu, setMenu] = createSignal<{ anchor: HTMLElement; order: TradingOrder | null; position?: string } | null>(null);
    const openMenu = (e: MouseEvent, order: TradingOrder | null, position?: string) => {
      e.preventDefault();
      e.stopPropagation();
      setMenu({ anchor: e.currentTarget as HTMLElement, order, position });
    };

    /** The row spans the plot: the chips sit right, centre or left (Order and
     *  position alignment); the line runs from them to the price axis, and
     *  across the whole width with Extended price lines. */
    const rowBox = (g: Geom) => ({ left: `${g.plotLeft}px`, right: `${g.hostW - g.plotRight}px` });
    const Lead = () => (
      <span
        class="ot-trd-seg is-lead"
        classList={{ "is-hidden": !ta().extendLines }}
        style={ta().align === "left" ? { width: `${RIGHT_OFFSET}px` } : { flex: "1 1 0" }}
      />
    );
    const Tail = () => <span class="ot-trd-seg is-tail" style={ta().align === "right" ? { width: `${RIGHT_OFFSET}px` } : { flex: "1 1 0" }} />;
    const ccy = () => broker.currency(paneId);

    const sideColor = (side: "buy" | "sell") => (side === "buy" ? BLUE : SELL_COLOR);
    const colorOf = (o: TradingOrder) => (o.kind === "tp" ? TP_COLOR : o.kind === "sl" ? SL_COLOR : sideColor(o.side));

    function AxisLabel(p: { y: number; g: Geom; color: string; filled: boolean; dotted?: boolean; faded?: boolean; text: string }) {
      return (
        <div
          class="ot-trd-axis"
          classList={{ "is-filled": p.filled, "is-dotted": !!p.dotted, "is-faded": !!p.faded }}
          style={{
            "--c": p.color,
            top: `${p.y}px`,
            left: `${p.g.axisLeft ? p.g.plotLeft - p.g.axisW : p.g.plotRight}px`,
            width: `${p.g.axisW}px`,
          }}
        >
          {p.text}
        </div>
      );
    }

    /** The dotted TP / SL chips of a line without them. */
    /** "Multiple exit levels" (#330): a take profit / stop loss dragged from an order or a position that has its exits
     *  adds a level, for a broker that takes levels. */
    const multiLevels = () => tradingPrefs.prefs().multipleExitLevels && caps().exitLevels;
    /** A level more fits: exits there already (one pair or levels), and fewer levels than the broker takes. */
    const levelRoom = (x: { exitLevels?: unknown[]; takeProfit: number | null; stopLoss: number | null }) =>
      multiLevels() && (x.exitLevels?.length ?? (x.takeProfit !== null || x.stopLoss !== null ? 1 : 0)) < caps().maxExitLevels;
    const hasExits = (x: { exitLevels?: unknown[]; takeProfit: number | null; stopLoss: number | null }) =>
      !!x.exitLevels?.length || (x.takeProfit !== null && x.stopLoss !== null);
    /** The levels with one more, its other exit at the default distance; null when no part of the quantity is left. */
    const addLevel = (qty: number, x: TradingOrder | TradingPosition, kind: "tp" | "sl", at: number, other: number | null) => {
      if (other === null) return null;
      const add = kind === "tp" ? { takeProfit: at, stopLoss: other } : { takeProfit: other, stopLoss: at };
      return withNewLevel(qty, x, add, broker.instrument(paneId).qtyStep ?? 1);
    };

    function BracketChips(p: { tp: boolean; sl: boolean; set: (kind: "tp" | "sl", price: number | null) => void }) {
      return (
        <>
          <Show when={p.tp}>
            <Tooltip text="Drag to add take profit" side="top">
              <button type="button" class="ot-trd-chip is-dotted is-tp" style={{ "--c": TP_COLOR }} onPointerDown={(e) => onBracketDown(e, "tp", (v) => p.set("tp", v))} onMouseDown={stop}>
                TP
              </button>
            </Tooltip>
          </Show>
          <Show when={p.sl}>
            <Tooltip text="Drag to add stop loss" side="top">
              <button type="button" class="ot-trd-chip is-dotted is-sl" style={{ "--c": SL_COLOR }} onPointerDown={(e) => onBracketDown(e, "sl", (v) => p.set("sl", v))} onMouseDown={stop}>
                SL
              </button>
            </Tooltip>
          </Show>
          <Show when={p.tp || p.sl}>
            <span class="ot-trd-seg" />
          </Show>
        </>
      );
    }

    function OrderRow(p: { line: Line; g: Geom }) {
      const o = () => byId().get(p.line.id);
      const price = () => {
        const x = o();
        return x ? linePrice(x, p.line.limit) : null;
      };
      const y = () => yOf(price(), p.g);
      /** TP / SL of a working order without them: a stop-limit waiting for its
       *  stop carries them on its limit line. */
      const canAdd = (kind: "tp" | "sl") => {
        const x = o();
        if (!x || x.kind !== "order" || x.type === "market" || !canAddOrderBrackets(caps())) return false;
        if (hasLimitLine(x) !== p.line.limit) return false;
        if (hasExits(x)) return levelRoom(x);
        return kind === "tp" ? x.takeProfit === null : x.stopLoss === null;
      };
      const setBracket = (kind: "tp" | "sl", at: number | null) => {
        const x = o();
        if (!x) return;
        const v = at ?? defaultOrderBracket(x, kind, tick());
        if (v === null) return;
        if (hasExits(x)) {
          const levels = addLevel(x.qty, x, kind, v, defaultOrderBracket(x, kind === "tp" ? "sl" : "tp", tick()));
          if (levels) broker.modify(x.id, requestWithPrice(x, null, { takeProfit: null, stopLoss: null, exitLevels: levels }), paneId);
          return;
        }
        broker.modify(x.id, requestWithPrice(x, null, kind === "tp" ? { takeProfit: v } : { stopLoss: v }), paneId);
      };
      return (
        <Show when={o() && y() !== null}>
          <div
            class="ot-trd-row"
            classList={{ "is-dragging": drag()?.id === p.line.key, "is-limit-line": p.line.limit }}
            style={{ "--c": colorOf(o()!), top: `${y()}px`, ...rowBox(p.g) }}
          >
            <Lead />
            <BracketChips tp={canAdd("tp")} sl={canAdd("sl")} set={setBracket} />
            <div
              class="ot-trd-chip"
              classList={{ "is-dotted-chip": p.line.limit }}
              onPointerDown={(e) => onChipDown(e, o()!, p.line.limit)}
              onMouseDown={stop}
              onContextMenu={(e) => openMenu(e, o()!)}
            >
              <span class="ot-trd-chip__part is-qty">
                <Icon name="replay-status" size={14} />
                {fmtQty(o()!.qty)}
              </span>
              <Show when={canMove(caps(), o()!)} fallback={<span class="ot-trd-chip__part is-text" classList={toneClass(bracketPl(o()!)?.tone)}>{bracketPl(o()!)?.text ?? orderChipText(o()!)}</span>}>
                <Tooltip text="Modify order" side="top">
                  <span class="ot-trd-chip__part is-text" classList={toneClass(bracketPl(o()!)?.tone)}>{bracketPl(o()!)?.text ?? orderChipText(o()!)}</span>
                </Tooltip>
              </Show>
              {/* A bracket goes by modifying its order or the position's brackets. */}
              <Show when={!p.line.limit && (o()!.kind === "order" || canMove(caps(), o()!))}>
                <Tooltip text={o()!.kind === "tp" ? "Cancel take profit" : o()!.kind === "sl" ? "Cancel stop loss" : "Cancel order"} side="top">
                  <button
                    type="button"
                    class="ot-trd-chip__part is-close"
                    aria-label="Cancel order"
                    onPointerDown={stop}
                    onMouseDown={stop}
                    onClick={() => {
                      const x = o();
                      if (x) askCancel(x, () => broker.cancel(x.id, paneId));
                    }}
                  >
                    <CloseIcon />
                  </button>
                </Tooltip>
              </Show>
            </div>
            <Tail />
          </div>
        </Show>
      );
    }

    function PositionRow(p: { pos: TradingPosition; g: Geom }) {
      const y = () => yOf(p.pos.avgPrice, p.g);
      const setBracket = (kind: "tp" | "sl", at: number | null) => {
        const pos = p.pos;
        const v = at ?? defaultBracket(pos, kind, tick());
        if (hasExits(pos)) {
          const levels = addLevel(pos.qty, pos, kind, v, defaultBracket(pos, kind === "tp" ? "sl" : "tp", tick()));
          if (levels) broker.setPositionExitLevels(levels, paneId, pos.id);
          return;
        }
        broker.setPositionBrackets(kind === "tp" ? v : pos.takeProfit, kind === "sl" ? v : pos.stopLoss, paneId, pos.id);
      };
      const chip = (kind: "tp" | "sl") =>
        caps().positionBrackets && (hasExits(p.pos) ? levelRoom(p.pos) : kind === "tp" ? p.pos.takeProfit === null : p.pos.stopLoss === null);
      return (
        <Show when={y() !== null}>
          <div class="ot-trd-row is-position" style={{ "--c": sideColor(p.pos.side), top: `${y()}px`, ...rowBox(p.g) }}>
            <Lead />
            <Show when={ta().reverseButton && broker.canReverse(paneId)}>
              <Tooltip text="Reverse Position" side="top">
                <button type="button" class="ot-trd-chip is-button" aria-label="Reverse position" onPointerDown={stop} onMouseDown={stop} onClick={() => broker.reverse(paneId)}>
                  <ReverseIcon />
                </button>
              </Tooltip>
              <span class="ot-trd-seg" />
            </Show>
            <BracketChips tp={chip("tp")} sl={chip("sl")} set={setBracket} />
            <div class="ot-trd-chip is-position-chip" onPointerDown={stop} onMouseDown={stop} onContextMenu={(e) => openMenu(e, null, p.pos.id)}>
              <Tooltip text={fmtPl(p.pos.pl, broker.currency(paneId))} side="top">
                <span class="ot-trd-chip__part is-qty is-filled">
                  <Icon name="replay-status" size={14} />
                  {positionQtyText(p.pos)}
                </span>
              </Tooltip>
              <Show when={ta().plPositions}>
                {(kind) => (
                  <span class="ot-trd-chip__part is-text is-pl" classList={toneClass(plTone(p.pos.pl, kind() === "money"))}>
                    {plText(p.pos.qty > 0 ? p.pos.pl / p.pos.qty : 0, p.pos.qty, p.pos.avgPrice, kind(), tick(), ccy())}
                  </span>
                )}
              </Show>
              <Tooltip text="Close Position" side="top">
                <button
                  type="button"
                  class="ot-trd-chip__part is-close"
                  aria-label="Close position"
                  onClick={() => {
                    const pos = p.pos;
                    askClose(pos, () => broker.closePosition(null, paneId, pos.id));
                  }}
                >
                  <CloseIcon />
                </button>
              </Tooltip>
            </div>
            <Tail />
          </div>
        </Show>
      );
    }

    /** P&L of a bracket if it fills (Profit and loss value → Brackets), from the
     *  position's average price or its order's price; null = the plain text. */
    const bracketPl = (o: TradingOrder): { text: string; tone: ReturnType<typeof plTone> } | null => {
      const kind = ta().plBrackets;
      if (!kind || o.kind === "order") return null;
      const at = orderLinePrice(o);
      let base: number | null = null;
      let long = true;
      const posId = parentPosition(o.parentId);
      if (posId !== null) {
        const pos = posId ? posById().get(posId) : positions()[0];
        if (!pos) return null;
        base = pos.avgPrice;
        long = pos.side === "buy";
      } else {
        const parent = o.parentId ? byId().get(o.parentId) : undefined;
        if (!parent) return null;
        base = orderLinePrice(parent);
        long = parent.side === "buy";
      }
      if (at === null || base === null) return null;
      const perUnit = (at - base) * (long ? 1 : -1);
      return { text: plText(perUnit, o.qty, base, kind, tick(), ccy()), tone: plTone(perUnit) };
    };

    /** A take profit / stop loss dragged out of its dotted chip. */
    function GhostRow(p: { g: Geom }) {
      const y = () => {
        const gh = ghost();
        return gh ? yOf(gh.price, p.g) : null;
      };
      return (
        <Show when={ghost() && y() !== null}>
          <div class="ot-trd-row is-dragging" style={{ "--c": ghost()!.kind === "tp" ? TP_COLOR : SL_COLOR, top: `${y()}px`, ...rowBox(p.g) }}>
            <Lead />
            <div class="ot-trd-chip">
              <span class="ot-trd-chip__part is-text">{ghost()!.kind === "tp" ? "Take profit" : "Stop loss"}</span>
            </div>
            <Tail />
          </div>
        </Show>
      );
    }

    // ── Project order: the open ticket's new order on the focused chart ──
    /** The ticket's order, its lines (the stop of a stop-limit, its limit
     *  dotted) and exits; null when the ticket is closed, sent, modifies an
     *  order or is on another chart. A market order is not projected (the
     *  replay broker of the reference app projects none). */
    const project = createMemo(() => {
      const a = tradingUi.ticketActions();
      const d = tradingUi.draft();
      if (!a || !d || d.editing || tradingUi.sent() || brokerOf(paneId).activePane() !== paneId) return null;
      const r = a.resolved();
      if (r.orderType === "market" && !(MARKET_PROJECT && ta().projectMarket)) return null;
      const num = (v: string) => {
        const n = Number(v);
        return v !== "" && Number.isFinite(n) && n > 0 ? n : null;
      };
      const main = r.orderType === "limit" ? num(r.limitPrice) : r.orderType === "market" ? broker.quote()?.last ?? null : num(r.stopPrice);
      return {
        actions: a,
        side: r.side,
        type: r.orderType,
        qty: num(r.qty),
        main,
        mainField: (r.orderType === "limit" ? "limitPrice" : "stopPrice") as "limitPrice" | "stopPrice",
        limit: r.orderType === "stopLimit" ? num(r.limitPrice) : null,
        tp: r.tpOn ? num(r.takeProfit) : null,
        sl: r.slOn ? num(r.stopLoss) : null,
      };
    });
    type ProjectLine = "main" | "limit" | "tp" | "sl";
    /** The price of a project line (the dragged price while it is dragged). */
    const projectPrice = (k: ProjectLine): number | null => {
      const d = drag();
      if (d && d.id === `project#${k}`) return d.price;
      const p = project();
      return p ? p[k] : null;
    };
    /** Press on a project chip: a drag moves its price, the ticket following
     *  the line as it moves (#370). Its quantity and type parts too: `click`
     *  runs when they are only clicked (a market order's price stays). */
    const onProjectDown = (e: PointerEvent, k: ProjectLine, click?: (el: HTMLElement) => void) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const el = e.currentTarget as HTMLElement;
      const g = geom();
      const p = project();
      if (!g || !p) return;
      const fixed = k === "main" && p.type === "market";
      const send = (price: number) => {
        if (k === "main") p.actions.setPrice(p.mainField, price);
        else if (k === "limit") p.actions.setPrice("limitPrice", price);
        else p.actions.setExit(k, price);
      };
      let last = projectPrice(k);
      track(e, g, (price) => {
        if (fixed) return;
        setDrag({ id: `project#${k}`, price });
        if (price !== last) send(price);
        last = price;
      }, (moved) => {
        setDrag(null);
        if (!moved) click?.(el);
      });
    };
    const [typeMenu, setTypeMenu] = createSignal<HTMLElement | null>(null);
    const [qtyCalc, setQtyCalc] = createSignal<HTMLElement | null>(null);
    const [projectMenu, setProjectMenu] = createSignal<HTMLElement | null>(null);
    // The quantity and type parts open on a click; a press that moves drags the line (onProjectDown), and a
    // keyboard press (detail 0) has no pointer press before it.
    const toggleQtyCalc = (el: HTMLElement) => setQtyCalc(qtyCalc() ? null : el);
    const toggleTypeMenu = (el: HTMLElement) => setTypeMenu(typeMenu() ? null : el);
    /** Types the project order can switch to: Market only with "Project
     *  order for market orders". */
    const projectTypes = (): TradingOrder["type"][] => caps().orderTypes.filter((t) => t !== "market" || ta().projectMarket);

    /** Default exit of the project order: the ticket's distance from its entry. */
    const defaultProjectExit = (kind: "tp" | "sl"): number | null => {
      const pr = project();
      if (!pr || pr.main === null) return null;
      const entry = pr.type === "stopLimit" ? pr.limit ?? pr.main : pr.main;
      const sgn = (kind === "tp" ? 1 : -1) * (pr.side === "buy" ? 1 : -1);
      return snapToTick(entry + sgn * (kind === "tp" ? TP_TICKS : SL_TICKS) * tick(), tick());
    };

    /** The project order's main line: the send button (Buy / Sell), dotted
     *  TP / SL chips while its exits are off, and its chip (quantity: the
     *  calculator; type: the type menu; x: cancel), half transparent. */
    function ProjectRow(p: { g: Geom }) {
      const y = () => yOf(projectPrice("main"), p.g);
      const pr = () => project()!;
      return (
        <Show when={y() !== null}>
          <div
            class="ot-trd-row is-project"
            classList={{ "is-dragging": drag()?.id === "project#main" }}
            style={{ "--c": sideColor(pr().side), top: `${y()}px`, ...rowBox(p.g) }}
          >
            <Lead />
            <button type="button" class="ot-trd-chip is-send" onPointerDown={stop} onMouseDown={stop} onClick={() => pr().actions.submit()}>
              {pr().side === "buy" ? "Buy" : "Sell"}
            </button>
            <span class="ot-trd-seg" />
            <BracketChips
              tp={caps().brackets && pr().tp === null}
              sl={caps().brackets && pr().sl === null}
              set={(kind, at) => pr().actions.setExit(kind, at ?? defaultProjectExit(kind))}
            />
            <div
              class="ot-trd-chip"
              classList={{ "is-fixed": pr().type === "market" }}
              onPointerDown={(e) => onProjectDown(e, "main")}
              onMouseDown={stop}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setProjectMenu(e.currentTarget as HTMLElement);
              }}
            >
              <Tooltip text="Change order quantity" side="top">
                <button type="button" class="ot-trd-chip__part is-qty" onPointerDown={(e) => onProjectDown(e, "main", toggleQtyCalc)} onMouseDown={stop} onClick={(e) => e.detail === 0 && toggleQtyCalc(e.currentTarget)}>
                  <Icon name="replay-status" size={14} />
                  {pr().qty !== null ? fmtQty(pr().qty!) : "\u2014"}
                </button>
              </Tooltip>
              <Tooltip text="Change order type" side="top">
                <button type="button" class="ot-trd-chip__part is-text" onPointerDown={(e) => onProjectDown(e, "main", toggleTypeMenu)} onMouseDown={stop} onClick={(e) => e.detail === 0 && toggleTypeMenu(e.currentTarget)}>
                  {orderTypeText(pr().type)}
                </button>
              </Tooltip>
              <Tooltip text="Cancel project order" side="top">
                <button type="button" class="ot-trd-chip__part is-close" aria-label="Cancel project order" onPointerDown={stop} onMouseDown={stop} onClick={() => tradingUi.closeTicket()}>
                  <CloseIcon />
                </button>
              </Tooltip>
            </div>
            <Tail />
          </div>
        </Show>
      );
    }

    /** A take profit / stop loss of the project order, or the limit line of
     *  a stop-limit (dotted): dragged, the ticket follows; x turns it off. */
    function ProjectSideRow(p: { g: Geom; k: "limit" | "tp" | "sl" }) {
      const y = () => yOf(projectPrice(p.k), p.g);
      const color = () => (p.k === "tp" ? TP_COLOR : p.k === "sl" ? SL_COLOR : sideColor(project()!.side));
      const text = (): { text: string; tone?: ReturnType<typeof plTone> } => {
        const pr = project()!;
        if (p.k === "limit") return { text: orderTypeText("limit") };
        const at = projectPrice(p.k);
        const kind = ta().plBrackets;
        if (kind && at !== null && pr.main !== null && pr.qty !== null) {
          const base = pr.type === "stopLimit" ? pr.limit ?? pr.main : pr.main;
          const perUnit = (at - base) * (pr.side === "buy" ? 1 : -1);
          return { text: plText(perUnit, pr.qty, base, kind, tick(), ccy()), tone: plTone(perUnit) };
        }
        return { text: p.k === "tp" ? "Take profit" : "Stop loss" };
      };
      return (
        <Show when={y() !== null}>
          <div
            class="ot-trd-row is-project"
            classList={{ "is-dragging": drag()?.id === `project#${p.k}`, "is-limit-line": p.k === "limit" }}
            style={{ "--c": color(), top: `${y()}px`, ...rowBox(p.g) }}
          >
            <Lead />
            <div class="ot-trd-chip" classList={{ "is-dotted-chip": p.k === "limit" }} onPointerDown={(e) => onProjectDown(e, p.k)} onMouseDown={stop}>
              <span class="ot-trd-chip__part is-qty">
                <Icon name="replay-status" size={14} />
                {project()!.qty !== null ? fmtQty(project()!.qty!) : "\u2014"}
              </span>
              <span class="ot-trd-chip__part is-text" classList={toneClass(text().tone)}>{text().text}</span>
              <Show when={p.k !== "limit"}>
                <Tooltip text={p.k === "tp" ? "Cancel take profit" : "Cancel stop loss"} side="top">
                  <button type="button" class="ot-trd-chip__part is-close" aria-label={p.k === "tp" ? "Cancel take profit" : "Cancel stop loss"} onPointerDown={stop} onMouseDown={stop} onClick={() => project()!.actions.setExit(p.k as "tp" | "sl", null)}>
                    <CloseIcon />
                  </button>
                </Tooltip>
              </Show>
            </div>
            <Tail />
          </div>
        </Show>
      );
    }

    /** The DOM row under the pointer (order ticket's DOM tab): a dashed line
     *  at its price, the side colour blended half way into the chart
     *  background. */
    const domLine = createMemo(() => {
      const h = tradingUi.domHover();
      if (!h || !on() || brokerOf(paneId).activePane() !== paneId) return null;
      const light = cx.props.theme === "light";
      const color = h.buy ? (light ? "#94b0ff" : "#1c3887") : light ? "#f89aa2" : "#80222a";
      return { price: h.price, color };
    });

    /** Axis labels of every line, stacked without overlap around the series'
     *  last price label (which keeps its place). */
    const labels = createMemo(() => {
      const g = geom();
      if (!g) return [];
      const out: { key: string; y: number; color: string; filled: boolean; dotted?: boolean; faded?: boolean; text: string }[] = [];
      for (const pos of positions()) {
        const y = yOf(pos.avgPrice, g);
        if (y !== null) out.push({ key: `position@${pos.id}`, y, color: sideColor(pos.side), filled: true, text: fmtPrice(pos.avgPrice, tick()) });
      }
      for (const l of lines()) {
        const o = byId().get(l.id);
        if (!o) continue;
        const price = linePrice(o, l.limit);
        const y = yOf(price, g);
        if (y !== null && price !== null) out.push({ key: l.key, y, color: colorOf(o), filled: false, dotted: l.limit, text: fmtPrice(price, tick()) });
      }
      const pr = project();
      if (pr) {
        for (const k of ["main", "limit", "tp", "sl"] as const) {
          const price = projectPrice(k);
          const y = yOf(price, g);
          if (y === null || price === null) continue;
          const color = k === "tp" ? TP_COLOR : k === "sl" ? SL_COLOR : sideColor(pr.side);
          out.push({ key: `project#${k}`, y, color, filled: false, dotted: k === "limit", faded: true, text: fmtPrice(price, tick()) });
        }
      }
      const gh = ghost();
      const gy = gh ? yOf(gh.price, g) : null;
      if (gh && gy !== null) out.push({ key: "ghost", y: gy, color: gh.kind === "tp" ? TP_COLOR : SL_COLOR, filled: false, text: fmtPrice(gh.price, tick()) });
      const dl = domLine();
      const dy = dl ? yOf(dl.price, g) : null;
      if (dl && dy !== null) out.push({ key: "dom", y: dy, color: dl.color, filled: false, text: fmtPrice(dl.price, tick()) });
      const items: { y: number; fixed?: boolean }[] = out.map((l) => ({ y: l.y }));
      const last = cx.raw[cx.raw.length - 1];
      const lastY = last && cx.series?.options().lastValueVisible ? yOf(last.close, g) : null;
      if (lastY !== null) items.push({ y: lastY, fixed: true });
      const ys = stackLabels(items, LABEL_H);
      return out.map((l, i) => ({ ...l, y: ys[i] }));
    });

    /** Execution arrows under (buy) / over (sell) the bar they filled on. */
    const marks = createMemo(() => {
      const g = geom();
      if (!g || !cx.chart || !cx.series) return [];
      const ts = cx.chart.timeScale();
      const out: { key: string; x: number; y: number; sell: boolean; text: string }[] = [];
      const stack = new Map<number, number>();
      for (const e of executions()) {
        const i = lastAtOrBefore(cx.raw, e.time);
        if (i < 0) continue;
        const b = cx.raw[i];
        const x = ts.timeToCoordinate(b.time as Time);
        if (x === null || x < 0 || x > g.plotRight - g.plotLeft) continue;
        const sell = e.side === "sell";
        const yy = cx.series.priceToCoordinate(sell ? b.high : b.low);
        if (yy === null) continue;
        const k = (b.time as number) * 2 + (sell ? 1 : 0);
        const n = stack.get(k) ?? 0;
        stack.set(k, n + 1);
        const off = n * 30;
        out.push({ key: e.id, x: g.plotLeft + x, y: g.top + (sell ? yy - 4 - off : yy + 4 + off), sell, text: executionLabel(e, tick()) });
      }
      return out;
    });

    return (
      <Show when={geom()}>
        {(g) => (
          <div class="ot-trd-lines" data-name="trading-lines">
            <For each={marks()}>
              {(m) => (
                <div class="ot-trd-exec" classList={{ "is-sell": m.sell }} style={{ left: `${m.x}px`, top: `${m.y}px`, "--c": m.sell ? SELL_COLOR : BLUE }}>
                  <ArrowIcon down={m.sell} />
                  <Show when={ta().executionLabels}>
                    <span class="ot-trd-exec__text">{m.text}</span>
                  </Show>
                </div>
              )}
            </For>
            <For each={posIds()}>{(id) => <Show when={posById().get(id)}>{(pos) => <PositionRow pos={pos()} g={g()} />}</Show>}</For>
            <For each={lines()}>{(l) => <OrderRow line={l} g={g()} />}</For>
            <GhostRow g={g()} />
            <Show when={domLine()}>
              {(dl) => (
                <Show when={yOf(dl().price, g()) !== null}>
                  <div class="ot-trd-domline" style={{ "--c": dl().color, top: `${yOf(dl().price, g())}px`, ...rowBox(g()) }} />
                </Show>
              )}
            </Show>
            <Show when={menu()}>
              {(m) => (
                <Popover anchor={m().anchor} onClose={() => setMenu(null)} class="ot-trd-menu" offset={{ x: 0, y: 4 }}>
                  <Show
                    when={m().order}
                    fallback={
                      <>
                        <Show when={caps().positionBrackets}>
                          <PopItem
                            title="Protect position"
                            onClick={() => {
                              const pos = menuPosition();
                              setMenu(null);
                              if (pos) tradingUi.editPosition(pos, paneId);
                            }}
                          />
                        </Show>
                        <PopItem
                          title="Close position"
                          onClick={() => {
                            const pos = menuPosition();
                            setMenu(null);
                            if (pos) askClose(pos, () => broker.closePosition(null, paneId, pos.id));
                          }}
                        />
                        <Show when={broker.canReverse(paneId)}>
                          <PopItem
                            title="Reverse position"
                            onClick={() => {
                              setMenu(null);
                              broker.reverse(paneId);
                            }}
                          />
                        </Show>
                      </>
                    }
                  >
                    {(o) => (
                      <>
                        <PopItem title={orderMenuTitle(o(), tick())} disabled />
                        <Show when={o().kind === "order" || canMove(caps(), o())}>
                          <PopDivider />
                        </Show>
                        <Show when={o().kind === "order" && caps().modifyOrders}>
                          <PopItem
                            title="Modify order"
                            onClick={() => {
                              const x = o();
                              setMenu(null);
                              tradingUi.editOrder(x, paneId);
                            }}
                          />
                        </Show>
                        <Show when={o().kind === "order" || canMove(caps(), o())}>
                          <PopItem
                            title="Cancel order"
                            onClick={() => {
                              const x = o();
                              setMenu(null);
                              askCancel(x, () => broker.cancel(x.id, paneId));
                            }}
                          />
                        </Show>
                      </>
                    )}
                  </Show>
                </Popover>
              )}
            </Show>
            <Show when={project()}>
              <Show when={project()!.limit !== null}><ProjectSideRow g={g()} k="limit" /></Show>
              <Show when={project()!.tp !== null}><ProjectSideRow g={g()} k="tp" /></Show>
              <Show when={project()!.sl !== null}><ProjectSideRow g={g()} k="sl" /></Show>
              <ProjectRow g={g()} />
              <Show when={typeMenu()}>
                {(anchor) => (
                  <Popover anchor={anchor()} onClose={() => setTypeMenu(null)} class="ot-trd-menu" offset={{ x: 0, y: 4 }}>
                    <For each={projectTypes()}>
                      {(t) => (
                        <PopItem
                          title={orderTypeText(t)}
                          selected={project()?.type === t}
                          onClick={() => {
                            setTypeMenu(null);
                            project()?.actions.setType(t);
                          }}
                        />
                      )}
                    </For>
                  </Popover>
                )}
              </Show>
              <Show when={qtyCalc()}>
                {(anchor) => (
                  <QtyCalculator
                    anchor={anchor()}
                    value={() => project()?.qty ?? 1}
                    onChange={(n) => project()?.actions.setQty(n)}
                    onClose={() => setQtyCalc(null)}
                  />
                )}
              </Show>
              <Show when={projectMenu()}>
                {(anchor) => (
                  <Popover anchor={anchor()} onClose={() => setProjectMenu(null)} class="ot-trd-menu" offset={{ x: 0, y: 4 }}>
                    <PopItem title="Edit project order" onClick={() => setProjectMenu(null)} />
                    <PopItem
                      title="Cancel project order"
                      onClick={() => {
                        setProjectMenu(null);
                        tradingUi.closeTicket();
                      }}
                    />
                  </Popover>
                )}
              </Show>
            </Show>
            <For each={labels()}>{(l) => <AxisLabel y={l.y} g={g()} color={l.color} filled={l.filled} dotted={l.dotted} faded={l.faded} text={l.text} />}</For>
          </div>
        )}
      </Show>
    );
  }

  /** Buy / Sell buttons (Chart settings → Trading → Buy/sell buttons) while
   *  the chart trades: Sell (bid) | spread | Buy (ask), at the broker's quote
   *  on the focused chart, else at the last price (replay quotes one price). A click opens the order ticket on that side, or with
   *  one-click trading sends the order at once (a market order of the next
   *  orders' quantity, shown in the pill under the spread). With order
   *  presets, a chevron picks the preset the buttons use (its title on them). */
  function TradingButtons() {
    const price = createMemo(() => {
      broker.version();
      const last = cx.latestBar();
      return last ? snapToTick(last.close, tick()) : null;
    });
    const quoted = createMemo(() => {
      broker.version();
      const q = broker.quote();
      if (!q || q.bid == null || q.ask == null || q.symbol.toUpperCase() !== (cx.props.symbol ?? "").toUpperCase()) return null;
      return { bid: q.bid, ask: q.ask };
    });
    const decimals = () => Math.max(2, String(tick()).split(".")[1]?.length ?? 2);
    const preset = () => tradingUi.activePreset();
    const go = (side: "buy" | "sell") => {
      focusPane(paneId);
      const p = preset();
      // A broker without market orders takes the order from the ticket.
      if (!oneClick() || (!p && !caps().orderTypes.includes("market"))) {
        tradingUi.openOrderTicket({ side, presetId: p?.id });
        return;
      }
      const symbol = broker.symbol() ?? cx.props.symbol ?? "";
      if (p) {
        placePresetOrder(p, side, symbol);
        return;
      }
      broker.place({ symbol, side, type: "market", qty: ticketQty(), limitPrice: null, stopPrice: null, takeProfit: null, stopLoss: null });
    };
    return (
      <Show when={on() && ta().buySellButtons && price() !== null}>
        <div class="ot-trd-buysell" data-name="buy-sell-buttons" onMouseDown={stop} onPointerDown={stop}>
          <Tooltip text="Sell" side="bottom">
            <button type="button" class="ot-trd-buysell__btn is-sell" data-name="sell-order-button" onClick={() => go("sell")}>
              <span class="ot-trd-buysell__price">{fmtPrice(quoted()?.bid ?? price()!, tick())}</span>
              <span class="ot-trd-buysell__title">{preset()?.title ?? "Sell"}</span>
            </button>
          </Tooltip>
          <span class="ot-trd-buysell__mid">
            <span class="ot-trd-buysell__spread">{(quoted() ? quoted()!.ask - quoted()!.bid : 0).toFixed(decimals())}</span>
            <Show when={oneClick()}>
              <QtyPill />
            </Show>
          </span>
          <Tooltip text="Buy" side="bottom">
            <button type="button" class="ot-trd-buysell__btn is-buy" data-name="buy-order-button" onClick={() => go("buy")}>
              <span class="ot-trd-buysell__price">{fmtPrice(quoted()?.ask ?? price()!, tick())}</span>
              <span class="ot-trd-buysell__title">{preset()?.title ?? "Buy"}</span>
            </button>
          </Tooltip>
          <Show when={tradingUi.presets().length > 0}>
            <BuySellPresetsButton />
          </Show>
        </div>
      </Show>
    );
  }

  const stop = (e: Event) => e.stopPropagation();

  return { TradingLinesLayer, TradingButtons };
}
