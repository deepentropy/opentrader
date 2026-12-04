/*
 * Script Lab's Tests tab (#445): the batch runs of a Lab chart's scripts, each a view of its own: a strategy over a
 * symbol list, a strategy's optimisation, a script's repaint check.
 */
import { For, Show, createSignal } from "solid-js";
import { SymbolRunsView } from "./SymbolRunsView";
import { RepaintCheckView } from "./RepaintCheckView";
import { OptimisationView } from "./OptimisationView";

type Mode = "symbols" | "optimisation" | "repaint";
const MODES: { id: Mode; title: string }[] = [
  { id: "symbols", title: "Symbol list" },
  { id: "optimisation", title: "Optimisation" },
  { id: "repaint", title: "Repaint check" },
];

// The view picked stays while the footer shows another tab.
const [mode, setMode] = createSignal<Mode>("symbols");

type Props = {
  /** The Lab chart (its pane id). */
  labChart: string;
  /** Show a symbol on the Lab chart. */
  onSymbol: (symbol: string) => void;
  /** Show bar `timeSec` on the Lab chart, held in the inspector. */
  onShowBar: (timeSec: number) => void;
  /** Put `inputs` on study `studyId` of the Lab chart. */
  onApplyInputs: (studyId: string, inputs: Record<string, unknown>) => void;
  intraday: boolean;
  timeZone: string;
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
      <Show when={mode() === "optimisation"}>
        <OptimisationView labChart={props.labChart} onApplyInputs={props.onApplyInputs} />
      </Show>
      <Show when={mode() === "repaint"}>
        <RepaintCheckView labChart={props.labChart} intraday={props.intraday} timeZone={props.timeZone} onShowBar={props.onShowBar} />
      </Show>
    </div>
  );
}
