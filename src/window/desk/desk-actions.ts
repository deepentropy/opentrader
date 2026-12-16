/*
 * The changes a Scalping Desk's windows take, each as a new state (the tab keeps it).
 */
import { DESK_SIZES, hasSymbol, newDeskWindowId, type DeskState, type DeskWindow, type DeskWindowKind } from "./desk-state";
import { freeSpot, tile, type Rect } from "./desk-geometry";
import type { LinkColor } from "../shell/tab-linking";
import { paneCount, type LayoutId } from "../chart/layouts";
import type { Sizing } from "../chart/layout-sizes";

const patch = (s: DeskState, id: string, change: (w: DeskWindow) => DeskWindow): DeskState => ({ ...s, windows: s.windows.map((w) => (w.id === id ? change(w) : w)) });

/** The window on top of the others (the last of the list). */
export function raised(s: DeskState, id: string): DeskState {
  const i = s.windows.findIndex((w) => w.id === id);
  if (i < 0 || i === s.windows.length - 1) return s;
  return { ...s, windows: [...s.windows.slice(0, i), ...s.windows.slice(i + 1), s.windows[i]] };
}

export function placed(s: DeskState, id: string, rect: Rect): DeskState {
  return patch(s, id, (w) => ({ ...w, ...rect }));
}

/** Several windows placed at once (a group moved together): window id → its place. */
export function placedMany(s: DeskState, rects: Record<string, Rect>): DeskState {
  return { ...s, windows: s.windows.map((w) => (rects[w.id] ? { ...w, ...rects[w.id] } : w)) };
}

export function closed(s: DeskState, id: string): DeskState {
  return { ...s, windows: s.windows.filter((w) => w.id !== id) };
}

/** The desk's own colour (undefined: none). */
export function withDeskLink(s: DeskState, link: LinkColor | undefined): DeskState {
  const { link: _drop, ...rest } = s;
  void _drop;
  return link ? { ...rest, link } : rest;
}

/** A new window of `kind` on top, at the first free spot of a desk `width` wide. It takes the symbol of `like` (the
 *  window in use), and the desk's colour, else `like`'s, so it shows the same symbol at once. */
export function added(s: DeskState, kind: DeskWindowKind, width: number, like: DeskWindow | undefined, symbol: string): DeskState {
  const size = DESK_SIZES[kind];
  const spot = freeSpot(s.windows, size.w, size.h, width);
  const win: DeskWindow = { id: newDeskWindowId(), kind, ...spot, ...size };
  const link = s.link ?? like?.link;
  if (link) win.link = link;
  if (kind === "list") win.symbols = like?.kind === "list" ? [...(like.symbols ?? [])] : [symbol];
  else if (hasSymbol(kind)) win.symbol = symbol;
  if (kind === "chart") win.interval = "1";
  return { ...s, windows: [...s.windows, win] };
}

/** A copy of a window beside it, on top. */
export function duplicated(s: DeskState, id: string, width: number): DeskState {
  const src = s.windows.find((w) => w.id === id);
  if (!src) return s;
  const spot = freeSpot(s.windows, src.w, src.h, width);
  // The copy names the same charts: it is given copies of them (screens/screen-charts.ts `claimPanes`).
  return { ...s, windows: [...s.windows, { ...src, symbols: src.symbols && [...src.symbols], panes: src.panes && [...src.panes], id: newDeskWindowId(), ...spot }] };
}

/** A window's own symbol. A linked window also sends it to its colour (the caller does: the colour's value lives
 *  outside the desk). */
export function withSymbol(s: DeskState, id: string, symbol: string): DeskState {
  return patch(s, id, (w) => ({ ...w, symbol }));
}

/** What `claimPanes` calls the chart in cell `cell` of the chart window `id`. */
export const cellClaimId = (id: string, cell: number): string => `${id}/${cell}`;

/** Chart windows given their charts: cell claim id (`cellClaimId`) → pane id (screens/screen-charts.ts `claimPanes`). */
export function withPanes(s: DeskState, assign: Record<string, string>): DeskState {
  return {
    ...s,
    windows: s.windows.map((w) => {
      if (w.kind !== "chart") return w;
      const count = paneCount(w.layout ?? "s");
      const panes = Array.from({ length: count }, (_, i) => assign[cellClaimId(w.id, i)] ?? w.panes?.[i]);
      if (panes.every((p, i) => p === w.panes?.[i])) return w;
      return { ...w, panes: panes.filter((p): p is string => !!p) };
    }),
  };
}

