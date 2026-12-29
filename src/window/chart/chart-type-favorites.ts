/*
 * Favourite chart types: a global, persisted store. Drives the filled stars of the chart type menu and the quick-access
 * buttons on the header strip (in the order they were added), one preference shared across charts.
 */
import { persisted } from "../../data/persisted";
import { HEADER_MENUS } from "../header/header-menus/registry";
import { CHART_TYPE_IDS, type ChartTypeId } from "./chart-types";

const STORAGE_KEY = "ot:favorite-chart-types";

// One preference for every window: it follows the other windows' changes.
const [favorites, setFavorites] = persisted<ChartTypeId[]>(STORAGE_KEY, {
  parse: (raw) => [...new Set(JSON.parse(raw) as ChartTypeId[])].filter((id) => CHART_TYPE_IDS.has(id)),
  default: [],
  sync: true,
});

/** Live list of favourited chart types, oldest first. */
export const favoriteChartTypes = favorites;

/** Toggle a chart type's favourited state; persists + notifies all readers. */
export function toggleFavoriteChartType(id: ChartTypeId): void {
  const cur = favorites();
  setFavorites(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
}

/** Buttons of the header strip: the favourites, then the current type when it isn't one. */
export function chartTypeButtons(favs: readonly ChartTypeId[], current: ChartTypeId): ChartTypeId[] {
  return favs.includes(current) ? [...favs] : [...favs, current];
}

/** Name of a chart type, as in the chart type menu. */
export function chartTypeLabel(id: ChartTypeId): string {
  for (const section of HEADER_MENUS.candles.sections) {
    const row = section.items.find((r) => r.id === id);
    if (row) return row.label;
  }
  return id;
}
