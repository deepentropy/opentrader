/*
 * How the Themes screen lists companies: the filters, the table's order, the window the neighbours are measured
 * over and the widths of the columns. One setting for every Themes tab (a tab keeps only what it shows:
 * themes-state.ts), saved with the app's settings.
 */
import { createSignal } from "solid-js";
import * as kv from "../../data/kv";
import type { MovesWindow, SortDir } from "../../data/themes";

export const SORT_KEYS = ["ticker", "name", "purity", "last", "change", "cap", "float", "adv", "adr"] as const;
export type SortKey = (typeof SORT_KEYS)[number];

export type ThemesPrefs = {
  /** Smallest weight of a company in the group shown (0..1). */
  minPurity: number;
  /** Largest free float, millions of shares; null: any. */
  maxFloat: number | null;
  /** Smallest average traded value, millions of dollars; null: any. */
  minAdv: number | null;
  sort: { key: SortKey; dir: SortDir };
  window: MovesWindow;
  /** Widths of the columns dragged by the user, in pixels (the table of companies or the heatmap takes the rest). */
  widths: PaneWidths;
};

export type PaneWidths = { groups: number; micros: number; detail: number };
export const DEFAULT_WIDTHS: PaneWidths = { groups: 240, micros: 232, detail: 380 };
/** The narrowest a dragged column gets. */
export const MIN_WIDTHS: PaneWidths = { groups: 160, micros: 160, detail: 280 };

/** A quarter of the business: under it a company is in a group by a side line. */
export const DEFAULT_PREFS: ThemesPrefs = { minPurity: 0.25, maxFloat: null, minAdv: null, sort: { key: "purity", dir: "desc" }, window: "126", widths: DEFAULT_WIDTHS };

const KEY = "ot:themes-prefs";

function reviveWidths(raw: unknown): PaneWidths {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof PaneWidths, unknown>>;
  const one = (key: keyof PaneWidths) => {
    const v = r[key];
    return typeof v === "number" && Number.isFinite(v) && v >= MIN_WIDTHS[key] && v <= 2000 ? Math.round(v) : DEFAULT_WIDTHS[key];
  };
  return { groups: one("groups"), micros: one("micros"), detail: one("detail") };
}

const limit = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);

export function revivePrefs(raw: unknown): ThemesPrefs {
  const r = raw as Partial<ThemesPrefs> | null | undefined;
  if (!r || typeof r !== "object") return DEFAULT_PREFS;
  const sort = r.sort as Partial<ThemesPrefs["sort"]> | undefined;
  return {
    minPurity: typeof r.minPurity === "number" && r.minPurity >= 0 && r.minPurity <= 1 ? r.minPurity : DEFAULT_PREFS.minPurity,
    maxFloat: limit(r.maxFloat),
    minAdv: limit(r.minAdv),
    sort: sort && SORT_KEYS.includes(sort.key as SortKey) ? { key: sort.key as SortKey, dir: sort.dir === "asc" ? "asc" : "desc" } : DEFAULT_PREFS.sort,
    window: r.window === "504" ? "504" : "126",
    widths: reviveWidths(r.widths),
  };
}

function load(): ThemesPrefs {
  try {
    return revivePrefs(JSON.parse(kv.getItem(KEY) ?? "null"));
  } catch {
    return DEFAULT_PREFS;
  }
}

const [prefs, setPrefs] = createSignal<ThemesPrefs>(load());
// Changed in another window.
kv.onExternalChange(KEY, () => setPrefs(load()));

export const themesPrefs = prefs;

export function setThemesPrefs(patch: Partial<ThemesPrefs>): void {
  const next = revivePrefs({ ...prefs(), ...patch });
  setPrefs(next);
  kv.setItem(KEY, JSON.stringify(next));
}
