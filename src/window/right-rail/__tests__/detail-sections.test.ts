import { describe, expect, it } from "vitest";
import { moveSection, reviveOrder, SECTION_IDS } from "../detail-sections";

describe("Details panel section order", () => {
  it("is the default order without a saved one", () => {
    expect(reviveOrder(undefined)).toEqual([...SECTION_IDS]);
    expect(reviveOrder("junk")).toEqual([...SECTION_IDS]);
  });

  it("keeps a saved order, drops unknown and repeated ids", () => {
    expect(reviveOrder(["profile", "x", "profile", "keyStats", "themes", "moves", "plugin", "performance"])).toEqual([
      "profile",
      "keyStats",
      "themes",
      "moves",
      "plugin",
      "performance",
    ]);
  });

  it("puts a section added since back after its default neighbour", () => {
    // An order saved before the themes sections existed.
    expect(reviveOrder(["profile", "keyStats", "plugin", "performance"])).toEqual(["themes", "moves", "profile", "keyStats", "plugin", "performance"]);
    expect(reviveOrder(["performance", "themes", "keyStats", "plugin", "profile"])).toEqual(["performance", "themes", "moves", "keyStats", "plugin", "profile"]);
  });

  it("moves a section before another, or to the end", () => {
    const order = [...SECTION_IDS];
    expect(moveSection(order, "profile", "themes")).toEqual(["profile", "themes", "moves", "keyStats", "plugin", "performance"]);
    expect(moveSection(order, "themes", null)).toEqual(["moves", "keyStats", "plugin", "performance", "profile", "themes"]);
    expect(moveSection(order, "keyStats", "keyStats")).toEqual(["themes", "moves", "plugin", "performance", "profile", "keyStats"]);
  });
});
