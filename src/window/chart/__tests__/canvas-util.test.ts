/*
 * The chart's colour reading in one place (canvas-util.ts): for a table of colours, each function gives what the
 * parser it replaced gave. The outputs below were measured on those parsers before they were removed.
 *
 * They differ only on forms the old parser did not read and fell back on, which neither the chart's tokens nor the
 * colour picker write: a 3 or 4 digit hex, spaces around the text, rgb() written with spaces. Those rows say what
 * the shared reader gives instead (NOW_READ).
 */
import { describe, expect, it } from "vitest";
import {
  dashFor,
  dashOf,
  isDarkBySum,
  isDarkColor,
  isDarkGrey,
  isDarkHexBySum,
  mixColor,
  opaqueColor,
  rgbaOf,
  rgbaText,
  scaleAlpha,
  textOnGrey,
  textOnYiq,
  withAlpha,
  withMedia,
  type DrawTarget,
} from "../canvas-util";

const COLOURS = [
  // Hex of 3, 6 and 8 digits, either case; greys around the rules' thresholds.
  "#abc", "#ABC", "#a1b2c3", "#A1B2C3", "#a1b2c380", "#A1B2C3FF", "#000000", "#ffffff", "#808080", "#969696",
  // rgb() and rgba() as the app writes them, and without spaces.
  "rgb(10, 20, 30)", "rgb(10,20,30)", "rgb(200, 210, 220)", "rgba(10, 20, 30, 0.5)", "rgba(10,20,30,.25)", "rgba(255, 255, 255, 1)", "rgba(10, 20, 30, 0)",
  "rgba(12.5, 20.4, 30.6, 0.125)",
  // Named colours and nothing.
  "transparent", "red", "",
  // Forms the app does not write.
  "#abcd", "rgb(10 20 30)", "rgb(10 20 30 / 0.5)", " #a1b2c3 ",
] as const;

type Replaced = { was: string; now: (c: string) => unknown; measured: unknown[]; nowRead?: Record<string, unknown> };

/** Each parser the chart had (file and function), the function that replaced it, what the parser gave for COLOURS in
 *  order, and the rows the shared reader now reads where the parser fell back. */
