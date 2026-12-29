/*
 * A quote list window: level 1 of several symbols, one per row. A click on a row sends its symbol to the windows of
 * the list's colour; a double click opens it on a chart tab. The list's own rows are dragged to another place (in a
 * sorted list, the move ends the sort: the order on screen becomes the list's). Rows of a watchlist are not removed or
 * moved here.
 *
 * A watchlist's sections are kept: each starts with its title row, which folds it (here only, starting as the
 * watchlist has them); a sort orders the rows inside each section.
 */
import { For, Show, createEffect, createMemo, createSignal, on } from "solid-js";
import { quoteFor } from "../../data/quotes";
import { level1For } from "../../data/level1";
import { tickerOf } from "../../data/symbol-name";
import { Icon } from "../../components/Icon";
import { Tooltip } from "../../components/Tooltip";
import { moveClass, priceText, signedPercentText } from "../../i18n/format";
import { changeText, sizeText, volumeText } from "./desk-format";

type ColumnId = "symbol" | "last" | "change" | "percent" | "bid" | "bidSize" | "bidExchange" | "ask" | "askSize" | "askExchange" | "volume";

const COLUMNS: { id: ColumnId; title: string }[] = [
  { id: "symbol", title: "Symbol" },
  { id: "last", title: "Last" },
  { id: "change", title: "Chg" },
  { id: "percent", title: "Chg%" },
  { id: "bid", title: "Bid" },
  { id: "bidSize", title: "Bid size" },
  { id: "bidExchange", title: "Bid exch." },
  { id: "ask", title: "Ask" },
  { id: "askSize", title: "Ask size" },
  { id: "askExchange", title: "Ask exch." },
  { id: "volume", title: "Volume" },
];

/** A row's value in a column, for sorting (null: none yet, sorted last). */
function valueOf(symbol: string, col: ColumnId): number | string | null {
  const q = quoteFor(symbol);
  const l1 = level1For(symbol);
  switch (col) {
    case "symbol":
      return tickerOf(symbol);
    case "last":
      return q?.last ?? null;
    case "change":
      return q?.change ?? null;
    case "percent":
      return q?.changePercent ?? null;
    case "bid":
      return l1?.bid ?? null;
    case "bidSize":
      return l1?.bidSize ?? null;
    case "ask":
      return l1?.ask ?? null;
    case "askSize":
      return l1?.askSize ?? null;
    case "bidExchange":
      return l1?.bidExchange ?? null;
    case "askExchange":
      return l1?.askExchange ?? null;
    case "volume":
      return q?.volume ?? null;
  }
}

/** Rows under a section title (`name` null: the rows before the first section, or a list's own rows). */
export type ListSection = { name: string | null; symbols: readonly string[] };

