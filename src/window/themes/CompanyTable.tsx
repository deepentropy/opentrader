/*
 * The companies of the group picked: weight in the group ("purity"), today's price and change from the screener's
 * table, float and traded value from the themes, and the micro-tags the business is made of. Any column orders the
 * list. Only the rows in view are drawn: with no group picked the list is every company.
 */
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from "solid-js";
import type { SortDir, ThemeGroup, Themes, ThemeStock } from "../../data/themes";
import { translatePlural } from "../../i18n/translator";
import { numberText } from "../../i18n/format";
import type { SortKey } from "./themes-prefs";
import type { ThemeQuote } from "./theme-quotes";
import { amountText, changeText, millionsText, moveClass, priceText, rangeText, shareText } from "./themes-format";

export type CompanyRow = { stock: ThemeStock; purity: number };

/** Height of a row and of the header, CSS pixels (styles/themes.css). */
export const ROW_H = 32;
const HEAD_H = 32;
const OVERSCAN = 8;
/** Micro-tags named in a row. */
const NAMED = 3;

type Column = { key: SortKey; label: string; hint?: string; numeric?: boolean };

const COLUMNS: readonly Column[] = [
  { key: "ticker", label: "Ticker" },
  { key: "name", label: "Company" },
  { key: "purity", label: "Purity", numeric: true },
  { key: "last", label: "Last", numeric: true },
  { key: "change", label: "Chg %", hint: "Today's change", numeric: true },
  { key: "cap", label: "Mkt cap", hint: "Market capitalisation", numeric: true },
  { key: "float", label: "Float", hint: "Free float, in shares", numeric: true },
  { key: "adv", label: "ADV", hint: "Average traded value over 20 sessions, in dollars", numeric: true },
  { key: "adr", label: "ADR %", hint: "Average daily range over 20 sessions", numeric: true },
];

type Props = {
  themes: Themes;
  /** In the order shown. */
  rows: CompanyRow[];
  group: ThemeGroup | undefined;
  sort: { key: SortKey; dir: SortDir };
  onSort: (sort: { key: SortKey; dir: SortDir }) => void;
  /** Ticker of the company whose detail is shown. */
  selected: string | undefined;
  /** The companies a search finds, marked in a group's list. */
  marked: Set<string> | undefined;
  quoteOf: (ticker: string) => ThemeQuote | undefined;
  onPick: (ticker: string) => void;
  onOpenChart: (ticker: string) => void;
};

/** What the weight column measures, by the group shown. */
function purityHint(group: ThemeGroup | undefined): string {
  if (!group) return "Share of the business in its main subtheme";
  if (group.kind === "price") return "Share of the business in the subthemes of the price theme";
  return "Share of the business in this group";
}