const REPLACED: Replaced[] = [
  {
    was: "profiles/tpo-primitive.ts parse",
    now: (c) => rgbaOf(c) ?? [0, 0, 0, 1],
    measured: [[170, 187, 204, 1], [170, 187, 204, 1], [161, 178, 195, 1], [161, 178, 195, 1], [161, 178, 195, 0.5019607843137255], [161, 178, 195, 1], [0, 0, 0, 1], [255, 255, 255, 1], [128, 128, 128, 1], [150, 150, 150, 1], [10, 20, 30, 1], [10, 20, 30, 1], [200, 210, 220, 1], [10, 20, 30, 0.5], [10, 20, 30, 0.25], [255, 255, 255, 1], [10, 20, 30, 0], [12.5, 20.4, 30.6, 0.125], [0, 0, 0, 1], [0, 0, 0, 1], [0, 0, 0, 1], [0, 0, 0, 1], [10, 20, 30, 1], [10, 20, 30, 0.5], [161, 178, 195, 1]],
    nowRead: { "#abcd": [170, 187, 204, 0.8666666666666667] },
  },
  {
    was: "profiles/tpo-primitive.ts withAlpha(c, 0.3)",
    now: (c) => withAlpha(c, 0.3),
    measured: ["rgba(170, 187, 204, 0.3)", "rgba(170, 187, 204, 0.3)", "rgba(161, 178, 195, 0.3)", "rgba(161, 178, 195, 0.3)", "rgba(161, 178, 195, 0.3)", "rgba(161, 178, 195, 0.3)", "rgba(0, 0, 0, 0.3)", "rgba(255, 255, 255, 0.3)", "rgba(128, 128, 128, 0.3)", "rgba(150, 150, 150, 0.3)", "rgba(10, 20, 30, 0.3)", "rgba(10, 20, 30, 0.3)", "rgba(200, 210, 220, 0.3)", "rgba(10, 20, 30, 0.3)", "rgba(10, 20, 30, 0.3)", "rgba(255, 255, 255, 0.3)", "rgba(10, 20, 30, 0.3)", "rgba(13, 20, 31, 0.3)", "rgba(0, 0, 0, 0.3)", "rgba(0, 0, 0, 0.3)", "rgba(0, 0, 0, 0.3)", "rgba(0, 0, 0, 0.3)", "rgba(10, 20, 30, 0.3)", "rgba(10, 20, 30, 0.3)", "rgba(161, 178, 195, 0.3)"],
    nowRead: { "#abcd": "rgba(170, 187, 204, 0.3)" },
  },
  {
    was: "profiles/tpo-primitive.ts isLight",
    now: (c) => !isDarkGrey(c),
    measured: [true, true, true, true, true, true, false, true, false, true, false, false, true, false, false, true, false, false, false, false, false, false, false, false, true],
    nowRead: { "#abcd": true },
  },
  {
    was: "profiles/vbp-primitive.ts scaleAlpha(c, 0.5)",
    now: (c) => scaleAlpha(c, 0.5),
    measured: ["#abc", "#ABC", "rgba(161, 178, 195, 0.5)", "rgba(161, 178, 195, 0.5)", "rgba(161, 178, 195, 0.25098039215686274)", "rgba(161, 178, 195, 0.5)", "rgba(0, 0, 0, 0.5)", "rgba(255, 255, 255, 0.5)", "rgba(128, 128, 128, 0.5)", "rgba(150, 150, 150, 0.5)", "rgba(10, 20, 30, 0.5)", "rgba(10, 20, 30, 0.5)", "rgba(200, 210, 220, 0.5)", "rgba(10, 20, 30, 0.25)", "rgba(10, 20, 30, 0.125)", "rgba(255, 255, 255, 0.5)", "rgba(10, 20, 30, 0)", "rgba(12.5, 20.4, 30.6, 0.0625)", "transparent", "red", "", "#abcd", "rgba(10, 20, 30, 0.5)", "rgba(10, 20, 30, 0.25)", "rgba(161, 178, 195, 0.5)"],
    nowRead: { "#abc": "rgba(170, 187, 204, 0.5)", "#ABC": "rgba(170, 187, 204, 0.5)", "#abcd": "rgba(170, 187, 204, 0.43333333333333335)" },
  },
  {
    was: "profiles/vbp-primitive.ts opaque",
    now: (c) => opaqueColor(c),
    measured: ["#abc", "#ABC", "#a1b2c3", "#A1B2C3", "#a1b2c3", "#A1B2C3", "#000000", "#ffffff", "#808080", "#969696", "rgb(10, 20, 30)", "rgb(10, 20, 30)", "rgb(200, 210, 220)", "rgb(10, 20, 30)", "rgb(10, 20, 30)", "rgb(255, 255, 255)", "rgb(10, 20, 30)", "rgb(12.5, 20.4, 30.6)", "transparent", "red", "", "#abcd", "rgb(10, 20, 30)", "rgb(10, 20, 30)", " #a1b2c3 "],
    nowRead: { "#abcd": "#abc", " #a1b2c3 ": "#a1b2c3" },
  },
  {
    was: "indicators/style-outputs.ts rgba",
    now: (c) => (!c ? null : c.trim() === "transparent" ? [0, 0, 0, 0] : rgbaOf(c)),
    measured: [[170, 187, 204, 1], [170, 187, 204, 1], [161, 178, 195, 1], [161, 178, 195, 1], [161, 178, 195, 0.5019607843137255], [161, 178, 195, 1], [0, 0, 0, 1], [255, 255, 255, 1], [128, 128, 128, 1], [150, 150, 150, 1], [10, 20, 30, 1], [10, 20, 30, 1], [200, 210, 220, 1], [10, 20, 30, 0.5], [10, 20, 30, 0.25], [255, 255, 255, 1], [10, 20, 30, 0], [12.5, 20.4, 30.6, 0.125], [0, 0, 0, 0], null, null, [170, 187, 204, 0.8666666666666667], [10, 20, 30, 1], [10, 20, 30, 0.5], [161, 178, 195, 1]],
  },
  {
    was: "indicators/script-chart.ts rgba",
    now: (c) => rgbaOf(c),
    measured: [[170, 187, 204, 1], [170, 187, 204, 1], [161, 178, 195, 1], [161, 178, 195, 1], [161, 178, 195, 0.5019607843137255], [161, 178, 195, 1], [0, 0, 0, 1], [255, 255, 255, 1], [128, 128, 128, 1], [150, 150, 150, 1], [10, 20, 30, 1], [10, 20, 30, 1], [200, 210, 220, 1], [10, 20, 30, 0.5], [10, 20, 30, 0.25], [255, 255, 255, 1], [10, 20, 30, 0], [12.5, 20.4, 30.6, 0.125], null, null, null, null, [10, 20, 30, 1], [10, 20, 30, 0.5], [161, 178, 195, 1]],
    nowRead: { "#abcd": [170, 187, 204, 0.8666666666666667] },
  },
  {
    was: "indicators/indicator-layer.ts resetTransparency",
    now: (c) => opaqueColor(c),
    measured: ["#abc", "#ABC", "#a1b2c3", "#A1B2C3", "#a1b2c3", "#A1B2C3", "#000000", "#ffffff", "#808080", "#969696", "rgb(10, 20, 30)", "rgb(10, 20, 30)", "rgb(200, 210, 220)", "rgb(10, 20, 30)", "rgb(10, 20, 30)", "rgb(255, 255, 255)", "rgb(10, 20, 30)", "rgb(12.5, 20.4, 30.6)", "transparent", "red", "", "#abc", "rgb(10, 20, 30)", "rgb(10, 20, 30)", "#a1b2c3"],
  },
  {
    was: "view/replay.tsx withAlpha(c, 0.5)",
    now: (c) => scaleAlpha(c, 0.5),
    measured: ["#abc", "#ABC", "rgba(161, 178, 195, 0.5)", "rgba(161, 178, 195, 0.5)", "rgba(161, 178, 195, 0.25098039215686274)", "rgba(161, 178, 195, 0.5)", "rgba(0, 0, 0, 0.5)", "rgba(255, 255, 255, 0.5)", "rgba(128, 128, 128, 0.5)", "rgba(150, 150, 150, 0.5)", "rgba(10, 20, 30, 0.5)", "rgba(10, 20, 30, 0.5)", "rgba(200, 210, 220, 0.5)", "rgba(10, 20, 30, 0.25)", "rgba(10, 20, 30, 0.125)", "rgba(255, 255, 255, 0.5)", "rgba(10, 20, 30, 0)", "rgba(12.5, 20.4, 30.6, 0.0625)", "transparent", "red", "", "#abcd", "rgba(NaN, undefined, undefined, 0.5)", "rgba(NaN, undefined, undefined, 0.5)", "rgba(161, 178, 195, 0.5)"],
    nowRead: { "#abc": "rgba(170, 187, 204, 0.5)", "#ABC": "rgba(170, 187, 204, 0.5)", "#abcd": "rgba(170, 187, 204, 0.43333333333333335)", "rgb(10 20 30)": "rgba(10, 20, 30, 0.5)", "rgb(10 20 30 / 0.5)": "rgba(10, 20, 30, 0.25)" },
  },
  {
    was: "view/helpers.ts mixColor(c, \"#000000\", 0)",
    now: (c) => mixColor(c, "#000000", 0),
    measured: ["rgb(0, 0, 0)", "rgb(0, 0, 0)", "rgb(161, 178, 195)", "rgb(161, 178, 195)", "rgb(161, 178, 195)", "rgb(161, 178, 195)", "rgb(0, 0, 0)", "rgb(255, 255, 255)", "rgb(128, 128, 128)", "rgb(150, 150, 150)", "rgb(10, 20, 30)", "rgb(10, 20, 30)", "rgb(200, 210, 220)", "rgb(10, 20, 30)", "rgb(10, 20, 30)", "rgb(255, 255, 255)", "rgb(10, 20, 30)", "rgb(13, 20, 31)", "rgb(0, 0, 0)", "rgb(0, 0, 0)", "rgb(0, 0, 0)", "rgb(0, 0, 0)", "rgb(10, 20, 30)", "rgb(10, 20, 30)", "rgb(161, 178, 195)"],
    nowRead: { "#abc": "rgb(170, 187, 204)", "#ABC": "rgb(170, 187, 204)", "#abcd": "rgb(170, 187, 204)" },
  },
  {
    was: "view/helpers.ts textColorOn",
    now: (c) => textOnGrey(c),
    measured: ["#ffffff", "#ffffff", "#000000", "#000000", "#000000", "#000000", "#ffffff", "#000000", "#ffffff", "#000000", "#ffffff", "#ffffff", "#000000", "#ffffff", "#ffffff", "#000000", "#ffffff", "#ffffff", "#ffffff", "#ffffff", "#ffffff", "#ffffff", "#ffffff", "#ffffff", "#000000"],
    nowRead: { "#abc": "#000000", "#ABC": "#000000", "#abcd": "#000000" },
  },
  {
    was: "scales/extra-axes.ts contrast",
    now: (c) => textOnGrey(c),
    measured: ["#000000", "#000000", "#000000", "#000000", "#000000", "#000000", "#ffffff", "#000000", "#ffffff", "#000000", "#ffffff", "#ffffff", "#000000", "#ffffff", "#ffffff", "#000000", "#ffffff", "#ffffff", "#ffffff", "#ffffff", "#ffffff", "#ffffff", "#ffffff", "#ffffff", "#000000"],
    nowRead: { "#abcd": "#000000" },
  },
  {
    was: "footprint-summary.ts isDark",
    now: (c) => isDarkHexBySum(c),
    measured: [true, true, false, false, false, false, true, false, false, false, true, true, true, true, true, true, true, true, true, true, true, true, true, true, false],
  },
  {
    was: "footprint-view.ts textOn",
    now: (c) => textOnYiq(c),
    measured: ["#FFFFFF", "#FFFFFF", "#000000", "#000000", "#000000", "#000000", "#FFFFFF", "#000000", "#000000", "#000000", "#FFFFFF", "#FFFFFF", "#000000", "#FFFFFF", "#FFFFFF", "#000000", "#FFFFFF", "#FFFFFF", "#FFFFFF", "#FFFFFF", "#FFFFFF", "#000000", "#FFFFFF", "#FFFFFF", "#FFFFFF"],
    nowRead: { "#abc": "#000000", "#ABC": "#000000", " #a1b2c3 ": "#000000" },
  },
  {
    was: "footprint-view.ts dark theme (sum of rgbOf under 384)",
    now: (c) => isDarkBySum(c),
    measured: [true, true, false, false, false, false, true, false, false, false, true, true, false, true, true, false, true, true, true, true, true, true, true, true, true],
    nowRead: { "#abc": false, "#ABC": false, "#abcd": false, " #a1b2c3 ": false },
  },
  {
    was: "history-end-marker.ts isDarkColor",
    now: (c) => isDarkColor(c),
    measured: [false, false, false, false, false, false, true, false, false, false, true, true, false, true, true, false, true, true, true, true, true, true, true, true, false],
    nowRead: { "#abcd": false },
  },
];