export function ListWindow(props: {
  sections: readonly ListSection[];
  /** What the rows come from (a watchlist's id, "" for the own rows): another source folds its sections anew. */
  source: string;
  /** The sections folded when the source is picked. */
  folded?: readonly string[];
  /** The rows are a watchlist's: no remove button. */
  readOnly?: boolean;
  /** The symbol the list's colour shows: its row is marked. */
  current: string | undefined;
  onPick: (symbol: string) => void;
  onOpenChart: (symbol: string) => void;
  onRemove: (symbol: string) => void;
  /** The own rows dragged into a new order. */
  onReorder: (order: string[]) => void;
}) {
  // A click on a header sorts by it, a second one the other way, a third one puts the rows back in their order.
  const [sort, setSort] = createSignal<{ col: ColumnId; dir: 1 | -1 } | null>(null);
  const sorted = (symbols: readonly string[]) => {
    const s = sort();
    if (!s) return [...symbols];
    return [...symbols].sort((a, b) => {
      const [x, y] = [valueOf(a, s.col), valueOf(b, s.col)];
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      return (typeof x === "string" ? x.localeCompare(y as string) : x - (y as number)) * s.dir;
    });
  };
  const [folded, setFolded] = createSignal<ReadonlySet<string>>(new Set());
  createEffect(on(() => props.source, () => setFolded(new Set(props.folded ?? []))));
  const toggleFold = (name: string) =>
    setFolded((cur) => {
      const next = new Set(cur);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  /** One object per row, kept for the window's life: a sort or a quote moves its line instead of drawing a new one (a
   *  line drawn anew under a drag would end it). */
  const kept = new Map<string, { section: string } | { symbol: string }>();
  const rowOf = <T extends { section: string } | { symbol: string }>(key: string, make: () => T): T => {
    const had = kept.get(key);
    if (had) return had as T;
    const made = make();
    kept.set(key, made);
    return made;
  };
  /** The table's rows: each section's title (when it has a name), then its rows unless it is folded. */
  const rows = createMemo(() =>
    props.sections.flatMap((sec): ({ section: string } | { symbol: string })[] => [
      ...(sec.name !== null ? [rowOf(`s:${sec.name}`, () => ({ section: sec.name! }))] : []),
      ...(sec.name !== null && folded().has(sec.name) ? [] : sorted(sec.symbols).map((symbol) => rowOf(`r:${sec.name ?? ""}:${symbol}`, () => ({ symbol })))),
    ]),
  );
  const count = () => props.sections.reduce((n, sec) => n + sec.symbols.length, 0);
  const nextSort = (col: ColumnId) =>
    setSort((s) => (s?.col !== col ? { col, dir: col === "symbol" ? 1 : -1 } : s.dir === (col === "symbol" ? 1 : -1) ? { col, dir: s.dir === 1 ? -1 : 1 } : null));

  // Drag and drop of the own rows: the row in flight, and the row it would land before or after.
  const [dragged, setDragged] = createSignal<string | null>(null);
  const [dropAt, setDropAt] = createSignal<{ symbol: string; after: boolean } | null>(null);
  const endDrag = () => {
    setDragged(null);
    setDropAt(null);
  };
  const drop = () => {
    const [from, at] = [dragged(), dropAt()];
    endDrag();
    if (!from || !at || at.symbol === from) return;
    const order = sorted(props.sections.flatMap((sec) => sec.symbols)).filter((x) => x !== from);
    order.splice(order.indexOf(at.symbol) + (at.after ? 1 : 0), 0, from);
    setSort(null);
    props.onReorder(order);
  };

  return (
    <div class="desk-list">
      <Show
        when={count() || props.sections.some((sec) => sec.name !== null)}
        fallback={<div class="desk-empty">{props.readOnly ? "This watchlist is empty" : "Add symbols with the + button, or type a ticker"}</div>}
      >
        <table class="desk-list-table">
          <thead>
            <tr>
              <For each={COLUMNS}>
                {(c) => (
                  <th classList={{ "is-text": c.id === "symbol" || c.id === "bidExchange" || c.id === "askExchange", "is-sorted": sort()?.col === c.id }} onClick={() => nextSort(c.id)}>
                    {c.title}
                    <Show when={sort()?.col === c.id}>
                      <span class="desk-list-sort" aria-hidden="true">{sort()!.dir === 1 ? "▲" : "▼"}</span>
                    </Show>
                  </th>
                )}
              </For>
              <th class="desk-list-remove-head" />
            </tr>
          </thead>
          <tbody>
            <For each={rows()}>
              {(row) => {
                if ("section" in row) {
                  const open = () => !folded().has(row.section);
                  return (
                    <tr class="desk-list-section" classList={{ "is-folded": !open() }} aria-expanded={open()} onClick={() => toggleFold(row.section)}>
                      <td colSpan={COLUMNS.length + 1}>
                        <Icon name="glyph-caret-down-fill-12" size={12} class="desk-list-section-caret" />
                        <span data-no-translate>{row.section}</span>
                      </td>
                    </tr>
                  );
                }
                const symbol = row.symbol;
                const q = () => quoteFor(symbol);
                const l1 = () => level1For(symbol);
                return (
                  <tr
                    classList={{
                      "is-current": props.current?.toUpperCase() === symbol.toUpperCase(),
                      "is-dragged": dragged() === symbol,
                      "is-drop-before": dropAt()?.symbol === symbol && !dropAt()!.after,
                      "is-drop-after": dropAt()?.symbol === symbol && dropAt()!.after,
                    }}
                    draggable={!props.readOnly}
                    onDragStart={(e) => {
                      setDragged(symbol);
                      e.dataTransfer?.setData("text/plain", symbol);
                      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
                    }}
                    onDragOver={(e) => {
                      if (!dragged()) return;
                      e.preventDefault();
                      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
                      const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
                      const after = e.clientY > box.top + box.height / 2;
                      if (dropAt()?.symbol !== symbol || dropAt()!.after !== after) setDropAt({ symbol, after });
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      drop();
                    }}
                    onDragEnd={endDrag}
                    onClick={() => props.onPick(symbol)}
                    onDblClick={() => props.onOpenChart(symbol)}
                  >
                    <td class="is-text" data-no-translate>{tickerOf(symbol)}</td>
                    <td class="ot-value">{priceText(q()?.last)}</td>
                    <td class={`ot-value ${moveClass(q()?.change)}`}>{changeText(q()?.change)}</td>
                    <td class={`ot-value ${moveClass(q()?.changePercent)}`}>{signedPercentText(q()?.changePercent)}</td>
                    <td class="ot-value is-bid">{priceText(l1()?.bid)}</td>
                    <td class="ot-value">{sizeText(l1()?.bidSize)}</td>
                    <td class="is-text desk-list-exchange" data-no-translate>{l1()?.bidExchange ?? ""}</td>
                    <td class="ot-value is-ask">{priceText(l1()?.ask)}</td>
                    <td class="ot-value">{sizeText(l1()?.askSize)}</td>
                    <td class="is-text desk-list-exchange" data-no-translate>{l1()?.askExchange ?? ""}</td>
                    <td class="ot-value">{volumeText(q()?.volume)}</td>
                    <td class="desk-list-remove">
                      <Show when={!props.readOnly}>
                        <Tooltip text="Remove from the list" side="top">
                          <button
                            type="button"
                            aria-label="Remove from the list"
                            onClick={(e) => {
                              e.stopPropagation();
                              props.onRemove(symbol);
                            }}
                          >
                            <Icon name="desk-close" size={14} />
                          </button>
                        </Tooltip>
                      </Show>
                    </td>
                  </tr>
                );
              }}
            </For>
          </tbody>
        </table>
      </Show>
    </div>
  );
}
