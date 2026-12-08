/*
 * What a Scalping Desk tab keeps: its windows, each with its kind, place, size, symbol and colour link. The order of
 * the list is the stacking order (the last one is on top).
 *
 * Window kinds:
 *  - "quote"  level 1 of one symbol: last, change, bid and ask with their sizes, the day's figures;
 *  - "tape"   time and sales of one symbol;
 *  - "chart"  a small chart of one symbol;
 *  - "list"   level 1 of several symbols, one per row (a click sends the row's symbol to the windows of its colour):
 *             its own rows, or the symbols of one of the user's watchlists.
 */
import { LINK_PALETTE, type LinkColor } from "../shell/tab-linking";

export type DeskWindowKind = "quote" | "tape" | "chart" | "list";

export type DeskWindow = {
  id: string;
  kind: DeskWindowKind;
  /** Place and size in the desk, CSS pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Full symbol ("NASDAQ:AAPL") of a quote, tape or chart window. A linked window shows its colour's symbol. */
  symbol?: string;
  /** Rows of a list window, full symbols. */
  symbols?: string[];
  /** Id of the watchlist a list window shows in place of its own rows (they are kept for when it stops). */
  watchlist?: string;
  /** Interval of a chart window. */
  interval?: string;
  /** Colour link: the windows of one colour show the same symbol, with the tabs linked to that colour. */
  link?: LinkColor;
};

export type DeskState = { windows: DeskWindow[] };

/** Windows snap to this grid, and to each other's edges. */
export const DESK_GRID = 8;
export const DESK_MIN_W = 160;
export const DESK_MIN_H = 96;

/** Size of a new window of each kind. */
export const DESK_SIZES: Record<DeskWindowKind, { w: number; h: number }> = {
  quote: { w: 288, h: 216 },
  tape: { w: 232, h: 360 },
  chart: { w: 440, h: 288 },
  list: { w: 520, h: 360 },
};

/** Intervals a chart window offers. */
export const DESK_INTERVALS = ["1", "5", "15", "60", "1D"] as const;

let seq = 0;
export function newDeskWindowId(): string {
  return `dw-${Date.now().toString(36)}-${(seq++).toString(36)}`;
}

const STARTER_LIST = ["AMEX:SPY", "NASDAQ:QQQ", "AMEX:IWM", "NASDAQ:AAPL", "NASDAQ:NVDA", "NASDAQ:TSLA", "NASDAQ:AMD", "NASDAQ:MSFT", "NASDAQ:META", "NASDAQ:AMZN"];

/** A new desk: a quote list whose rows drive a quote window, a tape and a chart of the same colour. */
export function newDesk(): DeskState {
  const link: LinkColor = "Red";
  const symbol = STARTER_LIST[0];
  return {
    windows: [
      { id: newDeskWindowId(), kind: "list", x: 8, y: 8, ...DESK_SIZES.list, symbols: [...STARTER_LIST], link },
      { id: newDeskWindowId(), kind: "quote", x: 536, y: 8, ...DESK_SIZES.quote, symbol, link },
      { id: newDeskWindowId(), kind: "tape", x: 832, y: 8, ...DESK_SIZES.tape, symbol, link },
      { id: newDeskWindowId(), kind: "chart", x: 8, y: 376, w: 816, h: 288, symbol, interval: "1", link },
    ],
  };
}

const KINDS: readonly DeskWindowKind[] = ["quote", "tape", "chart", "list"];
const num = (v: unknown, min: number, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(min, Math.round(v)) : fallback);

function reviveWindow(raw: unknown): DeskWindow | null {
  const r = raw as Partial<DeskWindow> | null | undefined;
  if (!r || typeof r !== "object" || !KINDS.includes(r.kind as DeskWindowKind)) return null;
  const kind = r.kind as DeskWindowKind;
  const size = DESK_SIZES[kind];
  const out: DeskWindow = {
    id: typeof r.id === "string" && r.id ? r.id : newDeskWindowId(),
    kind,
    x: num(r.x, 0, 0),
    y: num(r.y, 0, 0),
    w: num(r.w, DESK_MIN_W, size.w),
    h: num(r.h, DESK_MIN_H, size.h),
  };
  if (typeof r.symbol === "string" && r.symbol) out.symbol = r.symbol;
  if (kind === "list") out.symbols = Array.isArray(r.symbols) ? r.symbols.filter((s): s is string => typeof s === "string" && !!s) : [];
  if (kind === "list" && typeof r.watchlist === "string" && r.watchlist) out.watchlist = r.watchlist;
  if (kind === "chart") out.interval = typeof r.interval === "string" && (DESK_INTERVALS as readonly string[]).includes(r.interval) ? r.interval : "1";
  if (LINK_PALETTE.some((p) => p.color === r.link)) out.link = r.link;
  return out;
}

/** A stored desk read back; malformed windows are dropped, two windows never share an id. */
export function reviveDesk(raw: unknown): DeskState {
  const list = (raw as { windows?: unknown } | null | undefined)?.windows;
  if (!Array.isArray(list)) return newDesk();
  const seen = new Set<string>();
  const windows: DeskWindow[] = [];
  for (const item of list) {
    const w = reviveWindow(item);
    if (!w) continue;
    if (seen.has(w.id)) w.id = newDeskWindowId();
    seen.add(w.id);
    windows.push(w);
  }
  return { windows };
}
