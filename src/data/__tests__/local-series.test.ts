import { describe, expect, it, vi } from "vitest";

// The reload event charts listen to goes to the window.
vi.stubGlobal("window", new EventTarget());

// The commands answered by the web version's in-memory store (the same contract as the desktop's).
vi.mock("../../bindings", async () => {
  const { localSeriesCommands: c } = await import("../../web/local-series");
  const typed = async <T,>(p: Promise<unknown>) => {
    try {
      return { status: "ok" as const, data: (await p) as T };
    } catch (error) {
      return { status: "error" as const, error: String(error) };
    }
  };
  return {
    commands: {
      localSeriesList: () => typed(c.local_series_list({})),
      localSeriesSave: (meta: unknown, rows: unknown) => typed(c.local_series_save({ meta, rows })),
      localSeriesRead: (name: string, base: string) => typed(c.local_series_read({ name, base })),
      localSeriesDelete: (name: string, base: string | null) => typed(c.local_series_delete({ name, base })),
      localSeriesRename: (from: string, to: string) => typed(c.local_series_rename({ from, to })),
    },
  };
});

import {
  deleteLocalSeries,
  importLocalSeries,
  isLocalSymbol,
  localBarsBefore,
  localDailyBars,
  localIntradayBars,
  localPeriodBars,
  localSeriesList,
  localServesResolution,
  mergeCoverage,
  localSession,
  localSnapshot,
  localTradingDays,
  inferTradingHours,
  localSeriesHours,
  renameLocalSeries,
  setLocalSeriesHours,
} from "../local-series";
import { SessionSpec } from "../session/spec";
import { sessionFutureTimes } from "../../window/chart/indicators/future-slots";
import { barmerge, close, executeScript, request } from "oakscriptjs/script";
import { onAppEvent } from "../app-events";

/** 1-minute bars over two UTC days, 10:00-10:09 each day. */
function minuteCsv(): string {
  const lines = ["time,open,high,low,close,volume"];
  for (const d of [Date.UTC(2024, 0, 2), Date.UTC(2024, 0, 3)]) {
    for (let i = 0; i < 10; i++) {
      const t = d / 1000 + 10 * 3600 + i * 60;
      lines.push(`${t},${100 + i},${101 + i},${99 + i},${100.5 + i},10`);
    }
  }
  return lines.join("\n");
}