/** A chart window's layout: the charts past its cells go, the missing ones come as copies of its first chart. The
 *  splitter sizes of the former layout go too. */
export function withLayout(s: DeskState, id: string, layout: LayoutId): DeskState {
  return patch(s, id, (w) => {
    if ((w.layout ?? "s") === layout) return w;
    const { layout: _l, sizes: _s, ...rest } = w;
    void _l;
    void _s;
    const next: DeskWindow = { ...rest, panes: w.panes?.slice(0, paneCount(layout)) };
    if (layout !== "s") next.layout = layout;
    return next;
  });
}

/** A chart window's splitter sizes (undefined: equal sizes again). */
export function withSizes(s: DeskState, id: string, sizes: Sizing | undefined): DeskState {
  return patch(s, id, (w) => {
    const { sizes: _drop, ...rest } = w;
    void _drop;
    return sizes ? { ...rest, sizes } : rest;
  });
}

/** A chart window's drawing panel collapsed or expanded. */
export function withDrawingsClosed(s: DeskState, id: string, closed: boolean): DeskState {
  return patch(s, id, (w) => {
    const { drawingsClosed: _drop, ...rest } = w;
    void _drop;
    return closed ? { ...rest, drawingsClosed: true } : rest;
  });
}

/** A window's colour link (undefined: none). Leaving a colour keeps the symbol it showed (`shown`). */
export function withLink(s: DeskState, id: string, link: LinkColor | undefined, shown: string | undefined): DeskState {
  return patch(s, id, (w) => {
    const next: DeskWindow = { ...w };
    const symbol = hasSymbol(w.kind) ? (shown ?? w.symbol) : w.symbol;
    if (symbol) next.symbol = symbol;
    else delete next.symbol;
    if (link) next.link = link;
    else delete next.link;
    return next;
  });
}

/** A list's rows with `symbol` added at the end (once). */
export function withRow(s: DeskState, id: string, symbol: string): DeskState {
  return patch(s, id, (w) => ((w.symbols ?? []).some((x) => x.toUpperCase() === symbol.toUpperCase()) ? w : { ...w, symbols: [...(w.symbols ?? []), symbol] }));
}

/** A list window showing the watchlist `listId`, or its own rows again (undefined). */
export function withWatchlist(s: DeskState, id: string, listId: string | undefined): DeskState {
  return patch(s, id, (w) => {
    const next: DeskWindow = { ...w };
    if (listId) next.watchlist = listId;
    else delete next.watchlist;
    return next;
  });
}

/** A list's own rows put in the order `order`: the same rows, each once, or nothing changes. */
export function withRowOrder(s: DeskState, id: string, order: readonly string[]): DeskState {
  return patch(s, id, (w) => {
    const rows = w.symbols ?? [];
    const same = order.length === rows.length && new Set(order).size === order.length && rows.every((x) => order.includes(x));
    return same && order.some((x, i) => x !== rows[i]) ? { ...w, symbols: [...order] } : w;
  });
}

export function withoutRow(s: DeskState, id: string, symbol: string): DeskState {
  return patch(s, id, (w) => ({ ...w, symbols: (w.symbols ?? []).filter((x) => x !== symbol) }));
}

/** Every window laid out to fill the desk. */
export function tiled(s: DeskState, width: number, height: number): DeskState {
  return { ...s, windows: tile(s.windows, width, height) };
}

/** Every symbol the desk shows level 1 of: each window's shown symbol and the lists' rows (`rows`: a list's rows,
 *  its watchlist's when it shows one). The account windows' rows carry the broker's own prices. */
export function deskSymbols(s: DeskState, shown: (w: DeskWindow) => string | undefined, rows: (w: DeskWindow) => readonly string[] = (w) => w.symbols ?? []): string[] {
  const out = new Set<string>();
  for (const w of s.windows) {
    if (w.kind === "list") for (const x of rows(w)) out.add(x);
    else if (hasSymbol(w.kind)) {
      const sym = shown(w);
      if (sym) out.add(sym);
    }
  }
  return [...out];
}
