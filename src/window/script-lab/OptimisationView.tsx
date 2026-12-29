/*
 * Script Lab's Tests tab, optimisation (#445): pick a strategy of the Lab chart, the inputs to vary and their values,
 * and the metric the runs are ranked on; each combination runs on the Lab chart's setup (optimisation.ts). A run's
 * inputs go on the chart's strategy in one click.
 */
import { For, Show, createEffect, createMemo, createSignal, on } from "solid-js";
import { Button } from "../../components/Button";
import { Icon } from "../../components/Icon";
import { Tooltip } from "../../components/Tooltip";
import { labEpoch, labProbe } from "../../data/script-lab";
import { numberText, shownNumber, typedNumber } from "../../i18n/format";
import { formatted, translate, translatePlural, translateWith } from "../../i18n/translator";
import { SelectControl } from "../../components/form";
import {
  KEPT_RUNS,
  MAX_COMBINATIONS,
  METRICS,
  combinationCount,
  optimisation,
  rankRows,
  rankedMetrics,
  runOptimisation,
  setOptimisationMetric,
  stopOptimisation,
  strategyRanges,
  type OptimisationMetric,
  type ParamRange,
} from "./optimisation";
import { moneyText, percentText, ratioText } from "./run-format";
import { inspectorValue } from "./LabPanel";
import type { LabRunMetrics } from "../../data/lab-runs";

type Props = {
  /** The Lab chart (its pane id). */
  labChart: string;
  /** Put `inputs` on study `studyId` of the Lab chart. */
  onApplyInputs: (studyId: string, inputs: Record<string, unknown>) => void;
};

/** A value of a varied input as the table shows it. */
function valueText(v: unknown): string {
  if (typeof v === "number") return inspectorValue(v);
  if (typeof v === "boolean") return v ? translate("On") : translate("Off");
  return String(v);
}

