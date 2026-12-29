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
 *
 * This file is the layer: what the lines share (their place, the drag, the
 * menu, the axis labels) and their composition. The rows are in
 * trading-lines/: order-row.tsx, position-row.tsx and draft-order.tsx (the
 * open ticket's order), created with the members of the layer they read
 * (shared.tsx).
 */
import { For, Show, createEffect, createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import type { Time } from "lightweight-charts";
import { Tooltip } from "../../../components/Tooltip";
import { tradingPrefs } from "../../../data/trading/trading-prefs";
import { tradingAppearance, type TradingAppearance } from "../../header/chart-settings";
import { broker, brokerOf, focusPane, tradesOn } from "../../../data/trading/broker";
import { pluginBroker } from "../../../data/trading/plugin-broker";
import { ticketQty, tradingUi } from "../../../data/trading/trading-ui";
import { type TradingOrder, type TradingPosition } from "../../../data/trading/types";
import { cachedSymbolSessions } from "../../../data/session";
import { confirmCancelOrder, confirmClosePosition } from "../../trading/confirm";
import { BuySellPresetsButton, placePresetOrder } from "../../trading/OrderPresets";
import { QtyPill } from "../../trading/QtyCalculator";
import { moveOrder } from "../../trading/order-actions";
import { canMove } from "../../../data/trading/capabilities";
import { Popover, PopDivider, PopItem } from "../../../components/PopoverMenu";
import { iconBody } from "../inline-icon";
import { lastAtOrBefore } from "../../../data/bars/time-search";
import {
  executionLabel,
  fmtPrice,
  orderLines,
  orderLinePrice,
  orderMenuTitle,
  type OrderLine,
  snapToTick,
  stackLabels,
  withNewLevel,
} from "../trading-lines-model";
import { type ChartCx } from "./context";
import { paneSizeOf } from "../axis-width";
import { createOrderRow } from "./trading-lines/order-row";
import { createPositionRow } from "./trading-lines/position-row";
import { createDraftOrder } from "./trading-lines/draft-order";
import { SL_COLOR, TP_COLOR, stop, type Geom, type LineParts } from "./trading-lines/shared";

/** Distance of the chips from the price axis (px). */
const RIGHT_OFFSET = 64;
/** Height of an axis label (px). */
const LABEL_H = 20;
const BLUE = "#2962ff";
const SELL_COLOR = "#f23645";

export interface TradingLinesApi {
  /** `epoch`: the chart's coord epoch (view changes re-project the lines). */
  TradingLinesLayer: (props: { epoch: number }) => JSX.Element;
  /** Buy / Sell buttons of the chart (under the series legend). */
  TradingButtons: () => JSX.Element;
}

const DEFAULT_TRADING: TradingAppearance = tradingAppearance(undefined);

const ArrowIcon = (props: { down: boolean }) => (
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 14" width="12" height="14" aria-hidden="true" style={{ transform: props.down ? "rotate(180deg)" : undefined }} innerHTML={iconBody("glyph-arrow-up-bold-12x14")} />
);

type Needs = Pick<
  ChartCx,
  "appearance" | "chart" | "firstAxisWidthOf" | "host" | "latestBar" | "leftAxisWidth" | "mainPane" | "mainPaneEpoch" | "mainSide"
  | "paneBoxes" | "paneId" | "props" | "raw" | "series"
>;

export function createTradingLines(cx: Needs): TradingLinesApi {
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

    // The rows, each in its file, created with the members of the layer they read. The draft order's memo is created
    // here: before the ones below, as when its code was here.
    const parts: LineParts = {
      paneId, ta, tick, ccy, caps, positions, byId, posById, askCancel, askClose, drag, setDrag, geom, yOf, linePrice, track,
      onChipDown, openMenu, rowBox, sideColor, colorOf, hasExits, levelRoom, addLevel, Lead, Tail, BracketChips,
    };
    const OrderRow = createOrderRow(parts);
    const PositionRow = createPositionRow(parts);
    const { project, projectPrice, DraftOrder } = createDraftOrder(parts);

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
            <DraftOrder g={g()} />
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

  return { TradingLinesLayer, TradingButtons };
}
