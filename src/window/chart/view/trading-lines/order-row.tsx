/*
 * The row of a working order on a chart's trading lines (trading-lines.tsx), and of a take profit / stop loss: its
 * chip (quantity, type or the P&L if it fills, x), dragged to move the price, and the dotted TP / SL chips of an
 * order without them.
 */
import { Show } from "solid-js";
import { Icon } from "../../../../components/Icon";
import { Tooltip } from "../../../../components/Tooltip";
import { broker } from "../../../../data/trading/broker";
import { parentPosition, type TradingOrder } from "../../../../data/trading/types";
import { canAddOrderBrackets, canMove } from "../../../../data/trading/capabilities";
import {
  defaultOrderBracket,
  fmtQty,
  hasLimitLine,
  orderChipText,
  orderLinePrice,
  type OrderLine,
  plText,
  plTone,
  requestWithPrice,
} from "../../trading-lines-model";
import { CloseIcon, stop, toneClass, type Geom, type LineParts } from "./shared";

type Line = OrderLine;

type Needs = Pick<
  LineParts,
  "BracketChips" | "Lead" | "Tail" | "addLevel" | "askCancel" | "byId" | "caps" | "ccy" | "colorOf" | "drag" | "hasExits"
  | "levelRoom" | "linePrice" | "onChipDown" | "openMenu" | "paneId" | "posById" | "positions" | "rowBox" | "ta" | "tick" | "yOf"
>;

export function createOrderRow(layer: Needs) {
  const { BracketChips, Lead, Tail, addLevel, askCancel, byId, caps, ccy, colorOf, drag, hasExits } = layer;
  const { levelRoom, linePrice, onChipDown, openMenu, paneId, posById, positions, rowBox, ta, tick, yOf } = layer;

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

  return OrderRow;
}
