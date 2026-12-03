/*
 * The Lab panel of a Script Lab tab (#444), at the end of its chart: the test data the scripts run on (every loaded
 * bar, live, or a pinned range), and the bar inspector: the bar under the crosshair (a click holds it, the arrows
 * step from it) with every plot of every study at that bar, the plots the chart does not draw included.
 */
import { For, Show, createMemo } from "solid-js";
import { Icon } from "../../components/Icon";
import { Tooltip } from "../../components/Tooltip";
import { PanelHeader } from "../../components/PanelHeader";
import { DateTimeInput } from "../chart/DateTimeInput";
import { dateText, numberText } from "../../i18n/format";
import { volumeFormat } from "../../data/volume-format";
import { translatePlural } from "../../i18n/translator";
import { inspectedTime, labClick, labEpoch, labProbe, releaseLabBar, type LabBar } from "../../data/script-lab";
import type { TestRange } from "../shell/tabs";

type Props = {
  /** The Lab chart's id (its pane id). */
  chartId: string;
  range: TestRange | undefined;
  onRange: (range: TestRange | undefined) => void;
  /** Intraday interval: times show the time of day. */
  intraday: boolean;
  timeZone: string;
};

/** A value as the inspector shows it: grouped, at most 4 decimals from 1 up, 8 below; "n/a" when there is none. */
export function inspectorValue(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "n/a";
  return numberText(v, { maximumFractionDigits: Math.abs(v) >= 1 ? 4 : 8 });
}

