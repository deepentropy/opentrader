// Drawing points on whole bars across intervals (issue #74): the cases measured on the reference app with SPY in
// October 2026 (5 minute / 1 hour / 4 hour / daily, regular and extended hours, points before the first loaded bar).
import { describe, expect, it } from "vitest";
import type { IChartApi, ISeriesApi, SeriesType, Time } from "lightweight-charts";
import { makeCoords, type FutureAxis } from "lightweight-charts-drawing/runtime/coords";
import type { OHLC } from "lightweight-charts-drawing/core/coords";
import { SessionSpec } from "../../../../data/session/spec";
import { localToUtc } from "../../../../data/session/zone";
import { aggregateCandles, type AggregatePeriod } from "../../../../data/bars/chart-aggregate";
import { sessionFutureAxis, sessionFutureSlots, sessionFutureTimes } from "../future-slots";

const NY = "America/New_York";
const HOLIDAYS = "20260907,20261126,20261225";
const rth = new SessionSpec(NY, "0930-1600", HOLIDAYS);
const eth = new SessionSpec(NY, "0400-2000", HOLIDAYS);
const dayOf = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 86400000;
/** New York wall time -> epoch seconds. */
const ny = (y: number, m: number, d: number, hh = 0, mm = 0) => localToUtc(NY, dayOf(y, m, d), hh * 60 + mm);

/** Bars of `step` seconds (0 = daily at local midnight) on `spec` from `from` (a bar open) to the 14/10/2026 close. */
function bars(spec: SessionSpec, step: number, from: number): OHLC[] {
  const out: OHLC[] = [];
  for (let day = dayOf(2026, 7, 1); day <= dayOf(2026, 10, 14); day++) {
    if (step === 0) {
      const t = localToUtc(NY, day, 0);
      if (spec.isTradingDay(day) && t >= from) out.push({ time: t as Time, open: 1, high: 1, low: 1, close: 1 });
      continue;
    }
    for (const s of spec.dayIntervals(day)) {
      for (let t = s.start; t < s.end; t += step) if (t >= from) out.push({ time: t as Time, open: 1, high: 1, low: 1, close: 1 });
    }
  }
  return out;
}

const SP = 10; // px per bar
function coordsOn(raw: OHLC[], interval: string, spec: SessionSpec) {
  const L = raw.length - 1;
  const chart = {
    timeScale: () => ({
      timeToCoordinate: (t: Time) => {
        const i = raw.findIndex((b) => b.time === t);
        return i < 0 ? null : i * SP;
      },
      coordinateToTime: (x: number) => {
        const i = Math.round(x / SP);
        return i >= 0 && i <= L ? raw[i].time : null;
      },
      coordinateToLogical: (x: number) => x / SP,
      logicalToCoordinate: (l: number) => (Number.isInteger(l) ? l * SP : 0),
    }),
  } as unknown as IChartApi;
  const axis = sessionFutureAxis(interval, spec, rth) as FutureAxis;
  const c = makeCoords(chart, {} as ISeriesApi<SeriesType>, () => raw, undefined, undefined, () => axis);
  /** Open time of the bar a time is drawn on. */
  const barOf = (t: number) => {
    const i = c.timeToBarIndex(t as Time);
    return i == null ? null : (c.barIndexToTime(i) as number);
  };
  return { c, barOf };
}

