/*
 * A quote list window: level 1 of several symbols, one per row. A click on a row sends its symbol to the windows of
 * the list's colour; a double click opens it on a chart tab. Rows of a watchlist are not removed here.
 */
import { For, Show, createMemo, createSignal } from "solid-js";
import { quoteFor } from "../../data/quotes";
import { level1For } from "../../data/level1";
import { tickerOf } from "../../data/symbol-name";
import { Icon } from "../../components/Icon";
import { changeText, moveClass, percentText, priceText, sizeText, volumeText } from "./desk-format";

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

export function ListWindow(props: {
  symbols: readonly string[];
  /** The rows are a watchlist's: no remove button. */
  readOnly?: boolean;
  /** The symbol the list's colour shows: its row is marked. */
  current: string | undefined;
  onPick: (symbol: string) => void;
  onOpenChart: (symbol: string) => void;
  onRemove: (symbol: string) => void;
}) {
  // A click on a header sorts by it, a second one the other way, a third one puts the rows back in their order.
  const [sort, setSort] = createSignal<{ col: ColumnId; dir: 1 | -1 } | null>(null);
  const rows = createMemo(() => {
    const s = sort();
    if (!s) return [...props.symbols];
    return [...props.symbols].sort((a, b) => {
      const [x, y] = [valueOf(a, s.col), valueOf(b, s.col)];
      if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
      return (typeof x === "string" ? x.localeCompare(y as string) : x - (y as number)) * s.dir;
    });
  });
  const nextSort = (col: ColumnId) =>
    setSort((s) => (s?.col !== col ? { col, dir: col === "symbol" ? 1 : -1 } : s.dir === (col === "symbol" ? 1 : -1) ? { col, dir: s.dir === 1 ? -1 : 1 } : null));

  return (
    <div class="desk-list">
      <Show
        when={props.symbols.length}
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
              {(symbol) => {
                const q = () => quoteFor(symbol);
                const l1 = () => level1For(symbol);
                return (
                  <tr
                    classList={{ "is-current": props.current?.toUpperCase() === symbol.toUpperCase() }}
                    onClick={() => props.onPick(symbol)}
                    onDblClick={() => props.onOpenChart(symbol)}
                  >
                    <td class="is-text" data-no-translate>{tickerOf(symbol)}</td>
                    <td class="ot-value">{priceText(q()?.last)}</td>
                    <td class={`ot-value ${moveClass(q()?.change)}`}>{changeText(q()?.change)}</td>
                    <td class={`ot-value ${moveClass(q()?.changePercent)}`}>{percentText(q()?.changePercent)}</td>
                    <td class="ot-value is-bid">{priceText(l1()?.bid)}</td>
                    <td class="ot-value">{sizeText(l1()?.bidSize)}</td>
                    <td class="is-text desk-list-exchange" data-no-translate>{l1()?.bidExchange ?? ""}</td>
                    <td class="ot-value is-ask">{priceText(l1()?.ask)}</td>
                    <td class="ot-value">{sizeText(l1()?.askSize)}</td>
                    <td class="is-text desk-list-exchange" data-no-translate>{l1()?.askExchange ?? ""}</td>
                    <td class="ot-value">{volumeText(q()?.volume)}</td>
                    <td class="desk-list-remove">
                      <Show when={!props.readOnly}>
                        <button
                          type="button"
                          title="Remove from the list"
                          aria-label="Remove from the list"
                          onClick={(e) => {
                            e.stopPropagation();
                            props.onRemove(symbol);
                          }}
                        >
                          <Icon name="desk-close" size={14} />
                        </button>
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
