/*
 * Two runs of Script Lab's run history side by side (#444): their key figures and the change, their figures in and out
 * of sample when both ran on split data (#445), their equity curves on one chart, what differs in their setup (symbol,
 * interval, data, split, inputs, properties) and in their code.
 */
import { For, Show, createMemo } from "solid-js";
import { Button } from "../../components/Button";
import { runSource, type LabRun, type LabRunMetrics } from "../../data/lab-runs";
import { numberText } from "../../i18n/format";
import { formatted, translate, translateWith } from "../../i18n/translator";
import { diffLines, splitLines } from "../oakscript/line-diff";
import { dayText, keptText, moneyText, percentText, rangeText, ratioText } from "./run-format";

type Props = { a: LabRun; b: LabRun; onBack: () => void };

type MetricRow = { label: string; key: keyof LabRunMetrics; kind: "money" | "percent" | "ratio" | "count" };
/** The rows of the in and out of sample figures. */
const SPLIT_ROWS: MetricRow[] = [
  { label: "Net profit %", key: "netProfitPercent", kind: "percent" },
  { label: "Total trades", key: "trades", kind: "count" },
  { label: "Profit factor", key: "profitFactor", kind: "ratio" },
  { label: "Max drawdown %", key: "maxDrawdownPercent", kind: "percent" },
  { label: "Sharpe ratio", key: "sharpe", kind: "ratio" },
];
const METRIC_ROWS: MetricRow[] = [
  { label: "Net profit", key: "netProfit", kind: "money" },
  { label: "Net profit %", key: "netProfitPercent", kind: "percent" },
  { label: "Total trades", key: "trades", kind: "count" },
  { label: "Percent profitable", key: "percentProfitable", kind: "percent" },
  { label: "Profit factor", key: "profitFactor", kind: "ratio" },
  { label: "Max drawdown", key: "maxDrawdown", kind: "money" },
  { label: "Max drawdown %", key: "maxDrawdownPercent", kind: "percent" },
  { label: "Sharpe ratio", key: "sharpe", kind: "ratio" },
];

/** The lines of a code diff: kept lines around each change, removed and added lines. */
export type CodeLine = { kind: "same" | "removed" | "added" | "gap"; a?: number; b?: number; text: string };

/** The changed lines of `b` against `a`, with `context` kept lines around each change. */
export function codeDiff(a: string, b: string, context = 2): CodeLine[] {
  const la = splitLines(a);
  const lb = splitLines(b);
  const out: CodeLine[] = [];
  let shownA = 0; // lines of `a` shown or skipped so far
  for (const h of diffLines(a, b)) {
    const start = Math.max(shownA + 1, h.origStart - context);
    if (start > shownA + 1) out.push({ kind: "gap", text: "" });
    for (let i = start; i < h.origStart; i++) out.push({ kind: "same", a: i, b: i - h.origStart + h.modStart, text: la[i - 1] });
    for (let i = 0; i < h.origCount; i++) out.push({ kind: "removed", a: h.origStart + i, text: la[h.origStart + i - 1] });
    for (let i = 0; i < h.modCount; i++) out.push({ kind: "added", b: h.modStart + i, text: lb[h.modStart + i - 1] });
    const afterA = h.origStart + h.origCount;
    const end = Math.min(la.length, afterA + context - 1);
    for (let i = afterA; i <= end; i++) out.push({ kind: "same", a: i, b: i - afterA + h.modStart + h.modCount, text: la[i - 1] });
    shownA = end;
  }
  if (out.length && shownA < la.length) out.push({ kind: "gap", text: "" });
  return out;
}