describe("local series", () => {
  it("recognises its symbols", () => {
    expect(isLocalSymbol("LOCAL:ABC")).toBe(true);
    expect(isLocalSymbol("local:abc")).toBe(true);
    expect(isLocalSymbol("NASDAQ:AAPL")).toBe(false);
  });

  it("imports a file and serves its intervals", async () => {
    const { series } = await importLocalSeries({ name: "min1", csv: minuteCsv(), timeZone: "Etc/UTC", description: "Test" });
    expect(series).toMatchObject({ name: "MIN1", base: "1", bars: 20, hasVolume: true, pricescale: 10 });

    expect(localServesResolution("LOCAL:MIN1", "5")).toBe(true);
    expect(localServesResolution("LOCAL:MIN1", "1D")).toBe(true);
    expect(localServesResolution("LOCAL:MIN1", "30S")).toBe(false);

    const five = await localIntradayBars("LOCAL:MIN1", "5");
    expect(five).toHaveLength(4);
    expect(five[0]).toEqual({ time: Date.UTC(2024, 0, 2, 10) / 1000, open: 100, high: 105, low: 99, close: 104.5, volume: 50 });

    const daily = await localDailyBars("LOCAL:MIN1");
    expect(daily.map((b) => b.time)).toEqual([Date.UTC(2024, 0, 2) / 1000, Date.UTC(2024, 0, 3) / 1000]);
    expect(daily[1]).toMatchObject({ open: 100, high: 110, low: 99, close: 109.5, volume: 100 });

    expect(await localIntradayBars("LOCAL:MIN1", "30S")).toEqual([]);
    const before = localBarsBefore(await localIntradayBars("LOCAL:MIN1", "1"), Date.UTC(2024, 0, 3) / 1000, 1);
    expect(before).toHaveLength(10);

    // Its hours are those of its bars (#450).
    expect(await localSession("LOCAL:MIN1")).toMatchObject({ timezone: "Etc/UTC", session: "1000-1010:34", holidays: "", pricescale: 10 });
    expect(await localSnapshot("LOCAL:MIN1")).toMatchObject({ last: 109.5, change: 0, dayVolume: 100 });
  });

  it("renames and deletes", async () => {
    await importLocalSeries({ name: "OLD", csv: "time,close\n2024-01-01,1\n2024-01-02,2", timeZone: "Etc/UTC" });
    await renameLocalSeries("OLD", "new");
    expect((await localDailyBars("LOCAL:NEW")).length).toBe(2);
    await expect(localDailyBars("LOCAL:OLD")).rejects.toThrow();
    await deleteLocalSeries("NEW");
    await expect(localDailyBars("LOCAL:NEW")).rejects.toThrow();
    await expect(importLocalSeries({ name: "bad name", csv: "time,close\n2024-01-01,1", timeZone: "Etc/UTC" })).rejects.toThrow();
  });

  it("a re-import with a newer day tells the quotes and gives the new last bar (#437)", async () => {
    const changed: string[][] = [];
    const off = onAppEvent("local-series-changed", ({ names }) => changed.push(names));
    await importLocalSeries({ name: "dayn", csv: "time,close\n2024-01-01,10\n2024-01-02,11", timeZone: "Etc/UTC" });
    expect(await localSnapshot("LOCAL:DAYN")).toMatchObject({ last: 11, change: 1 });
    await importLocalSeries({ name: "dayn", csv: "time,close\n2024-01-01,10\n2024-01-02,11\n2024-01-03,13.2", timeZone: "Etc/UTC" });
    const snap = await localSnapshot("LOCAL:DAYN");
    expect(snap.last).toBe(13.2);
    expect(snap.changePercent).toBeCloseTo(20);
    expect(changed).toEqual([["DAYN"], ["DAYN"]]);
    off();
    await deleteLocalSeries("DAYN");
  });
});

/** Daily bars ("YYYY-MM-DD,close") of the weekdays from `from` to `to` (UTC dates). */
function dailyCsv(from: string, to: string, close = (i: number) => 50 + i): string {
  const lines = ["time,open,high,low,close,volume"];
  let i = 0;
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const d = new Date(t);
    if (d.getUTCDay() % 6 === 0) continue;
    const c = close(i++);
    lines.push(`${d.toISOString().slice(0, 10)},${c},${c + 1},${c - 1},${c},1000`);
  }
  return lines.join("\n");
}

const sec = (iso: string) => Date.parse(iso) / 1000;