describe("each replaced colour parser, colour by colour", () => {
  for (const r of REPLACED) {
    it(r.was, () => {
      expect(r.measured.length).toBe(COLOURS.length);
      COLOURS.forEach((c, i) => {
        const expected = r.nowRead && c in r.nowRead ? r.nowRead[c] : r.measured[i];
        expect(r.now(c), JSON.stringify(c)).toEqual(expected);
      });
    });
  }

  it("differs from the old parsers only on the forms the app does not write", () => {
    const unwritten = new Set<string>(["#abc", "#ABC", "#abcd", "rgb(10 20 30)", "rgb(10 20 30 / 0.5)", " #a1b2c3 "]);
    for (const r of REPLACED) for (const c of Object.keys(r.nowRead ?? {})) expect(unwritten.has(c), `${r.was} ${JSON.stringify(c)}`).toBe(true);
  });
});

describe("rgbaOf", () => {
  it("reads hex of every length and rgb() / rgba(), the alpha as written", () => {
    expect(rgbaOf("#abc")).toEqual([170, 187, 204, 1]);
    expect(rgbaOf("#abcd")).toEqual([170, 187, 204, 221 / 255]);
    expect(rgbaOf("#A1B2C3")).toEqual([161, 178, 195, 1]);
    expect(rgbaOf("#a1b2c380")).toEqual([161, 178, 195, 128 / 255]);
    expect(rgbaOf("rgba(10, 20, 30, 0.125)")).toEqual([10, 20, 30, 0.125]);
  });

  it("is null for what is not one of them", () => {
    for (const c of ["", "red", "transparent", "#ab", "#abcde", "#ggg", "rgb(1, 2)", "hsl(0, 0%, 0%)"]) expect(rgbaOf(c)).toBeNull();
  });

  it("rgbaText rounds the colour channels only", () => {
    expect(rgbaText([12.5, 20.4, 30.6, 0.125])).toBe("rgba(13, 20, 31, 0.125)");
  });
});