export function CompanyTable(props: Props) {
  let scroller!: HTMLDivElement;
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewH, setViewH] = createSignal(600);

  onMount(() => {
    const sized = new ResizeObserver(() => setViewH(scroller.clientHeight));
    sized.observe(scroller);
    onCleanup(() => sized.disconnect());
  });
  // Another group or another order: from the top.
  createEffect(
    on(
      () => [props.group?.id, props.sort.key, props.sort.dir],
      () => {
        scroller.scrollTop = 0;
        setScrollTop(0);
      },
      { defer: true },
    ),
  );

  const indices = createMemo(() => {
    const first = Math.max(0, Math.floor(scrollTop() / ROW_H) - OVERSCAN);
    const last = Math.min(props.rows.length - 1, Math.ceil((scrollTop() + viewH() - HEAD_H) / ROW_H) + OVERSCAN);
    const out: number[] = [];
    for (let i = first; i <= last; i++) out.push(i);
    return out;
  });
  const sortBy = (c: Column) => {
    const same = props.sort.key === c.key;
    // Numbers open largest first, names from A.
    props.onSort({ key: c.key, dir: same ? (props.sort.dir === "asc" ? "desc" : "asc") : c.numeric ? "desc" : "asc" });
  };
  const microName = (id: string) => props.themes.groups.get(id)?.name ?? id;
  /** The arrow keys walk the list, Enter opens the company's chart. */
  const onKey = (e: KeyboardEvent) => {
    const at = props.rows.findIndex((r) => r.stock.ticker === props.selected);
    if (e.key === "Enter" && at >= 0) return props.onOpenChart(props.rows[at].stock.ticker);
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (!step || props.rows.length === 0) return;
    e.preventDefault();
    const next = Math.max(0, Math.min(props.rows.length - 1, at + step));
    props.onPick(props.rows[next].stock.ticker);
    const top = next * ROW_H;
    const room = scroller.clientHeight - HEAD_H;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (top + ROW_H > scroller.scrollTop + room) scroller.scrollTop = top + ROW_H - room;
  };

  return (
    <div class="themes-companies">
      <div class="themes-companies-caption">
        <Show when={props.group} fallback={<span class="themes-companies-title">Companies</span>}>
          {(g) => (
            <span class="themes-companies-title" data-no-translate>
              {g().name}
            </span>
          )}
        </Show>
        <span class="themes-companies-count">{translatePlural(props.rows.length, { one: "{0} company", other: "{0} companies" }, numberText(props.rows.length))}</span>
      </div>
      <div class="themes-table" ref={scroller} tabIndex={0} onScroll={() => setScrollTop(scroller.scrollTop)} onKeyDown={onKey}>
        <div class="themes-table-head themes-table-row">
          <For each={COLUMNS}>
            {(c) => (
              <button
                type="button"
                class="themes-th"
                classList={{ "is-numeric": !!c.numeric, "is-sorted": props.sort.key === c.key }}
                title={c.key === "purity" ? purityHint(props.group) : c.hint}
                onClick={() => sortBy(c)}
              >
                <span>{c.label}</span>
                <Show when={props.sort.key === c.key}>
                  <span class="themes-th-arrow" data-no-translate>
                    {props.sort.dir === "asc" ? "▲" : "▼"}
                  </span>
                </Show>
              </button>
            )}
          </For>
          <span class="themes-th themes-th--plain">Subthemes</span>
        </div>
        <div class="themes-table-body" style={{ height: `${props.rows.length * ROW_H}px` }}>
          <For each={indices()}>
            {(i) => {
              const row = () => props.rows[i];
              const quote = () => (row() ? props.quoteOf(row()!.stock.ticker) : undefined);
              return (
                <Show when={row()}>
                  {(r) => (
                    <div
                      class="themes-table-row themes-tr"
                      classList={{ "is-selected": props.selected === r().stock.ticker, "is-marked": !!props.marked?.has(r().stock.ticker) }}
                      style={{ transform: `translateY(${i * ROW_H}px)` }}
                      onClick={() => props.onPick(r().stock.ticker)}
                      onDblClick={() => props.onOpenChart(r().stock.ticker)}
                    >
                      <span class="themes-td themes-td--ticker" data-no-translate>
                        {r().stock.ticker}
                      </span>
                      <span class="themes-td themes-td--name" data-no-translate title={r().stock.industry ? `${r().stock.name} · ${r().stock.industry}` : r().stock.name}>
                        {r().stock.name}
                      </span>
                      <span class="themes-td themes-td--purity">
                        <span class="themes-bar">
                          <span class="themes-bar-fill" style={{ width: `${Math.min(100, r().purity * 100)}%` }} />
                        </span>
                        <span class="ot-value">{shareText(r().purity)}</span>
                      </span>
                      <span class="themes-td is-numeric ot-value">{priceText(quote()?.last ?? r().stock.price)}</span>
                      <span class={`themes-td is-numeric ot-value ${moveClass(quote()?.change)}`}>{changeText(quote()?.change)}</span>
                      <span class="themes-td is-numeric ot-value">{amountText(quote()?.cap)}</span>
                      <span class="themes-td is-numeric ot-value">{millionsText(r().stock.float)}</span>
                      <span class="themes-td is-numeric ot-value">{millionsText(r().stock.adv)}</span>
                      <span class="themes-td is-numeric ot-value">{rangeText(r().stock.adr)}</span>
                      <span class="themes-td themes-td--micros">
                        <Show when={props.group?.kind === "price" && r().stock.attached}>
                          <span class="themes-badge themes-badge--attached" title="None of its subthemes is in the price theme: its price moves with it">
                            attached by price
                          </span>
                        </Show>
                        <For each={r().stock.micros.slice(0, NAMED)}>
                          {([id, share]) => (
                            <span class="themes-chip" data-no-translate title={microName(id)}>
                              <span class="themes-chip-name">{microName(id)}</span>
                              <span class="themes-chip-share ot-value">{shareText(share)}</span>
                            </span>
                          )}
                        </For>
                      </span>
                    </div>
                  )}
                </Show>
              );
            }}
          </For>
        </div>
        <Show when={props.rows.length === 0}>
          <div class="themes-hint">No company here under the filters.</div>
        </Show>
      </div>
    </div>
  );
}
