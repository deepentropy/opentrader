import { describe, expect, it, vi } from "vitest";

// The client build of Solid: the node one used by the tests does not run effects nor update memos.
// @ts-expect-error the build file has no types of its own (they are the package's)
vi.mock("solid-js", () => import("../../../../../node_modules/solid-js/dist/solid.js"));
import { createMemo, createRoot, createSignal } from "solid-js";
import type { Row } from "../../../../data/watchlist";

const list = vi.hoisted(() => ({ id: null as null | (() => string), set: null as null | ((v: string) => void) }));
vi.mock("../../../../data/watchlist-store", async () => {
  const { createSignal } = await import("solid-js");
  const [id, set] = createSignal("a");
  list.id = id;
  list.set = set;
  return { watchlistStore: { activeId: id }, listItems: () => [] };
});
vi.mock("../../../../data/app-events", () => ({ onAppEvent: () => () => undefined }));

import { createKeyboard } from "../keyboard";
import type { WatchlistCx } from "../context";

const row = (ticker: string): Row => ({ ticker, short: ticker, last: "", changePercent: "", prePostChange: "" });
const LISTS: Record<string, Row[]> = { a: ["SPY", "AAPL", "MSFT"].map(row), b: ["NVDA", "MSFT", "AMD"].map(row) };

/** A watchlist on list "a" charting `start`; Space charts the symbol it picks. */
function setup(start: string) {
  return createRoot(() => {
    const [symbol, setSymbol] = createSignal(start);
    const rows = () => LISTS[list.id!()];
    const chartRow = createMemo(() => rows().find((r) => r.ticker === symbol())?.ticker ?? null);
    const cx = {
      props: { get activeSymbol() { return symbol(); }, get activeTicker() { return symbol(); }, onSymbolSelect: setSymbol },
      active: () => undefined,
      chartRow,
      extendSelection: () => {},
      extras: rows,
      groups: () => [],
      isSelected: (r: Row) => r.ticker === chartRow(),
      removeSelection: () => {},
      selectOnly: () => {},
      setSelection: () => {},
      shown: () => rows().map((r) => r.ticker),
    } as unknown as WatchlistCx;
    const kb = createKeyboard(cx);
    const space = (shift = false) => kb.onListKeyDown({ code: "Space", key: " ", shiftKey: shift, target: null, preventDefault() {} } as unknown as KeyboardEvent);
    return { kb, space, symbol, setSymbol };
  });
}

describe("watchlist Space after another list opens", () => {
  it("starts at the new list's first row, then goes on from there", () => {
    list.set!("a");
    const w = setup("SPY");
    w.space();
    expect(w.symbol()).toBe("AAPL");
    w.space();
    expect(w.symbol()).toBe("MSFT");
    list.set!("b"); // MSFT is in list b too, second
    w.space();
    expect(w.symbol()).toBe("NVDA");
    w.space();
    expect(w.symbol()).toBe("MSFT");
  });

  it("Shift+Space starts at its last row; a symbol charted after the switch is the start again", () => {
    list.set!("a");
    const w = setup("AAPL");
    list.set!("b");
    w.space(true);
    expect(w.symbol()).toBe("AMD");
    list.set!("a");
    w.setSymbol("SPY");
    w.space();
    expect(w.symbol()).toBe("AAPL");
  });

  it("a first row already charted: the step goes on from it", () => {
    list.set!("a");
    const w = setup("MSFT");
    list.set!("b");
    w.setSymbol("NVDA"); // charted elsewhere while list b is open: not a fresh switch any more
    list.set!("a");
    list.set!("b");
    w.space();
    expect(w.symbol()).toBe("MSFT");
  });
});