describe("dark or light: four rules that do not agree", () => {
  it("a mid grey is dark by the grey value and light by the three others", () => {
    const grey = "#808080";
    expect([isDarkGrey(grey), isDarkColor(grey), isDarkBySum(grey), textOnYiq(grey) === "#FFFFFF"]).toEqual([true, false, false, false]);
  });

  it("a saturated blue is dark by all four, a yellow light by all four", () => {
    expect([isDarkGrey("#0000ff"), isDarkColor("#0000ff"), isDarkBySum("#0000ff"), textOnYiq("#0000ff")]).toEqual([true, true, true, "#FFFFFF"]);
    expect([isDarkGrey("#ffff00"), isDarkColor("#ffff00"), isDarkBySum("#ffff00"), textOnYiq("#ffff00")]).toEqual([false, false, false, "#000000"]);
  });

  it("the footprint table reads a hex only: a light rgba() background counts as dark", () => {
    expect(isDarkHexBySum("#ffffff")).toBe(false);
    expect(isDarkHexBySum("rgba(255, 255, 255, 1)")).toBe(true);
    expect(isDarkBySum("rgba(255, 255, 255, 1)")).toBe(false);
  });

  it("text on a colour", () => {
    expect([textOnGrey("#ffffff"), textOnGrey("#000000"), textOnGrey("red")]).toEqual(["#000000", "#ffffff", "#ffffff"]);
  });
});

