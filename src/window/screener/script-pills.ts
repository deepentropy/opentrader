/*
 * The pills of the script screener as they start: one per output of a new indicator, not set, and the plots an
 * indicator keeps out of view, which get no pill and no column unless asked for.
 */
import type { IndicatorRegistryEntry } from "lightweight-charts-indicators";
import type { ScriptColumn, ScriptFilter } from "../../data/script-screen";

/** Pills a new indicator starts with (the reference: its first ten outputs). */
const MAX_PILLS = 10;

const newFilterId = () => `f_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

/** A pill of a column, not set: a value's "Above" with no value yet, a signal's with no operation. */
export const blankFilter = (c: Pick<ScriptColumn, "key" | "kind"> | undefined, key: string, id = newFilterId()): ScriptFilter => ({
  id,
  key,
  op: c?.kind === "signal" ? null : "above",
  value: null,
});

/** Plots an indicator keeps out of view (display none): not a column or a pill unless asked for. */
export function hiddenPlots(e: IndicatorRegistryEntry | undefined): Set<string> {
  return new Set((e?.plotConfig ?? []).filter((p) => (p as { display?: string }).display === "none").map((p) => `out:${p.id}`));
}

/** The pills of a new indicator: one per output, up to ten, not set. */
export function initialFilters(e: IndicatorRegistryEntry | undefined, cols: ScriptColumn[]): ScriptFilter[] {
  const hidden = hiddenPlots(e);
  return cols.filter((c) => !hidden.has(c.key)).slice(0, MAX_PILLS).map((c) => blankFilter(c, c.key));
}