export function OptimisationView(props: Props) {
  const probe = () => labProbe(props.labChart);
  const strategies = createMemo(() => {
    labEpoch();
    return probe()?.strategies() ?? [];
  });
  const [picked, setPicked] = createSignal<string | null>(null);
  const strategy = () => strategies().find((s) => s.id === picked()) ?? strategies()[0] ?? null;
  const [ranges, setRanges] = createSignal<ParamRange[]>([]);
  const [metric, setMetric] = createSignal<OptimisationMetric>("netProfit");
  // Another strategy: its inputs, from the values on the chart. The list empties for a moment while the chart
  // calculates its studies again: the ranges picked stay.
  let rangesOf: string | null = null;
  createEffect(
    on(
      () => strategy()?.id,
      (id) => {
        if (id === undefined || id === rangesOf) return;
        rangesOf = id;
        setRanges(strategyRanges(strategy()!));
      },
    ),
  );
  const patch = (id: string, p: Partial<ParamRange>) => setRanges((rs) => rs.map((r) => (r.id === id ? ({ ...r, ...p } as ParamRange) : r)));
  const count = createMemo(() => combinationCount(ranges()));
  const varied = () => ranges().some((r) => r.on);
  const canRun = () => !!strategy() && varied() && count() > 0 && count() <= MAX_COMBINATIONS;
  const run = () => {
    const s = strategy();
    const setup = probe()?.setup();
    if (s && setup && canRun()) void runOptimisation(s, setup, ranges(), metric());
  };
  const numberField = (r: ParamRange, key: "from" | "to" | "step", label: string) => (
    <input
      class="lab-table__search lab-opt__num"
      type="text"
      inputmode="decimal"
      aria-label={label}
      disabled={!r.on}
      value={r.kind === "number" ? shownNumber(String(r[key])) : ""}
      onChange={(e) => {
        const v = Number(typedNumber(e.currentTarget.value.trim()));
        if (Number.isFinite(v)) patch(r.id, { [key]: v } as Partial<ParamRange>);
        else e.currentTarget.value = r.kind === "number" ? shownNumber(String(r[key])) : "";
      }}
    />
  );

  const ranked = createMemo(() => {
    const o = optimisation();
    return o ? rankRows(o.rows, o.metric, o.split) : [];
  });
  const done = () => optimisation()?.rows.filter((r) => r.state === "done" || r.state === "error").length ?? 0;
  const outText = (m: LabRunMetrics, k: OptimisationMetric, currency: string) => {
    const v = m[k];
    if (k === "netProfit") return moneyText(m.netProfit, currency);
    if (k === "percentProfitable" || k === "maxDrawdownPercent") return percentText(v);
    return ratioText(v);
  };

  return (
    <div class="lab-table" data-name="lab-optimisation">
      <div class="lab-table__bar">
        <SelectControl
          class="lab-select"
          ariaLabel="Strategy"
          value={strategy()?.id ?? ""}
          options={strategies().map((s) => s.id)}
          disabled={!strategies().length}
          data
          display={strategies().length ? undefined : translate("No strategy on the chart")}
          labelOf={(v) => strategies().find((s) => s.id === v)?.name ?? v}
          onPick={setPicked}
        />
        <label class="lab-opt__metric">
          <span>Rank on</span>
          <SelectControl
            class="lab-select"
            value={metric()}
            options={METRICS.map((m) => m.id)}
            data
            labelOf={(v) => translate(METRICS.find((m) => m.id === v)?.title ?? v)}
            onPick={(v) => {
              const m = v as OptimisationMetric;
              setMetric(m);
              setOptimisationMetric(m);
            }}
          />
        </label>
        <Show
          when={optimisation()?.running}
          fallback={
            <Button size={28} tone="accent" data-i18n-sense="action" disabled={!canRun()} onClick={run}>
              Run
            </Button>
          }
        >
          <Button size={28} tone="secondary" data-i18n-sense="action" onClick={stopOptimisation}>
            Stop
          </Button>
        </Show>
        <Show when={optimisation()}>
          {(o) => <span class="lab-table__note ot-value">{formatted(translateWith("{0} of {1} done", numberText(done()), numberText(o().rows.length)))}</span>}
        </Show>
      </div>
      <div class="lab-opt__params">
        <For each={ranges()} fallback={<div class="lab-panel__empty">The strategy has no input to vary.</div>}>
          {(r) => (
            <div class="lab-opt__param">
              <label class="lab-opt__vary">
                <input type="checkbox" checked={r.on} onChange={(e) => patch(r.id, { on: e.currentTarget.checked })} />
                <span data-no-translate>{r.title}</span>
              </label>
              <Show
                when={r.kind === "number"}
                fallback={
                  <span class="lab-opt__list ot-value">
                    {formatted(
                      r.kind === "list" ? r.values.map(valueText).join(", ") : "",
                    )}
                  </span>
                }
              >
                <span class="lab-opt__range">
                  <span>From</span>
                  {numberField(r, "from", translate("From"))}
                  <span>To</span>
                  {numberField(r, "to", translate("To"))}
                  <span>Step</span>
                  {numberField(r, "step", translate("Step"))}
                </span>
              </Show>
            </div>
          )}
        </For>
      </div>
      <div class="lab-table__note lab-tests__note">
        <Show when={varied()} fallback={<span>Tick the inputs to vary.</span>}>
          <span class="ot-value">{formatted(translatePlural(count(), { one: "{0} run", other: "{0} runs" }, numberText(count())))}</span>
          <Show when={count() > MAX_COMBINATIONS}>
            <span class="lab-tests__warn">{formatted(translateWith("At most {0} runs: narrow the ranges or take bigger steps.", numberText(MAX_COMBINATIONS)))}</span>
          </Show>
        </Show>
        <span>{formatted(translateWith("Each run takes the chart's symbol, interval, properties and test data; the {0} best are kept in the runs.", numberText(KEPT_RUNS)))}</span>
        <Show when={optimisation()?.split}>
          <span>Ranked on the in-sample part; the out-of-sample part checks the ranking.</span>
        </Show>
      </div>
      <Show when={optimisation()}>
        {(o) => (
          <>
            <div class="lab-table__head lab-opt__grid" classList={{ "has-split": o().split }} role="row">
              <span data-no-translate>#</span>
              <span>Inputs</span>
              <span>Net profit</span>
              <span>Total trades</span>
              <span>Profit factor</span>
              <span>Max drawdown</span>
              <span>Sharpe ratio</span>
              <Show when={o().split}>
                <span>Out of sample</span>
              </Show>
              <span />
            </div>
            <div class="lab-table__scroll">
              <For each={ranked()}>
                {(r, i) => (
                  <div class="lab-table__row is-static lab-opt__grid" classList={{ "has-split": o().split }} role="row">
                    <span class="ot-value">{formatted(numberText(i() + 1))}</span>
                    <span class="lab-opt__inputs" data-no-translate>
                      {o()
                        .params.map((p) => `${p.title} ${valueText(r.values[p.id])}`)
                        .join(" · ")}
                    </span>
                    <Show
                      when={rankedMetrics(r, o().split)}
                      fallback={
                        <span class="lab-symbols__state" classList={{ "is-down": r.state === "error" }} title={r.error}>
                          {r.state === "error" ? <span data-no-translate>{r.error}</span> : r.state === "running" ? "Running…" : "Waiting"}
                        </span>
                      }
                    >
                      {(m) => (
                        <>
                          <span class="ot-value" classList={{ "is-up": m().netProfit > 0, "is-down": m().netProfit < 0 }}>
                            {formatted(moneyText(m().netProfit, r.currency ?? ""))}
                            <span class="lab-runs__sub">{formatted(percentText(m().netProfitPercent))}</span>
                          </span>
                          <span class="ot-value">{formatted(numberText(m().trades))}</span>
                          <span class="ot-value">{formatted(ratioText(m().profitFactor))}</span>
                          <span class="ot-value">{formatted(percentText(m().maxDrawdownPercent))}</span>
                          <span class="ot-value">{formatted(ratioText(m().sharpe))}</span>
                          <Show when={o().split}>
                            <span class="ot-value" classList={{ "is-up": (r.split?.out.netProfit ?? 0) > 0, "is-down": (r.split?.out.netProfit ?? 0) < 0 }}>
                              {formatted(r.split ? outText(r.split.out, o().metric, r.currency ?? "") : "n/a")}
                            </span>
                          </Show>
                        </>
                      )}
                    </Show>
                    <span class="lab-runs__actions">
                      <Tooltip text="Put these inputs on the chart's strategy" side="top">
                        <button
                          type="button"
                          class="lab-icon-btn"
                          aria-label="Put these inputs on the chart's strategy"
                          disabled={r.state !== "done"}
                          onClick={() => {
                            const s = strategies().find((x) => x.id === o().studyId);
                            props.onApplyInputs(o().studyId, { ...(s?.inputs ?? {}), ...r.values });
                          }}
                        >
                          <Icon name="oak-open-in-place" size={16} />
                        </button>
                      </Tooltip>
                    </span>
                  </div>
                )}
              </For>
            </div>
          </>
        )}
      </Show>
    </div>
  );
}
