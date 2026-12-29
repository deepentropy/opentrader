import { describe, expect, it } from "vitest";
import { menuClasses, menuItemClasses } from "../Menu";

/** The classes switched on, in order. */
const on = (classes: Record<string, boolean | undefined>) => Object.keys(classes).filter((k) => classes[k]);

describe("menuClasses", () => {
  it("draws a flat menu on the shared shell when nothing is asked", () => {
    expect(on(menuClasses({}))).toEqual(["ot-popover", "ot-menu"]);
    expect(on(menuClasses({ look: "flat", rowHeight: 32, textSize: 13 }))).toEqual(["ot-popover", "ot-menu"]);
  });

  it("names the rounded look, the taller rows and the larger text", () => {
    expect(on(menuClasses({ look: "rounded" }))).toEqual(["ot-popover", "ot-menu", "ot-menu--rounded"]);
    expect(on(menuClasses({ rowHeight: 36, textSize: 14 }))).toEqual(["ot-popover", "ot-menu", "ot-menu--rows36", "ot-menu--text14"]);
  });

  it("leaves the text size of a rounded menu alone: it has one size", () => {
    expect(on(menuClasses({ look: "rounded", textSize: 14 }))).not.toContain("ot-menu--text14");
  });

  it("keeps the caller's class and its class list beside the menu's own", () => {
    const classes = menuClasses({}, { class: "oak-script-menu", classList: { "opens-left": true, "is-down": false } });
    expect(on(classes)).toEqual(["ot-popover", "ot-menu", "oak-script-menu", "opens-left"]);
  });
});

describe("menuItemClasses", () => {
  it("starts a row without an icon cell at the menu's text margin", () => {
    expect(on(menuItemClasses({}))).toEqual(["ot-menu-item", "ot-menu-item--plain"]);
    expect(on(menuItemClasses({ iconCell: true }))).toEqual(["ot-menu-item"]);
  });

  it("marks the chosen row, the row that does nothing, the row that deletes and the row with two lines", () => {
    expect(on(menuItemClasses({ iconCell: true, selected: true }))).toEqual(["ot-menu-item", "ot-menu-item--current"]);
    expect(on(menuItemClasses({ iconCell: true, inactive: true }))).toEqual(["ot-menu-item", "ot-menu-item--disabled"]);
    expect(on(menuItemClasses({ iconCell: true, danger: true }))).toEqual(["ot-menu-item", "ot-menu-item--danger"]);
    expect(on(menuItemClasses({ iconCell: true, description: true }))).toEqual(["ot-menu-item", "ot-menu-item--two-line"]);
  });

  it("keeps the caller's class and its class list beside the row's own", () => {
    const classes = menuItemClasses({ iconCell: true }, { class: "watchlist-ctx-list-row", classList: { "is-new": true } });
    expect(on(classes)).toEqual(["ot-menu-item", "watchlist-ctx-list-row", "is-new"]);
  });
});
