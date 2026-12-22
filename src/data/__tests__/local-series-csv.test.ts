import { describe, expect, it } from "vitest";
import { barSizesOfWord, detectBase, fileStemName, parseBarsCsv, parseSeedSymbolInfo, parseTime, ROW, seriesNameFromFile } from "../local-series-csv";

const NY = "America/New_York";
const day = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 1000;

describe("parseTime", () => {
  it("reads UNIX seconds and ms, ISO with an offset, and wall times in the zone", () => {
    expect(parseTime("1704205800", NY)).toEqual({ sec: 1704205800, dateOnly: false });
    expect(parseTime("1704205800000", NY)).toEqual({ sec: 1704205800, dateOnly: false });
    expect(parseTime("2024-01-02T09:30:00-05:00", "Etc/UTC")?.sec).toBe(1704205800);
    expect(parseTime("2024-01-02 09:30", NY)?.sec).toBe(1704205800);
    expect(parseTime("2024-01-02", NY)).toEqual({ sec: day("2024-01-02") + 5 * 3600, dateOnly: true });
    expect(parseTime("20210101T", "Etc/UTC")).toEqual({ sec: day("2021-01-01"), dateOnly: true });
    expect(parseTime("02.01.2024 09:30:00.000", "Etc/UTC", "dmy")?.sec).toBe(day("2024-01-02") + 9.5 * 3600);
    expect(parseTime("open", NY)).toBeNull();
  });

  it("reads wall times on the days the zone changes its clock", () => {
    const utc = (iso: string) => Date.parse(iso) / 1000;
    expect(parseTime("2024-03-10 01:30:15", NY)?.sec).toBe(utc("2024-03-10T06:30:15Z"));
    expect(parseTime("2024-03-10 09:30", NY)?.sec).toBe(utc("2024-03-10T13:30:00Z"));
    expect(parseTime("2024-11-03 09:30", NY)?.sec).toBe(utc("2024-11-03T14:30:00Z"));
    // Hourly bars of a 24-hour market over the spring change stay one hour apart.
    const hours = ["00", "01", "03", "04", "05"].map((h) => `2024-03-10 ${h}:00,1`).join("\n");
    const r = parseBarsCsv(`time,close\n${hours}`, NY);
    expect(r.rows.filter((_, i) => i % ROW === 0)).toEqual(["05", "06", "07", "08", "09"].map((h) => utc(`2024-03-10T${h}:00:00Z`)));
  });

  it("reads a time marked UTC or GMT at that time in any zone", () => {
    for (const cell of ["2024-01-02T14:30:00Z", "2024-01-02 14:30:00 UTC", "2024-01-02 14:30:00 GMT"]) expect(parseTime(cell, NY)?.sec).toBe(1704205800);
  });
});

describe("seriesNameFromFile", () => {
  it("makes a valid ticker of a file name", () => {
    expect(seriesNameFromFile("C:/data/btc dev activity.csv")).toBe("BTC_DEV_ACTIVITY");
    expect(seriesNameFromFile("???.csv")).toBe("SERIES");
    expect(fileStemName("NASDAQ_AAPL, 1D.csv")).toBe("NASDAQ_AAPL_1D");
  });

  it("leaves out a last word telling the bar size (#431)", () => {
    expect(seriesNameFromFile("NASDAQ_AAPL, 1D.csv")).toBe("NASDAQ_AAPL");
    expect(seriesNameFromFile("AAPL_15.csv", "15")).toBe("AAPL");
    expect(seriesNameFromFile("EURUSD_M15.csv", "15")).toBe("EURUSD");
    expect(seriesNameFromFile("EURUSD_H1.csv", "60")).toBe("EURUSD");
    expect(seriesNameFromFile("spy-daily.csv", "1D")).toBe("SPY");
    expect(seriesNameFromFile("SPY_1M.csv", "1M")).toBe("SPY");
    expect(seriesNameFromFile("SPY_1M.csv", "1")).toBe("SPY");
    // A word that is not the file's bar size is part of the name.
    expect(seriesNameFromFile("ES_1.csv", "1D")).toBe("ES_1");
    expect(seriesNameFromFile("BRK.B.csv")).toBe("BRK.B");
    expect(seriesNameFromFile("1D.csv")).toBe("1D");
  });

  it("reads bar size words", () => {
    expect(barSizesOfWord("15")).toEqual(["15"]);
    expect(barSizesOfWord("4H")).toEqual(["240"]);
    expect(barSizesOfWord("30s")).toEqual(["30S"]);
    expect(barSizesOfWord("1M")).toEqual(["1", "1M"]);
    expect(barSizesOfWord("M1")).toEqual(["1"]);
    expect(barSizesOfWord("MN1")).toEqual(["1M"]);
    expect(barSizesOfWord("W1")).toEqual(["1W"]);
    expect(barSizesOfWord("WEEKLY")).toEqual(["1W"]);
    expect(barSizesOfWord("USD")).toEqual([]);
    expect(barSizesOfWord("0")).toEqual([]);
  });
});

