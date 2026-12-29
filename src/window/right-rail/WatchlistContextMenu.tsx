/*
 * Watchlist context menus — right-click on a symbol row / on a section header.
 *
 * Symbol-row menu (252px wide, 32px rows):
 *   Flag/Unflag {SYM}        Alt + ↵     (no icon)
 *   [● ● ● ● ● ● ●]                      inline colour row — 7 buttons 28×28,
 *                                        data-color order: red blue green
 *                                        orange purple cyan pink (no yellow)
 *   Unflag all symbols                   (no icon)
 *   ─
 *   Add {SYM} to watchlist ▸             submenu: the lists, each with a check
 *                                        box (click adds / removes, the menu
 *                                        stays open) + "Create new list…"
 *   Add {SYM} to compare                 the symbol joins the chart as a
 *                                        compared symbol, on the % scale
 *   Add note for {SYM}
 *   Rename… / Remove name                a basket (a formula) only: the name
 *                                        it is shown under
 *   ─
 *   Add section                          (these two: not in "Deleted symbols")
 *   Add symbol
 *   ─
 *   Collapse all sections / Expand all sections
 * With several items selected and the click on one of them, the first row is
 * "Flag/Unflag all selected", the submenu "Add all selected to" (a list
 * holding only some of the symbols shows a dash), the compare row "Add all
 * selected to compare" (no such row above 10 selected items), and there is
 * no note row. A right-click on a section header that is part of such a
 * selection opens this same menu: the header counts as an item for the list
 * submenu (added to / removed from the target list with the symbols).
 * NO Remove / per-symbol alert here — row removal stays on the hover ×. No "Financials…" row: its subsystem is not in this app, so the
 * row is omitted rather than dead.
 *
 * A right-click in the space under the last row (`row` and `selected` null)
 * opens this menu without the symbol items: Unflag all symbols, then Add
 * section / Add symbol at the end of the list.
 *
 * Section header menu: Rename / Remove section, Add section / Add symbol, Collapse all sections / Expand all
 * sections. A section becomes a subsection by dragging it onto another one, and leaves it dragged to the start edge.
 */
import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { FLAG_HEX, type FlagColor, type Row } from "../../data/watchlist";
import { IconSvg } from "../../components/Icon";
import { Menu, MenuItem, MenuSeparator } from "../../components/Menu";
import { iconNode } from "../chart/inline-icon";
import type { WatchList } from "../../data/watchlist-store";

/** The 7 flag colours, in `data-color` order. */
import { FLAG_COLORS, flagOf } from "../../data/symbol-flags";
import { createPopover } from "../../components/popover";
import { isRtl, menuLeftAt } from "../../components/reading-direction";
import { translateWith } from "../../i18n/translator";

// The row icons (names of src/assets/icons; the menu's CSS draws them 16 px).
const ICON_PLUS = "glyph-plus-sm-18";
// Rows with a plus — the "Add section" grouping action.
const ICON_SECTION = "glyph-rows-plus-18";
// Note with a pencil — the "Add note" action.
const ICON_NOTE = "glyph-note-pencil-18";
// Plus in a circle — the "Add … to compare" action.
const ICON_COMPARE = "glyph-plus-circle-18";
// Plus-in-list — the "Add … to watchlist" action.
const ICON_LIST_ADD = "glyph-list-plus-18";

/** Shared dismiss + viewport-flip behaviour for a fixed-position menu. */
function useMenuShell(
  getXY: () => { x: number; y: number },
  onClose: () => void,
  rootRef: () => HTMLDivElement,
) {
  const [pos, setPos] = createSignal({ left: getXY().x, top: getXY().y });
  onMount(() => {
    const root = rootRef();
    const r = root.getBoundingClientRect();
    // At the pointer, opening toward the end side (left, right to left).
    const left = menuLeftAt(getXY().x, r.width, window.innerWidth, 4);
    let top = getXY().y;
    if (top + r.height > window.innerHeight - 4) top = Math.max(4, window.innerHeight - r.height - 4);
    setPos({ left, top });
    window.addEventListener("scroll", onClose, true);
    window.addEventListener("resize", onClose);
    onCleanup(() => {
      window.removeEventListener("scroll", onClose, true);
      window.removeEventListener("resize", onClose);
    });
  });
  // Esc closes the menu only: the list under it keeps its selection.
  createPopover(undefined, { onClose, placement: false, inside: () => [rootRef()], on: { target: "window", capture: true } });
  return pos;
}

