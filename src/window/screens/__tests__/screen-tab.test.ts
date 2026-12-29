import { describe, expect, it } from "vitest";
import { cloneScreen, newScreen, reviveScreen } from "../screen-tab";
import { migrateTab } from "../../shell/tabs";

describe("screen tabs", () => {
  it("reads a stored screen back by its kind", () => {
    expect(reviveScreen({ kind: "themes", themes: { view: "price", group: "P0089", ticker: "IONQ", junk: 1 } })).toEqual({
      kind: "themes",
      themes: { view: "price", group: "P0089", ticker: "IONQ" },
    });
    const desk = reviveScreen({ kind: "desk", desk: { windows: [] } });
    expect(desk).toEqual({ kind: "desk", desk: { windows: [] } });
    expect(reviveScreen({ kind: "screener", junk: 1 })).toEqual({ kind: "screener" });
    expect(reviveScreen({ kind: "radar" })).toBeUndefined();
    expect(reviveScreen(null)).toBeUndefined();
  });

  it("copies a screen without sharing its windows", () => {
    const a = newScreen("desk");
    const b = cloneScreen(a);
    expect(b).toEqual(a);
    if (a.kind !== "desk" || b.kind !== "desk") throw new Error("not a desk");
    expect(b.desk.windows[0]).not.toBe(a.desk.windows[0]);
  });

  it("a stored tab keeps its screen and is no chart", () => {
    const tab = migrateTab({ id: "tab-1-x", screen: { kind: "themes", themes: { ticker: "AAPL" } }, lab: {} });
    expect(tab.isChart).toBe(false);
    expect(tab.screen).toEqual({ kind: "themes", themes: { ticker: "AAPL" } });
    expect(tab.lab).toBeUndefined();
    expect(migrateTab({ id: "tab-2-x" }).screen).toBeUndefined();
  });
});
