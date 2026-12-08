import { describe, expect, it } from "vitest";
import { DESK_GRID, DESK_MIN_H, DESK_MIN_W, newDesk, reviveDesk, type DeskState, type DeskWindow } from "../desk-state";
import { freeSpot, snapMove, snapResize, tile } from "../desk-geometry";
import { added, closed, deskSymbols, duplicated, placed, raised, tiled, withLink, withRow, withSymbol, withWatchlist, withoutRow } from "../desk-actions";

const win = (id: string, over: Partial<DeskWindow> = {}): DeskWindow => ({ id, kind: "quote", x: 0, y: 0, w: 200, h: 120, symbol: "NASDAQ:AAPL", ...over });

describe("desk state", () => {
  it("starts with a list that drives a quote, a tape and a chart of one colour", () => {
    const d = newDesk();
    expect(d.windows.map((w) => w.kind)).toEqual(["list", "quote", "tape", "chart"]);
    expect(new Set(d.windows.map((w) => w.link)).size).toBe(1);
    expect(new Set(d.windows.map((w) => w.id)).size).toBe(4);
  });

  it("reads a stored desk back and drops what is malformed", () => {
    const stored = { windows: [win("a"), { id: "b", kind: "depth" }, null, win("a", { kind: "chart", interval: 7 as never, w: 10, h: -5, link: "Mauve" as never })] };
    const d = reviveDesk(stored);
    expect(d.windows).toHaveLength(2);
    expect(d.windows[0]).toEqual(win("a"));
    const chart = d.windows[1];
    expect(chart.id).not.toBe("a");
    expect([chart.interval, chart.w, chart.h, chart.link]).toEqual(["1", DESK_MIN_W, DESK_MIN_H, undefined]);
    // An empty desk stays empty; no desk at all is a new one.
    expect(reviveDesk({ windows: [] }).windows).toEqual([]);
    expect(reviveDesk(undefined).windows).toHaveLength(4);
  });
});

describe("desk geometry", () => {
  const other = { x: 400, y: 0, w: 200, h: 120 };

  it("moves on the grid, and onto another window's edge when close", () => {
    const r = { x: 0, y: 0, w: 200, h: 120 };
    expect(snapMove(r, 101, 43, [])).toMatchObject({ x: 104, y: 40 });
    // The end edge 3 px short of the other window's start: it takes it.
    expect(snapMove(r, 197, 0, [other]).x).toBe(200);
    // The start edge near the other window's end.
    expect(snapMove(r, 603, 0, [other]).x).toBe(600);
    // Never before the desk's start.
    expect(snapMove(r, -50, -9, [])).toMatchObject({ x: 0, y: 0 });
  });

  it("resizes the dragged edges only, down to the smallest size", () => {
    const r = { x: 104, y: 40, w: 200, h: 120 };
    expect(snapResize(r, { x: 1, y: 0 }, 93, 50, [other])).toEqual({ x: 104, y: 40, w: 296, h: 120 });
    expect(snapResize(r, { x: 1, y: 1 }, -500, -500, [])).toEqual({ x: 104, y: 40, w: DESK_MIN_W, h: DESK_MIN_H });
    // The start edge moves, the end edge stays.
    const left = snapResize(r, { x: -1, y: -1 }, -30, -17, []);
    expect(left.x + left.w).toBe(304);
    expect(left.y + left.h).toBe(160);
    expect([left.x % DESK_GRID, left.y % DESK_GRID]).toEqual([0, 0]);
    expect(snapResize(r, { x: -1, y: 0 }, -900, 0, []).x).toBe(0);
  });

  it("tiles every window in the room without overlap", () => {
    const tiledWins = tile([win("a"), win("b"), win("c"), win("d"), win("e")], 1200, 700);
    expect(tiledWins.map((w) => w.id)).toEqual(["a", "b", "c", "d", "e"]);
    for (const a of tiledWins) {
      expect(a.x + a.w).toBeLessThanOrEqual(1200);
      for (const b of tiledWins) {
        if (a === b) continue;
        expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false);
      }
    }
    expect(tile([], 1200, 700)).toEqual([]);
  });

  it("finds a free spot beside the windows, else under them", () => {
    expect(freeSpot([], 200, 120, 1000)).toEqual({ x: 8, y: 8 });
    const spot = freeSpot([{ x: 8, y: 8, w: 200, h: 120 }], 200, 120, 1000);
    expect(spot.y).toBe(8);
    expect(spot.x).toBeGreaterThanOrEqual(216);
    expect(freeSpot([{ x: 8, y: 8, w: 984, h: 120 }], 200, 120, 1000)).toEqual({ x: 8, y: 136 });
  });
});

