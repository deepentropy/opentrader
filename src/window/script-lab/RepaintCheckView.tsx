/*
 * Script Lab's Tests tab, repaint check (#445): pick a script of the Lab chart and how many of the newest bars to
 * check; each is calculated again with only the bars up to its close and compared with its value on history
 * (repaint-check.ts). The outputs that differ are listed with their first bar, which opens on the chart.
 */
import { For, Show, createMemo, createSignal } from "solid-js";
import { Icon } from "../../components/Icon";
import { Tooltip } from "../../components/Tooltip";
import { labEpoch, labProbe } from "../../data/script-lab";
import { dateText, numberText } from "../../i18n/format";
import { formatted, translate, translatePlural, translateWith } from "../../i18n/translator";
import { SelectControl } from "../../components/form";
import { CHECK_COUNTS, repaintCheck, runRepaintCheck, stopRepaintCheck, type CheckValue, type OrderMark } from "./repaint-check";
import { inspectorValue } from "./LabPanel";

type Props = {
  /** The Lab chart (its pane id). */
  labChart: string;
  intraday: boolean;
  timeZone: string;
  /** Show bar `timeSec` on the Lab chart (held in the inspector). */
  onShowBar: (timeSec: number) => void;
};

export function RepaintCheckView(props: Props) {
  const probe = () => labProbe(props.labChart);
  const scripts = createMemo(() => {
    labEpoch();
    return probe()?.scripts() ?? [];
  });
  const [picked, setPicked] = createSignal<string | null>(null);
  const script = () => scripts().find((s) => s.id === picked()) ?? scripts()[0] ?? null;
  const [count, setCount] = createSignal<number>(100);

  const run = () => {
    const s = script();
    const setup = probe()?.setup();
    if (s && setup) void runRepaintCheck(s, setup, count());
  };
  const timeText = (sec: number) =>
    dateText(
      sec * 1000,
      props.intraday ? { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" } : { year: "numeric", month: "2-digit", day: "2-digit" },
      props.timeZone,
    );
  const order = (m: OrderMark) => {
    const side = m.buy === undefined ? translate("Exit") : m.buy ? translate("Buy") : translate("Sell");
    if (m.filled) return translateWith("{0} filled: {1} {2} at {3}", m.id, side, inspectorValue(m.qty), inspectorValue(m.price));
    return m.price === null ? translateWith("{0} placed: {1} at market", m.id, side) : translateWith("{0} placed: {1} at {2}", m.id, side, inspectorValue(m.price));
  };
  const value = (v: CheckValue) => (Array.isArray(v) ? (v.length ? v.map(order).join(", ") : translate("None")) : inspectorValue(v));
  const findings = createMemo(() => [...(repaintCheck()?.findings ?? [])].sort((a, b) => a.first.time - b.first.time));

  return (
    <div class="lab-table" data-name="lab-repaint-check">
      <div class="lab-table__bar">
        <SelectControl
          class="lab-select"
          ariaLabel="Script"
          value={script()?.id ?? ""}
          options={scripts().map((s) => s.id)}
          disabled={!scripts().length}
          data
          display={scripts().length ? undefined : translate("No script on the chart")}
          labelOf={(v) => scripts().find((s) => s.id === v)?.name ?? v}
          onPick={setPicked}
        />
        <SelectControl
          class="lab-select"
          ariaLabel="Bars to check"
          value={String(count())}
          options={CHECK_COUNTS.map(String)}
          data
          labelOf={(v) => formatted(translatePlural(Number(v), { one: "The newest {0} bar", other: "The newest {0} bars" }, numberText(Number(v))))}
          onPick={(v) => setCount(Number(v))}
        />
        <Show
          when={repaintCheck()?.running}
          fallback={
            <button type="button" class="lab-button lab-button--primary" data-i18n-sense="action" disabled={!script()} onClick={run}>
              Run
            </button>
          }
        >
          <button type="button" class="lab-button" data-i18n-sense="action" onClick={stopRepaintCheck}>
            Stop
          </button>
        </Show>
        <Show when={repaintCheck()}>
          {(c) => <span class="lab-table__note ot-value">{formatted(translateWith("{0} of {1} done", numberText(c().done), numberText(c().total)))}</span>}
        </Show>
      </div>
      <div class="lab-table__note lab-tests__note">
        <span>Each bar is calculated again with only the bars up to its close, as when it closed in real time, and compared with its value on history.</span>
      </div>
      <Show when={repaintCheck()} fallback={<div class="lab-panel__empty">Pick a script, then Run.</div>}>
        {(c) => (
          <>
            <div class="lab-table__note lab-tests__note">
              <span data-no-translate>
                {c().name} · {c().interval}
              </span>
              <Show when={c().from !== undefined && c().to !== undefined}>
                <span class="ot-value">{formatted(`${timeText(c().from!)} – ${timeText(c().to!)}`)}</span>
              </Show>
              <Show when={c().error}>{(e) => <span class="lab-tests__warn" data-no-translate>{e()}</span>}</Show>
              <Show when={c().failed > 0}>
                <span class="lab-tests__warn" title={c().failure}>
                  {formatted(translatePlural(c().failed, { one: "The run of {0} bar failed.", other: "The runs of {0} bars failed." }, numberText(c().failed)))}
                </span>
              </Show>
              <Show when={!c().running && !c().error && c().done > 0}>
                <Show
                  when={findings().length}
                  fallback={<span class="lab-repaint__ok">{formatted(translatePlural(c().done - c().failed, { one: "Same values on the {0} bar checked.", other: "Same values on the {0} bars checked." }, numberText(c().done - c().failed)))}</span>}
                >
                  <span class="lab-tests__warn">The script shows on history values it could not show when the bars closed.</span>
                </Show>
              </Show>
            </div>
            <Show when={findings().length}>
              <div class="lab-table__head lab-repaint__grid" role="row">
                <span>Output</span>
                <span>Bars that differ</span>
                <span>First bar</span>
                <span>On history</span>
                <span>When the bar closed</span>
                <span />
              </div>
              <div class="lab-table__scroll">
                <For each={findings()}>
                  {(f) => (
                    <div class="lab-table__row is-static lab-repaint__grid" role="row">
                      <Show when={f.key !== "orders"} fallback={<span>{formatted(f.title)}</span>}>
                        <span data-no-translate>{f.title}</span>
                      </Show>
                      <span class="ot-value">{formatted(numberText(f.bars))}</span>
                      <span class="ot-value">{formatted(timeText(f.first.time))}</span>
                      <span class="ot-value">{formatted(value(f.first.history))}</span>
                      <span class="ot-value">{formatted(value(f.first.realtime))}</span>
                      <span class="lab-runs__actions">
                        <Tooltip text="Show on the chart" side="top">
                          <button type="button" class="lab-icon-btn" aria-label="Show on the chart" onClick={() => props.onShowBar(f.first.time)}>
                            <Icon name="oak-open-in-place" size={16} />
                          </button>
                        </Tooltip>
                      </span>
                    </div>
                  )}
                </For>
                <Show when={c().hints.length}>
                  <div class="lab-repaint__hints">
                    <div class="lab-repaint__hints-title">Possible causes in the code</div>
                    <For each={c().hints}>{(h) => <div>{formatted(h)}</div>}</For>
                  </div>
                </Show>
              </div>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
