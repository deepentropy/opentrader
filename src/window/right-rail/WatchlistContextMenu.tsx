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
 *   Copy                     Ctrl + C    the items as text (our own: the
 *   Paste                    Ctrl + V    reference has no copy), a section
 *                                        with its rows and subsections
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
 * Section header menu: Rename / Make subsection or Make section / Remove section, Copy / Paste, Add section / Add
 * symbol, Collapse all sections / Expand all sections.
 */
import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { FLAG_HEX, type FlagColor, type Row } from "../../data/watchlist";
import { WL_ICONS } from "./watchlist/ui";
import { iconMarkup } from "../../components/Icon";
import { iconNode } from "../chart/inline-icon";
import type { WatchList } from "../../data/watchlist-store";

/** The 7 flag colours, in `data-color` order. */
import { FLAG_COLORS, flagOf } from "../../data/symbol-flags";
import { createPopover } from "../../components/popover";
import { isRtl, menuLeftAt } from "../../components/reading-direction";
import { translateWith } from "../../i18n/translator";

// The row icons (names of src/assets/icons; the menu's CSS draws them 16 px).
const ICON_PLUS = iconMarkup("glyph-plus-sm-18");
// Rows with a plus — the "Add section" grouping action.
const ICON_SECTION = iconMarkup("glyph-rows-plus-18");
// Note with a pencil — the "Add note" action.
const ICON_NOTE = iconMarkup("glyph-note-pencil-18");
// Plus in a circle — the "Add … to compare" action.
const ICON_COMPARE = iconMarkup("glyph-plus-circle-18");
// Plus-in-list — the "Add … to watchlist" action.
const ICON_LIST_ADD = iconMarkup("glyph-list-plus-18");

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
  onCopy: () => void;
  /** Null = no "Paste" row (a list that takes no change by hand). */
  onPaste: (() => void) | null;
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
    <div
      ref={root}
      class="ot-popover watchlist-ctx-menu"
      role="menu"
      aria-label={multi() ? "Selection actions" : `${sym()} actions`}
      style={{ position: "fixed", left: `${pos().left}px`, top: `${pos().top}px`, "z-index": 1000 }}
    >
      <Show when={!blank()}>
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

      <button type="button" role="menuitem" class="ot-menu-item" onClick={() => run(props.onUnflagAll)}>
        <span class="ot-menu-item__icon" aria-hidden="true" />
        <span class="ot-menu-item__label">Unflag all symbols</span>
      </button>

      <Show when={!blank()}>
        <div class="ot-popover__divider" />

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
          <button
            type="button"
            role="menuitem"
            class="ot-menu-item"
            aria-haspopup="menu"
            aria-expanded={listsOpen()}
            onClick={() => setListsOpen((o) => !o)}
          >
            <span class="ot-menu-item__icon" aria-hidden="true" innerHTML={ICON_LIST_ADD} />
            <span class="ot-menu-item__label">{multi() ? "Add all selected to" : translateWith("Add {0} to watchlist", sym())}</span>
            <span class="ot-menu-item__submenu-arrow ot-flip-rtl" aria-hidden="true" innerHTML={WL_ICONS.menuArrow} />
          </button>
          <Show when={listsOpen()}>
            <div
              class="ot-popover watchlist-ctx-lists"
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
                <div class="ot-popover__divider" />
              </Show>
              <button type="button" role="menuitem" class="ot-menu-item watchlist-ctx-list-row" onClick={() => run(props.onCreateListWith)}>
                <span class="ot-menu-item__label">Create new list…</span>
              </button>
            </div>
          </Show>
        </div>

        <Show when={props.canCompare}>
          <button type="button" role="menuitem" class="ot-menu-item" data-name="add-to-compare" onClick={() => run(() => props.onAddCompare(rows()))}>
            <span class="ot-menu-item__icon" aria-hidden="true" innerHTML={ICON_COMPARE} />
            <span class="ot-menu-item__label">{multi() ? "Add all selected to compare" : translateWith("Add {0} to compare", sym())}</span>
          </button>
        </Show>
      </Show>

      <Show when={!multi() && props.row}>
        <button type="button" role="menuitem" class="ot-menu-item" onClick={() => run(() => props.onAddNote(props.row!))}>
          <span class="ot-menu-item__icon" aria-hidden="true" innerHTML={ICON_NOTE} />
          <span class="ot-menu-item__label">{translateWith("Add note for {0}", sym())}</span>
        </button>
      </Show>

      <Show when={props.row && props.onRenameRow}>
        {(rename) => (
          <>
            <button type="button" role="menuitem" class="ot-menu-item" onClick={() => run(() => rename()(props.row!))}>
              <span class="ot-menu-item__icon" aria-hidden="true" />
              <span class="ot-menu-item__label">Rename…</span>
            </button>
            <Show when={props.row!.name}>
              <button type="button" role="menuitem" class="ot-menu-item" onClick={() => run(() => props.onRemoveRowName(props.row!))}>
                <span class="ot-menu-item__icon" aria-hidden="true" />
                <span class="ot-menu-item__label">Remove name</span>
              </button>
            </Show>
          </>
        )}
      </Show>

      <ClipboardRows onCopy={blank() ? null : props.onCopy} onPaste={props.onPaste} run={run} />

      <Show when={props.canAdd}>
        <div class="ot-popover__divider" />

        <button type="button" role="menuitem" class="ot-menu-item" onClick={() => run(props.onAddSection)}>
          <span class="ot-menu-item__icon" aria-hidden="true" innerHTML={ICON_SECTION} />
          <span class="ot-menu-item__label">Add section</span>
        </button>

        <button type="button" role="menuitem" class="ot-menu-item" onClick={() => run(props.onAddSymbol)}>
          <span class="ot-menu-item__icon" aria-hidden="true" innerHTML={ICON_PLUS} />
          <span class="ot-menu-item__label">Add symbol</span>
        </button>
      </Show>

      <CollapseRows canCollapse={props.canCollapseAll} canExpand={props.canExpandAll} onCollapseAll={props.onCollapseAll} run={run} />
    </div>
  );
}

