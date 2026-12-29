/*
 * Favourite intervals — a global, persisted store (ported from the reference
 * mock's interval-favorites.ts, adapted to a SolidJS module-level signal).
 *
 * The favourited-interval set drives BOTH the quick-access
 * buttons on the header strip and the filled stars in the chart-interval
 * dropdown. It's a single global preference shared across charts and persisted
 * through kv (data/kv.ts). Keyed by canonical interval id ("10S", "60", "1D") — the
 * same ids the chart-interval dropdown rows + ChartView's `interval` prop use.
 */
import { createSignal } from "solid-js";
import { intervalKind as readInterval, type IntervalKind } from "../../data/interval";
import * as kv from "../../data/kv";

const STORAGE_KEY = "ot:favorite-intervals";

/** Live default-favourite ids — match the original static header strip. */
export const DEFAULT_FAVORITE_INTERVALS = ["10S", "1", "5", "15", "60", "240", "1D", "1W"];

/** Order of the interval kinds (ticks, seconds, minutes, hours, days, weeks,
 *  months, ranges). */
const KIND_RANK: Record<string, number> = { T: 0, S: 1, "": 2, H: 3, D: 4, W: 5, M: 6, R: 7 };

/** The menu's letter of each kind the shared reader gives (minutes: none). */
const KIND_LETTER: Record<IntervalKind, string> = { tick: "T", second: "S", minute: "", hour: "H", day: "D", week: "W", month: "M", range: "R" };

/** Kind and multiplier of an interval id; minute ids that are whole hours
 *  are hours ("H", n in hours). */
export function intervalKind(id: string): { kind: string; n: number } {
  const iv = readInterval(id);
  if (!iv) return { kind: "?", n: 0 };
  if (iv.kind === "minute" && iv.count % 60 === 0) return { kind: "H", n: iv.count / 60 };
  return { kind: KIND_LETTER[iv.kind], n: iv.count };
}

/** Menu order: by kind (… minutes, hours, days, weeks, months, range), then
 *  by multiplier. */
export function compareIntervals(a: string, b: string): number {
  const ka = intervalKind(a);
  const kb = intervalKind(b);
  if (ka.kind !== kb.kind) return (KIND_RANK[ka.kind] ?? 9) - (KIND_RANK[kb.kind] ?? 9);
  return ka.n - kb.n;
}

function sortIntervals(ids: string[]): string[] {
  return [...new Set(ids)].sort(compareIntervals);
}

function load(): string[] {
  try {
    const raw = kv.getItem(STORAGE_KEY);
    if (raw) return sortIntervals(JSON.parse(raw) as string[]);
  } catch {
    /* malformed / unavailable — fall back to defaults */
  }
  return [...DEFAULT_FAVORITE_INTERVALS];
}

const [favorites, setFavorites] = createSignal<string[]>(load());

// Live cross-window sync: re-seed from storage on another window's change.
kv.onExternalChange(STORAGE_KEY, () => setFavorites(load()));

/** Live, ordered list of favourited interval ids (global + persisted). */
export const favoriteIntervals = favorites;

/** Toggle an interval's favourited state; persists + notifies all readers. */
export function toggleFavoriteInterval(id: string): void {
  const cur = favorites();
  const next = cur.includes(id) ? cur.filter((x) => x !== id) : sortIntervals([...cur, id]);
  setFavorites(next);
  try {
    kv.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* best-effort */
  }
}

/** Short header-strip label for an interval id ("10S"→"10s", "60"→"1h", "1D"→"D"). The letter reads either case. */
export function shortIntervalLabel(id: string): string {
  const iv = readInterval(id.toUpperCase());
  if (!iv) return id;
  switch (iv.kind) {
    case "second":
      return `${iv.count}s`; // "10S" → "10s"
    case "minute":
      return iv.count % 60 === 0 ? `${iv.count / 60}h` : `${iv.count}m`; // 60→"1h", 15→"15m"
    case "day":
    case "week":
    case "month":
      return iv.count === 1 ? KIND_LETTER[iv.kind] : `${iv.count}${KIND_LETTER[iv.kind]}`; // "1D"→"D", "3D"→"3D"
    default:
      return id; // tick counts and ranges
  }
}

/** The words of each kind in a long label. */
const KIND_WORD: Record<IntervalKind, string> = { tick: "tick", second: "second", minute: "minute", hour: "hour", day: "day", week: "week", month: "month", range: "range" };

/** Long interval name — the header-strip tooltip ("10S"→"10 seconds",
 *  "60"→"1 hour", "1D"→"1 day"); same wording as the interval menu rows. */
export function longIntervalLabel(id: string): string {
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  const iv = readInterval(id.toUpperCase());
  if (!iv) return id;
  if (iv.kind === "minute" && iv.count % 60 === 0) return plural(iv.count / 60, "hour");
  return plural(iv.count, KIND_WORD[iv.kind]);
}