/** The setup values that differ: [what, value in a, value in b]. */
export function setupDiff(a: LabRun, b: LabRun): [string, string, string][] {
  const out: [string, string, string][] = [];
  const add = (what: string, x: unknown, y: unknown) => {
    const sx = x === undefined ? "" : typeof x === "string" ? x : JSON.stringify(x);
    const sy = y === undefined ? "" : typeof y === "string" ? y : JSON.stringify(y);
    if (sx !== sy) out.push([what, sx, sy]);
  };
  const data = (r: LabRun) => `${r.pinned ? translate("Pinned") : translate("Live")} ${rangeText(r)}`;
  add(translate("Symbol"), a.symbol, b.symbol);
  add(translate("Interval"), a.interval, b.interval);
  add(translate("Data"), data(a), data(b));
  add(translate("Out of sample from"), a.split ? dayText(a.split.at) : "", b.split ? dayText(b.split.at) : "");
  const keys = [...new Set([...Object.keys(a.inputs), ...Object.keys(b.inputs)])].sort();
  for (const k of keys) {
    const x = a.inputs[k];
    const y = b.inputs[k];
    // Strategy properties ride in one input: each property is a row.
    if (x && y && typeof x === "object" && typeof y === "object" && !Array.isArray(x)) {
      const pk = [...new Set([...Object.keys(x), ...Object.keys(y as object)])].sort();
      for (const p of pk) add(p, (x as Record<string, unknown>)[p], (y as Record<string, unknown>)[p]);
    } else add(k, x, y);
  }
  return out;
}

