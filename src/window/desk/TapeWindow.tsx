/*
 * A time and sales window: the last trades of one symbol, the newest on top. A trade at the ask or above is drawn
 * as a buy, at the bid or below as a sell.
 */
import { For, Show, createMemo } from "solid-js";
import { createTape } from "../../data/level1";
import { displayTimeZone } from "../../data/session/symbol-sessions";
import { priceText } from "../../i18n/format";
import { clockText, sizeText } from "./desk-format";

/** Height of a row and of the header, CSS pixels (styles/desk.css). */
const ROW_H = 18;
const HEAD_H = 22;

export function TapeWindow(props: { symbol: string | undefined; slot: string; height: number }) {
  const tape = createTape(() => props.symbol, props.slot);
  const zone = () => displayTimeZone("Exchange", "America/New_York", props.symbol);
  // Only the rows that fit are drawn: a busy symbol trades hundreds of times a second.
  const shown = createMemo(() => tape.prints().slice(0, Math.max(1, Math.ceil((props.height - HEAD_H) / ROW_H))));

  return (
    <div class="desk-tape">
      <div class="desk-tape-head">
        <span>Time</span>
        <span>Price</span>
        <span>Size</span>
      </div>
      <Show when={shown().length} fallback={<div class="desk-empty">No trades yet</div>}>
        <div class="desk-tape-rows">
          <For each={shown()}>
            {(p) => (
              <div class="desk-tape-row" classList={{ "is-up": p.side > 0, "is-down": p.side < 0 }}>
                <span class="ot-value">{clockText(p.timeMs, zone())}</span>
                <span class="ot-value">{priceText(p.price)}</span>
                <span class="ot-value">{sizeText(p.size)}</span>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}