describe("desk actions", () => {
  const desk: DeskState = { windows: [win("a"), win("b", { kind: "list", symbol: undefined, symbols: ["NASDAQ:AAPL"], link: "Red" }), win("c", { link: "Red", symbol: "NYSE:IBM" })] };

  it("raises, places and closes a window", () => {
    expect(raised(desk, "a").windows.map((w) => w.id)).toEqual(["b", "c", "a"]);
    expect(raised(desk, "c")).toBe(desk);
    expect(placed(desk, "a", { x: 8, y: 16, w: 300, h: 200 }).windows[0]).toMatchObject({ x: 8, y: 16, w: 300, h: 200 });
    expect(closed(desk, "b").windows.map((w) => w.id)).toEqual(["a", "c"]);
  });

  it("adds a window on top with the symbol and the colour of the one in use", () => {
    const next = added(desk, "tape", 1200, desk.windows[2], "NYSE:IBM");
    const top = next.windows[next.windows.length - 1];
    expect(top).toMatchObject({ kind: "tape", symbol: "NYSE:IBM", link: "Red" });
    expect(added(desk, "chart", 1200, undefined, "NASDAQ:AAPL").windows[3]).toMatchObject({ kind: "chart", interval: "1", symbol: "NASDAQ:AAPL" });
    expect(added(desk, "list", 1200, undefined, "NASDAQ:AAPL").windows[3].symbols).toEqual(["NASDAQ:AAPL"]);
    const copy = duplicated(desk, "b", 1200).windows[3];
    expect(copy.symbols).toEqual(["NASDAQ:AAPL"]);
    expect(copy.id).not.toBe("b");
  });

  it("changes symbols, rows and links", () => {
    expect(withSymbol(desk, "a", "NYSE:F").windows[0].symbol).toBe("NYSE:F");
    expect(withRow(desk, "b", "NYSE:F").windows[1].symbols).toEqual(["NASDAQ:AAPL", "NYSE:F"]);
    expect(withRow(desk, "b", "nasdaq:aapl")).toEqual(desk);
    expect(withoutRow(desk, "b", "NASDAQ:AAPL").windows[1].symbols).toEqual([]);
    // Leaving a colour keeps the symbol the window showed.
    const left = withLink(desk, "c", undefined, "NASDAQ:MSFT").windows[2];
    expect([left.link, left.symbol]).toEqual([undefined, "NASDAQ:MSFT"]);
    expect(withLink(desk, "a", "Blue", "NASDAQ:AAPL").windows[0].link).toBe("Blue");
  });

  it("lists every symbol shown, a linked window's being its colour's", () => {
    const shown = (w: DeskWindow) => (w.link === "Red" ? "NASDAQ:TSLA" : w.symbol);
    expect(deskSymbols(desk, shown).sort()).toEqual(["NASDAQ:AAPL", "NASDAQ:TSLA"]);
    expect(tiled(desk, 1200, 700).windows).toHaveLength(3);
  });

  it("shows a watchlist in a list window, its own rows kept for later", () => {
    const following = withWatchlist(desk, "b", "wl-1");
    expect(following.windows[1]).toMatchObject({ watchlist: "wl-1", symbols: ["NASDAQ:AAPL"] });
    expect(reviveDesk(JSON.parse(JSON.stringify(following))).windows[1].watchlist).toBe("wl-1");
    const rows = (w: DeskWindow) => (w.watchlist ? ["NYSE:F", "NYSE:GM"] : (w.symbols ?? []));
    expect(deskSymbols(following, (w) => w.symbol, rows)).toEqual(expect.arrayContaining(["NYSE:F", "NYSE:GM"]));
    expect(withWatchlist(following, "b", undefined).windows[1]).not.toHaveProperty("watchlist");
    // Only a list follows a watchlist.
    expect(reviveDesk({ windows: [{ ...following.windows[0], watchlist: "wl-1" }] }).windows[0]).not.toHaveProperty("watchlist");
  });
});
