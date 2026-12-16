import { describe, expect, it } from "vitest";
import { DESK_GRID, DESK_MIN_H, DESK_MIN_W, newDesk, reviveDesk, type DeskState, type DeskWindow } from "../desk-state";
import { freeSpot, snapMove, snapMoveGroup, snapResize, tile, touchedBy } from "../desk-geometry";
import {
  added,
  cellClaimId,
  closed,
  deskSymbols,
  duplicated,
  placed,
  placedMany,
  raised,
  tiled,
  withDeskLink,
  withLayout,
  withLink,
  withPanes,
  withRow,
  withSizes,
  withSymbol,
  withWatchlist,
  withoutRow,
  withRowOrder,
} from "../desk-actions";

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

  it("puts a list's own rows in a new order, the same rows only", () => {
    const list: DeskState = { windows: [win("l", { kind: "list", symbol: undefined, symbols: ["A:X", "B:Y", "C:Z"] })] };
    expect(withRowOrder(list, "l", ["C:Z", "A:X", "B:Y"]).windows[0].symbols).toEqual(["C:Z", "A:X", "B:Y"]);
    for (const bad of [["A:X", "B:Y"], ["A:X", "A:X", "B:Y"], ["A:X", "B:Y", "D:W"]]) expect(withRowOrder(list, "l", bad).windows[0].symbols).toEqual(["A:X", "B:Y", "C:Z"]);
  });

  it("adds account windows without a symbol of their own; their rows are not quoted", () => {
    for (const kind of ["positions", "orders", "trades"] as const) {
      const next = added(desk, kind, 1200, desk.windows[2], "NYSE:IBM");
      const top = next.windows[next.windows.length - 1];
      expect(top).toMatchObject({ kind, link: "Red" });
      expect(top).not.toHaveProperty("symbol");
      expect(reviveDesk(JSON.parse(JSON.stringify({ windows: [{ ...top, symbol: "NYSE:F" }] }))).windows[0]).toEqual({ ...top });
      // A linked account window shows no symbol: the desk quotes the same symbols as before.
      expect(deskSymbols(next, (w) => (w.link === "Red" ? "NASDAQ:TSLA" : w.symbol)).sort()).toEqual(["NASDAQ:AAPL", "NASDAQ:TSLA"]);
      expect(withLink(next, top.id, undefined, "NASDAQ:TSLA").windows[3]).not.toHaveProperty("symbol");
    }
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

describe("desk groups, colour and chart layouts", () => {
  it("moves selected windows together, the group snapping as one", () => {
    const group = [
      { x: 0, y: 0, w: 200, h: 120 },
      { x: 208, y: 40, w: 200, h: 120 },
    ];
    const moved = snapMoveGroup(group, 101, 43, []);
    expect(moved).toEqual([
      { x: 104, y: 40, w: 200, h: 120 },
      { x: 312, y: 80, w: 200, h: 120 },
    ]);
    // The group's end edge takes a window's start edge; never before the desk's start.
    expect(snapMoveGroup(group, 190, 0, [{ x: 600, y: 0, w: 100, h: 100 }])[1].x + 200).toBe(600);
    expect(snapMoveGroup(group, -500, -500, []).map((r) => [r.x, r.y])).toEqual([
      [0, 0],
      [208, 40],
    ]);
    const desk: DeskState = { windows: [win("a"), win("b"), win("c")] };
    const next = placedMany(desk, { a: { x: 8, y: 8, w: 200, h: 120 }, c: { x: 400, y: 8, w: 200, h: 120 } });
    expect(next.windows.map((w) => [w.x, w.y])).toEqual([
      [8, 8],
      [0, 0],
      [400, 8],
    ]);
  });

  it("selects the windows a rectangle touches", () => {
    const wins = [win("a"), win("b", { x: 300 }), win("c", { x: 0, y: 400 })];
    expect(touchedBy({ x: 150, y: 50, w: 200, h: 10 }, wins).map((w) => w.id)).toEqual(["a", "b"]);
    expect(touchedBy({ x: 600, y: 600, w: 5, h: 5 }, wins)).toEqual([]);
  });

  it("keeps the desk's colour, which new windows join", () => {
    const desk: DeskState = { windows: [win("a", { link: "Red" })], link: "Blue" };
    expect(placed(desk, "a", { x: 8, y: 8, w: 200, h: 120 }).link).toBe("Blue");
    const next = added(desk, "quote", 1200, desk.windows[0], "NYSE:IBM");
    expect(next.windows[1].link).toBe("Blue");
    expect(next.link).toBe("Blue");
    // No desk colour: the window in use's.
    expect(added(withDeskLink(desk, undefined), "quote", 1200, desk.windows[0], "NYSE:IBM").windows[1].link).toBe("Red");
    expect(withDeskLink(desk, undefined)).not.toHaveProperty("link");
    expect(reviveDesk(JSON.parse(JSON.stringify(desk))).link).toBe("Blue");
    expect(reviveDesk({ windows: [], link: "Mauve" })).not.toHaveProperty("link");
    expect(newDesk().link).toBe("Red");
  });

  it("gives a chart window one chart per cell of its layout", () => {
    const chart = win("k", { kind: "chart", interval: "1", panes: ["p1"] });
    const desk: DeskState = { windows: [chart] };
    const four = withLayout(desk, "k", "4");
    expect(four.windows[0]).toMatchObject({ layout: "4", panes: ["p1"] });
    const filled = withPanes(four, { [cellClaimId("k", 1)]: "p2", [cellClaimId("k", 2)]: "p3", [cellClaimId("k", 3)]: "p4" });
    expect(filled.windows[0].panes).toEqual(["p1", "p2", "p3", "p4"]);
    // Sizes belong to one layout; a smaller layout keeps the first charts.
    const sized = withSizes(filled, "k", [{ percent: 0.5 }, { percent: 0.5 }]);
    expect(sized.windows[0].sizes).toBeDefined();
    const two = withLayout(sized, "k", "2h");
    expect(two.windows[0]).toMatchObject({ layout: "2h", panes: ["p1", "p2"] });
    expect(two.windows[0]).not.toHaveProperty("sizes");
    const one = withLayout(two, "k", "s");
    expect(one.windows[0]).not.toHaveProperty("layout");
    expect(one.windows[0].panes).toEqual(["p1"]);
    expect(withLayout(one, "k", "s")).toEqual(one);
    // A copy names the same charts (it is given copies of them).
    expect(duplicated(filled, "k", 1200).windows[1].panes).toEqual(["p1", "p2", "p3", "p4"]);
  });

  it("reads a chart window's layout back, and a desk saved with one chart", () => {
    const stored = { windows: [{ ...win("k", { kind: "chart" }), layout: "2h", panes: ["p1", "p2", "p3"] }, { ...win("m", { kind: "chart" }), pane: "p9" }, { ...win("n", { kind: "chart" }), layout: "nope" }] };
    const d = reviveDesk(stored);
    expect(d.windows[0]).toMatchObject({ layout: "2h", panes: ["p1", "p2"] });
    expect(d.windows[1].panes).toEqual(["p9"]);
    expect(d.windows[2]).not.toHaveProperty("layout");
  });
});
