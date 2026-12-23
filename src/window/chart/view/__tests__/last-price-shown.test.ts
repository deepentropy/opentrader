import { describe, expect, it } from "vitest";
import { lastPriceShown } from "../helpers";

describe("last price line and label of the main series", () => {
  const on = { symbolLastValue: true, symbolPriceLine: true };

  it("neither in a window of past bars: its last bar is not the current price", () => {
    expect(lastPriceShown(on, false, true)).toEqual({ lastValueVisible: false, priceLineVisible: false });
  });

  it("as set in Scales on the latest bars, the label left to the countdown plate while it shows", () => {
    expect(lastPriceShown(on, false, false)).toEqual({ lastValueVisible: true, priceLineVisible: true });
    expect(lastPriceShown(on, true, false)).toEqual({ lastValueVisible: false, priceLineVisible: true });
    expect(lastPriceShown({ symbolLastValue: false, symbolPriceLine: false }, false, false)).toEqual({ lastValueVisible: false, priceLineVisible: false });
  });
});