export function RunCompare(props: Props) {
  const value = (r: LabRun, row: MetricRow, metrics: LabRunMetrics = r.metrics) => {
    const v = metrics[row.key];
    if (row.kind === "money") return moneyText(v as number, r.currency);
    if (row.kind === "percent") return percentText(v);
    if (row.kind === "ratio") return ratioText(v);
    return numberText(v as number);
  };
  const change = (row: MetricRow) => {
    const x = props.a.metrics[row.key];
    const y = props.b.metrics[row.key];
    if (x == null || y == null || !Number.isFinite(x) || !Number.isFinite(y)) return { text: "", dir: 0 };
    const d = y - x;
    const text = row.kind === "money" ? moneyText(d, props.b.currency) : row.kind === "percent" ? translateWith("{0} pts", numberText(d * 100, { maximumFractionDigits: 2 })) : numberText(d, { maximumFractionDigits: 3 });
    // Lower is better for the drawdowns.
    const better = row.key === "maxDrawdown" || row.key === "maxDrawdownPercent" ? -d : d;
    return { text: d > 0 ? `+${text}` : text, dir: Math.sign(better) };
  };

  const curves = createMemo(() => {
    const pts = [...props.a.equity, ...props.b.equity];
    if (pts.length < 2) return null;
    const t0 = Math.min(...pts.map((p) => p.time));
    const t1 = Math.max(...pts.map((p) => p.time));
    const v0 = Math.min(...pts.map((p) => p.value));
    const v1 = Math.max(...pts.map((p) => p.value));
    const x = (t: number) => (t1 === t0 ? 0 : ((t - t0) / (t1 - t0)) * 1000);
    const y = (v: number) => (v1 === v0 ? 100 : 195 - ((v - v0) / (v1 - v0)) * 190);
    const line = (r: LabRun) => r.equity.map((p) => `${x(p.time).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
    return { a: line(props.a), b: line(props.b), min: v0, max: v1 };
  });
  const setup = createMemo(() => setupDiff(props.a, props.b));
  const code = createMemo(() => {
    const sa = runSource(props.a);
    const sb = runSource(props.b);
    if (sa === null || sb === null) return null;
    return sa === sb ? [] : codeDiff(sa, sb);
  });

  return (
    <div class="lab-compare" data-name="lab-run-compare">
      <div class="lab-table__bar">
        <Button size={28} tone="secondary" onClick={() => props.onBack()}>
          <span>Back to the runs</span>
        </Button>
      </div>
      <div class="lab-compare__body">
        <section class="lab-compare__col">
          <table class="lab-compare__metrics">
            <thead>
              <tr>
                <th />
                <th>
                  <span class="lab-compare__swatch is-a" />
                  <span data-no-translate>{props.a.name}</span>
                  <span class="lab-runs__sub ot-value">{formatted(keptText(props.a.at))}</span>
                </th>
                <th>
                  <span class="lab-compare__swatch is-b" />
                  <span data-no-translate>{props.b.name}</span>
                  <span class="lab-runs__sub ot-value">{formatted(keptText(props.b.at))}</span>
                </th>
                <th>Change</th>
              </tr>
            </thead>
            <tbody>
              <For each={METRIC_ROWS}>
                {(row) => (
                  <tr>
                    <th>{translate(row.label)}</th>
                    <td class="ot-value">{formatted(value(props.a, row))}</td>
                    <td class="ot-value">{formatted(value(props.b, row))}</td>
                    <td class="ot-value" classList={{ "is-up": change(row).dir > 0, "is-down": change(row).dir < 0 }}>
                      {formatted(change(row).text)}
                    </td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
          <Show when={props.a.split && props.b.split ? ([props.a.split, props.b.split] as const) : null}>
            {(s) => (
              <table class="lab-compare__metrics" data-name="lab-compare-split">
                <thead>
                  <tr>
                    <th />
                    <th>
                      <span class="lab-compare__swatch is-a" />
                      <span>In sample</span>
                    </th>
                    <th>
                      <span class="lab-compare__swatch is-a" />
                      <span>Out of sample</span>
                    </th>
                    <th>
                      <span class="lab-compare__swatch is-b" />
                      <span>In sample</span>
                    </th>
                    <th>
                      <span class="lab-compare__swatch is-b" />
                      <span>Out of sample</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <For each={SPLIT_ROWS}>
                    {(row) => (
                      <tr>
                        <th>{translate(row.label)}</th>
                        <td class="ot-value">{formatted(value(props.a, row, s()[0].in))}</td>
                        <td class="ot-value">{formatted(value(props.a, row, s()[0].out))}</td>
                        <td class="ot-value">{formatted(value(props.b, row, s()[1].in))}</td>
                        <td class="ot-value">{formatted(value(props.b, row, s()[1].out))}</td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            )}
          </Show>
          <Show when={curves()}>
            {(c) => (
              <figure class="lab-compare__equity" aria-label="Equity">
                <svg viewBox="0 0 1000 200" preserveAspectRatio="none">
                  <polyline class="is-a" points={c().a} />
                  <polyline class="is-b" points={c().b} />
                </svg>
                <figcaption class="ot-value">
                  {formatted(moneyText(c().min, props.b.currency))} – {formatted(moneyText(c().max, props.b.currency))}
                </figcaption>
              </figure>
            )}
          </Show>
        </section>
        <section class="lab-compare__col">
          <h3 class="lab-compare__title">Setup</h3>
          <Show when={setup().length} fallback={<div class="lab-panel__empty">Same symbol, interval, data and inputs.</div>}>
            <table class="lab-compare__metrics">
              <tbody>
                <For each={setup()}>
                  {([what, x, y]) => (
                    <tr>
                      <th data-no-translate>{what}</th>
                      <td class="ot-value" data-no-translate>{x}</td>
                      <td class="ot-value" data-no-translate>{y}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
          </Show>
          <h3 class="lab-compare__title">Code</h3>
          <Show when={code()} fallback={<div class="lab-panel__empty">The code of a built-in strategy is not kept.</div>}>
            {(lines) => (
              <Show when={lines().length} fallback={<div class="lab-panel__empty">Same code.</div>}>
                <pre class="lab-diff" data-no-translate>
                  <For each={lines()}>
                    {(l) => (
                      <div class={`lab-diff__line is-${l.kind}`}>
                        <span class="lab-diff__num">{l.kind === "gap" ? "…" : (l.kind === "added" ? l.b : l.a) ?? ""}</span>
                        <span class="lab-diff__mark">{l.kind === "removed" ? "-" : l.kind === "added" ? "+" : " "}</span>
                        <span>{l.text}</span>
                      </div>
                    )}
                  </For>
                </pre>
              </Show>
            )}
          </Show>
        </section>
      </div>
    </div>
  );
}