describe("a time between two bars is drawn on the bar that holds it", () => {
  const d5 = coordsOn(bars(rth, 300, ny(2026, 10, 9, 10, 30)), "5", rth);
  const h1 = coordsOn(bars(rth, 3600, ny(2026, 8, 14, 10, 30)), "60", rth);
  const h4 = coordsOn(bars(rth, 4 * 3600, 0), "240", rth);
  const m15 = coordsOn(bars(rth, 900, 0), "15", rth);
  const d1 = coordsOn(bars(rth, 0, 0), "1D", rth);

  it("5 minute points 12/10 10:45 and 14:50 on 1 hour, 4 hour, 15 minute and daily charts", () => {
    const a = ny(2026, 10, 12, 10, 45);
    const b = ny(2026, 10, 12, 14, 50);
    expect([h1.barOf(a), h1.barOf(b)]).toEqual([ny(2026, 10, 12, 10, 30), ny(2026, 10, 12, 14, 30)]);
    expect([h4.barOf(a), h4.barOf(b)]).toEqual([ny(2026, 10, 12, 9, 30), ny(2026, 10, 12, 13, 30)]);
    expect([m15.barOf(a), m15.barOf(b)]).toEqual([ny(2026, 10, 12, 10, 45), ny(2026, 10, 12, 14, 45)]);
    expect([d1.barOf(a), d1.barOf(b)]).toEqual([ny(2026, 10, 12), ny(2026, 10, 12)]);
    // drawn on the bar's x, back on the 5 minute chart on its own bar
    expect(h1.c.timeToX(a as Time)).toBe(h1.c.timeToX(ny(2026, 10, 12, 10, 30) as Time));
    expect([d5.barOf(a), d5.barOf(b)]).toEqual([a, b]);
  });

  it("40 % and 60 % into a 5 minute bar", () => {
    const bar = ny(2026, 10, 13, 15, 0);
    expect(d5.barOf(bar + 120)).toBe(bar);
    expect(d5.barOf(bar + 180)).toBe(bar);
  });

  it("a point drawn on a daily bar goes to the first bar of its day (regular and extended hours)", () => {
    const day = ny(2026, 10, 12);
    expect(h1.barOf(day)).toBe(ny(2026, 10, 12, 9, 30));
    expect(d5.barOf(day)).toBe(ny(2026, 10, 12, 9, 30));
    const e5 = coordsOn(bars(eth, 300, ny(2026, 10, 9, 4, 0)), "5", eth);
    expect(e5.barOf(day)).toBe(ny(2026, 10, 12, 9, 30));
    expect(d1.barOf(day)).toBe(day);
  });

  it("extended-hours points: a pre-market time is on the previous daily bar, a gap time on the bar before the gap", () => {
    const pre = ny(2026, 10, 14, 5, 0);
    const post = ny(2026, 10, 13, 18, 0);
    expect([d1.barOf(pre), d1.barOf(post)]).toEqual([ny(2026, 10, 13), ny(2026, 10, 13)]);
    expect([d5.barOf(pre), d5.barOf(post)]).toEqual([ny(2026, 10, 13, 15, 55), ny(2026, 10, 13, 15, 55)]);
    expect([h1.barOf(pre), h1.barOf(post)]).toEqual([ny(2026, 10, 13, 15, 30), ny(2026, 10, 13, 15, 30)]);
    const eDaily = coordsOn(bars(eth, 0, 0), "1D", eth);
    expect(eDaily.barOf(pre)).toBe(ny(2026, 10, 13));
  });

  it("before the first loaded bar: bars of the trading calendar (daily point 22/07 on 1 hour = -120, on 5 minutes = -4380)", () => {
    const p = ny(2026, 7, 22);
    expect(h1.c.timeToBarIndex(p as Time)).toBe(-120);
    expect(d5.c.timeToBarIndex(p as Time)).toBe(-4380);
    expect(h1.c.barIndexToTime(-120)).toBe(ny(2026, 7, 22, 9, 30));
    expect(d5.c.barIndexToTime(-4380)).toBe(ny(2026, 7, 22, 9, 30));
    expect(h1.c.timeToX(p as Time)).toBe(-120 * SP);
    // x left of the first bar -> the open time of that bar and back
    expect(h1.c.xToTime(-3 * SP)).toBe(ny(2026, 8, 13, 14, 30));
    expect(h1.c.timeToBarIndex(ny(2026, 8, 13, 14, 30) as Time)).toBe(-3);
    // a time inside an earlier bar is on that bar
    expect(h1.c.timeToBarIndex(ny(2026, 8, 13, 15, 29) as Time)).toBe(-3);
    // a daily chart counts trading days (Labor Day skipped)
    const dd = coordsOn(bars(rth, 0, ny(2026, 9, 9)), "1D", rth);
    expect(dd.c.timeToBarIndex(ny(2026, 9, 4, 11, 0) as Time)).toBe(-2);
    expect(dd.c.barIndexToTime(-2)).toBe(ny(2026, 9, 4));
  });
});