describe("bar sizes of a series (#431)", () => {
  it("keeps a file per bar size: the same size replaces, another adds", async () => {
    await importLocalSeries({ name: "MIX", csv: dailyCsv("2023-12-01", "2024-01-02"), timeZone: "Etc/UTC" });
    await importLocalSeries({ name: "MIX", csv: minuteCsv(), timeZone: "Etc/UTC", description: "Mixed" });
    const mix = localSeriesList().find((s) => s.name === "MIX")!;
    expect(mix.timeframes.map((f) => f.base)).toEqual(["1", "1D"]);
    expect(mix).toMatchObject({ base: "1", description: "Mixed", first: sec("2023-12-01") });
    // Again the daily file, shorter: replaces the daily bars only.
    await importLocalSeries({ name: "MIX", csv: dailyCsv("2023-12-20", "2024-01-02"), timeZone: "Etc/UTC" });
    expect(localSeriesList().find((s) => s.name === "MIX")!.timeframes.map((f) => [f.base, f.first])).toEqual([
      ["1", sec("2024-01-02T10:00:00Z")],
      ["1D", sec("2023-12-20")],
    ]);
    await deleteLocalSeries("MIX");
  });

  it("builds an interval from the coarsest file, the finer ones after it", async () => {
    // Daily bars to 02/01/2024 (close 1000 on its last day), 1-minute bars on 02/01 and 03/01.
    const daily = dailyCsv("2023-12-01", "2024-01-02", (i) => (i === 22 ? 1000 : 50 + i));
    await importLocalSeries({ name: "BOTH", csv: daily, timeZone: "Etc/UTC" });
    await importLocalSeries({ name: "BOTH", csv: minuteCsv(), timeZone: "Etc/UTC" });
    expect(localServesResolution("LOCAL:BOTH", "1D")).toBe(true);
    expect(localServesResolution("LOCAL:BOTH", "5")).toBe(true);
    expect(localServesResolution("LOCAL:BOTH", "30S")).toBe(false);

    const days = await localDailyBars("LOCAL:BOTH");
    expect(days).toHaveLength(23 + 1);
    expect(days[0].time).toBe(sec("2023-12-01"));
    // 02/01 is the daily file's bar; 03/01 is built from the minute bars.
    expect(days[22]).toMatchObject({ time: sec("2024-01-02"), close: 1000 });
    expect(days[23]).toMatchObject({ time: sec("2024-01-03"), open: 100, close: 109.5, volume: 100 });
    // Intraday intervals: the minute bars only.
    expect(await localIntradayBars("LOCAL:BOTH", "5")).toHaveLength(4);
    await deleteLocalSeries("BOTH", { base: "1" });
    expect(await localDailyBars("LOCAL:BOTH")).toHaveLength(23);
    expect(localServesResolution("LOCAL:BOTH", "5")).toBe(false);
    await deleteLocalSeries("BOTH");
  });

  it("a monthly file serves months, the daily bars fill the months after it", async () => {
    const monthly = ["time,open,high,low,close", "2020-01-01,1,2,0.5,1.5", "2020-02-01,1.5,3,1,2", "2020-03-02,2,4,1.5,3"].join("\n");
    const { series } = await importLocalSeries({ name: "MON", csv: monthly, timeZone: "Etc/UTC" });
    expect(series.base).toBe("1M");
    expect(localServesResolution("LOCAL:MON", "1M")).toBe(true);
    expect(localServesResolution("LOCAL:MON", "1W")).toBe(false);
    expect(localServesResolution("LOCAL:MON", "1D")).toBe(false);
    expect(await localDailyBars("LOCAL:MON")).toEqual([]);
    expect((await localSnapshot("LOCAL:MON")).last).toBe(3);

    await importLocalSeries({ name: "MON", csv: dailyCsv("2020-03-02", "2020-04-30"), timeZone: "Etc/UTC" });
    expect(localServesResolution("LOCAL:MON", "1D")).toBe(true);
    const monthOf = (t: number) => {
      const d = new Date(t * 1000);
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
    };
    const source = await localPeriodBars("LOCAL:MON", "month", monthOf);
    // The three monthly bars, then the daily bars of April (March is the monthly file's).
    expect(source.slice(0, 3).map((b) => b.close)).toEqual([1.5, 2, 3]);
    expect(source.slice(3).every((b) => monthOf(b.time as number) === sec("2020-04-01"))).toBe(true);
    expect(source).toHaveLength(3 + 22);
    await deleteLocalSeries("MON");
  });

  it("mergeCoverage keeps each period from one input, the first that has it", () => {
    const bar = (time: number, close: number) => ({ time, open: close, high: close, low: close, close, volume: 0 });
    const coarse = [bar(10, 1), bar(20, 2)];
    const fine = [bar(5, 9), bar(10, 9), bar(15, 9), bar(20, 9), bar(25, 9)];
    expect(mergeCoverage([coarse, fine]).map((b) => [b.time, b.close])).toEqual([
      [5, 9],
      [10, 1],
      [20, 2],
      [25, 9],
    ]);
    expect(mergeCoverage([[], fine])).toEqual(fine);
  });
});

