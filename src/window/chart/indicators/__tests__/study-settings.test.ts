// What a chart keeps for each study (study-settings.ts): inputs, styles, options and the eye, their restore point
// and the saved settings they are seeded from.
import { describe, expect, it } from "vitest";
import type { IndicatorRegistryEntry } from "lightweight-charts-indicators";
import { defaultIndicatorOptions, type IndicatorOptions } from "../indicator-options";
import { StudySettings, hasPlace, placementKey, settingsKey, withoutPlace } from "../study-settings";

const entry = { defaultInputs: { length: 14, src: "close" } } as unknown as IndicatorRegistryEntry;
const options = (patch: Partial<IndicatorOptions> = {}): IndicatorOptions => ({ ...defaultIndicatorOptions(), ...patch });

describe("StudySettings", () => {
  it("gives the registry defaults, the user's inputs over them, always as a copy", () => {
    const s = new StudySettings();
    const first = s.effectiveInputs("rsi", entry);
    expect(first).toEqual({ length: 14, src: "close" });
    first.length = 99;
    expect(entry.defaultInputs).toEqual({ length: 14, src: "close" });
    s.preview("rsi", { length: 7 }, {});
    expect(s.effectiveInputs("rsi", entry)).toEqual({ length: 7, src: "close" });
    expect(s.effectiveInputs("rsi#2", entry)).toEqual({ length: 14, src: "close" });
  });

  it("gives default options and no styles to a study never edited, and copies of the options it stores", () => {
    const s = new StudySettings();
    expect(s.getOptions("rsi")).toEqual(defaultIndicatorOptions());
    expect(s.stylesOf("rsi")).toEqual({});
    expect(s.options.get("rsi")).toBeUndefined();
    const given = options({ precision: "2" });
    s.setOptions("rsi", given);
    given.visibility.days.on = false;
    const read = s.getOptions("rsi");
    expect([read.precision, read.visibility.days.on]).toEqual(["2", true]);
    read.precision = "5";
    expect(s.optionsOf("rsi").precision).toBe("2");
    s.setScale("rsi", "left");
    expect([s.optionsOf("rsi").scale, s.optionsOf("rsi").precision]).toEqual(["left", "2"]);
    s.setScale("macd", "none");
    expect(s.getOptions("macd")).toEqual({ ...defaultIndicatorOptions(), scale: "none" });
  });

  it("puts back the settings of a restore point, and forgets the ones it did not have", () => {
    const s = new StudySettings();
    expect(s.snapshot("rsi")).toEqual({});
    s.preview("rsi", { length: 7 }, { plot0: { color: "#ff0000" } }, options({ precision: "1" }));
    const kept = s.snapshot("rsi");
    expect(kept).toEqual({ inputs: { length: 7 }, styles: { plot0: { color: "#ff0000" } }, options: options({ precision: "1" }) });
    // A restore point is a copy: changing it does not reach what is stored.
    const copy = s.snapshot("rsi");
    copy.inputs!.length = 1;
    copy.styles!.plot0.color = "#000000";
    copy.options!.visibility.days.on = false;
    expect(s.snapshot("rsi")).toEqual(kept);
    s.preview("rsi", { length: 9 }, { plot0: { color: "#00ff00" } });
    // A preview without options keeps the ones stored.
    expect(s.optionsOf("rsi").precision).toBe("1");
    s.restore("rsi", kept);
    expect(s.snapshot("rsi")).toEqual(kept);
    s.restore("rsi", {});
    expect(s.snapshot("rsi")).toEqual({});
    expect(s.effectiveInputs("rsi", entry)).toEqual({ length: 14, src: "close" });
  });

  it("takes the saved settings: the parts given replace the stored ones, the eye follows", () => {
    const s = new StudySettings();
    expect(s.seed("rsi", { inputs: { length: 5 }, options: { precision: "4", paneGroup: "macd", unknown: 1 } })).toBe(false);
    expect(s.effectiveInputs("rsi", entry)).toEqual({ length: 5, src: "close" });
    // Saved options are read over the defaults.
    expect(s.getOptions("rsi")).toEqual(options({ precision: "4", paneGroup: "macd" }));
    expect(s.seed("rsi", { styles: { plot0: { lineWidth: 2 } } })).toBe(false);
    expect([s.effectiveInputs("rsi", entry).length, s.stylesOf("rsi")]).toEqual([5, { plot0: { lineWidth: 2 } }]);
    expect([s.seed("rsi", { hidden: true }), s.isHidden("rsi")]).toEqual([true, true]);
    expect([s.seed("rsi", { hidden: true }), s.isHidden("rsi")]).toEqual([false, true]);
    // No saved eye state: shown.
    expect([s.seed("rsi", undefined), s.isHidden("rsi")]).toEqual([true, false]);
    s.setHidden("rsi", true);
    s.setHidden("rsi", false);
    expect(s.isHidden("rsi")).toBe(false);
  });

  it("tells when a study's settings or its pane changed", () => {
    const s = new StudySettings();
    const before = s.settingsKey("rsi");
    expect(s.placementKey("rsi")).toBe("|0");
    s.preview("rsi", { length: 7, src: "open" }, {});
    const edited = s.settingsKey("rsi");
    expect(edited).not.toBe(before);
    // The same values written in another order.
    s.preview("rsi", { src: "open", length: 7 }, {});
    expect(s.settingsKey("rsi")).toBe(edited);
    s.setOptions("rsi", options({ ownPane: true }));
    expect(s.placementKey("rsi")).toBe("|1");
    s.setOptions("rsi", options({ paneGroup: "macd" }));
    expect(s.placementKey("rsi")).toBe("macd|0");
  });

  it("gives a study its default place back, keeping its other options", () => {
    const s = new StudySettings();
    expect(s.hasPlace("rsi")).toBe(false);
    s.setOptions("rsi", options({ precision: "2" }));
    expect(s.hasPlace("rsi")).toBe(false);
    s.setOptions("rsi", options({ precision: "2", paneGroup: "macd", scale: "left", ownPane: true }));
    expect(s.hasPlace("rsi")).toBe(true);
    s.clearPlace("rsi");
    expect(s.getOptions("rsi")).toEqual(options({ precision: "2" }));
    expect(s.hasPlace("rsi")).toBe(false);
    s.clearPlace("macd");
    expect(s.options.get("macd")).toBeUndefined();
  });
});

