/*
 * Favourite drawing tools — a global, persisted store (ported from the
 * reference mock's DrawingsContext favorites slice, adapted to SolidJS
 * module-level signals, mirroring interval-favorites.ts).
 *
 * The favourited set drives BOTH the filled stars in the left drawing
 * toolbar's submenu rows and the membership of the floating
 * `FavoritesToolbar` strip. It's a single global preference, persisted to
 * kv, keyed by canonical tool id (the same ids the toolbar arms and
 * the drawing specs match on). Toolbar visibility is persisted alongside it.
 */
import { createSignal } from "solid-js";
import type { IconName } from "../../components/Icon";
import { GROUPS, groupTools, type Group, type Tool } from "../../data/drawing-toolbar";
import { persisted } from "../../data/persisted";

const FAV_KEY = "ot:favorite-tools";
const VISIBLE_KEY = "ot:favorite-tools-visible";
const POS_KEY = "ot:favorite-tools-pos";

/** Where the favorites toolbar was dropped, in window coordinates (its top-left corner). null = still at the CSS
 *  dock (never dragged). The bar is drawn at this place pulled inside the window, so a smaller window never hides it. */
export type FavoritesToolbarPos = { left: number; top: number };

/** Initial favourites: none, so a fresh install shows no favorites toolbar
 *  until a tool is starred. */
export const DEFAULT_FAVORITE_TOOL_IDS: string[] = [];

/** id → { tool, group } across every tool in every group. Built once at
 *  module load; lets the favorites toolbar resolve a favourited id back to its
 *  title + icon. */
const TOOL_INDEX: Record<string, { tool: Tool; group: Group }> = (() => {
  const out: Record<string, { tool: Tool; group: Group }> = {};
  for (const group of GROUPS) for (const tool of groupTools(group)) out[tool.id] = { tool, group };
  return out;
})();

/** Resolve a tool id to its display title + best icon (per-tool, else the
 *  group default), or null if the id isn't a known drawing tool. */
export function findToolMeta(
  id: string,
): { title: string; iconName: IconName; hotkey?: string } | null {
  const hit = TOOL_INDEX[id];
  if (!hit) return null;
  return {
    title: hit.tool.title,
    iconName: hit.tool.iconName ?? hit.group.defaultIcon,
    hotkey: hit.tool.hotkey,
  };
}

// Each follows the other windows' changes.
const [favorites, setFavorites] = persisted<string[]>(FAV_KEY, {
  // Malformed or empty: the defaults.
  parse: (raw) => (raw ? (JSON.parse(raw) as string[]).filter((id) => TOOL_INDEX[id]) : undefined),
  default: [...DEFAULT_FAVORITE_TOOL_IDS],
  sync: true,
});
const [visible, setFavoritesToolbarVisible] = persisted<boolean>(VISIBLE_KEY, { parse: (raw) => raw === "true", format: String, default: true, sync: true });
const [pos, setFavoritesToolbarPos] = persisted<FavoritesToolbarPos | null>(POS_KEY, {
  parse: (raw) => {
    // An older { x, y } was an offset inside the chart area, which moves with the panels: it goes back to the dock.
    const v = JSON.parse(raw) as FavoritesToolbarPos;
    return Number.isFinite(v?.left) && Number.isFinite(v?.top) ? { left: v.left, top: v.top } : undefined;
  },
  default: null,
  sync: true,
});

/** Live, ordered list of favourited tool ids (global + persisted). New
 *  favourites append at the end (favouriting order). */
export const favoriteToolIds = favorites;

/** Whether the favorite drawing tools toolbar is shown. The bar only renders
 *  when this is true AND there is ≥1 favourite. */
export const favoritesToolbarVisible = visible;

export function isFavoriteTool(id: string): boolean {
  return favorites().includes(id);
}

/** Toggle a tool's favourited state; persists + notifies all readers. */
export function toggleFavoriteTool(id: string): void {
  const cur = favorites();
  setFavorites(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
}

export { setFavoritesToolbarVisible };

/** Live, persisted place of the favorites toolbar (null = default dock). */
export const favoritesToolbarPos = pos;

/** The drawing toolbar's selected tool (a drawing tool, a cursor tool or an
 *  icon picker tool): the favorites toolbar highlights the same button. */
const [railTool, setRailTool] = createSignal<string | null>(null);
export const railSelectedTool = railTool;
export const setRailSelectedTool = setRailTool;

/** Persist the favorites toolbar position; notifies all readers + windows. */
export { setFavoritesToolbarPos };
