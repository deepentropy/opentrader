import { describe, expect, it } from "vitest";
import { leftOf, wholeOf } from "../order-total";

describe("an order's whole quantity and what is left of it", () => {
  it("counts the filled part once", () => {
    expect(leftOf(100, 40)).toBe(60);
    expect(wholeOf(60, 40)).toBe(100);
    expect(leftOf(100, 0)).toBe(100);
    expect(leftOf(100, 100)).toBe(0);
    // A broker that reports more filled than ordered: nothing left, not a negative quantity.
    expect(leftOf(100, 101)).toBe(0);
  });

  it("adds decimals without noise", () => {
    expect(wholeOf(0.2, 0.1)).toBe(0.3);
    expect(leftOf(0.3, 0.1)).toBe(0.2);
  });
});
