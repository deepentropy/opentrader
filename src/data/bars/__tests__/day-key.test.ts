import { describe, expect, it } from "vitest";
import { SessionSpec } from "../../session/spec";
import { localToUtc } from "../../session/zone";
import { aggregateCandles, type AggregatePeriod } from "../chart-aggregate";
import { barTimeToDate, dateToBarTime, dayKeyer, utcToWall, wallTimeToUtc } from "../day-key";
import { ReplayFeed } from "../../../window/chart/replay-feed";
import type { OHLC } from "../../../window/chart/chart-types";
import { lowerBound } from "../time-search";

const NY = "America/New_York";
const PARIS = "Europe/Paris";
const TOKYO = "Asia/Tokyo";
/** UNIX seconds of a UTC date-time (month 1-based for readability). */
const utc = (y: number, m: number, d: number, h = 0, mi = 0, s = 0) => Date.UTC(y, m - 1, d, h, mi, s) / 1000;
/** Day number (days since 1970-01-01) of a calendar date. */
const dayNo = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 86400000;

describe("dayKeyer", () => {
  it("returns the UTC day number in UTC", () => {
    const key = dayKeyer("UTC");
    expect(key(0)).toBe(0);
    expect(key(86399)).toBe(0);
    expect(key(86400)).toBe(1);
    expect(key(utc(2026, 10, 14, 12))).toBe(dayNo(2026, 10, 14));
  });

  it("reads the date in the zone: New York midnight is 05:00 UTC in winter", () => {
    const key = dayKeyer(NY);
    expect(key(utc(2026, 1, 15, 4, 59, 59))).toBe(dayNo(2026, 1, 14));
    expect(key(utc(2026, 1, 15, 5))).toBe(dayNo(2026, 1, 15));
  });

  it("follows DST: New York midnight is 04:00 UTC in summer", () => {
    const key = dayKeyer(NY);
    expect(key(utc(2026, 7, 1, 3, 59))).toBe(dayNo(2026, 6, 30));
    expect(key(utc(2026, 7, 1, 4))).toBe(dayNo(2026, 7, 1));
  });

  it("a zone east of UTC rolls the day earlier", () => {
    const key = dayKeyer(TOKYO);
    // 15:00 UTC = 00:00 next day in Tokyo (UTC+9, no DST).
    expect(key(utc(2026, 3, 1, 14, 59))).toBe(dayNo(2026, 3, 1));
    expect(key(utc(2026, 3, 1, 15))).toBe(dayNo(2026, 3, 2));
  });

  it("handles negative times (before 1970)", () => {
    expect(dayKeyer("UTC")(-1)).toBe(-1);
  });
});

describe("utcToWall", () => {
  it("returns the wall date (0-based month) and minutes after midnight", () => {
    expect(utcToWall(NY, utc(2026, 1, 15, 14, 30))).toEqual({ y: 2026, m: 0, d: 15, minutes: 9 * 60 + 30 });
    expect(utcToWall(NY, utc(2026, 7, 15, 13, 30))).toEqual({ y: 2026, m: 6, d: 15, minutes: 9 * 60 + 30 });
  });

  it("crosses the date line backwards for a western zone", () => {
    expect(utcToWall(NY, utc(2026, 1, 1, 2))).toEqual({ y: 2025, m: 11, d: 31, minutes: 21 * 60 });
  });

  it("ignores seconds", () => {
    expect(utcToWall("UTC", utc(2026, 5, 5, 0, 0, 59)).minutes).toBe(0);
  });
});

