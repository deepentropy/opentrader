/*
 * The saved sizes of a chart's panes (reference rule: a pane keeps its size and its collapsed state in the layout,
 * through "Hide indicators", a reload or a tab switch). A pane's size is the chart library's stretch factor (its
 * share of the chart height); it is kept under every source id the pane holds (`_series` for the price pane), so it
 * follows the pane when the panes are reordered and comes back when the pane is drawn again.
 */

/** A pane's stretch factor; `collapsed`: the factor it is restored to (absent = not collapsed). */
export type PaneSize = { f: number; collapsed?: number };
export type PaneSizes = Record<string, PaneSize>;

/** A pane drawn now: its source ids, its stretch factor and, collapsed, the factor it is restored to. */
export type LivePane = { ids: string[]; f: number; collapsed?: number };

const round = (v: number) => Math.round(v * 1e6) / 1e6;

/** The saved size of the pane holding `ids`: the first of them with one. */
export function savedPaneSize(ids: readonly string[], saved: PaneSizes | undefined): PaneSize | undefined {
  if (!saved) return undefined;
  for (const id of ids) if (saved[id]) return saved[id];
  return undefined;
}

/** The sizes to save: the panes drawn now, then the saved sizes of the sources still on the chart but not drawn
 *  (hidden indicators); the sources gone take theirs with them. Undefined when there is none. */
export function capturePaneSizes(panes: readonly LivePane[], saved: PaneSizes | undefined, sources: ReadonlySet<string>): PaneSizes | undefined {
  const out: PaneSizes = {};
  for (const p of panes) {
    const size: PaneSize = p.collapsed === undefined ? { f: round(p.f) } : { f: round(p.f), collapsed: round(p.collapsed) };
    for (const id of p.ids) out[id] = size;
  }
  for (const [id, s] of Object.entries(saved ?? {})) if (!(id in out) && sources.has(id)) out[id] = s;
  return Object.keys(out).length ? out : undefined;
}

/** The two factors are the same size (the saved one is rounded). */
export function sameFactor(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-5 * Math.max(1, Math.abs(b));
}

/** Saved sizes read back: positive factors only, ids renamed by the study library kept with their pane. */
export function revivePaneSizes(raw: unknown, renamed?: ReadonlyMap<string, string>): PaneSizes | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
  const out: PaneSizes = {};
  for (const [id, s] of Object.entries(raw as Record<string, unknown>)) {
    const v = s as Partial<PaneSize> | null;
    if (!v || !ok(v.f)) continue;
    out[renamed?.get(id) ?? id] = ok(v.collapsed) ? { f: v.f, collapsed: v.collapsed } : { f: v.f };
  }
  return Object.keys(out).length ? out : undefined;
}
