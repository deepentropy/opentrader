/*
 * The draft order on a chart's trading lines (trading-lines.tsx): the order of the open ticket drawn on the focused
 * chart before it is sent. Its main line (send button, dotted TP / SL chips, quantity, type, x), its limit line and
 * its exits, each dragged with the ticket following, and the menus of its chip.
 */
import { For, Show, createMemo, createSignal } from "solid-js";
import { Icon } from "../../../../components/Icon";
import { Tooltip } from "../../../../components/Tooltip";
import { Popover, PopItem } from "../../../../components/PopoverMenu";
import { brokerOf } from "../../../../data/trading/broker";
import { tradingUi } from "../../../../data/trading/trading-ui";
import type { TradingOrder } from "../../../../data/trading/types";
import { QtyCalculator } from "../../../trading/QtyCalculator";
import { fmtQty, orderTypeText, plText, plTone, snapToTick, SL_TICKS, TP_TICKS } from "../../trading-lines-model";
import { CloseIcon, SL_COLOR, TP_COLOR, stop, toneClass, type Geom, type LineParts } from "./shared";

type Needs = Pick<
  LineParts,
  "BracketChips" | "Lead" | "Tail" | "caps" | "ccy" | "drag" | "geom" | "paneId" | "rowBox" | "setDrag" | "sideColor" | "ta" | "tick"
  | "track" | "yOf"
>;

export function createDraftOrder(layer: Needs) {
  const { BracketChips, Lead, Tail, caps, ccy, drag, geom, paneId, rowBox, setDrag, sideColor, ta, tick, track, yOf } = layer;

  // ── Draft order: the open ticket's new order on the focused chart ──
  /** The ticket's order, its lines (the stop of a stop-limit, its limit
   *  dotted) and exits; null when the ticket is closed, sent, modifies an
   *  order or is on another chart. A market order is not projected (the
   *  replay broker of the reference app projects none). */
  const project = createMemo(() => {
    const a = tradingUi.ticketActions();
    const d = tradingUi.draft();
    if (!a || !d || d.editing || tradingUi.sent() || brokerOf(paneId).activePane() !== paneId) return null;
    const r = a.resolved();
    // No market order on the chart while the ticket is on Market, whatever "Draft order for market orders" says:
    // that setting adds Market to the draft order's types.
    if (r.orderType === "market") return null;
    const num = (v: string) => {
      const n = Number(v);
      return v !== "" && Number.isFinite(n) && n > 0 ? n : null;
    };
    const main = r.orderType === "limit" ? num(r.limitPrice) : num(r.stopPrice);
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
    const send = (price: number) => {
      if (k === "main") p.actions.setPrice(p.mainField, price);
      else if (k === "limit") p.actions.setPrice("limitPrice", price);
      else p.actions.setExit(k, price);
    };
    let last = projectPrice(k);
    track(e, g, (price) => {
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
  /** Types the draft order can switch to: Market only with "Draft
   *  order for market orders". */
  const projectTypes = (): TradingOrder["type"][] => caps().orderTypes.filter((t) => t !== "market" || ta().projectMarket);

  /** Default exit of the draft order: the ticket's distance from its entry. */
  const defaultProjectExit = (kind: "tp" | "sl"): number | null => {
    const pr = project();
    if (!pr || pr.main === null) return null;
    const entry = pr.type === "stopLimit" ? pr.limit ?? pr.main : pr.main;
    const sgn = (kind === "tp" ? 1 : -1) * (pr.side === "buy" ? 1 : -1);
    return snapToTick(entry + sgn * (kind === "tp" ? TP_TICKS : SL_TICKS) * tick(), tick());
  };

  /** The draft order's main line: the send button (Buy / Sell), dotted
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
            <Tooltip text="Cancel draft order" side="top">
              <button type="button" class="ot-trd-chip__part is-close" aria-label="Cancel draft order" onPointerDown={stop} onMouseDown={stop} onClick={() => tradingUi.closeTicket()}>
                <CloseIcon />
              </button>
            </Tooltip>
          </div>
          <Tail />
        </div>
      </Show>
    );
  }

  /** A take profit / stop loss of the draft order, or the limit line of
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

  /** The draft order on the chart: its lines, and the menus of its chip. */
  function DraftOrder(p: { g: Geom }) {
    return (
      <Show when={project()}>
        <Show when={project()!.limit !== null}><ProjectSideRow g={p.g} k="limit" /></Show>
        <Show when={project()!.tp !== null}><ProjectSideRow g={p.g} k="tp" /></Show>
        <Show when={project()!.sl !== null}><ProjectSideRow g={p.g} k="sl" /></Show>
        <ProjectRow g={p.g} />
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
              <PopItem title="Edit draft order" onClick={() => setProjectMenu(null)} />
              <PopItem
                title="Cancel draft order"
                onClick={() => {
                  setProjectMenu(null);
                  tradingUi.closeTicket();
                }}
              />
            </Popover>
          )}
        </Show>
      </Show>
    );
  }

  return { project, projectPrice, DraftOrder };
}