describe("localTradingDays (#303)", () => {
  const DAY = 86400;
  /** Weekday daily bars at UTC midnight from 01/10/2026 to 04/12/2026, without `off` ("MM-DD"). */
  const weekdays = (off: string[] = []) => {
    const out: number[] = [];
    for (let t = Date.UTC(2026, 9, 1) / 1000; t <= Date.UTC(2026, 11, 4) / 1000; t += DAY) {
      const d = new Date(t * 1000);
      if (d.getUTCDay() % 6 !== 0 && !off.includes(d.toISOString().slice(5, 10))) out.push(t);
    }
    return out;
  };

  it("trades on the weekdays that have bars; a weekday without a bar is a day off", () => {
    expect(localTradingDays(weekdays(), "Etc/UTC")).toEqual({ session: "0000-0000:23456", holidays: "" });
    expect(localTradingDays(weekdays(["11-26"]), "Etc/UTC")).toEqual({ session: "0000-0000:23456", holidays: "20261126" });
    const all = Array.from({ length: 10 }, (_, i) => Date.UTC(2026, 9, 1) / 1000 + i * DAY);
    expect(localTradingDays(all, "Etc/UTC")).toEqual({ session: "24x7", holidays: "" });
    expect(localTradingDays([], "Etc/UTC")).toEqual({ session: "24x7", holidays: "" });
  });

  it("a month ending on a weekend or a day off completes on its last bar (lookahead off)", () => {
    // 31/10/2026 is a Saturday; 30/11/2026 (a Monday) is left out as a day off.
    const times = weekdays(["11-30"]);
    const bars = times.map((t, i) => ({ time: t, open: i, high: i, low: i, close: i, volume: 1 }));
    const { session, holidays } = localTradingDays(times, "Etc/UTC");
    let out: number[] = [];
    executeScript(() => {
      out = request.security("", "M", () => close, barmerge.gaps_off, barmerge.lookahead_off).toArray();
    }, bars, {}, { tickerid: "LOCAL:TEST", timeframe: "1D", timezone: "Etc/UTC", session: { session, holidays } });
    const at = (md: string) => out[times.findIndex((t) => new Date(t * 1000).toISOString().slice(5, 10) === md)];
    const index = (md: string) => times.findIndex((t) => new Date(t * 1000).toISOString().slice(5, 10) === md);
    expect(at("10-29")).toBeNaN();
    expect(at("10-30")).toBe(index("10-30"));
    expect(at("11-02")).toBe(index("10-30"));
    expect(at("11-26")).toBe(index("10-30"));
    expect(at("11-27")).toBe(index("11-27"));
  });
});

