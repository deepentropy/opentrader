/*
 * Script Lab's Tests tab (#445): the batch runs of a Lab chart's scripts, each a view of its own: a strategy over a
 * symbol list.
 */
import { For, Show, createSignal } from "solid-js";
import { SymbolRunsView } from "./SymbolRunsView";

type Mode = "symbols";
const MODES: { id: Mode; title: string }[] = [{ id: "symbols", title: "Symbol list" }];

// The view picked stays while the footer shows another tab.
const [mode, setMode] = createSignal<Mode>("symbols");

type Props = {
  /** The Lab chart (its pane id). */
  labChart: string;
  /** Show a symbol on the Lab chart. */
  onSymbol: (symbol: string) => void;
};

export function LabTests(props: Props) {
  return (
    <div class="lab-tests" data-name="lab-tests">
      <div class="lab-tests__modes" role="tablist">
        <For each={MODES}>
          {(m) => (
            <button type="button" role="tab" class="lab-chip" classList={{ "is-on": mode() === m.id }} aria-selected={mode() === m.id} onClick={() => setMode(m.id)}>
              {m.title}
            </button>
          )}
        </For>
      </div>
      <Show when={mode() === "symbols"}>
        <SymbolRunsView labChart={props.labChart} onSymbol={props.onSymbol} />
      </Show>
    </div>
  );
}