describe("future bars of the time scale (#184)", () => {
  const cases: [string, SessionSpec, number][] = [
    ["10S", rth, ny(2026, 10, 14, 15, 59)],
    ["5", rth, ny(2026, 10, 14, 15, 55)],
    ["5", eth, ny(2026, 10, 14, 12, 0)],
    ["60", rth, ny(2026, 10, 14, 9, 30)],
    ["1D", rth, ny(2026, 11, 20)],
    ["2D", rth, ny(2026, 11, 20)],
    // Weekly and monthly bars are stamped at 00:00 UTC of their first trading day (chart-aggregate.ts).
    ["1W", rth, dayOf(2026, 10, 12) * 86400],
    ["1M", rth, dayOf(2026, 10, 1) * 86400],
  ];
  it.each(cases)("%s lists the bars of the slot counter", (interval, spec, last) => {
    const count = interval === "1M" ? 100 : 400; // the slot counter scans about ten years
    const one = sessionFutureAxis(interval, spec)!.time;
    const list = sessionFutureTimes(interval, spec, last, count);
    expect(list).toHaveLength(count);
    expect(list).toEqual(list.map((_, k) => one(k + 1, last)));
  });
  it("skips the weekend and the holiday on a daily chart", () => {
    const list = sessionFutureTimes("1D", rth, ny(2026, 11, 25), 3);
    expect(list).toEqual([ny(2026, 11, 27), ny(2026, 11, 30), ny(2026, 12, 1)]);
  });
});

describe("future bars of a source whose bars ignore the session open (#340)", () => {
  // A broker terminal's gold: trading 18:01-16:58 New York, bars on the server clock whose day starts at 17:00.
  const gold = new SessionSpec(NY, "1801-1658:23456");
  const grid = (sec: number, step: number) => {
    const day = Math.floor((sec - 5 * 3600) / 86400);
    let anchor = localToUtc(NY, day, 17 * 60);
    if (anchor > sec) anchor = localToUtc(NY, day - 1, 17 * 60);
    return anchor + Math.floor((sec - anchor) / step) * step;
  };

  it("the next session's bars start on the grid, from the bar that holds its open", () => {
    // the last 5-minute bar: Tuesday 10/11/2026 16:55, then the 16:58 close; Wednesday's trading day opens at 18:01
    const times = sessionFutureTimes("5", gold, ny(2026, 11, 10, 16, 55), 3, grid);
    expect(times).toEqual([ny(2026, 11, 10, 18, 0), ny(2026, 11, 10, 18, 5), ny(2026, 11, 10, 18, 10)]);
    expect(sessionFutureTimes("5", gold, ny(2026, 11, 10, 16, 55), 1)).toEqual([ny(2026, 11, 10, 18, 1)]);
  });

  it("two sessions that open inside one grid bar give that bar once", () => {
    // DE40 at a broker: 00:02-02:15 and 02:16-22:59 Athens, bars on the server clock from midnight
    const AT = "Europe/Athens";
    const de40 = new SessionSpec(AT, "0002-0215,0216-2259:23456");
    const day = dayOf(2026, 11, 17);
    const at = (h: number) => localToUtc(AT, day, h * 60);
    const midnight = (sec: number, step: number) => {
      const anchor = localToUtc(AT, Math.floor((sec + 2 * 3600) / 86400), 0);
      return anchor + Math.floor((sec - anchor) / step) * step;
    };
    const lastMonday = localToUtc(AT, day - 1, 20 * 60);
    expect(sessionFutureTimes("240", de40, lastMonday, 6, midnight)).toEqual([at(0), at(4), at(8), at(12), at(16), at(20)]);
    // Monday's 21:00 and 22:00, then Tuesday: the 02:00 bar holds both the 02:15 close and the 02:16 open
    expect(sessionFutureTimes("60", de40, lastMonday, 6, midnight)).toEqual([at(-3), at(-2), at(0), at(1), at(2), at(3)]);
  });

  it("a time is drawn on the grid bar that holds it", () => {
    const axis = sessionFutureAxis("5", gold, gold, grid)!;
    const last = ny(2026, 11, 10, 16, 55);
    expect(axis.slots(ny(2026, 11, 10, 18, 7), last)).toBe(2);
    expect(axis.time(2, last)).toBe(ny(2026, 11, 10, 18, 5));
  });
});

