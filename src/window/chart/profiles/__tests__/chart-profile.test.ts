import { describe, expect, it, vi } from "vitest";
import type { Bar } from "oakscriptjs";
import { SymbolSessions } from "../../../../data/session/symbol-sessions";
import { DEFAULT_SERIES_STYLES } from "../../../header/chart-settings";
import { svpRun, svpTitle, tpoRun, tpoSummary, tpoTitle, type TpoChartStyle } from "../chart-profile";
import { buildTpo, type TpoProfile } from "../tpo-engine";
import type { VbpDraw } from "../vbp-studies";
import type { TpoDraw } from "../tpo-engine";

const sessions = new SymbolSessions({
  timezone: "America/New_York", session: "0930-1600", subsessions: [], holidays: "", corrections: "",
  pricescale: 100, minmov: 1, variableTickSize: "", intervals: [],
});
vi.mock("../../../../data/session", async (original) => ({
  ...(await original<typeof import("../../../../data/session")>()),
  cachedSymbolSessions: () => sessions,
}));

const same = (s: string) => s;
const svp = DEFAULT_SERIES_STYLES.svp;
const tpo: TpoChartStyle = DEFAULT_SERIES_STYLES.tpo;

/** Three days (02-04/11/2026) of 30-minute bars, 13 a day. */
const intraday: Bar[] = [2, 3, 4].flatMap((d) =>
  Array.from({ length: 13 }, (_, i) => {
    const low = 100 + d + (i % 5) * 0.2;
    return { time: Date.UTC(2026, 10, d, 14, 30) / 1000 + i * 1800, open: low, high: low + 0.5, low, close: low + 0.4, volume: 1000 + i } as Bar;
  }));
/** The same days as daily bars at their session's open. */
const daily: Bar[] = [0, 1, 2].map((k) => {
  const day = intraday.slice(k * 13, (k + 1) * 13);
  return { time: day[0].time, open: day[0].open, high: Math.max(...day.map((b) => b.high)), low: Math.min(...day.map((b) => b.low)), close: day[12].close, volume: 1 } as Bar;
});
const context = (timeframe: string) => ({ tickerid: "X", timeframe, mintick: 0.01, lowerBars: () => intraday });

describe("Session volume profile chart type", () => {
  it("draws the study with the chart's settings: one profile per day on daily bars", () => {
    const { entry, inputs } = svpRun(svp, undefined);
    const r = entry.calculate(daily, inputs, context("1D") as never) as unknown as { vbp: VbpDraw };
    expect(r.vbp.profiles.map((p) => [p.i0, p.i1])).toEqual([[0, 0], [1, 1], [2, 2]]);
    expect(r.vbp.style.percentWidth).toBe(100);
    // The day's volume, from its 13 half-hour bars.
    const [first] = r.vbp.profiles;
    expect([...first.up, ...first.down].reduce((a, v) => a + v, 0)).toBeCloseTo(13_078);
  });

  it("passes the extended lines, the developing lines and the chart's time zone", () => {
    const { inputs } = svpRun({ ...svp, poc: { ...svp.poc, extend: true }, devPoc: { ...svp.devPoc, on: true } }, "Europe/Paris");
    expect(inputs).toMatchObject({ extendPocRight: true, extendVAHRight: false, customSessionTZ: "Europe/Paris" });
    expect((Object.values(inputs).find((v) => typeof v === "object") as { developing: boolean }).developing).toBe(true);
  });

  it("names its settings", () => {
    expect(svpTitle(svp, same)).toBe("SVP [All, Up/Down, 70, Number Of Rows, 24]");
  });
});

describe("TPO chart type", () => {
  it("follows the sessions with a period of one day, else counts periods", () => {
    expect(tpoRun(tpo, undefined).entry.id).toBe("tpo-sessions");
    expect(tpoRun({ ...tpo, periodsNum: 2 }, undefined).entry.id).toBe("tpo-periodic");
    const week = tpoRun({ ...tpo, period: "Week" }, undefined);
    expect(week.entry.id).toBe("tpo-periodic");
    expect(week.inputs).toMatchObject({ periodsNum: 1, period: "Week" });
  });

  it("draws the study with the chart's settings", () => {
    const { entry, inputs } = tpoRun(tpo, undefined);
    const r = entry.calculate(intraday, inputs, context("30") as never) as unknown as { tpo: TpoDraw; ticksPerRow: number };
    expect(r.tpo.profiles.map((p) => [p.i0, p.i1])).toEqual([[0, 12], [13, 25], [26, 38]]);
    // Off in the chart type, on in the study.
    expect(r.tpo.style.volume.poc.visible).toBe(false);
    expect(r.tpo.style.volume.visible).toBe(true);
    expect(tpoTitle(tpo, r.ticksPerRow, same)).toBe(`TPO [1, Day, 30m, ${r.ticksPerRow}]`);
  });

  it("names its settings without the row size until it is known", () => {
    expect(tpoTitle({ ...tpo, periodsNum: 2, period: "Week", blockSize: "1h" }, null, same)).toBe("TPO [2, Week, 1h]");
  });
});

describe("tpoSummary", () => {
  const bar = (i: number, low: number, high: number, volume = 0) => ({ time: 1000 + i * 1800, open: low, high, low, close: high, volume }) as Bar;
  // Rows marked: 9 [D], 10 [A, D], 11 [A, B, C], 12 [B], 13 none, 14 [E]; POC 11, value area 10-11.
  const bars = [bar(0, 10, 12, 100), bar(1, 11, 13, 50), bar(2, 11, 12), bar(3, 9, 11), bar(4, 14, 15)];
  const p = buildTpo(bars, [0, 1, 2, 3, 4], 1, 1, 70, 2) as TpoProfile;

  it("levels at the row edges (POC: the middle), blocks counted by side of the POC", () => {
    const s = tpoSummary(p);
    expect(s).toMatchObject({ hlRange: 6, vah: 12, val: 10, vaRange: 2, poc: 11.5, total: 8, above: 2, below: 3, ibHigh: 13, ibLow: 10, ibRange: 3 });
    expect(s.volume).toBeCloseTo(150);
  });

  it("rotation factor: higher and lower highs and lows from block to block", () => {
    // B +1 +1, C -1 0, D -1 -1, E +1 +1.
    expect(tpoSummary(p).rotation).toBe(1);
  });

  it("no initial balance", () => {
    expect(tpoSummary({ ...p, ib: null })).toMatchObject({ ibHigh: null, ibLow: null, ibRange: null });
  });
});
