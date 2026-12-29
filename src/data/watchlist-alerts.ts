/*
 * Watchlist list alerts — what ties a list's price-move alert to its rows: the
 * shapes the store keeps per list (threshold, creation time, paused) and the
 * (list, symbol) pairs that already fired. The thresholds themselves are saved
 * with the lists, by ./watchlist-store.
 */
import * as kv from "./kv";

/** Per-list price-move alert: notify when any symbol's |change%| ≥ threshold.
 *  Keyed by list id; absent = no alert. A local list alert. */
export type AlertMap = Record<string, number>;
/** When a list alert was made and whether it is paused (the Alerts panel's
 *  date-created sort, Pause / Restart). Keyed by list id like the thresholds. */
export type ListAlertMeta = { createdAt: number; paused?: boolean };
export type AlertMetaMap = Record<string, ListAlertMeta>;

// ── List-alert fired dedupe ─────────────────────────────────────────────────
// The fired (list, symbol) entries behind the per-list price-move alert. Lives
// here (not in Watchlist.tsx, whose module-scope evaluator consumes it) so
// deleteList can clear a removed list's entries without an import cycle.
// Persists to kv so a reload doesn't re-fire; saving a new threshold re-arms
// the list (clearFiredForList, from the watchlist's saveAlert).
const FIRED_ALERTS_KEY = "ot:watchlist:list-alert-fired:v1";
function loadFiredAlerts(): Set<string> {
  try {
    const raw = kv.getItem(FIRED_ALERTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return new Set(parsed.filter((k) => typeof k === "string"));
    }
  } catch {
    /* malformed — start empty */
  }
  return new Set();
}
/** The fired `${listId}:${SYMBOL}` keys — mutate via has/add + saveFiredAlerts. */
export const firedAlerts = loadFiredAlerts();
export function saveFiredAlerts(): void {
  try {
    kv.setItem(FIRED_ALERTS_KEY, JSON.stringify([...firedAlerts]));
  } catch {
    /* best-effort */
  }
}
kv.onExternalChange(FIRED_ALERTS_KEY, () => {
  firedAlerts.clear();
  for (const k of loadFiredAlerts()) firedAlerts.add(k);
});

/** Re-arm a list's alert: forget its fired (list, symbol) entries. */
export function clearFiredForList(listId: string): void {
  let changed = false;
  for (const k of [...firedAlerts]) {
    if (k.startsWith(`${listId}:`)) {
      firedAlerts.delete(k);
      changed = true;
    }
  }
  if (changed) saveFiredAlerts();
}
