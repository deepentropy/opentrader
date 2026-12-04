/*
 * The Lab panel of a Script Lab tab (#444), at the end of its chart: the test data the scripts run on (every loaded
 * bar, live, or a pinned range, which can be split in and out of sample, #445), the figures of each part of the split
 * for every strategy on the chart, and the bar inspector: the bar under the crosshair (a click holds it, the arrows
 * step from it) with every plot of every study at that bar, the plots the chart does not draw included.
 */
import { For, Show, createMemo } from "solid-js";
import { Icon } from "../../components/Icon";
import { Tooltip } from "../../components/Tooltip";
import { PanelHeader } from "../../components/PanelHeader";
import { DateTimeInput } from "../chart/DateTimeInput";
import { dateText, numberText } from "../../i18n/format";
import { volumeFormat } from "../../data/volume-format";
import { formatted, translatePlural } from "../../i18n/translator";
import { inspectedTime, labClick, labEpoch, labProbe, releaseLabBar, type LabBar } from "../../data/script-lab";
import type { LabRunMetrics } from "../../data/lab-runs";
import type { TestRange } from "../shell/tabs";
import { defaultSplit, splitMetrics } from "./sample-split";
import { moneyText, percentText, ratioText } from "./run-format";

type Props = {
  /** The Lab chart's id (its pane id). */
  chartId: string;
  range: TestRange | undefined;
  onRange: (range: TestRange | undefined) => void;
  /** First bar of the out-of-sample part of the pinned range (UNIX seconds); undefined: not split. */
  split: number | undefined;
  onSplit: (split: number | undefined) => void;
  /** Intraday interval: times show the time of day. */
  intraday: boolean;
  timeZone: string;
};

type SplitRow = { label: string; key: keyof LabRunMetrics; kind: "money" | "percent" | "ratio" | "count" };
const SPLIT_ROWS: SplitRow[] = [
  { label: "Net profit", key: "netProfit", kind: "money" },
  { label: "Net profit %", key: "netProfitPercent", kind: "percent" },
  { label: "Total trades", key: "trades", kind: "count" },
  { label: "Percent profitable", key: "percentProfitable", kind: "percent" },
  { label: "Profit factor", key: "profitFactor", kind: "ratio" },
  { label: "Max drawdown %", key: "maxDrawdownPercent", kind: "percent" },
  { label: "Sharpe ratio", key: "sharpe", kind: "ratio" },
];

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

  // ── In / out of sample ──
  const barTimes = createMemo(() => {
    labEpoch();
    return probe()?.barTimes() ?? [];
  });
  /** The first bar at or after `sec` inside the range, not the first one (each part keeps a bar). */
  const splitAt = (sec: number): number | null => {
    const t = barTimes();
    const i = t.findIndex((x) => x >= sec);
    if (i < 0) return t.length > 1 ? t[t.length - 1] : null;
    return i === 0 ? (t[1] ?? null) : t[i];
  };
  const split = () => {
    const t = defaultSplit(barTimes());
    if (t !== null) props.onSplit(t);
  };
  const setSplit = (ms: number) => {
    const t = splitAt(Math.floor(ms / 1000));
    if (t !== null) props.onSplit(t);
  };
  const parts = createMemo(() => {
    const at = props.split;
    if (!props.range || at === undefined) return null;
    const t = barTimes();
    const cut = t.findIndex((x) => x >= at);
    return cut > 0 ? { inBars: cut, outBars: t.length - cut, first: t[0], last: t[t.length - 1], lastIn: t[cut - 1] } : null;
  });
  const splits = createMemo(() => {
    const at = props.split;
    if (!props.range || at === undefined) return [];
    labEpoch();
    const t = barTimes();
    return (probe()?.strategies() ?? []).map((s) => {
      const r = s.report;
      const times = r ? t.filter((x) => x * 1000 >= r.range.from && x * 1000 <= r.range.to).map((x) => x * 1000) : [];
      return { name: s.name, currency: r?.currency ?? "", split: r ? splitMetrics(r, times, at * 1000) : null };
    });
  });
  const splitValue = (m: LabRunMetrics, row: SplitRow, currency: string) => {
    const v = m[row.key];
    if (row.kind === "money") return moneyText(v as number, currency);
    if (row.kind === "percent") return percentText(v);
    if (row.kind === "ratio") return ratioText(v);
    return numberText(v as number);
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
              <Show
                when={props.split}
                fallback={
                  <Tooltip text="Tune the strategy on the first part of the bars, check it on the rest" side="bottom">
                    <button type="button" class="lab-button" data-name="lab-split" disabled={barTimes().length < 2} onClick={split}>
                      <span>Split in and out of sample</span>
                    </button>
                  </Tooltip>
                }
              >
                {(at) => (
                  <div class="lab-split" data-name="lab-split">
                    <label class="lab-data__field">
                      <span>Out of sample from</span>
                      <DateTimeInput value={at() * 1000} timeZone={props.timeZone} dateOnly={!props.intraday} onChange={setSplit} />
                    </label>
                    <Show when={parts()}>
                      {(p) => (
                        <div class="lab-split__parts">
                          <span>
                            <span class="lab-data__badge">In sample</span>{" "}
                            <span class="ot-value">{formatted(translatePlural(p().inBars, { one: "{0} bar", other: "{0} bars" }))}</span>
                          </span>
                          <span>
                            <span class="lab-data__badge is-out">Out of sample</span>{" "}
                            <span class="ot-value">{formatted(translatePlural(p().outBars, { one: "{0} bar", other: "{0} bars" }))}</span>
                          </span>
                        </div>
                      )}
                    </Show>
                    <div class="lab-data__actions">
                      <button type="button" class="lab-button" onClick={() => probe()?.goToTime(at())}>
                        <span>Show the split</span>
                      </button>
                      <button type="button" class="lab-button" onClick={() => props.onSplit(undefined)}>
                        <span>Remove the split</span>
                      </button>
                    </div>
                  </div>
                )}
              </Show>
            </>
          )}
        </Show>
      </section>

      <Show when={props.range && props.split !== undefined}>
        <PanelHeader ariaLabel="In and out of sample header" left={<span class="lab-panel__title">In and out of sample</span>} />
        <section class="lab-panel__section lab-sample" data-name="lab-sample">
          <For each={splits()} fallback={<div class="lab-panel__empty">Add a strategy to the chart: its figures before and after the split show here.</div>}>
            {(s) => (
              <div class="lab-study">
                <div class="lab-study__title" data-no-translate>
                  {s.name}
                </div>
                <Show when={s.split} fallback={<div class="lab-panel__empty">No result yet.</div>}>
                  {(m) => (
                    <table class="lab-values lab-sample__table">
                      <thead>
                        <tr>
                          <th />
                          <th>In sample</th>
                          <th>Out of sample</th>
                        </tr>
                      </thead>
                      <tbody>
                        <For each={SPLIT_ROWS}>
                          {(row) => (
                            <tr>
                              <th>{row.label}</th>
                              <td class="ot-value">{formatted(splitValue(m().in, row, s.currency))}</td>
                              <td class="ot-value">{formatted(splitValue(m().out, row, s.currency))}</td>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                  )}
                </Show>
              </div>
            )}
          </For>
          <div class="lab-panel__foot">
            One run over the whole range: a trade counts in the part it was entered in; drawdowns from the equity at the bar
            closes, percents of the equity each part started with.
          </div>
        </section>
      </Show>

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
