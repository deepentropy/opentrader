/*
 * Order of the objects of one chart pane: its sources (main series, studies,
 * compared symbols) and its drawings in one list, front object first. The
 * Object tree shows this list and the chart draws in it.
 *
 * Saved as: the pane's source order (PaneChart.sourceOrder), the order of
 * the drawings among themselves (their array), and per drawing the source it
 * sits right in front of (`over`; absent = behind every source of its pane).
 * The drawings of a chart come from three arrays, one per sync scope (drawing-store.ts): a drawing put in front of
 * one of a later scope, or behind one of an earlier scope, keeps that in its `level`.
 */
import type { Drawing } from "lightweight-charts-drawing/core/types";

export type TreeItem = { kind: "source" | "drawing"; id: string };

/** A drawing with its place among the sources and its level (persisted fields
 *  the drawing type does not declare). */
export type PlacedDrawing = Drawing & { over?: string; level?: number };
export const overOf = (d: Drawing): string | undefined => (d as PlacedDrawing).over;
export const levelOf = (d: Drawing): number => (d as PlacedDrawing).level ?? 0;

/** The drawings of a chart in the order they are drawn, from its scopes one after the other. */
export function byLevel(drawings: Drawing[]): Drawing[] {
  return drawings.some((d) => levelOf(d) !== 0) ? drawings.slice().sort((a, b) => levelOf(a) - levelOf(b)) : drawings;
}

/** `list` (in the order wanted) with the levels that make `byLevel` give that order; `scopeOf`: the place of a
 *  drawing's scope among the chart's. The fewest drawings change: raised from the back, or lowered from the front. */
export function withLevels(list: Drawing[], scopeOf: (d: Drawing) => number): Drawing[] {
  const walk = (step: 1 | -1) => {
    const out = list.slice();
    let changed = 0;
    let level = -step * Infinity;
    let scope = 0;
    for (let i = step > 0 ? 0 : list.length - 1; i >= 0 && i < list.length; i += step) {
      const own = levelOf(list[i]);
      const ownScope = scopeOf(list[i]);
      // Past the one before in this direction: its level, or the next when its scope comes on the wrong side.
      const needed = level + ((ownScope - scope) * step < 0 ? step : 0);
      if ((own - needed) * step < 0) {
        out[i] = { ...list[i], level: needed || undefined } as PlacedDrawing;
        changed++;
        level = needed;
      } else level = own;
      scope = ownScope;
    }
    return { out, changed };
  };
  const up = walk(1);
  if (!up.changed) return list;
  const down = walk(-1);
  return down.changed < up.changed ? down.out : up.out;
}

/** Items of one pane, front first. `sources`: the pane's source ids, front
 *  first. `drawings`: the pane's drawings, front first, with the source each
 *  one sits in front of (an unknown source = behind them all). */
export function paneItems(sources: string[], drawings: { id: string; over?: string }[]): TreeItem[] {
  const out: TreeItem[] = [];
  for (const s of sources) {
    for (const d of drawings) if (d.over === s) out.push({ kind: "drawing", id: d.id });
    out.push({ kind: "source", id: s });
  }
  for (const d of drawings) if (!d.over || !sources.includes(d.over)) out.push({ kind: "drawing", id: d.id });
  return out;
}

/** `items` with `id` moved right above / below `target`; null when either is
 *  missing or nothing moves. */
export function moveItem(items: TreeItem[], id: string, target: string, below: boolean): TreeItem[] | null {
  const from = items.findIndex((x) => x.id === id);
  if (from < 0 || id === target || !items.some((x) => x.id === target)) return null;
  const next = items.slice();
  const [it] = next.splice(from, 1);
  next.splice(next.findIndex((x) => x.id === target) + (below ? 1 : 0), 0, it);
  return next.every((x, i) => x.id === items[i].id) ? null : next;
}

/** What `items` saves: the sources and the drawings in order, and for every
 *  drawing the source right behind it (null = none). */
export function splitItems(items: TreeItem[]): { sources: string[]; drawings: string[]; over: Record<string, string | null> } {
  const sources: string[] = [];
  const drawings: string[] = [];
  const over: Record<string, string | null> = {};
  let behind: string | null = null;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === "source") {
      behind = it.id;
      sources.unshift(it.id);
    } else {
      over[it.id] = behind;
      drawings.unshift(it.id);
    }
  }
  return { sources, drawings, over };
}

/** `rows` in the saved source order (front first), the ones it does not list
 *  after them in their given order: the legend lists a pane's sources as the
 *  Object tree does. */
export function inSourceOrder<T extends { id: string }>(rows: T[], saved: string[] | undefined): T[] {
  if (!saved?.length) return rows;
  const rank = (id: string) => {
    const k = saved.indexOf(id);
    return k < 0 ? saved.length : k;
  };
  return rows.slice().sort((a, b) => rank(a.id) - rank(b.id));
}