describe("trading hours of a series (#450)", () => {
  const IST = "Asia/Kolkata";
  /** 1-minute bars of the weekdays from 02/11/2026 to 13/11/2026, 09:15-15:29 India time; `extra` adds bars ("MM-DD HH:MM"). */
  function nseCsv(extra: string[] = []): string {
    const lines = ["time,open,high,low,close,volume"];
    const rows: string[] = [];
    for (let d = 2; d <= 13; d++) {
      const day = new Date(Date.UTC(2026, 10, d));
      if (day.getUTCDay() % 6 === 0) continue;
      for (let m = 9 * 60 + 15; m < 15 * 60 + 30; m++) rows.push(`2026-11-${String(d).padStart(2, "0")} ${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
    }
    rows.push(...extra.map((e) => `2026-${e.replace(" ", " ")}`));
    rows.sort();
    for (const r of rows) lines.push(`${r},100,101,99,100,1`);
    return lines.join("\n");
  }
  const ist = (s: string) => Date.parse(`${s}+05:30`) / 1000;

  it("finds the hours of intraday bars; a rare special session does not widen them", () => {
    const times = (from: number, to: number, step: number) => Array.from({ length: (to - from) / step }, (_, i) => from + i * step);
    const days = Array.from({ length: 30 }, (_, i) => ist("2026-10-01T00:00") + i * 86400);
    const regular = days.flatMap((d) => times(d + 33300, d + 55800, 300));
    expect(inferTradingHours(regular, 300, IST)).toBe("0915-1530");
    // One evening session in 30 days.
    const special = [...regular, ...times(days[10] + 18 * 3600, days[10] + 19 * 3600, 300)].sort((a, b) => a - b);
    expect(inferTradingHours(special, 300, IST)).toBe("0915-1530");
    // Bars all day: no hours; no bars: none either.
    expect(inferTradingHours(times(days[0], days[3], 3600), 3600, IST)).toBeNull();
    expect(inferTradingHours([], 60, IST)).toBeNull();
  });

  it("follows the hours of its bars: future bars open the next day, hourly bars start at the open", async () => {
    await importLocalSeries({ name: "NSE450", csv: nseCsv(["11-13 15:45"]), timeZone: IST });
    expect(await localSeriesHours("NSE450")).toEqual({ set: null, found: "0915-1530" });
    const s = await localSession("LOCAL:NSE450");
    expect(s.session).toBe("0915-1530:23456");

    const hourly = await localIntradayBars("LOCAL:NSE450", "60");
    const friday = hourly.filter((b) => (b.time as number) >= ist("2026-11-13T00:00"));
    // 09:15 … 15:15, and the bar after the close stays on the chart (in the 15:15 bar).
    expect(friday.map((b) => b.time)).toEqual([9, 10, 11, 12, 13, 14, 15].map((h) => ist(`2026-11-13T${String(h).padStart(2, "0")}:15`)));
    expect(friday[6].volume).toBe(16);

    const spec = new SessionSpec(IST, s.session, s.holidays);
    expect(sessionFutureTimes("60", spec, friday[6].time as number, 8)).toEqual([
      ...[9, 10, 11, 12, 13, 14, 15].map((h) => ist(`2026-11-16T${String(h).padStart(2, "0")}:15`)),
      ist("2026-11-17T09:15"),
    ]);
    await deleteLocalSeries("NSE450");
  });

  it("keeps the hours the user sets, through a rename, until the series is removed", async () => {
    await importLocalSeries({ name: "HRS", csv: nseCsv(), timeZone: IST });
    await setLocalSeriesHours("LOCAL:hrs", "0900-1600");
    expect(await localSeriesHours("HRS")).toEqual({ set: "0900-1600", found: "0915-1530" });
    expect((await localSession("LOCAL:HRS")).session).toBe("0900-1600:23456");
    // Hourly bars start at the hours' open.
    expect((await localIntradayBars("LOCAL:HRS", "60"))[0].time).toBe(ist("2026-11-02T09:00"));
    await expect(setLocalSeriesHours("HRS", "9:00-16:00")).rejects.toThrow();

    await renameLocalSeries("HRS", "HRS2");
    expect(await localSeriesHours("HRS2")).toEqual({ set: "0900-1600", found: "0915-1530" });
    await setLocalSeriesHours("HRS2", null);
    expect((await localSession("LOCAL:HRS2")).session).toBe("0915-1530:23456");
    await setLocalSeriesHours("HRS2", "0900-1600");
    await deleteLocalSeries("HRS2");
    await importLocalSeries({ name: "HRS2", csv: nseCsv(), timeZone: IST });
    expect(await localSeriesHours("HRS2")).toEqual({ set: null, found: "0915-1530" });
    await deleteLocalSeries("HRS2");
  });

  it("puts the hours on the weekdays of its bars", () => {
    const monday = Date.UTC(2026, 10, 2) / 1000;
    const days = [0, 1, 2, 3, 4].map((i) => monday + i * 86400);
    expect(localTradingDays(days, "Etc/UTC", "0915-1530").session).toBe("0915-1530:23456");
    expect(localTradingDays(Array.from({ length: 7 }, (_, i) => monday + i * 86400), "Etc/UTC", "0915-1530").session).toBe("0915-1530:1234567");
  });
});
