/*
 * Script Lab's Tests tab, symbol list (#445): pick a strategy of the Lab chart and a list of symbols (typed, or a
 * watchlist's), run it on each with the chart's inputs, properties, interval and test data, and read the results side
 * by side (symbol-runs.ts). A row's symbol opens on the Lab chart.
 */
import { For, Show, createMemo, createSignal } from "solid-js";
import { Icon } from "../../components/Icon";
import { Tooltip } from "../../components/Tooltip";
import { labEpoch, labProbe } from "../../data/script-lab";
import { listItems, isSectionId, watchlistStore } from "../../data/watchlist-store";
import { numberText } from "../../i18n/format";
import { formatted, translatePlural, translateWith } from "../../i18n/translator";
import { tickerOf } from "../../data/symbol-name";
import type { LabRunMetrics } from "../../data/lab-runs";
import { batchSummary, parseSymbols, runSymbolList, stopSymbolRuns, symbolBatch, symbolLimit, type SymbolRow } from "./symbol-runs";
import { moneyText, percentText, rangeText, ratioText } from "./run-format";

type Props = {
  /** The Lab chart (its pane id). */
  labChart: string;
  /** Show a symbol on the Lab chart. */
  onSymbol: (symbol: string) => void;
};

type SortKey = "symbol" | keyof LabRunMetrics | "out";

