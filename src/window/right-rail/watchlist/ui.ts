/*
 * Watchlist panel labels, icons and menus: the header buttons, the column
 * strip, the settings popover's rows and the watchlists dropdown. The model
 * they show (rows, settings, flag colours) is data/watchlist.ts.
 */
import { iconMarkup, type IconName } from "../../../components/Icon";
import type { WlColumnKey, WlSymbolDisplay } from "../../../data/watchlist";
import { ALERTS_AVAILABLE } from "../../../data/alerts-available";

export type HeaderItem = {
  dataName: string;
  label: string | null;
  currentValue: string | null;
  iconName: IconName | null;
};

// Column-header strip: 4 right-aligned spans, 14px text, 27px row with a 1px
// bottom divider.
export const COLUMN_HEADERS: { key: 'symbol' | 'last' | 'changePercent' | 'prePost'; label: string }[] = [
  { key: 'symbol', label: 'Symbol' },
  { key: 'last', label: 'Last' },
  { key: 'changePercent', label: 'Chg%' },
  { key: 'prePost', label: 'Ext' },
];

export const HEADER_ITEMS: HeaderItem[] = [
  {
    "dataName": "watchlists-button",
    "label": "Watchlist",
    "currentValue": "Watchlist",
    "iconName": "wl-watchlists"
  },
  {
    "dataName": "add-symbol-button",
    "label": "Add symbol",
    "currentValue": null,
    "iconName": "wl-add-symbol"
  },
  {
    "dataName": "settings-button",
    "label": "Settings",
    "currentValue": null,
    "iconName": "wl-settings"
  }
];

/** Customize-columns rows: `menuLabel` shows in the popover, `header` is the
 *  short column-strip label, in display order (after the fixed Symbol column). */
export const WL_COLUMNS: { key: WlColumnKey; menuLabel: string; header: string }[] = [
  { key: "last", menuLabel: "Last", header: "Last" },
  { key: "change", menuLabel: "Change", header: "Chg" },
  { key: "change_percent", menuLabel: "Change %", header: "Chg%" },
  { key: "volume", menuLabel: "Volume", header: "Vol" },
  { key: "rchp", menuLabel: "Extended Hours", header: "Ext" },
  // Not in the reference watchlist (asked for by its users): today's volume against the average of the last 10
  // sessions, and last price × volume.
  { key: "rvol", menuLabel: "Relative volume", header: "Rel Vol" },
  { key: "turnover", menuLabel: "Turnover", header: "Turnover" },
];

/** Symbol-display radio options (order: Symbol then Name). */
export const WL_SYMBOL_DISPLAY: { value: WlSymbolDisplay; label: string }[] = [
  { value: "ticker", label: "Symbol" },
  { value: "description", label: "Name" },
];

/* ── Watchlists dropdown-menu data (ported from the mock) ──────────────── */
/** An icon whose size comes from the CSS of its place: the markup without its own width and height. */
const unsized = (name: string) => iconMarkup(name).replace(/\swidth="[^"]*"\sheight="[^"]*"/, "");

export const WL_ICONS = {
  // Flag marker — a banner notched on its end edge (14×12), stretched to the size its place gives it.
  flag: unsized("glyph-flag-14x12").replace("<svg", '<svg focusable="false" preserveAspectRatio="none"'),
  // Section chevron (18×18).
  chevron: unsized("glyph-caret-down-18"),
  /** "Add column…" in the settings menu. */
  plus: iconMarkup("glyph-plus-18"),
  // Trash/delete glyph (18×18) — revealed on hover for both a row (remove
  // symbol) and a section header (delete section).
  trash: unsized("glyph-trash-18"),
  // Down-caret on the watchlists menu button (16×8, rendered 8×4 — the
  // standard dropdown caret size).
  menuArrow: unsized("glyph-caret-down-16x8"),
  // Column-sort indicator (18×18) — an up-arrow. Shown only on the active
  // sort column; ascending renders as-is (up), descending flips it vertically
  // (the `desc` class applies `transform: scaleY(-1)`).
  sortArrow: iconMarkup("glyph-arrow-up-18"),
  // Column-header tooltip glyphs (7×9), up / down. The tooltip shows the
  // direction the NEXT click applies: down when the column is sorted
  // ascending, else up.
  sortTipUp: iconMarkup("glyph-arrow-up-7x9"),
  sortTipDown: iconMarkup("glyph-arrow-down-7x9"),
  // Tile-view "Sort by" menu rows (28 px): an arrow next to three bars.
  sortAsc: iconMarkup("glyph-sort-ascending-28"),
  sortDesc: iconMarkup("glyph-sort-descending-28"),
  // Back to the list's own order, shown in the table header of a sorted list
  // (18 px): an open circle turning back to its start.
  sortReset: iconMarkup("glyph-reset-18"),
};

/* Watchlists dropdown-menu row icons (28×28). */
const WL_MENU_ICONS = {
  addAlert: iconMarkup("glyph-alarm-28"),
  makeCopy: iconMarkup("glyph-copy-28"),
  rename: iconMarkup("glyph-pencil-28"),
  addSection: iconMarkup("glyph-rows-plus-28"),
  clearList: iconMarkup("glyph-broom-28"),
  createList: iconMarkup("glyph-list-plus-28"),
  uploadList: iconMarkup("glyph-upload-28"),
  openList: iconMarkup("glyph-folder-open-28"),
};

export interface WlMenuAction {
  value: string;
  label: string;
  /** Leading icon SVG. */
  icon?: string;
  /** Right-aligned keyboard hint (Open list…). */
  shortcut?: string;
}

/* The dropdown groups, in order; rendered with a divider between groups.  The
 * `recentlyUsed` group is the saved-list switcher (renders WATCHLIST_TABS). */
export const WL_MENU_GROUPS: { actions?: WlMenuAction[]; recentlyUsed?: boolean }[] = [
  {
    actions: [
      ...(ALERTS_AVAILABLE ? [{ value: 'add-alert', label: 'Create an alert for the list…', icon: WL_MENU_ICONS.addAlert } as WlMenuAction] : []),
      { value: 'make-copy', label: 'Make a copy…', icon: WL_MENU_ICONS.makeCopy },
      { value: 'rename', label: 'Rename', icon: WL_MENU_ICONS.rename },
      { value: 'add-section', label: 'Add section', icon: WL_MENU_ICONS.addSection },
      { value: 'clear-list', label: 'Clear list', icon: WL_MENU_ICONS.clearList },
    ],
  },
  {
    actions: [
      { value: 'create-list', label: 'Create new list…', icon: WL_MENU_ICONS.createList },
      { value: 'upload-list', label: 'Upload list…', icon: WL_MENU_ICONS.uploadList },
    ],
  },
  { recentlyUsed: true },
  {
    actions: [
      { value: 'open-list', label: 'Open list…', icon: WL_MENU_ICONS.openList, shortcut: 'Shift + W' },
    ],
  },
];
