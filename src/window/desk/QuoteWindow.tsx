/*
 * A quote window: level 1 of one symbol. The last trade and its change on the day, the best bid and ask with their
 * sizes and the exchanges holding them, the spread, and the day's volume, range and previous close.
 */
import { createEffect, createSignal, on, onCleanup } from "solid-js";
import { quoteFor } from "../../data/quotes";
import { createTape, level1For } from "../../data/level1";
import { moveClass, priceText, signedPercentText } from "../../i18n/format";
import { changeText, sizeText, volumeText } from "./desk-format";

/** "is-up" / "is-down" for a short while after `value` rose or fell: the cell flashes. */
function createFlash(value: () => number | null | undefined): () => string {
  const [flash, setFlash] = createSignal("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    on(value, (v, before) => {
      if (v == null || before == null || v === before) return;
      setFlash(v > before ? "flash-up" : "flash-down");
      clearTimeout(timer);
      timer = setTimeout(() => setFlash(""), 350);
    }),
  );
  onCleanup(() => clearTimeout(timer));
  return flash;
}

export function QuoteWindow(props: { symbol: string | undefined; slot: string }) {
  const quote = () => (props.symbol ? quoteFor(props.symbol) : undefined);
  const level1 = () => level1For(props.symbol);
  const tape = createTape(() => props.symbol, props.slot);
  // The last trade, pre- and post-market included, once the tape has one; the quote's regular last until then.
  const last = () => tape.last()?.price ?? quote()?.last ?? null;
  // The close the day's change is counted from: before today's session traded, the quote's last is that close.
  const previousClose = () => {
    const q = quote();
    if (!q) return null;
    return q.source === "prev" || q.change == null ? q.last : q.last - q.change;
  };
  const change = () => {
    const [l, p] = [last(), previousClose()];
    return l == null || p == null ? null : l - p;
  };
  const changePercent = () => {
    const [c, p] = [change(), previousClose()];
    return c == null || !p ? null : (c / p) * 100;
  };
  const spread = () => {
    const q = level1();
    return q?.bid != null && q?.ask != null ? q.ask - q.bid : null;
  };
  const lastFlash = createFlash(last);
  const bidFlash = createFlash(() => level1()?.bid);
  const askFlash = createFlash(() => level1()?.ask);

  return (
    <div class="desk-quote">
      <div class="desk-quote-last">
        <span class={`desk-quote-price ot-value ${lastFlash()}`}>{priceText(last())}</span>
        <span class={`desk-quote-change ot-value ${moveClass(change())}`}>{changeText(change())}</span>
        <span class={`desk-quote-change ot-value ${moveClass(change())}`}>{signedPercentText(changePercent())}</span>
      </div>
      <div class="desk-quote-sides">
        <div class={`desk-quote-side is-bid ${bidFlash()}`}>
          <span class="desk-quote-label">Bid</span>
          <span class="desk-quote-side-price ot-value">{priceText(level1()?.bid)}</span>
          <span class="desk-quote-side-exchange" data-no-translate>{level1()?.bidExchange ?? ""}</span>
          <span class="desk-quote-side-size ot-value">{sizeText(level1()?.bidSize)}</span>
        </div>
        <div class={`desk-quote-side is-ask ${askFlash()}`}>
          <span class="desk-quote-label">Ask</span>
          <span class="desk-quote-side-price ot-value">{priceText(level1()?.ask)}</span>
          <span class="desk-quote-side-exchange" data-no-translate>{level1()?.askExchange ?? ""}</span>
          <span class="desk-quote-side-size ot-value">{sizeText(level1()?.askSize)}</span>
        </div>
      </div>
      <dl class="desk-quote-facts">
        <div><dt>Spread</dt><dd class="ot-value">{priceText(spread())}</dd></div>
        <div><dt>Last size</dt><dd class="ot-value">{sizeText(tape.last()?.size)}</dd></div>
        <div><dt>Volume</dt><dd class="ot-value">{volumeText(quote()?.volume)}</dd></div>
        <div><dt>Prev close</dt><dd class="ot-value">{priceText(previousClose())}</dd></div>
        <div><dt>High</dt><dd class="ot-value">{priceText(quote()?.dayHigh)}</dd></div>
        <div><dt>Low</dt><dd class="ot-value">{priceText(quote()?.dayLow)}</dd></div>
      </dl>
    </div>
  );
}
