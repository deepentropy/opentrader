import { describe, expect, it } from "vitest";
import type { IndicatorRegistryEntry } from "lightweight-charts-indicators";
import { filterComplete, type ScriptColumn } from "../../../data/script-screen";
import { blankFilter, hiddenPlots, initialFilters } from "../script-pills";

const value = (key: string): ScriptColumn => ({ key, title: key, kind: "value" });
const signal = (key: string): ScriptColumn => ({ key, title: key, kind: "signal" });
/** An indicator as far as the pills read it: its plots and which are kept out of view. */
const entry = (plots: { id: string; display?: string }[]) => ({ plotConfig: plots }) as unknown as IndicatorRegistryEntry;

describe("blankFilter", () => {
  it("a value column starts on \"Above\" with no value: not a filter yet", () => {
    const f = blankFilter(value("out:plot0"), "out:plot0", "f1");
    expect(f).toEqual({ id: "f1", key: "out:plot0", op: "above", value: null });
    expect(filterComplete(f)).toBe(false);
  });

  it("a signal column starts with no condition", () => {
    expect(blankFilter(signal("cond:cross"), "cond:cross", "f1")).toEqual({ id: "f1", key: "cond:cross", op: null, value: null });
  });

  it("a column no longer there (its key alone is known) is taken as a value", () => {
    expect(blankFilter(undefined, "out:gone", "f1").op).toBe("above");
  });

  it("gives each pill an id of its own when none is given", () => {
    const ids = new Set(Array.from({ length: 50 }, () => blankFilter(value("out:plot0"), "out:plot0").id));
    expect(ids.size).toBe(50);
  });

  it("a reset keeps the pill's id", () => {
    expect(blankFilter(value("out:plot0"), "out:plot0", "kept").id).toBe("kept");
  });
});

describe("hiddenPlots", () => {
  it("names the plots displayed as none by their column key", () => {
    expect([...hiddenPlots(entry([{ id: "plot0" }, { id: "plot1", display: "none" }, { id: "plot2", display: "all" }]))]).toEqual(["out:plot1"]);
  });

  it("is empty without an indicator, or without plots", () => {
    expect(hiddenPlots(undefined).size).toBe(0);
    expect(hiddenPlots({} as IndicatorRegistryEntry).size).toBe(0);
  });
});

describe("initialFilters", () => {
  it("one pill per column, in order, none set", () => {
    const pills = initialFilters(entry([{ id: "plot0" }, { id: "plot1" }]), [value("out:plot0"), value("out:plot1"), signal("cond:cross")]);
    expect(pills.map((p) => [p.key, p.op, p.value])).toEqual([
      ["out:plot0", "above", null],
      ["out:plot1", "above", null],
      ["cond:cross", null, null],
    ]);
  });

  it("leaves out the plots kept out of view", () => {
    const pills = initialFilters(entry([{ id: "plot0", display: "none" }, { id: "plot1" }]), [value("out:plot0"), value("out:plot1")]);
    expect(pills.map((p) => p.key)).toEqual(["out:plot1"]);
  });

  it("stops at ten pills, counted after the hidden plots are left out", () => {
    const plots = Array.from({ length: 14 }, (_, i) => ({ id: `plot${i}`, display: i < 2 ? "none" : undefined }));
    const pills = initialFilters(entry(plots), plots.map((p) => value(`out:${p.id}`)));
    expect(pills).toHaveLength(10);
    expect(pills[0].key).toBe("out:plot2");
    expect(pills[9].key).toBe("out:plot11");
  });

  it("an indicator not found gives a pill per column", () => {
    expect(initialFilters(undefined, [value("out:plot0")])).toHaveLength(1);
  });
});
