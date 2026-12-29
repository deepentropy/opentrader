/*
 * What the screener's two tables are made of alike: the live table (ScreenerTable) and the script screener's results
 * (ScriptScreener). Both are one table of fixed 41 px rows of which only those in view are made, with a Symbol column,
 * one column per value, and a last column that holds the columns button and takes the width left over.
 *
 * Shared here: the table itself (widths, header row, spacer rows), the rows in view, a column's header cell, the
 * columns button, a row (its symbol cell and the filler cell), the row's flag and logo letter, and the two sort rows
 * of a header's menu.
 *
 * Kept by each table, because they are not the same thing:
 * - the Symbol header: the live table's has a sort arrow, the script screener's opens a menu and a search;
 * - the sort arrow: a button that sorts at once in the live table (shown on every column), a mark on the sorted
 *   column in the script screener, which sorts from the header's menu only;
 * - the column widths: grown from the cells on screen in the live table, one fixed width in the script screener;
 * - the rows: the live table makes them by position (a row not received yet is a skeleton), the script screener by
 *   scanned row; and the cells (units, ratings, patterns against a plot's colour and "bars ago");
 * - the rest of a header's menu: the live table moves a column both ways and edits its parameters.
 */
import { For, Show, type JSX } from "solid-js";
import { Icon } from "../../components/Icon";
import { PopItem } from "../../components/PopoverMenu";
import { createRowWindow, type RowRange, type RowWindow } from "../../components/row-window";
import { FLAG_HEX, type FlagColor } from "../../data/watchlist";

export const ROW_H = 41;
const OVERSCAN = 8;
const SETUP_W = 45;

/** The rows in view of a table of `count` rows. `headHeight`: the header's, when the rows under it are not counted
 *  as in view (the live table). */
export function tableRows(count: () => number, more: { headHeight?: number; onResize?: () => void } = {}): RowWindow {
  return createRowWindow({ count, rowHeight: ROW_H, overscan: OVERSCAN, overscanAfter: OVERSCAN + 1, firstHeight: 600, ...more });
}

/** The table: `head` is the Symbol header and the columns' ones, `setup` the columns button, the children the rows
 *  of `range` out of `count`. */
export function TableFrame<C>(props: {
  classList?: Record<string, boolean>;
  symbolWidth: number;
  columns: C[];
  columnWidth: (c: C) => number;
  head: JSX.Element;
  setup: JSX.Element;
  range: RowRange;
  count: number;
  children: JSX.Element;
}) {
  const width = () => props.symbolWidth + props.columns.reduce((a, c) => a + props.columnWidth(c), 0) + SETUP_W;
  return (
    <table class="scr-table" classList={props.classList} style={{ width: `max(${width()}px, 100%)` }}>
      <colgroup>
        <col style={{ width: `${props.symbolWidth}px` }} />
        <For each={props.columns}>{(c) => <col style={{ width: `${props.columnWidth(c)}px` }} />}</For>
        {/* Last column takes the width left over (the reference app table fills the panel). */}
        <col />
      </colgroup>
      <thead>
        <tr>
          {props.head}
          <th class="scr-th scr-th-setup">{props.setup}</th>
        </tr>
      </thead>
      <tbody>
        <tr class="scr-spacer" style={{ height: `${props.range.first * ROW_H}px` }} />
        {props.children}
        <tr class="scr-spacer" style={{ height: `${Math.max(0, props.count - props.range.end) * ROW_H}px` }} />
      </tbody>
    </table>
  );
}

/** The button of the last header cell: it opens the list of columns. */
export function SetupButton(props: {
  ref: (el: HTMLButtonElement) => void;
  open: boolean;
  title: string;
  icon: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      ref={props.ref}
      type="button"
      class="scr-setup-btn"
      classList={{ "is-open": props.open }}
      title={props.title}
      aria-label={props.title}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      <Icon name={props.icon} size={28} />
    </button>
  );
}

/** A column's header cell. `arrow`: its sort arrow, on the side the text does not start from. */
export function ColumnHead(props: {
  right: boolean;
  sorted: boolean;
  menuOpen: boolean;
  field?: string;
  /** The full name, on hover. */
  hint: string;
  title: string;
  /** The second line: the column's parameters. */
  lower?: string;
  arrow: JSX.Element;
  onMenu: (el: HTMLTableCellElement) => void;
  /** A right click opens the menu too. */
  menuOnRightClick?: boolean;
}) {
  return (
    <th
      class="scr-th"
      classList={{ "is-right": props.right, "is-sorted": props.sorted, "is-menu": props.menuOpen }}
      data-field={props.field}
      onClick={(e) => props.onMenu(e.currentTarget)}
      onContextMenu={(e) => {
        if (!props.menuOnRightClick) return;
        e.preventDefault();
        props.onMenu(e.currentTarget);
      }}
    >
      <div class="scr-th-wrap" title={props.hint}>
        <Show when={props.right}>{props.arrow}</Show>
        <div class="scr-th-title">
          <div class="scr-th-upper">{props.title}</div>
          <Show when={props.lower !== undefined}>
            <div class="scr-th-lower">{props.lower}</div>
          </Show>
        </div>
        <Show when={!props.right}>{props.arrow}</Show>
      </div>
    </th>
  );
}

/** A row: its symbol cell, the cells given, and the cell under the columns button. */
export function TableRow(props: {
  classList: Record<string, boolean>;
  onClick: () => void;
  onContextMenu?: (e: MouseEvent) => void;
  symbol: JSX.Element;
  children: JSX.Element;
}) {
  return (
    <tr class="scr-tr" classList={props.classList} onClick={props.onClick} onContextMenu={props.onContextMenu}>
      <td class="scr-td scr-td-symbol">{props.symbol}</td>
      {props.children}
      <td class="scr-td" />
    </tr>
  );
}

/** The flag a symbol is flagged with, at the start of its row. */
export function RowFlag(props: { flag: FlagColor | null }) {
  return (
    <Show when={props.flag} keyed>
      {(fl) => (
        <span class="scr-row-flag" style={{ color: FLAG_HEX[fl] }}>
          <Icon name="scr-flag" />
        </span>
      )}
    </Show>
  );
}

/** The symbol's first letter, where a logo would be. */
export function RowLogo(props: { ticker: string }) {
  return <span class="ot-ticker-logo ot-ticker-logo--md scr-row-logo" aria-hidden="true">{props.ticker.charAt(0)}</span>;
}

/** The two sort rows of a header's menu. `order`: the one this column is sorted in, if it is the sorted one. */
export function SortItems(props: { order: "asc" | "desc" | null; onSort: (order: "asc" | "desc") => void }) {
  return (
    <>
      <PopItem title="Sort ascending" icon="scr-menu-sort-asc" selected={props.order === "asc"} onClick={() => props.onSort("asc")} />
      <PopItem title="Sort descending" icon="scr-menu-sort-desc" selected={props.order === "desc"} onClick={() => props.onSort("desc")} />
    </>
  );
}
