/*
 * Script Lab's Runs tab (#444): the strategy runs kept (data/lab-runs.ts), newest first, with their key figures. Two
 * ticked runs are compared (RunCompare); a run's code opens as a new script, its inputs go back on the chart's
 * strategy.
 */
import { For, Show, createMemo, createSignal } from "solid-js";
import { Button } from "../../components/Button";
import { Icon } from "../../components/Icon";
import { Tooltip } from "../../components/Tooltip";
import { emitAppEvent } from "../../data/app-events";
import { deleteRun, labRuns, runSource, starRun, type LabRun } from "../../data/lab-runs";
import * as scripts from "../../data/oakscript-store";
import { numberText } from "../../i18n/format";
import { formatted, translateWith } from "../../i18n/translator";
import { OAKSCRIPT_OPEN_EVENT } from "../chart/indicators/user-scripts";
import { tickerOf } from "../../data/symbol-name";
import { RunCompare } from "./RunCompare";
import { dayText, keptText, moneyText, percentText, rangeText, ratioText } from "./run-format";

type Props = {
  /** The strategies on the Lab chart: their runs are shown first, their inputs can be applied. */
  strategyIds: string[];
  /** Put a run's inputs back on strategy `studyId` of the chart. */
  onApplyInputs: (studyId: string, inputs: Record<string, unknown>) => void;
};