/** Copy / Paste rows after a divider (none when neither is offered). */
function ClipboardRows(props: { onCopy: (() => void) | null; onPaste: (() => void) | null; run: (fn: () => void) => void }) {
  return (
    <Show when={props.onCopy || props.onPaste}>
      <div class="ot-popover__divider" />
      <Show when={props.onCopy}>
        {(copy) => (
          <button type="button" role="menuitem" class="ot-menu-item" onClick={() => props.run(copy())}>
            <span class="ot-menu-item__icon" aria-hidden="true" />
            <span class="ot-menu-item__label">Copy</span>
            <span class="ot-menu-item__hotkey" data-no-translate>Ctrl + C</span>
          </button>
        )}
      </Show>
      <Show when={props.onPaste}>
        {(paste) => (
          <button type="button" role="menuitem" class="ot-menu-item" onClick={() => props.run(paste())}>
            <span class="ot-menu-item__icon" aria-hidden="true" />
            <span class="ot-menu-item__label">Paste</span>
            <span class="ot-menu-item__hotkey" data-no-translate>Ctrl + V</span>
          </button>
        )}
      </Show>
    </Show>
  );
}

/** "Collapse all sections" / "Expand all sections" after a divider, each when it changes something. */
function CollapseRows(props: { canCollapse: boolean; canExpand: boolean; onCollapseAll: (value: boolean) => void; run: (fn: () => void) => void }) {
  return (
    <Show when={props.canCollapse || props.canExpand}>
      <div class="ot-popover__divider" />
      <Show when={props.canCollapse}>
        <button type="button" role="menuitem" class="ot-menu-item" onClick={() => props.run(() => props.onCollapseAll(true))}>
          <span class="ot-menu-item__icon" aria-hidden="true" />
          <span class="ot-menu-item__label">Collapse all sections</span>
        </button>
      </Show>
      <Show when={props.canExpand}>
        <button type="button" role="menuitem" class="ot-menu-item" onClick={() => props.run(() => props.onCollapseAll(false))}>
          <span class="ot-menu-item__icon" aria-hidden="true" />
          <span class="ot-menu-item__label">Expand all sections</span>
        </button>
      </Show>
    </Show>
  );
}

type SectionProps = {
  name: string;
  x: number;
  y: number;
  onRename: (name: string) => void;
  /** The level the section can be set to: 2 = "Make subsection" (of the section above it), 1 = "Make section", null =
   *  neither (the first section). */
  levelTo: 1 | 2 | null;
  onSetLevel: (level: 1 | 2) => void;
  /** False on a collapsed section: no "Remove section" row. */
  canRemove: boolean;
  onRemove: (name: string) => void;
  onCopy: () => void;
  /** Null = no "Paste" row. */
  onPaste: (() => void) | null;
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
    <div
      ref={root}
      class="ot-popover watchlist-ctx-menu watchlist-ctx-menu--section"
      role="menu"
      aria-label={`${props.name} section actions`}
      style={{ position: "fixed", left: `${pos().left}px`, top: `${pos().top}px`, "z-index": 1000 }}
    >
      <button type="button" role="menuitem" class="ot-menu-item" onClick={() => run(() => props.onRename(props.name))}>
        <span class="ot-menu-item__icon" aria-hidden="true" />
        <span class="ot-menu-item__label">Rename</span>
      </button>
      <Show when={props.levelTo}>
        {(level) => (
          <button type="button" role="menuitem" class="ot-menu-item" onClick={() => run(() => props.onSetLevel(level()))}>
            <span class="ot-menu-item__icon" aria-hidden="true" />
            <span class="ot-menu-item__label">{level() === 2 ? "Make subsection" : "Make section"}</span>
          </button>
        )}
      </Show>
      <Show when={props.canRemove}>
        <button type="button" role="menuitem" class="ot-menu-item" onClick={() => run(() => props.onRemove(props.name))}>
          <span class="ot-menu-item__icon" aria-hidden="true" />
          <span class="ot-menu-item__label">Remove section</span>
        </button>
      </Show>
      <ClipboardRows onCopy={props.onCopy} onPaste={props.onPaste} run={run} />
      <div class="ot-popover__divider" />
      <button type="button" role="menuitem" class="ot-menu-item" onClick={() => run(props.onAddSection)}>
        <span class="ot-menu-item__icon" aria-hidden="true" innerHTML={ICON_SECTION} />
        <span class="ot-menu-item__label">Add section</span>
      </button>
      <button type="button" role="menuitem" class="ot-menu-item" onClick={() => run(props.onAddSymbol)}>
        <span class="ot-menu-item__icon" aria-hidden="true" innerHTML={ICON_PLUS} />
        <span class="ot-menu-item__label">Add symbol</span>
      </button>
      <CollapseRows canCollapse={props.canCollapseAll} canExpand={props.canExpandAll} onCollapseAll={props.onCollapseAll} run={run} />
    </div>
  );
}
