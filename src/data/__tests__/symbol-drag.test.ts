import { describe, expect, it } from "vitest";
import { carriesSymbols, droppedSymbols, setDraggedSymbols } from "../symbol-drag";

/** The part of a DataTransfer the drag uses. */
function transfer(): DataTransfer {
  const data = new Map<string, string>();
  return {
    effectAllowed: "move",
    get types() {
      return [...data.keys()];
    },
    setData: (t: string, v: string) => void data.set(t, v),
    getData: (t: string) => data.get(t) ?? "",
  } as unknown as DataTransfer;
}

describe("symbol drag", () => {
  it("carries the symbols and lets the drag copy", () => {
    const dt = transfer();
    setDraggedSymbols(dt, ["NASDAQ:NVDA", "AAPL/MSFT"]);
    expect(carriesSymbols(dt)).toBe(true);
    expect(dt.effectAllowed).toBe("copyMove");
    expect(droppedSymbols(dt)).toEqual(["NASDAQ:NVDA", "AAPL/MSFT"]);
  });

  it("a drag of sections alone carries none", () => {
    const dt = transfer();
    setDraggedSymbols(dt, []);
    expect(carriesSymbols(dt)).toBe(false);
    expect(dt.effectAllowed).toBe("move");
    expect(droppedSymbols(dt)).toEqual([]);
    expect(droppedSymbols(null)).toEqual([]);
  });
});