describe("the settings as plain data", () => {
  it("compares settings whatever the order of their keys", () => {
    expect(settingsKey({ a: 1, b: { y: 1, x: [2, 1] } }, {}, undefined)).toBe(settingsKey({ b: { x: [2, 1], y: 1 }, a: 1 }, undefined, undefined));
    expect(settingsKey({ a: 1 }, {}, undefined)).not.toBe(settingsKey({ a: 2 }, {}, undefined));
    // Stored options are compared as they are read: over the defaults.
    expect(settingsKey(undefined, undefined, options())).toBe(settingsKey({}, {}, { ...options(), extra: 1 } as IndicatorOptions));
    expect(settingsKey(undefined, undefined, options())).not.toBe(settingsKey(undefined, undefined, undefined));
  });

  it("reads the place the options give", () => {
    expect([placementKey(undefined), placementKey(options({ ownPane: true })), placementKey(options({ paneGroup: "rsi" }))]).toEqual(["|0", "|1", "rsi|0"]);
    expect([hasPlace(undefined), hasPlace(options()), hasPlace(options({ scale: "none" })), hasPlace(options({ ownPane: true }))]).toEqual([false, false, true, true]);
    const placed = options({ paneGroup: "rsi", scale: "left", ownPane: true, labelsOnScale: false });
    expect(withoutPlace(placed)).toEqual(options({ labelsOnScale: false }));
    expect(placed.paneGroup).toBe("rsi");
  });
});
