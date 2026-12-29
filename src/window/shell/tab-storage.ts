/*
 * tab-storage — the keys each window keeps on the page storage the windows
 * share: its tabs and active tab under its label, and the tab handed to a
 * window that a detach opens.
 *
 * Why here: tabs.ts and window-bridge.ts each wrote these keys out, and a key
 * spelled differently in one of them would lose a window's tabs silently.
 * They stay on raw localStorage, not kv (see data/kv.ts): a closing window
 * writes them and the others read them at once.
 *
 * Nothing is caught here: storage that cannot be read or holds something else
 * than JSON throws, and each caller has its own answer to that.
 */
import type { TabChart } from "./tabs";

const TABS = "ot:tabs:";
const ACTIVE = "ot:active-tab:";
/** The tab a detach leaves for the window it opens, under that window's label. */
export const DETACH_PREFIX = "ot:detach:";
/** Any of those keys of a window made while the app runs ("chart-…"). */
const CHART_WINDOW_KEY = /^ot:(?:tabs|active-tab|detach):(chart-.+)$/;

/** The tabs stored for window `label`, as stored (none: an empty list), and its active tab's id (null: none). */
export function readWindowTabs(label: string): { tabs: TabChart[]; activeId: string | null } {
  const parsed = JSON.parse(localStorage.getItem(TABS + label) ?? "[]");
  return { tabs: Array.isArray(parsed) ? parsed : [], activeId: localStorage.getItem(ACTIVE + label) };
}

export function writeWindowTabs(label: string, tabs: TabChart[], activeId: string): void {
  localStorage.setItem(TABS + label, JSON.stringify(tabs));
  localStorage.setItem(ACTIVE + label, activeId);
}

export function removeWindowTabs(label: string): void {
  localStorage.removeItem(TABS + label);
  localStorage.removeItem(ACTIVE + label);
}

/** Calls `visit` with the tabs stored by each window (a window that closed has removed its own); those of window
 *  `except` are not read. */
export function eachWindowTabs(visit: (label: string, tabs: Partial<TabChart>[]) => void, except?: string): void {
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(TABS) || (except !== undefined && key === TABS + except)) continue;
    const parsed = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (Array.isArray(parsed)) visit(key.slice(TABS.length), parsed);
  }
}

/** Window `to` takes the tabs and the active tab stored for `from` (it keeps its own value of what `from` did not
 *  store); `from` has none left. */
export function moveWindowTabs(from: string, to: string): void {
  for (const key of [TABS, ACTIVE]) {
    const v = localStorage.getItem(key + from);
    if (v !== null) localStorage.setItem(key + to, v);
    localStorage.removeItem(key + from);
  }
}

/** Removes what the windows made while the app ran left, for those not in `open`. */
export function removeClosedWindowKeys(open: ReadonlySet<string>): void {
  for (let i = localStorage.length - 1; i >= 0; i--) {
    const key = localStorage.key(i);
    const m = key?.match(CHART_WINDOW_KEY);
    if (m && !open.has(m[1])) localStorage.removeItem(key!);
  }
}