describe("detectBase", () => {
  it("finds the bar size", () => {
    expect(detectBase([0, 300, 900, 1200], false, "Etc/UTC")).toBe("5");
    expect(detectBase([0, 30, 60, 120], false, "Etc/UTC")).toBe("30S");
    expect(detectBase([0, 86400, 3 * 86400], false, "Etc/UTC")).toBe("1D");
    expect(detectBase([0, 86400], true, "Etc/UTC")).toBe("1D");
    // Daily bars at New York midnight around the March DST change (a 23-hour day).
    const t0 = parseTime("2024-03-09", NY)!.sec;
    const t1 = parseTime("2024-03-10", NY)!.sec;
    const t2 = parseTime("2024-03-11", NY)!.sec;
    expect(detectBase([t0, t1, t2], false, "Etc/UTC")).toBe("1D");
  });

  it("finds weekly and monthly bars (#431)", () => {
    // Weeks stamped on Mondays, one moved to a Tuesday by a holiday.
    expect(detectBase([day("2024-01-01"), day("2024-01-08"), day("2024-01-16"), day("2024-01-22")], true, "Etc/UTC")).toBe("1W");
    // Months on their first trading day, February the shortest.
    expect(detectBase([day("2024-01-02"), day("2024-02-01"), day("2024-03-01"), day("2024-04-01")], true, "Etc/UTC")).toBe("1M");
    expect(detectBase([day("2023-01-31"), day("2023-02-28"), day("2023-03-31")], false, "Etc/UTC")).toBe("1M");
    // Days with a gap of a week stay days.
    expect(detectBase([day("2024-01-01"), day("2024-01-02"), day("2024-01-09")], true, "Etc/UTC")).toBe("1D");
  });
});