type Props = {
  /** The clicked symbol; null = the click was on a section header of the
   *  selection (`selected` set) or under the last row (`selected` null). */
  row: Row | null;
  /** The selected symbols, when the menu acts on a selection of several
   *  items; null = `row` alone. */
  selected: Row[] | null;
  /** The items the list submenu acts on (symbols and section headers, in
   *  list order). */
  ids: string[];
  /** Viewport-space cursor coordinates the menu opens at. */
  x: number;
  y: number;
  /** The "Add … to" targets, in menu order. */
  lists: WatchList[];
  listHas: (listId: string, ticker: string) => boolean;
  onToggleFlag: (rows: Row[]) => void;
  onSetFlag: (rows: Row[], flag: FlagColor) => void;
  onUnflagAll: () => void;
  /** A click on a list row: adds the symbols it misses, or removes them all
   *  when it holds every one. */
  onToggleList: (listId: string) => void;
  onCreateListWith: () => void;
  /** False = no compare row (more than 10 items selected). */
  canCompare: boolean;
  onAddCompare: (rows: Row[]) => void;
  onAddNote: (row: Row) => void;
  /** A basket's row alone: "Rename…" (null = no such row) and, once named, "Remove name". */
  onRenameRow: ((row: Row) => void) | null;
  onRemoveRowName: (row: Row) => void;
  canCollapseAll: boolean;
  canExpandAll: boolean;
  /** Collapse (true) or expand (false) every section. */
  onCollapseAll: (value: boolean) => void;
  /** False = no "Add section" / "Add symbol" rows ("Deleted symbols"). */
  canAdd: boolean;
  onAddSection: () => void;
  onAddSymbol: () => void;
  onClose: () => void;
};

