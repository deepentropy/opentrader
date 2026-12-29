/*
 * The picker under the Community panel's title: what the list shows (the chart's ticker, my tickers, all posts,
 * General, my private ideas, one of my tickers, or any ticker typed in).
 */
import { For, Show } from "solid-js";
import { GENERAL, tickerCommunityId } from "../../../data/community/api";
import { me } from "../../../data/community/session";
import { label } from "./community-source";
import type { PanelContext } from "./panel-context";

export function SourcePicker(props: { panel: Pick<PanelContext, "choose" | "chartCommunity" | "tickerInput" | "setTickerInput"> }) {
  // Made once by the panel: the same object for its whole life.
  const { choose, chartCommunity, tickerInput, setTickerInput } = props.panel;
  const goTicker = () => {
    const id = tickerCommunityId(tickerInput());
    if (id) {
      setTickerInput("");
      choose(id);
    }
  };

  return (
    <div class="ot-popover cm-picker" role="menu">
      <button type="button" class="ot-menu-item" onClick={() => choose("chart")}>
        <span class="ot-menu-item__label">{chartCommunity() ? label(chartCommunity()!) : "Chart symbol"}<span class="cm-muted"> · this chart</span></span>
      </button>
      <button type="button" class="ot-menu-item" onClick={() => choose("following")}><span class="ot-menu-item__label">My tickers</span></button>
      <button type="button" class="ot-menu-item" onClick={() => choose("all")}><span class="ot-menu-item__label">All posts</span></button>
      <button type="button" class="ot-menu-item" onClick={() => choose(GENERAL)}><span class="ot-menu-item__label">General</span></button>
      <button type="button" class="ot-menu-item" onClick={() => choose("private")}><span class="ot-menu-item__label">My private ideas</span></button>
      <Show when={me()?.follows.some((f) => f.kind === "ticker")}>
        <div class="cm-picker-section">My tickers</div>
        <For each={me()!.follows.filter((f) => f.kind === "ticker")}>
          {(f) => (
            <button type="button" class="ot-menu-item" onClick={() => choose(f.id)}><span class="ot-menu-item__label">{label(f.id)}</span></button>
          )}
        </For>
      </Show>
      <div class="cm-picker-section">Go to a ticker</div>
      <div class="cm-picker-input">
        <input
          class="cm-input"
          placeholder="Ticker, e.g. MSFT"
          value={tickerInput()}
          onInput={(e) => setTickerInput(e.currentTarget.value.toUpperCase())}
          onKeyDown={(e) => e.key === "Enter" && goTicker()}
        />
      </div>
    </div>
  );
}
