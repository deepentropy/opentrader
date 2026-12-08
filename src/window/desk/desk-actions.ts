/*
 * The changes a Scalping Desk's windows take, each as a new state (the tab keeps it).
 */
import { DESK_SIZES, newDeskWindowId, type DeskState, type DeskWindow, type DeskWindowKind } from "./desk-state";
import { freeSpot, tile, type Rect } from "./desk-geometry";
import type { LinkColor } from "../shell/tab-linking";

const patch = (s: DeskState, id: string, change: (w: DeskWindow) => DeskWindow): DeskState => ({ windows: s.windows.map((w) => (w.id === id ? change(w) : w)) });

/** The window on top of the others (the last of the list). */
export function raised(s: DeskState, id: string): DeskState {
  const i = s.windows.findIndex((w) => w.id === id);
  if (i < 0 || i === s.windows.length - 1) return s;
  return { windows: [...s.windows.slice(0, i), ...s.windows.slice(i + 1), s.windows[i]] };
}

export function placed(s: DeskState, id: string, rect: Rect): DeskState {
  return patch(s, id, (w) => ({ ...w, ...rect }));
}

export function closed(s: DeskState, id: string): DeskState {
  return { windows: s.windows.filter((w) => w.id !== id) };
}

/** A new window of `kind` on top, at the first free spot of a desk `width` wide. It takes the symbol and the colour
 *  of `like` (the window in use), so it shows the same symbol at once. */
export function added(s: DeskState, kind: DeskWindowKind, width: number, like: DeskWindow | undefined, symbol: string): DeskState {
  const size = DESK_SIZES[kind];
  const spot = freeSpot(s.windows, size.w, size.h, width);
  const win: DeskWindow = { id: newDeskWindowId(), kind, ...spot, ...size };
  if (like?.link) win.link = like.link;
  if (kind === "list") win.symbols = like?.kind === "list" ? [...(like.symbols ?? [])] : [symbol];
  else win.symbol = symbol;
  if (kind === "chart") win.interval = "1";
  return { windows: [...s.windows, win] };
}

/** A copy of a window beside it, on top. */
export function duplicated(s: DeskState, id: string, width: number): DeskState {
  const src = s.windows.find((w) => w.id === id);
  if (!src) return s;
  const spot = freeSpot(s.windows, src.w, src.h, width);
  return { windows: [...s.windows, { ...src, symbols: src.symbols && [...src.symbols], id: newDeskWindowId(), ...spot }] };
}

/** A window's own symbol. A linked window also sends it to its colour (the caller does: the colour's value lives
 *  outside the desk). */
export function withSymbol(s: DeskState, id: string, symbol: string): DeskState {
  return patch(s, id, (w) => ({ ...w, symbol }));
}

/** Chart windows given their chart: window id → pane id (screens/screen-charts.ts `claimPanes`). */
export function withPanes(s: DeskState, assign: Record<string, string>): DeskState {
  return { windows: s.windows.map((w) => (assign[w.id] ? { ...w, pane: assign[w.id] } : w)) };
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
    const next: DeskWindow = { ...w, symbol: w.kind === "list" ? w.symbol : (shown ?? w.symbol) };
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

export function withoutRow(s: DeskState, id: string, symbol: string): DeskState {
  return patch(s, id, (w) => ({ ...w, symbols: (w.symbols ?? []).filter((x) => x !== symbol) }));
}

/** Every window laid out to fill the desk. */
export function tiled(s: DeskState, width: number, height: number): DeskState {
  return { windows: tile(s.windows, width, height) };
}

/** Every symbol the desk shows level 1 of: each window's shown symbol and the lists' rows (`rows`: a list's rows,
 *  its watchlist's when it shows one). */
export function deskSymbols(s: DeskState, shown: (w: DeskWindow) => string | undefined, rows: (w: DeskWindow) => readonly string[] = (w) => w.symbols ?? []): string[] {
  const out = new Set<string>();
  for (const w of s.windows) {
    if (w.kind === "list") for (const x of rows(w)) out.add(x);
    else {
      const sym = shown(w);
      if (sym) out.add(sym);
    }
  }
  return [...out];
}