describe("wallTimeToUtc", () => {
  it("inverts utcToWall in winter and summer", () => {
    expect(wallTimeToUtc(NY, 2026, 0, 15, 9, 30)).toBe(utc(2026, 1, 15, 14, 30));
    expect(wallTimeToUtc(NY, 2026, 6, 15, 9, 30)).toBe(utc(2026, 7, 15, 13, 30));
    expect(wallTimeToUtc(TOKYO, 2026, 2, 2, 0, 0)).toBe(utc(2026, 3, 1, 15));
  });

  it("round-trips every quarter hour of a regular day", () => {
    for (let m = 0; m < 1440; m += 15) {
      const sec = wallTimeToUtc(PARIS, 2026, 4, 20, Math.floor(m / 60), m % 60);
      expect(utcToWall(PARIS, sec)).toEqual({ y: 2026, m: 4, d: 20, minutes: m });
    }
  });

  it("an ambiguous fall-back time (01:30 New York, 01/11/2026) resolves to a real 01:30", () => {
    const sec = wallTimeToUtc(NY, 2026, 10, 1, 1, 30);
    expect(utcToWall(NY, sec)).toEqual({ y: 2026, m: 10, d: 1, minutes: 90 });
  });

  // Reference rule: one offset step EARLIER in every zone.
  it("a time skipped by the spring jump resolves one offset step earlier (02:30 -> 01:30)", () => {
    const paris = wallTimeToUtc(PARIS, 2026, 2, 29, 2, 30);
    expect(paris).toBe(utc(2026, 3, 29, 0, 30));
    expect(utcToWall(PARIS, paris).minutes).toBe(90);
    const ny = wallTimeToUtc(NY, 2026, 2, 8, 2, 30);
    expect(ny).toBe(utc(2026, 3, 8, 6, 30));
    expect(utcToWall(NY, ny).minutes).toBe(90);
  });

  it("a repeated fall-back time takes its first occurrence (Paris 02:30, 25/10/2026)", () => {
    expect(wallTimeToUtc(PARIS, 2026, 9, 25, 2, 30)).toBe(utc(2026, 10, 25, 0, 30));
  });
});

describe("a date picked on a chart of daily or longer bars (Go to, Bar Replay)", () => {
  const zones: [string, string][] = [
    [NY, "0930-1600"],
    ["America/Sao_Paulo", "1000-1700"],
    ["Europe/London", "0800-1630"],
    [PARIS, "0900-1730"],
    [TOKYO, "0900-1530"],
    ["Pacific/Auckland", "1000-1645"],
    ["Etc/UTC", "24x7"],
  ];
  /** Bars of the year 2026 as the chart has them: daily at the exchange's midnight, longer ones built from them. */
  const barsOf = (zone: string, session: string, period: AggregatePeriod | null) => {
    const spec = new SessionSpec(zone, session);
    const daily = [];
    for (let d = dayNo(2026, 1, 1); d < dayNo(2027, 1, 1); d++) {
      if (spec.isTradingDay(d)) daily.push({ time: localToUtc(zone, d, 0), open: 1, high: 1, low: 1, close: 1, volume: 1 });
    }
    return (period ? aggregateCandles(daily, period, spec) : daily) as unknown as OHLC[];
  };
  const wallOf = (day: number) => {
    const d = new Date(day * 86400000);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate() };
  };

  it.each(zones)("%s, daily: each trading day is its own bar, and the bar gives its date back", (zone, session) => {
    const spec = new SessionSpec(zone, session);
    const bars = barsOf(zone, session, null);
    let i = 0;
    for (let day = dayNo(2026, 1, 1); day < dayNo(2027, 1, 1); day++) {
      const sec = dateToBarTime("1D", zone, wallOf(day));
      // Go to: the first bar at or after the date.
      expect(lowerBound(bars, sec)).toBe(i);
      if (!spec.isTradingDay(day)) continue;
      expect(barTimeToDate(zone, bars[i].time as number)).toEqual({ ...wallOf(day), minutes: 0 });
      i++;
    }
  });

  it.each(zones)("%s, daily: a replay from a date hides that day's bar", (zone, session) => {
    const bars = barsOf(zone, session, null);
    const sec = dateToBarTime("1D", zone, { y: 2026, m: 9, d: 14 });
    // As data/replay.ts selectDate: the bar opening at the time is the first hidden one.
    const shown = new ReplayFeed(bars.slice(), sec - 1, false).shown;
    expect(barTimeToDate(zone, shown[shown.length - 1].time as number)).toEqual({ y: 2026, m: 9, d: 13, minutes: 0 });
  });

  it.each(zones)("%s, bars of two days, weeks and months: their first day is their bar", (zone, session) => {
    for (const [interval, period] of [["2D", { unit: "day", n: 2 }], ["1W", { unit: "week", n: 1 }], ["1M", { unit: "month", n: 1 }]] as [string, AggregatePeriod][]) {
      const bars = barsOf(zone, session, period);
      for (const [i, b] of bars.entries()) {
        const date = barTimeToDate(zone, b.time as number);
        expect(date).toEqual({ ...wallOf((b.time as number) / 86400), minutes: 0 });
        expect(lowerBound(bars, dateToBarTime(interval, zone, date))).toBe(i);
      }
    }
  });
});