export function SymbolRunsView(props: Props) {
  const probe = () => labProbe(props.labChart);
  const strategies = createMemo(() => {
    labEpoch();
    return probe()?.strategies() ?? [];
  });
  const [picked, setPicked] = createSignal<string | null>(null);
  const strategy = () => strategies().find((s) => s.id === picked()) ?? strategies()[0] ?? null;
  const [text, setText] = createSignal("");
  const [sort, setSort] = createSignal<{ key: SortKey; desc: boolean }>({ key: "netProfitPercent", desc: true });
  const [notice, setNotice] = createSignal<string | null>(null);

  const fromList = (id: string) => {
    const l = watchlistStore.lists().find((x) => x.id === id);
    if (l) setText(listItems(l).filter((x) => !isSectionId(x)).join(", "));
  };
  const run = () => {
    const s = strategy();
    const setup = probe()?.setup();
    if (!s || !setup) return;
    const symbols = parseSymbols(text());
    const limit = symbolLimit(setup.interval);
    setNotice(symbols.length > limit ? translateWith("The first {0} symbols run (at most {0} on this interval).", limit) : null);
    if (!symbols.length) return;
    void runSymbolList(s.id, s.name, s.inputs, setup, symbols.slice(0, limit));
  };

  const rows = createMemo(() => {
    const b = symbolBatch();
    if (!b) return [];
    const { key, desc } = sort();
    const value = (r: SymbolRow): number | string | null => {
      if (key === "symbol") return r.symbol;
      if (key === "out") return r.split?.out.netProfitPercent ?? null;
      return (r.metrics?.[key] as number | null | undefined) ?? null;
    };
    return [...b.rows].sort((x, y) => {
      const a = value(x);
      const c = value(y);
      if (a === null || (typeof a === "number" && !Number.isFinite(a))) return 1;
      if (c === null || (typeof c === "number" && !Number.isFinite(c))) return -1;
      const d = typeof a === "string" ? a.localeCompare(c as string) : a - (c as number);
      return desc ? -d : d;
    });
  });
  const summary = createMemo(() => batchSummary(symbolBatch()?.rows ?? []));
  const header = (key: SortKey, label: string) => (
    <span
      class="lab-sort"
      classList={{ "is-sorted": sort().key === key }}
      title={label}
      role="button"
      onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== "symbol" && key !== "maxDrawdown" && key !== "maxDrawdownPercent" }))}
    >
      {label}
    </span>
  );

  return (
    <div class="lab-table" data-name="lab-symbol-runs">
      <div class="lab-table__bar">
        <select class="lab-select" aria-label="Strategy" value={strategy()?.id ?? ""} onChange={(e) => setPicked(e.currentTarget.value)} disabled={!strategies().length}>
          <For each={strategies()} fallback={<option value="">No strategy on the chart</option>}>
            {(s) => (
              <option value={s.id} data-no-translate>
                {s.name}
              </option>
            )}
          </For>
        </select>
        <input
          class="lab-table__search lab-symbols__input"
          type="text"
          placeholder="Symbols: AAPL, MSFT, NVDA"
          aria-label="Symbols"
          value={text()}
          onInput={(e) => setText(e.currentTarget.value)}
          onKeyDown={(e) => e.key === "Enter" && run()}
        />
        <select
          class="lab-select"
          aria-label="Symbols of a watchlist"
          value=""
          onChange={(e) => {
            fromList(e.currentTarget.value);
            e.currentTarget.value = "";
          }}
        >
          <option value="">From a watchlist…</option>
          <For each={watchlistStore.shownLists()}>
            {(l) => (
              <option value={l.id} data-no-translate>
                {l.name}
              </option>
            )}
          </For>
        </select>
        <Show
          when={symbolBatch()?.running}
          fallback={
            <button type="button" class="lab-button lab-button--primary" data-i18n-sense="action" disabled={!strategy() || !parseSymbols(text()).length} onClick={run}>
              Run
            </button>
          }
        >
          <button type="button" class="lab-button" data-i18n-sense="action" onClick={stopSymbolRuns}>
            Stop
          </button>
        </Show>
        <Show when={symbolBatch()}>
          {(b) => (
            <span class="lab-table__note ot-value">
              {formatted(
                translateWith(
                  "{0} of {1} done",
                  numberText(b().rows.filter((r) => r.state === "done" || r.state === "error").length),
                  numberText(b().rows.length),
                ),
              )}
            </span>
          )}
        </Show>
      </div>
      <div class="lab-table__note lab-tests__note">
        <Show when={notice()}>
          {(n) => <span class="lab-tests__warn">{formatted(n())}</span>}
        </Show>
        <Show when={symbolBatch()} fallback={<span>Each symbol runs with the chart's inputs, properties, interval and test data.</span>}>
          {(b) => (
            <span>
              <span data-no-translate>
                {b().name} · {b().interval}
              </span>{" "}
              · <span class="ot-value">{formatted(rangeText({ range: { from: b().range.from * 1000, to: b().range.to * 1000 } }))}</span> ·{" "}
              {formatted(
                translateWith(
                  "profitable on {0} of {1}, average net profit {2}",
                  numberText(summary().profitable),
                  translatePlural(summary().done, { one: "{0} symbol", other: "{0} symbols" }),
                  percentText(summary().avgNetPercent),
                ),
              )}
            </span>
          )}
        </Show>
        <Show when={probe()?.setup()?.transformed}>
          <span class="lab-tests__warn">The other symbols run on candles, not on the chart's bar type.</span>
        </Show>
      </div>
      <Show when={symbolBatch()} fallback={<div class="lab-panel__empty">Type symbols or pick a watchlist, then Run.</div>}>
        {(b) => (
          <>
            <div class="lab-table__head lab-symbols__grid" classList={{ "has-split": b().split != null }} role="row">
              {header("symbol", "Symbol")}
              {header("netProfit", "Net profit")}
              {header("trades", "Total trades")}
              {header("percentProfitable", "Percent profitable")}
              {header("profitFactor", "Profit factor")}
              {header("maxDrawdown", "Max drawdown")}
              {header("sharpe", "Sharpe ratio")}
              <Show when={b().split != null}>{header("out", "Out of sample")}</Show>
              <span />
            </div>
            <div class="lab-table__scroll">
              <For each={rows()}>
                {(r) => (
                  <div class="lab-table__row is-static lab-symbols__grid" classList={{ "has-split": b().split != null }} role="row">
                    <span data-no-translate>{tickerOf(r.symbol)}</span>
                    <Show
                      when={r.metrics}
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
                          <span class="ot-value">{formatted(percentText(m().percentProfitable))}</span>
                          <span class="ot-value">{formatted(ratioText(m().profitFactor))}</span>
                          <span class="ot-value">
                            {formatted(moneyText(m().maxDrawdown, r.currency ?? ""))}
                            <span class="lab-runs__sub">{formatted(percentText(m().maxDrawdownPercent))}</span>
                          </span>
                          <span class="ot-value">{formatted(ratioText(m().sharpe))}</span>
                          <Show when={b().split != null}>
                            <span class="ot-value" classList={{ "is-up": (r.split?.out.netProfit ?? 0) > 0, "is-down": (r.split?.out.netProfit ?? 0) < 0 }}>
                              {formatted(percentText(r.split?.out.netProfitPercent ?? null))}
                            </span>
                          </Show>
                        </>
                      )}
                    </Show>
                    <span class="lab-runs__actions">
                      <Tooltip text="Show on the chart" side="top">
                        <button type="button" class="lab-icon-btn" aria-label="Show on the chart" onClick={() => props.onSymbol(r.symbol)}>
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