describe("parseBarsCsv", () => {
  it("reads the app's own export (header, UNIX time, extra study columns)", () => {
    const csv = "time,open,high,low,close,Volume,Volume MA\n1704205800,1,2,0.5,1.5,100,\n1704206100,1.5,2.25,1,2,200,150";
    const r = parseBarsCsv(csv, NY);
    expect(r.base).toBe("5");
    expect(r.hasVolume).toBe(true);
    expect(r.pricescale).toBe(100);
    expect(r.rows).toEqual([1704205800, 1, 2, 0.5, 1.5, 100, 1704206100, 1.5, 2.25, 1, 2, 200]);
  });

  it("reads the Pine Seeds layout (no header, YYYYMMDDT)", () => {
    const r = parseBarsCsv("20210101T,10,12,9,11,0\n20210102T,11,13,10,12.5,0\n", "Etc/UTC");
    expect(r.base).toBe("1D");
    expect(r.hasVolume).toBe(false);
    expect(r.rows.slice(0, 6)).toEqual([day("2021-01-01"), 10, 12, 9, 11, 0]);
  });

  it("reads a date and a time column, tab separated, with tick volume when volume is all zeros", () => {
    const csv = "<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\n2024.01.02\t00:00\t1.1\t1.2\t1.0\t1.15\t50\t0\n2024.01.02\t00:01\t1.15\t1.25\t1.1\t1.2\t60\t0";
    const r = parseBarsCsv(csv, "Etc/UTC");
    expect(r.base).toBe("1");
    expect(r.rows[5]).toBe(50);
    expect(r.rows[6]).toBe(day("2024-01-02") + 60);
  });

  it("reads a single value column, sorts, keeps the last of a repeated time, and fixes high / low", () => {
    const csv = "DATE,UNRATE\n2024-02-01,3.9\n2024-01-01,3.7\n2024-01-01,3.8";
    const r = parseBarsCsv(csv, "Etc/UTC");
    expect(r.rows).toEqual([day("2024-01-01"), 3.8, 3.8, 3.8, 3.8, 0, day("2024-02-01"), 3.9, 3.9, 3.9, 3.9, 0]);
    const bad = parseBarsCsv("time,open,high,low,close\n2024-01-01,5,4,6,5.5", "Etc/UTC");
    expect(bad.rows.slice(1, 5)).toEqual([5, 6, 4, 5.5]);
  });

  it("stamps daily bars written with a time at their local midnight", () => {
    const r = parseBarsCsv("Date,Open,High,Low,Close,Adj Close,Volume\n2024-01-02 16:00,1,2,0.5,1.5,1.4,10\n2024-01-03 16:00,1,2,0.5,1.5,1.4,10", NY);
    expect(r.base).toBe("1D");
    expect(r.rows[0]).toBe(parseTime("2024-01-02", NY)!.sec);
  });

  it("reads a time column written 0930 in a file without a header", () => {
    const r = parseBarsCsv(["20240102,0930,10,12,9,11,100", "20240102,0931,11,13,10,12,200", "20240102,1000,12,14,11,13,300"].join("\n"), "Etc/UTC");
    expect(r.base).toBe("1");
    expect(r.rows.slice(0, ROW)).toEqual([day("2024-01-02") + 9.5 * 3600, 10, 12, 9, 11, 100]);
    expect(r.rows).toHaveLength(3 * ROW);
    expect(parseBarsCsv("20240102,093000,5\n20240102,093030,6", "Etc/UTC").base).toBe("30S");
  });

  it("does not take a price for a time in a file without a header", () => {
    // Prices that all read as clocks (15:00, 15:10...).
    const r = parseBarsCsv("20240102,1500,1512,1495,1510,900\n20240103,1510,1520,1500,1515,800", "Etc/UTC");
    expect(r.base).toBe("1D");
    expect(r.rows.slice(0, ROW)).toEqual([day("2024-01-02"), 1500, 1512, 1495, 1510, 900]);
    // One price that is no clock.
    expect(parseBarsCsv("20240102,0930,1512,900,1510,900\n20240103,1575,1580,1500,1515,800", "Etc/UTC").rows[1]).toBe(930);
  });

  it("reads numbers with thousands separators", () => {
    const csv = ["Date,Open,High,Low,Close,Volume", '2024-01-02,998,999,997,998.5,"900,000"', '2024-01-03,999.5,"1,001.5",998,"1,000.5","1,234,567"'].join("\n");
    const r = parseBarsCsv(csv, "Etc/UTC");
    expect(r).toMatchObject({ skipped: 0, hasVolume: true, pricescale: 10 });
    expect(r.rows).toEqual([day("2024-01-02"), 998, 999, 997, 998.5, 900000, day("2024-01-03"), 999.5, 1001.5, 998, 1000.5, 1234567]);
    expect(parseBarsCsv("time;close\n2024-01-02;1,234.5\n2024-01-03;1,250", "Etc/UTC").rows[ROW + 4]).toBe(1250);
  });

  it("does not take a decimal comma for a thousands separator", () => {
    expect(() => parseBarsCsv("time;close\n2024-01-02;1,234\n2024-01-03;1,235", "Etc/UTC")).toThrow();
    expect(() => parseBarsCsv('time,close\n2024-01-02,"1,234"\n2024-01-03,"1,2355"', "Etc/UTC")).toThrow();
    expect(() => parseBarsCsv('time,close\n2024-01-02,"0,234"', "Etc/UTC")).toThrow();
  });

  it("keeps a file of UNIX ms that spans 2001 in one time scale", () => {
    const days = ["2001-09-06", "2001-09-07", "2001-09-10"].map(day);
    const r = parseBarsCsv("time,close\n" + days.map((t) => `${t * 1000},1`).join("\n"), "Etc/UTC");
    expect(r.rows.filter((_, i) => i % ROW === 0)).toEqual(days);
    expect(r.base).toBe("1D");
  });

  it("keeps the dates of daily bars written at 00:00 UTC in a zone west of it", () => {
    const r = parseBarsCsv("time,close\n2024-01-02 00:00:00 UTC,1\n2024-01-03 00:00:00 UTC,2", NY);
    expect(r.base).toBe("1D");
    expect([r.rows[0], r.rows[ROW]]).toEqual([parseTime("2024-01-02", NY)!.sec, parseTime("2024-01-03", NY)!.sec]);
  });

  it("counts lines that are not bars and refuses a file of none", () => {
    expect(parseBarsCsv("time,close\n2024-01-01,1\noops,2\n2024-01-02,3", "Etc/UTC").skipped).toBe(1);
    expect(() => parseBarsCsv("", "Etc/UTC")).toThrow();
    expect(() => parseBarsCsv("a,b,c\nx,y,z", "Etc/UTC")).toThrow();
  });
});

describe("parseSeedSymbolInfo", () => {
  it("reads per-symbol arrays and shared values", () => {
    const m = parseSeedSymbolInfo('{"symbol":["A","b"],"description":["Alpha","Beta"],"pricescale":100}');
    expect(m.get("A")).toEqual({ description: "Alpha", pricescale: 100 });
    expect(m.get("B")).toEqual({ description: "Beta", pricescale: 100 });
  });
});