describe("transparency", () => {
  it("sets, multiplies and removes the alpha", () => {
    expect(withAlpha("rgba(10, 20, 30, 0.5)", 0.15)).toBe("rgba(10, 20, 30, 0.15)");
    expect(scaleAlpha("rgba(10, 20, 30, 0.5)", 0.5)).toBe("rgba(10, 20, 30, 0.25)");
    expect(opaqueColor("rgba(10, 20, 30, 0.5)")).toBe("rgb(10, 20, 30)");
    expect(opaqueColor("#a1b2c380")).toBe("#a1b2c3");
  });

  it("mixes two colours", () => {
    expect(mixColor("#000000", "#ffffff", 0.5)).toBe("rgb(128, 128, 128)");
    expect(mixColor("rgba(10, 20, 30, 0.5)", "#141e28", 1)).toBe("rgb(20, 30, 40)");
  });
});

describe("drawing", () => {
  it("draws in the target's media coordinates", () => {
    const scope = { context: {}, mediaSize: { width: 10, height: 5 } };
    const target = { useMediaCoordinateSpace: (fn: (s: typeof scope) => void) => fn(scope) } as unknown as DrawTarget;
    let seen: unknown = null;
    withMedia(target, (s) => { seen = s; });
    expect(seen).toBe(scope);
  });

  it("dash patterns of the line style: with the width for the chart types, fixed for the profiles", () => {
    expect([0, 1, 2].map((s) => dashFor(s, 2))).toEqual([[], [8, 8], [2, 4]]);
    expect(dashFor(1, 0.5)).toEqual([4, 4]);
    expect([0, 1, 2].map(dashOf)).toEqual([[], [6, 6], [2, 2]]);
  });
});
