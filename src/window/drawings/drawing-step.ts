/*
 * One undo step of a scope key's drawings applied as a difference: another window, or the account sync, may have
 * changed the same list since the step was made, and those drawings are not the step's.
 */
import { unwrap } from "solid-js/store";
import type { Drawing } from "lightweight-charts-drawing/core/types";

const same = (a: unknown, b: unknown): boolean => unwrap(a) === unwrap(b) || JSON.stringify(a) === JSON.stringify(b);

/** `d` with the fields that differ between `from` and `to` as they are in `to`. */
function withChange(d: Drawing, from: Drawing, to: Drawing): Drawing {
  if (same(from, to)) return d;
  const out = { ...d } as unknown as Record<string, unknown>;
  const [a, b] = [from, to] as unknown as Record<string, unknown>[];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (same(a[k], b[k])) continue;
    if (k in b) out[k] = b[k];
    else delete out[k];
  }
  return out as unknown as Drawing;
}

/** `item` right behind its nearest neighbour below in `order` that `list` holds, else at the bottom. */
function insertAfterNeighbour(list: Drawing[], item: Drawing, order: Drawing[]): void {
  for (let i = order.findIndex((d) => d.id === item.id) - 1; i >= 0; i--) {
    const at = list.findIndex((d) => d.id === order[i].id);
    if (at >= 0) return void list.splice(at + 1, 0, item);
  }
  list.unshift(item);
}

/** `current` with the step from the list `from` to the list `to`: the drawings it added, removed, changed or put in
 *  another order. The others stay as they are; a drawing removed elsewhere since is not brought back by a change. */
export function applyDrawingStep(current: Drawing[], from: Drawing[], to: Drawing[]): Drawing[] {
  const was = new Map(from.map((d) => [d.id, d]));
  const will = new Map(to.map((d) => [d.id, d]));
  const kept = current
    .filter((d) => will.has(d.id) || !was.has(d.id))
    .map((d) => (was.has(d.id) ? withChange(d, was.get(d.id)!, will.get(d.id)!) : d));
  const here = new Set(kept.map((d) => d.id));
  const stay = from.filter((d) => will.has(d.id));
  const reordered = to.filter((d) => was.has(d.id)).some((d, i) => d.id !== stay[i]?.id);
  let next = kept;
  if (reordered) {
    // The step's order, the drawings it does not know where they are among the ones below them.
    const byId = new Map(kept.map((d) => [d.id, d]));
    next = to.flatMap((d) => byId.get(d.id) ?? []);
    for (const d of kept) if (!will.has(d.id)) insertAfterNeighbour(next, d, kept);
  }
  for (const d of to) if (!was.has(d.id) && !here.has(d.id)) insertAfterNeighbour(next, d, to);
  return next;
}
