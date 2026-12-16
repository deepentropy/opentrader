/*
 * What a Scalping Desk tab keeps: its windows, each with its kind, place, size, symbol and colour link. The order of
 * the list is the stacking order (the last one is on top).
 *
 * Window kinds:
 *  - "quote"  level 1 of one symbol: last, change, bid and ask with their sizes, the day's figures;
 *  - "tape"   time and sales of one symbol;
 *  - "chart"  charts of one symbol, a chart tab's charts (intervals, chart types, indicators, drawings), one or several
 *             in a layout of the chart tabs' templates;
 *  - "list"   level 1 of several symbols, one per row (a click sends the row's symbol to the windows of its colour):
 *             its own rows, or the symbols of one of the user's watchlists, with its sections;
 *  - "positions", "orders", "trades"   the connected broker's open positions, working orders and past trades (its
 *             fills), as the account manager's tables: a click on a row sends its symbol to the windows of its colour.
 *
 * The desk's own colour (`link`, picked in its bar) is the colour its actions go to: a new window joins it, and a
 * quote list without a colour of its own sends its rows' symbols to it.
 */
import { LINK_PALETTE, type LinkColor } from "../shell/tab-linking";
import { LAYOUT_SPECS, paneCount, type LayoutId } from "../chart/layouts";
import { sizingFits, type Sizing } from "../chart/layout-sizes";

export type DeskWindowKind = "quote" | "tape" | "chart" | "list" | "positions" | "orders" | "trades";

/** The kinds that show one symbol (the others show rows, each with its own). */
export const hasSymbol = (kind: DeskWindowKind): boolean => kind === "quote" || kind === "tape" || kind === "chart";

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
  /** Interval a new chart window starts on (the chart's own then lives in its pane). */
  interval?: string;
  /** Ids of the chart window's charts in the tab's panes, one per cell of its layout (screens/screen-charts.ts). */
  panes?: string[];
  /** The chart window's layout template (absent: one chart). Its charts all show the window's symbol. */
  layout?: LayoutId;
  /** The chart window's splitter sizes for its layout (absent: equal sizes). */
  sizes?: Sizing;
  /** The chart window's drawing panel is collapsed. */
  drawingsClosed?: boolean;
  /** Colour link: the windows of one colour show the same symbol, with the tabs linked to that colour. */
  link?: LinkColor;
};

export type DeskState = {
  windows: DeskWindow[];
  /** The desk's colour: new windows join it, a quote list without a colour sends its symbols to it. */
  link?: LinkColor;
};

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
  positions: { w: 640, h: 200 },
  orders: { w: 640, h: 200 },
  trades: { w: 640, h: 240 },
};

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
    link,
    windows: [
      { id: newDeskWindowId(), kind: "list", x: 8, y: 8, ...DESK_SIZES.list, symbols: [...STARTER_LIST], link },
      { id: newDeskWindowId(), kind: "quote", x: 536, y: 8, ...DESK_SIZES.quote, symbol, link },
      { id: newDeskWindowId(), kind: "tape", x: 832, y: 8, ...DESK_SIZES.tape, symbol, link },
      { id: newDeskWindowId(), kind: "chart", x: 8, y: 376, w: 816, h: 288, symbol, interval: "1", link },
    ],
  };
}

export const DESK_KINDS: readonly DeskWindowKind[] = ["quote", "tape", "chart", "list", "positions", "orders", "trades"];
const num = (v: unknown, min: number, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(min, Math.round(v)) : fallback);

function reviveWindow(raw: unknown): DeskWindow | null {
  const r = raw as Partial<DeskWindow> | null | undefined;
  if (!r || typeof r !== "object" || !DESK_KINDS.includes(r.kind as DeskWindowKind)) return null;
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
  if (hasSymbol(kind) && typeof r.symbol === "string" && r.symbol) out.symbol = r.symbol;
  if (kind === "list") out.symbols = Array.isArray(r.symbols) ? r.symbols.filter((s): s is string => typeof s === "string" && !!s) : [];
  if (kind === "list" && typeof r.watchlist === "string" && r.watchlist) out.watchlist = r.watchlist;
  if (kind === "chart") {
    out.interval = typeof r.interval === "string" && r.interval ? r.interval : "1";
    const layout = typeof r.layout === "string" && Object.prototype.hasOwnProperty.call(LAYOUT_SPECS, r.layout) && r.layout !== "s" ? (r.layout as LayoutId) : undefined;
    if (layout) out.layout = layout;
    // A desk saved before layouts kept one chart, as `pane`.
    const legacy = (r as { pane?: unknown }).pane;
    const panes = Array.isArray(r.panes) ? r.panes : typeof legacy === "string" ? [legacy] : [];
    const ids = panes.filter((p): p is string => typeof p === "string" && !!p);
    if (ids.length) out.panes = ids.slice(0, paneCount(layout ?? "s"));
    if (layout && sizingFits(LAYOUT_SPECS[layout].expr, r.sizes)) out.sizes = r.sizes;
    if (r.drawingsClosed === true) out.drawingsClosed = true;
  }
  if (LINK_PALETTE.some((p) => p.color === r.link)) out.link = r.link;
  return out;
}

/** A stored desk read back; malformed windows are dropped, two windows never share an id. */
export function reviveDesk(raw: unknown): DeskState {
  const r = raw as { windows?: unknown; link?: unknown } | null | undefined;
  const list = r?.windows;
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
  const link = LINK_PALETTE.find((p) => p.color === r?.link)?.color;
  return link ? { windows, link } : { windows };
}
