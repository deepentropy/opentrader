/*
 * Where the Scalping Desk's windows go: a move or a resize snaps to the grid and to the other windows' edges, and
 * "Tile" lays every window out in the room at hand. Windows selected together move together.
 */
import { DESK_GRID, DESK_MIN_H, DESK_MIN_W, type DeskWindow } from "./desk-state";

export type Rect = { x: number; y: number; w: number; h: number };
/** The edges a resize moves: -1 the start edge (left, top), 1 the end edge, 0 none. */
export type Edges = { x: -1 | 0 | 1; y: -1 | 0 | 1 };

/** An edge this close to another window's edge takes its place. */
const SNAP = 6;

const toGrid = (v: number) => Math.round(v / DESK_GRID) * DESK_GRID;

/** `v` moved onto the nearest of `lines` when within SNAP, else onto the grid. */
function snapped(v: number, lines: readonly number[]): number {
  let best = toGrid(v);
  let dist = SNAP + 1;
  for (const line of lines) {
    const d = Math.abs(line - v);
    if (d < dist) {
      best = line;
      dist = d;
    }
  }
  return best;
}

/** The vertical and horizontal lines the other windows give: their edges, and the desk's start. */
function linesOf(others: readonly Rect[]): { xs: number[]; ys: number[] } {
  const xs = [0];
  const ys = [0];
  for (const o of others) {
    xs.push(o.x, o.x + o.w);
    ys.push(o.y, o.y + o.h);
  }
  return { xs, ys };
}

/** A window moved to (x, y): its start edges snap, or its end edges when those are nearer a line; never before the
 *  desk's start. */
export function snapMove(rect: Rect, x: number, y: number, others: readonly Rect[]): Rect {
  const { xs, ys } = linesOf(others);
  const axis = (pos: number, size: number, lines: number[]) => {
    const start = snapped(pos, lines);
    const end = snapped(pos + size, lines) - size;
    const pick = Math.abs(end - pos) < Math.abs(start - pos) && lines.includes(end + size) ? end : start;
    return Math.max(0, pick);
  };
  return { ...rect, x: axis(x, rect.w, xs), y: axis(y, rect.h, ys) };
}

/** Several windows moved together by (dx, dy): their bounding box snaps as one window does, and every window takes
 *  the same move. */
export function snapMoveGroup(rects: readonly Rect[], dx: number, dy: number, others: readonly Rect[]): Rect[] {
  if (!rects.length) return [];
  const x0 = Math.min(...rects.map((r) => r.x));
  const y0 = Math.min(...rects.map((r) => r.y));
  const box = { x: x0, y: y0, w: Math.max(...rects.map((r) => r.x + r.w)) - x0, h: Math.max(...rects.map((r) => r.y + r.h)) - y0 };
  const to = snapMove(box, x0 + dx, y0 + dy, others);
  return rects.map((r) => ({ ...r, x: r.x + to.x - x0, y: r.y + to.y - y0 }));
}

/** The windows a rectangle drawn on the desk touches. */
export function touchedBy<T extends Rect>(area: Rect, windows: readonly T[]): T[] {
  return windows.filter((w) => w.x < area.x + area.w && area.x < w.x + w.w && w.y < area.y + area.h && area.y < w.y + w.h);
}

/** A window resized by dragging `edges` by (dx, dy) from `rect`: the dragged edges snap, the size keeps its
 *  minimum, and the start edges stay in the desk. */
export function snapResize(rect: Rect, edges: Edges, dx: number, dy: number, others: readonly Rect[]): Rect {
  const { xs, ys } = linesOf(others);
  const axis = (pos: number, size: number, edge: -1 | 0 | 1, d: number, min: number, lines: number[]): [number, number] => {
    if (edge === 1) return [pos, Math.max(min, snapped(pos + size + d, lines) - pos)];
    if (edge === -1) {
      const end = pos + size;
      const start = Math.max(0, Math.min(end - min, snapped(pos + d, lines)));
      return [start, end - start];
    }
    return [pos, size];
  };
  const [x, w] = axis(rect.x, rect.w, edges.x, dx, DESK_MIN_W, xs);
  const [y, h] = axis(rect.y, rect.h, edges.y, dy, DESK_MIN_H, ys);
  return { x, y, w, h };
}

/** Every window laid out in a grid that fills `width` × `height`, in their order: as many columns as keep the cells
 *  wider than tall, each window at its cell's size. */
export function tile(windows: readonly DeskWindow[], width: number, height: number): DeskWindow[] {
  const n = windows.length;
  if (!n) return [];
  const gap = DESK_GRID;
  const cols = Math.max(1, Math.min(n, Math.round(Math.sqrt((n * width) / Math.max(1, height) / 1.2))));
  const rows = Math.ceil(n / cols);
  const w = Math.max(DESK_MIN_W, Math.floor((width - gap * (cols + 1)) / cols / DESK_GRID) * DESK_GRID);
  const h = Math.max(DESK_MIN_H, Math.floor((height - gap * (rows + 1)) / rows / DESK_GRID) * DESK_GRID);
  return windows.map((win, i) => ({ ...win, x: gap + (i % cols) * (w + gap), y: gap + Math.floor(i / cols) * (h + gap), w, h }));
}

/** The place of a new window of size (w, h): the first free spot on the grid's rows, left to right, in a desk
 *  `width` wide; under everything when none is free. */
export function freeSpot(windows: readonly Rect[], w: number, h: number, width: number): { x: number; y: number } {
  const gap = DESK_GRID;
  const hits = (x: number, y: number) => windows.some((o) => x < o.x + o.w + gap && o.x < x + w + gap && y < o.y + o.h + gap && o.y < y + h + gap);
  const bottom = windows.reduce((m, o) => Math.max(m, o.y + o.h), 0);
  const step = DESK_GRID * 4;
  for (let y = gap; y <= bottom; y += step) {
    for (let x = gap; x + w + gap <= Math.max(width, w + 2 * gap); x += step) {
      if (!hits(x, y)) return { x, y };
    }
  }
  return { x: gap, y: bottom ? bottom + gap : gap };
}
