import { describe, expect, it } from "vitest";
import { buttonClasses } from "../Button";

/** The classes switched on, in order. */
const on = (classes: Record<string, boolean | undefined>) => Object.keys(classes).filter((k) => classes[k]);

describe("buttonClasses", () => {
  it("gives a button the 34 px height and the quiet grey border when nothing is asked", () => {
    expect(on(buttonClasses({}))).toEqual(["ot-btn", "ot-btn--34", "ot-btn--secondary"]);
  });

  it("names the height and the tone asked for", () => {
    expect(on(buttonClasses({ size: 28, tone: "primary" }))).toEqual(["ot-btn", "ot-btn--28", "ot-btn--primary"]);
    expect(on(buttonClasses({ size: 32, tone: "danger" }))).toEqual(["ot-btn", "ot-btn--32", "ot-btn--danger"]);
  });

  it("adds a text size only when one is asked, so the height's own stays otherwise", () => {
    expect(on(buttonClasses({ size: 34 }))).not.toContain("ot-btn--text16");
    expect(on(buttonClasses({ size: 34, textSize: 14 }))).toContain("ot-btn--text14");
  });

  it("marks a button that has an icon and one held down by what it opened", () => {
    expect(on(buttonClasses({ hasIcon: true }))).toContain("ot-btn--icon");
    expect(on(buttonClasses({ active: true }))).toContain("is-active");
    expect(on(buttonClasses({ hasIcon: false, active: false }))).toEqual(["ot-btn", "ot-btn--34", "ot-btn--secondary"]);
  });

  it("keeps the caller's class and its class list beside the button's own", () => {
    const classes = buttonClasses({ tone: "ghost" }, { class: "scr-filters-btn wide", classList: { "is-open": true, "is-busy": false } });
    expect(on(classes)).toEqual(["ot-btn", "ot-btn--34", "ot-btn--ghost", "scr-filters-btn wide", "is-open"]);
    expect(classes["is-busy"]).toBe(false);
  });

  it("drops the class of the former tone when the tone changes", () => {
    const before = buttonClasses({ tone: "soft" });
    const after = buttonClasses({ tone: "danger" });
    expect(Object.keys(before).filter((k) => !(k in after))).toEqual(["ot-btn--soft"]);
  });
});