export function LabPanel(props: Props) {
  const probe = () => labProbe(props.chartId);
  const timeText = (sec: number) =>
    dateText(
      sec * 1000,
      props.intraday
        ? { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
        : { year: "numeric", month: "2-digit", day: "2-digit" },
      props.timeZone,
    );

  // ── Test data ──
  const loaded = createMemo(() => {
    labEpoch();
    return probe()?.loaded() ?? null;
  });
  const pin = () => {
    const r = loaded();
    if (r) props.onRange(r);
  };
  /** Pinned bars older than the loaded ones: the chart loads them. */
  const missing = () => {
    const r = props.range;
    const l = loaded();
    return !!r && !!l && l.from > r.from;
  };
  const setFrom = (ms: number) => {
    const r = props.range;
    if (r) props.onRange({ from: Math.min(Math.floor(ms / 1000), r.to), to: r.to });
  };
  const setTo = (ms: number) => {
    const r = props.range;
    if (r) props.onRange({ from: r.from, to: Math.max(Math.floor(ms / 1000), r.from) });
  };

  // ── Bar inspector ──
  const shown = createMemo(() => {
    labEpoch();
    const p = probe();
    if (!p) return null;
    const at = inspectedTime(props.chartId);
    const bar = p.bar(at?.time);
    if (!bar) return null;
    return { bar, held: !!at?.held, studies: p.inspect(bar.time) };
  });
  const step = (dir: -1 | 1) => {
    const s = shown();
    const t = s && probe()?.step(s.bar.time, dir);
    if (t == null) return;
    labClick(props.chartId, t);
    probe()?.goToTime(t);
  };

  const barRows = (b: LabBar): [string, string][] => [
    ["Open", inspectorValue(b.open)],
    ["High", inspectorValue(b.high)],
    ["Low", inspectorValue(b.low)],
    ["Close", inspectorValue(b.close)],
    ["Volume", b.volume == null || !Number.isFinite(b.volume) ? "n/a" : volumeFormat(b.volume, 2)],
  ];

  return (
    <aside class="lab-panel" aria-label="Script Lab">
      <PanelHeader ariaLabel="Script Lab header" left={<span class="lab-panel__title">Test data</span>} />
      <section class="lab-panel__section lab-data" data-name="lab-test-data">
        <Show
          when={props.range}
          fallback={
            <>
              <div class="lab-data__mode">
                <span class="lab-data__badge">Live</span>
                <span>Every loaded bar, new bars included.</span>
              </div>
              <Show when={loaded()}>
                {(l) => (
                  <div class="lab-data__span ot-value">
                    {timeText(l().from)} – {timeText(l().to)}
                  </div>
                )}
              </Show>
              <Tooltip text="Run the scripts on these bars only, the same result on every run" side="bottom">
                <button type="button" class="lab-button" disabled={!loaded()} onClick={pin}>
                  <Icon name="tab-menu-pin" />
                  <span>Pin loaded bars</span>
                </button>
              </Tooltip>
            </>
          }
        >
          {(r) => (
            <>
              <div class="lab-data__mode">
                <span class="lab-data__badge is-pinned">Pinned</span>
                <span>No new bar; the script's time is the end of the range.</span>
              </div>
              <label class="lab-data__field">
                <span>From</span>
                <DateTimeInput value={r().from * 1000} timeZone={props.timeZone} dateOnly={!props.intraday} onChange={setFrom} />
              </label>
              <label class="lab-data__field">
                <span>To</span>
                <DateTimeInput value={r().to * 1000} timeZone={props.timeZone} dateOnly={!props.intraday} onChange={setTo} />
              </label>
              <Show when={missing()}>
                <div class="lab-data__warn" role="note">
                  <span>The chart has not loaded the first bars of the range.</span>
                  <button type="button" class="lab-link" onClick={() => probe()?.goToRange(r().from, r().to)}>
                    Load them
                  </button>
                </div>
              </Show>
              <div class="lab-data__actions">
                <button type="button" class="lab-button" onClick={() => probe()?.goToRange(r().from, r().to)}>
                  <span>Show the range</span>
                </button>
                <button type="button" class="lab-button" onClick={() => props.onRange(undefined)}>
                  <span>Unpin</span>
                </button>
              </div>
            </>
          )}
        </Show>
      </section>

      <PanelHeader
        ariaLabel="Bar inspector header"
        left={<span class="lab-panel__title">Bar inspector</span>}
        right={
          <>
            <Tooltip text="Previous bar" side="bottom">
              <button type="button" class="lab-icon-btn" aria-label="Previous bar" disabled={!shown()} onClick={() => step(-1)}>
                <Icon name="lab-step" class="ot-flip-rtl lab-step-prev" size={18} />
              </button>
            </Tooltip>
            <Tooltip text="Next bar" side="bottom">
              <button type="button" class="lab-icon-btn" aria-label="Next bar" disabled={!shown()} onClick={() => step(1)}>
                <Icon name="lab-step" class="ot-flip-rtl" size={18} />
              </button>
            </Tooltip>
          </>
        }
      />
      <section class="lab-panel__section lab-inspector" data-name="lab-bar-inspector">
        <Show when={shown()} fallback={<div class="lab-panel__empty">No bar yet.</div>}>
          {(s) => (
            <>
              <div class="lab-inspector__bar">
                <span class="lab-inspector__time ot-value">{timeText(s().bar.time)}</span>
                <Show
                  when={s().held}
                  fallback={<span class="lab-inspector__hint">Click a bar to hold it</span>}
                >
                  <button type="button" class="lab-link" onClick={releaseLabBar}>
                    Follow the crosshair
                  </button>
                </Show>
              </div>
              <table class="lab-values">
                <tbody>
                  <For each={barRows(s().bar)}>
                    {([label, text]) => (
                      <tr>
                        <th>{label}</th>
                        <td class="ot-value">{text}</td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
              <For each={s().studies}>
                {(study) => (
                  <div class="lab-study">
                    <div class="lab-study__title" data-no-translate>
                      {study.title}
                    </div>
                    <Show when={study.error}>
                      <div class="lab-study__error" data-no-translate>
                        {study.error}
                      </div>
                    </Show>
                    <table class="lab-values">
                      <tbody>
                        <For each={study.plots}>
                          {(plot) => (
                            <tr classList={{ "is-hidden": !plot.shown }}>
                              <th>
                                <span class="lab-values__swatch" style={{ "background-color": plot.color }} />
                                <span data-no-translate>{plot.title}</span>
                              </th>
                              <td class="ot-value">{inspectorValue(plot.value)}</td>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                  </div>
                )}
              </For>
              <Show when={s().studies.length === 0}>
                <div class="lab-panel__empty">Add a script to the chart: its values show here.</div>
              </Show>
              <Show when={s().studies.reduce((n, st) => n + st.plots.filter((p) => !p.shown).length, 0)}>
                {(n) => (
                  <div class="lab-panel__foot">
                    {translatePlural(n(), { one: "{0} plot not drawn on the chart", other: "{0} plots not drawn on the chart" })}
                  </div>
                )}
              </Show>
            </>
          )}
        </Show>
      </section>
    </aside>
  );
}
