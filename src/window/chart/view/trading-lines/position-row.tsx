/*
 * The row of a position on a chart's trading lines (trading-lines.tsx): the reverse button, the dotted TP / SL chips
 * of a position without them, and its chip (quantity, P&L, x to close).
 */
import { Show } from "solid-js";
import { Icon } from "../../../../components/Icon";
import { Tooltip } from "../../../../components/Tooltip";
import { broker } from "../../../../data/trading/broker";
import type { TradingPosition } from "../../../../data/trading/types";
import { iconNode } from "../../inline-icon";
import { defaultBracket, fmtPl, plText, plTone, positionQtyText } from "../../trading-lines-model";
import { CloseIcon, stop, toneClass, type Geom, type LineParts } from "./shared";

const ReverseIcon = () => iconNode("glyph-arrows-down-up-14", { "aria-hidden": "true" });

type Needs = Pick<
  LineParts,
  "BracketChips" | "Lead" | "Tail" | "addLevel" | "askClose" | "caps" | "ccy" | "hasExits" | "levelRoom" | "openMenu" | "paneId"
  | "rowBox" | "sideColor" | "ta" | "tick" | "yOf"
>;

export function createPositionRow(layer: Needs) {
  const { BracketChips, Lead, Tail, addLevel, askClose, caps, ccy, hasExits, levelRoom, openMenu, paneId } = layer;
  const { rowBox, sideColor, ta, tick, yOf } = layer;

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

  return PositionRow;
}