export function WatchlistContextMenu(props: Props) {
  let root!: HTMLDivElement;
  const pos = useMenuShell(() => ({ x: props.x, y: props.y }), () => props.onClose(), () => root);
  const [listsOpen, setListsOpen] = createSignal(false);
  // The menu lives in the right rail — flip the submenu to the LEFT whenever
  // a right-side opening would leave the viewport (the default layout always
  // would: root right edge ≈ innerWidth). Right to left it opens on the left
  // (the end side) unless that would leave the viewport.
  const [listsLeft, setListsLeft] = createSignal(false);

  // A named row (a basket) by its name.
  const sym = () => props.row?.name || props.row?.short || "";
  const multi = () => props.selected != null;
  // Under the last row: no symbol to act on.
  const blank = () => !props.row && !multi();
  const rows = () => props.selected ?? (props.row ? [props.row] : []);
  const flag = () => (!multi() && props.row ? flagOf(props.row.ticker) : null);
  const run = (fn: () => void) => { fn(); props.onClose(); };
  /** How many of the menu's symbols a list holds: all, some or none. */
  const held = (l: WatchList): "all" | "some" | "none" => {
    const n = props.ids.filter((id) => props.listHas(l.id, id)).length;
    return n === 0 ? "none" : n === props.ids.length ? "all" : "some";
  };

  return (
    <Menu
      ref={root}
      class="watchlist-ctx-menu"
      role="menu"
      aria-label={multi() ? "Selection actions" : `${sym()} actions`}
      style={{ position: "fixed", left: `${pos().left}px`, top: `${pos().top}px`, "z-index": 1000 }}
    >
      <Show when={!blank()}>
        {/* Written out, not a MenuItem with `shortcut`: the keys are a text of the catalog (src/i18n), which reads
            them here. */}
        <button type="button" role="menuitem" class="ot-menu-item" onClick={() => run(() => props.onToggleFlag(rows()))}>
          <span class="ot-menu-item__icon" aria-hidden="true" />
          <span class="ot-menu-item__label">{multi() ? "Flag/Unflag all selected" : translateWith("Flag/Unflag {0}", sym())}</span>
          <span class="ot-menu-item__hotkey" data-no-translate>Alt + ↵</span>
        </button>

        {/* Inline flag-colour row — the 7 swatches render as a menu row. */}
        <div class="watchlist-ctx-flag-row" role="group" aria-label="Flag colour">
          <For each={FLAG_COLORS}>
            {(c) => (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={flag() === c}
                class="watchlist-ctx-flag-swatch"
                classList={{ selected: flag() === c }}
                aria-label={`Set ${c} flag`}
                onClick={() => run(() => props.onSetFlag(rows(), c))}
              >
                <span class="watchlist-ctx-flag-dot" style={{ "background-color": FLAG_HEX[c] }} />
              </button>
            )}
          </For>
        </div>
      </Show>

      <MenuItem role="menuitem" iconSpace onClick={() => run(props.onUnflagAll)}>
        Unflag all symbols
      </MenuItem>

      <Show when={!blank()}>
        <MenuSeparator />

        {/* Add to watchlist — submenu of the lists + "Create new list…". */}
        <div
          class="watchlist-ctx-submenu"
          onPointerEnter={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setListsLeft(isRtl() ? r.left - 320 >= 4 : r.right + 320 > window.innerWidth - 4);
            setListsOpen(true);
          }}
          onPointerLeave={() => setListsOpen(false)}
        >
          <MenuItem
            role="menuitem"
            icon={<IconSvg name={ICON_LIST_ADD} />}
            submenu
            aria-haspopup="menu"
            aria-expanded={listsOpen()}
            onClick={() => setListsOpen((o) => !o)}
          >
            {multi() ? "Add all selected to" : translateWith("Add {0} to watchlist", sym())}
          </MenuItem>
          <Show when={listsOpen()}>
            <Menu
              class="watchlist-ctx-lists"
              classList={{ "opens-left": listsLeft() }}
              role="menu"
              aria-label="Target watchlist"
            >
              <For each={props.lists}>
                {(l) => (
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={held(l) === "some" ? "mixed" : held(l) === "all"}
                    class="ot-menu-item watchlist-ctx-list-row"
                    data-list-id={l.id}
                    onClick={() => props.onToggleList(l.id)}
                  >
                    <span class="watchlist-ctx-check" classList={{ "is-checked": held(l) !== "none" }} aria-hidden="true">
                      <Show when={held(l) === "all"}>
                        {iconNode("glyph-check-11x9")}
                      </Show>
                      <Show when={held(l) === "some"}>
                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 2" width="10" height="2"><path fill="currentColor" d="M0 0h10v2H0z" /></svg>
                      </Show>
                    </span>
                    <span class="ot-menu-item__label">{l.emoji ? `${l.emoji} ${l.name}` : l.name}</span>
                  </button>
                )}
              </For>
              <Show when={props.lists.length > 0}>
                <MenuSeparator />
              </Show>
              <MenuItem role="menuitem" onClick={() => run(props.onCreateListWith)}>
                Create new list…
              </MenuItem>
            </Menu>
          </Show>
        </div>

        <Show when={props.canCompare}>
          <MenuItem role="menuitem" icon={<IconSvg name={ICON_COMPARE} />} data-name="add-to-compare" onClick={() => run(() => props.onAddCompare(rows()))}>
            {multi() ? "Add all selected to compare" : translateWith("Add {0} to compare", sym())}
          </MenuItem>
        </Show>
      </Show>

      <Show when={!multi() && props.row}>
        <MenuItem role="menuitem" icon={<IconSvg name={ICON_NOTE} />} onClick={() => run(() => props.onAddNote(props.row!))}>
          {translateWith("Add note for {0}", sym())}
        </MenuItem>
      </Show>

      <Show when={props.row && props.onRenameRow}>
        {(rename) => (
          <>
            <MenuItem role="menuitem" iconSpace onClick={() => run(() => rename()(props.row!))}>
              Rename…
            </MenuItem>
            <Show when={props.row!.name}>
              <MenuItem role="menuitem" iconSpace onClick={() => run(() => props.onRemoveRowName(props.row!))}>
                Remove name
              </MenuItem>
            </Show>
          </>
        )}
      </Show>


      <Show when={props.canAdd}>
        <MenuSeparator />

        <MenuItem role="menuitem" icon={<IconSvg name={ICON_SECTION} />} onClick={() => run(props.onAddSection)}>
          Add section
        </MenuItem>

        <MenuItem role="menuitem" icon={<IconSvg name={ICON_PLUS} />} onClick={() => run(props.onAddSymbol)}>
          Add symbol
        </MenuItem>
      </Show>

      <CollapseRows canCollapse={props.canCollapseAll} canExpand={props.canExpandAll} onCollapseAll={props.onCollapseAll} run={run} />
    </Menu>
  );
}