export function RunsView(props: Props) {
  const [all, setAll] = createSignal(false);
  const [ticked, setTicked] = createSignal<string[]>([]);
  const [comparing, setComparing] = createSignal<[LabRun, LabRun] | null>(null);

  const runs = createMemo(() => (all() ? labRuns() : labRuns().filter((r) => props.strategyIds.includes(r.studyId))));
  const tick = (id: string) => {
    const t = ticked();
    // Two at most: a third replaces the oldest ticked.
    setTicked(t.includes(id) ? t.filter((x) => x !== id) : [...t, id].slice(-2));
  };
  const compare = () => {
    const [a, b] = ticked().map((id) => labRuns().find((r) => r.id === id));
    // The older run on the left.
    if (a && b) setComparing(a.at <= b.at ? [a, b] : [b, a]);
  };
  const openCode = (r: LabRun) => {
    const source = runSource(r);
    if (source === null) return;
    const script = scripts.createScript(translateWith("{0} (run of {1})", r.name, keptText(r.at)), source);
    emitAppEvent(OAKSCRIPT_OPEN_EVENT, { scriptId: script.id });
  };

  return (
    <Show
      when={comparing()}
      fallback={
        <div class="lab-table" data-name="lab-runs">
          <div class="lab-table__bar">
            <button type="button" class="lab-chip" classList={{ "is-on": !all() }} aria-pressed={!all()} onClick={() => setAll(false)}>
              This chart's strategies
            </button>
            <button type="button" class="lab-chip" classList={{ "is-on": all() }} aria-pressed={all()} onClick={() => setAll(true)}>
              All runs
            </button>
            <Button size={28} tone="accent" disabled={ticked().length !== 2} onClick={compare}>
              Compare
            </Button>
            <span class="lab-table__note">Tick two runs to compare them.</span>
          </div>
          <Show when={runs().length} fallback={<div class="lab-panel__empty">No run yet: each run of a strategy on this chart is kept here.</div>}>
            <div class="lab-table__head lab-runs__grid" role="row">
              <span />
              <span title="Run">Run</span>
              <span title="Data">Data</span>
              <span title="Net profit">Net profit</span>
              <span title="Total trades">Total trades</span>
              <span title="Percent profitable">Percent profitable</span>
              <span title="Profit factor">Profit factor</span>
              <span title="Max drawdown">Max drawdown</span>
              <span title="Sharpe ratio">Sharpe ratio</span>
              <span />
            </div>
            <div class="lab-table__scroll">
              <For each={runs()}>
                {(r) => (
                  <div class="lab-table__row is-static lab-runs__grid" classList={{ "is-ticked": ticked().includes(r.id) }} role="row">
                    <span class="lab-runs__marks">
                      <input type="checkbox" checked={ticked().includes(r.id)} aria-label="Compare" onChange={() => tick(r.id)} />
                      <Tooltip text={r.starred ? "Unstar: may be removed with the oldest runs" : "Star: kept with the oldest runs"} side="top">
                        <button type="button" class="lab-icon-btn" classList={{ "is-starred": !!r.starred }} aria-label="Star" onClick={() => starRun(r.id, !r.starred)}>
                          <Icon name={r.starred ? "lab-star-filled" : "lab-star"} size={16} />
                        </button>
                      </Tooltip>
                    </span>
                    <span class="lab-runs__name">
                      <span data-no-translate>{r.name}</span>
                      <span class="lab-runs__sub ot-value">{formatted(keptText(r.at))}</span>
                    </span>
                    <span class="lab-runs__name">
                      <span data-no-translate>
                        {tickerOf(r.symbol)}, {r.interval}
                      </span>
                      <span class="lab-runs__sub">
                        <span class="lab-data__badge" classList={{ "is-pinned": r.pinned }}>
                          {r.pinned ? "Pinned" : "Live"}
                        </span>{" "}
                        <Show when={r.batch}>
                          {(batch) => <span class="lab-data__badge">{batch().kind === "symbols" ? "Symbol list" : "Optimisation"}</span>}
                        </Show>{" "}
                        <span class="ot-value">{formatted(rangeText(r))}</span>
                      </span>
                      <Show when={r.split}>
                        {(s) => (
                          <span class="lab-runs__sub">
                            <span class="lab-data__badge is-out">Out of sample</span>{" "}
                            <span class="ot-value">{formatted(translateWith("from {0}: {1}", dayText(s().at), percentText(s().out.netProfitPercent)))}</span>
                          </span>
                        )}
                      </Show>
                    </span>
                    <span class="ot-value" classList={{ "is-up": r.metrics.netProfit > 0, "is-down": r.metrics.netProfit < 0 }}>
                      {formatted(moneyText(r.metrics.netProfit, r.currency))}
                      <span class="lab-runs__sub">{formatted(percentText(r.metrics.netProfitPercent))}</span>
                    </span>
                    <span class="ot-value">{formatted(numberText(r.metrics.trades))}</span>
                    <span class="ot-value">{formatted(percentText(r.metrics.percentProfitable))}</span>
                    <span class="ot-value">{formatted(ratioText(r.metrics.profitFactor))}</span>
                    <span class="ot-value">
                      {formatted(moneyText(r.metrics.maxDrawdown, r.currency))}
                      <span class="lab-runs__sub">{formatted(percentText(r.metrics.maxDrawdownPercent))}</span>
                    </span>
                    <span class="ot-value">{formatted(ratioText(r.metrics.sharpe))}</span>
                    <span class="lab-runs__actions">
                      <Tooltip text="Open its code as a new script" side="top">
                        <button type="button" class="lab-icon-btn" aria-label="Open its code as a new script" disabled={r.sourceHash === null} onClick={() => openCode(r)}>
                          <Icon name="oak-editor-logo" size={16} />
                        </button>
                      </Tooltip>
                      <Tooltip text="Put its inputs back on the chart's strategy" side="top">
                        <button
                          type="button"
                          class="lab-icon-btn"
                          aria-label="Put its inputs back on the chart's strategy"
                          disabled={!props.strategyIds.includes(r.studyId)}
                          onClick={() => props.onApplyInputs(r.studyId, r.inputs)}
                        >
                          <Icon name="lab-apply" size={16} />
                        </button>
                      </Tooltip>
                      <Tooltip text="Remove from the runs" side="top">
                        <button type="button" class="lab-icon-btn" aria-label="Remove from the runs" onClick={() => deleteRun(r.id)}>
                          <Icon name="tab-close" size={16} />
                        </button>
                      </Tooltip>
                    </span>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
      }
    >
      {(pair) => <RunCompare a={pair()[0]} b={pair()[1]} onBack={() => setComparing(null)} />}
    </Show>
  );
}
