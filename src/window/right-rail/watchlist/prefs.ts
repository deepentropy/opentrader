/*
 * Watchlist view prefs saved on this machine: the settings menu's choices
 * (view, columns, logo, symbol display) and the column widths.
 */
import { WL_SETTINGS_DEFAULTS, type WlAddedColumn, type WlSettings } from "../../../data/watchlist";
import { isScriptInterval } from "../../../data/script-screen";
import { persisted } from "../../../data/persisted";

const SETTINGS_KEY = "ot:watchlist:settings";

// Resizable column widths (px), persisted. The Symbol column flexes to fill the
// slack but has a resizable minimum (keyed SYMBOL_COL_KEY); data columns are
// fixed px. All draggable from the column dividers.
const COL_WIDTHS_KEY = "ot:watchlist:col-widths";
export const SYMBOL_COL_KEY = "__symbol";
export const DEFAULT_COL_W = 64;
export const DEFAULT_SYMBOL_W = 110;
export const MIN_COL_W = 40;
export const MAX_COL_W = 280;
/** The saved widths, by column key; they follow the other windows. */
export const [savedColWidths, saveColWidths] = persisted<Record<string, number>>(COL_WIDTHS_KEY, {
  parse: (raw) => (raw ? (JSON.parse(raw) as Record<string, number>) : undefined),
  default: {},
  sync: true,
});

/** The settings menu's choices; they follow the other windows. */
export const [watchlistSettings, setWatchlistSettings] = persisted<WlSettings>(SETTINGS_KEY, {
  parse: (raw) => {
    if (!raw) return undefined;
    const s = JSON.parse(raw) as Partial<WlSettings>;
    return {
      ...WL_SETTINGS_DEFAULTS,
      ...s,
      columns: { ...WL_SETTINGS_DEFAULTS.columns, ...(s.columns ?? {}) },
      added: Array.isArray(s.added) ? s.added.filter(isAddedColumn) : [],
    };
  },
  default: { ...WL_SETTINGS_DEFAULTS, columns: { ...WL_SETTINGS_DEFAULTS.columns }, added: [] },
  sync: true,
});

/** A saved added column that is whole (anything else is dropped). */
function isAddedColumn(c: unknown): c is WlAddedColumn {
  const x = c as Partial<Record<string, unknown>> | null;
  if (!x || typeof x.key !== "string" || !x.key.startsWith("x:")) return false;
  if (x.kind === "metric") {
    const col = x.col as { id?: unknown; params?: unknown } | undefined;
    return typeof col?.id === "string" && !!col.params && typeof col.params === "object";
  }
  return (
    x.kind === "script" &&
    typeof x.indicatorId === "string" &&
    typeof x.output === "string" &&
    typeof x.header === "string" &&
    typeof x.title === "string" &&
    isScriptInterval(x.interval) &&
    !!x.inputs &&
    typeof x.inputs === "object"
  );
}