describe("future bars of the bars built from daily ones: the bars that will come", () => {
  const specs: [string, SessionSpec][] = [
    ["New York", rth],
    ["Chicago futures", new SessionSpec("America/Chicago", "1700-1600", "20261225,20270101")],
    ["London", new SessionSpec("Europe/London", "0800-1630", "20261225,20261228,20270101")],
    ["Tokyo", new SessionSpec("Asia/Tokyo", "0900-1130,1230-1530", "20261231,20270101")],
    ["Auckland", new SessionSpec("Pacific/Auckland", "1000-1645")],
    ["24x7", new SessionSpec("Etc/UTC", "24x7")],
  ];
  const intervals: [string, AggregatePeriod][] = [
    ["1W", { unit: "week", n: 1 }],
    ["2W", { unit: "week", n: 2 }],
    ["1M", { unit: "month", n: 1 }],
    ["3M", { unit: "month", n: 3 }],
    ["5M", { unit: "month", n: 5 }],
    ["2D", { unit: "day", n: 2 }],
    ["5D", { unit: "day", n: 5 }],
  ];
  for (const [zone, spec] of specs) {
    it.each(intervals)(`${zone} %s: every last bar of two years, year ends included`, (interval, period) => {
      const days: number[] = [];
      for (let d = dayOf(2026, 1, 1); d < dayOf(2028, 1, 1); d++) if (spec.isTradingDay(d)) days.push(d);
      const daily = days.map((d) => ({ time: localToUtc(spec.timeZone, d, 0), open: 1, high: 1, low: 1, close: 1, volume: 1 }));
      const bars = aggregateCandles(daily, period, spec).map((b) => b.time as number);
      const axis = sessionFutureAxis(interval, spec)!;
      const slots = sessionFutureSlots(interval, spec)!;
      for (let i = 0; i + 3 < bars.length; i++) {
        const next = bars.slice(i + 1, i + 4);
        expect(sessionFutureTimes(interval, spec, bars[i], 3)).toEqual(next);
        expect([1, 2, 3].map((k) => axis.time(k, bars[i]))).toEqual(next);
        // A point placed on a future bar stays on it; so does one an earlier version stored at the local midnight.
        expect(next.map((t) => slots(t, bars[i]))).toEqual([1, 2, 3]);
        expect(next.map((t) => slots(localToUtc(spec.timeZone, t / 86400, 0), bars[i]))).toEqual([1, 2, 3]);
        // Before the first loaded bar, the bars it had.
        expect([1, 2, 3].map((k) => axis.pastTime!(k, bars[i + 3]))).toEqual([bars[i + 2], bars[i + 1], bars[i]]);
        expect([1, 2, 3].map((k) => axis.pastSlots!(bars[i + 3 - k], bars[i + 3]))).toEqual([1, 2, 3]);
      }
    });
  }

  it("a New York week: the next bar is next Monday's, a time of that week is on it", () => {
    const last = dayOf(2026, 10, 12) * 86400;
    expect(sessionFutureTimes("1W", rth, last, 2)).toEqual([dayOf(2026, 10, 19) * 86400, dayOf(2026, 10, 26) * 86400]);
    const slots = sessionFutureSlots("1W", rth)!;
    expect(slots(ny(2026, 10, 16, 15, 0), last)).toBe(0);
    expect(slots(ny(2026, 10, 19, 9, 30), last)).toBe(1);
    expect(slots(ny(2026, 10, 21, 12, 0), last)).toBe(1);
    // What an earlier version stored for the first bar after the last one: the current week's own Monday.
    expect(slots(ny(2026, 10, 12), last)).toBe(0);
    expect(sessionFutureSlots("1M", rth)!(ny(2026, 11, 16, 12, 0), dayOf(2026, 10, 1) * 86400)).toBe(1);
  });

  it("a point placed after the last bar of a weekly chart is on its day on daily and intraday charts", () => {
    const [monday] = sessionFutureTimes("1W", rth, dayOf(2026, 10, 12) * 86400, 1);
    const day = sessionFutureAxis("1D", rth)!;
    const friday = ny(2026, 10, 16);
    expect(day.time(day.slots(monday, friday), friday)).toBe(ny(2026, 10, 19));
    const five = sessionFutureAxis("5", eth, rth)!;
    const close = ny(2026, 10, 16, 19, 55);
    expect(five.time(five.slots(monday, close), close)).toBe(ny(2026, 10, 19, 9, 30));
  });
});