/** "Collapse all sections" / "Expand all sections" after a divider, each when it changes something. */
function CollapseRows(props: { canCollapse: boolean; canExpand: boolean; onCollapseAll: (value: boolean) => void; run: (fn: () => void) => void }) {
  return (
    <Show when={props.canCollapse || props.canExpand}>
      <MenuSeparator />
      <Show when={props.canCollapse}>
        <MenuItem role="menuitem" iconSpace onClick={() => props.run(() => props.onCollapseAll(true))}>
          Collapse all sections
        </MenuItem>
      </Show>
      <Show when={props.canExpand}>
        <MenuItem role="menuitem" iconSpace onClick={() => props.run(() => props.onCollapseAll(false))}>
          Expand all sections
        </MenuItem>
      </Show>
    </Show>
  );
}

type SectionProps = {
  name: string;
  x: number;
  y: number;
  onRename: (name: string) => void;
  /** False on a collapsed section: no "Remove section" row. */
  canRemove: boolean;
  onRemove: (name: string) => void;
  canCollapseAll: boolean;
  canExpandAll: boolean;
  onCollapseAll: (value: boolean) => void;
  /** An empty section in front of this one. */
  onAddSection: () => void;
  onAddSymbol: () => void;
  onClose: () => void;
};

/** Right-click menu on a section header (see the file's head). */
export function SectionContextMenu(props: SectionProps) {
  let root!: HTMLDivElement;
  const pos = useMenuShell(() => ({ x: props.x, y: props.y }), () => props.onClose(), () => root);
  const run = (fn: () => void) => { fn(); props.onClose(); };

  return (
    <Menu
      ref={root}
      class="watchlist-ctx-menu watchlist-ctx-menu--section"
      role="menu"
      aria-label={`${props.name} section actions`}
      style={{ position: "fixed", left: `${pos().left}px`, top: `${pos().top}px`, "z-index": 1000 }}
    >
      <MenuItem role="menuitem" iconSpace onClick={() => run(() => props.onRename(props.name))}>
        Rename
      </MenuItem>
      <Show when={props.canRemove}>
        <MenuItem role="menuitem" iconSpace onClick={() => run(() => props.onRemove(props.name))}>
          Remove section
        </MenuItem>
      </Show>
      <MenuSeparator />
      <MenuItem role="menuitem" icon={<IconSvg name={ICON_SECTION} />} onClick={() => run(props.onAddSection)}>
        Add section
      </MenuItem>
      <MenuItem role="menuitem" icon={<IconSvg name={ICON_PLUS} />} onClick={() => run(props.onAddSymbol)}>
        Add symbol
      </MenuItem>
      <CollapseRows canCollapse={props.canCollapseAll} canExpand={props.canExpandAll} onCollapseAll={props.onCollapseAll} run={run} />
    </Menu>
  );
}
