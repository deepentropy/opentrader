import { describe, expect, it } from "vitest";
import { capturePaneSizes, revivePaneSizes, sameFactor, savedPaneSize } from "../pane-sizes";

describe("pane sizes (#425)", () => {
  it("saves each pane's factor under every source it holds, and a collapsed pane's factor to restore", () => {
    const sizes = capturePaneSizes(
      [
        { ids: ["_series"], f: 1.4 },
        { ids: ["rsi", "macd"], f: 0.6 },
        { ids: ["stoch"], f: 0.1, collapsed: 0.5 },
      ],
      undefined,
      new Set(["_series", "rsi", "macd", "stoch"]),
    );
    expect(sizes).toEqual({
      _series: { f: 1.4 },
      rsi: { f: 0.6 },
      macd: { f: 0.6 },
      stoch: { f: 0.1, collapsed: 0.5 },
    });
  });

  it("keeps the sizes of the studies hidden now, drops the ones of sources gone", () => {
    const saved = { _series: { f: 2 }, stoch: { f: 0.7 }, gone: { f: 0.3 } };
    // "Hide indicators": only the price pane is drawn.
    const sizes = capturePaneSizes([{ ids: ["_series"], f: 2 }], saved, new Set(["_series", "stoch"]));
    expect(sizes).toEqual({ _series: { f: 2 }, stoch: { f: 0.7 } });
  });

  it("finds a pane's saved size by the first of its sources that has one", () => {
    const saved = { macd: { f: 0.8 }, rsi: { f: 0.4 } };
    expect(savedPaneSize(["stoch", "macd", "rsi"], saved)).toEqual({ f: 0.8 });
    expect(savedPaneSize(["stoch"], saved)).toBeUndefined();
    expect(savedPaneSize(["rsi"], undefined)).toBeUndefined();
  });

  it("compares factors past the saved rounding", () => {
    expect(sameFactor(0.6000004, 0.6)).toBe(true);
    expect(sameFactor(0.61, 0.6)).toBe(false);
  });

  it("reads back valid sizes only, with renamed studies", () => {
    const raw = { _series: { f: 1.5 }, old: { f: 0.5, collapsed: 0.9 }, bad: { f: -1 }, junk: null, nan: { f: "x" }, c: { f: 1, collapsed: 0 } };
    expect(revivePaneSizes(raw, new Map([["old", "new"]]))).toEqual({ _series: { f: 1.5 }, new: { f: 0.5, collapsed: 0.9 }, c: { f: 1 } });
    expect(revivePaneSizes(undefined)).toBeUndefined();
    expect(revivePaneSizes({ bad: { f: 0 } })).toBeUndefined();
  });
});
