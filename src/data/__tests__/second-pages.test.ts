// Seconds bars of a data plugin whose broker gives little of them at a time (#473): an answer holds the newest bars of
// the span asked only.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Candle, SymbolSession } from "../../bindings";

const mocks = vi.hoisted(() => ({ getSymbolSession: vi.fn(), getSecondHistory: vi.fn(), getAggregatesBefore: vi.fn(), getTicks: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock("../../bindings", () => ({ commands: mocks }));
vi.mock("../kv", () => ({
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
  onExternalChange: () => () => undefined,
}));

import { forwardPageEnd, getBarsBackTo } from "../bar-windows";
import { getBars, getBarsBefore, getTicksFrom } from "../datafeed";
import { symbolSessions } from "../session";

const session = (intervals: string[]) =>
  ({
    barOrigin: null,
    timezone: "America/New_York",
    session: "0930-1600",
    subsessions: [
      { id: "regular", description: "Regular Trading Hours", session: "0930-1600", corrections: "" },
      { id: "extended", description: "Extended Trading Hours", session: "0400-2000", corrections: "" },
    ],
    holidays: "",
    corrections: "",
    pricescale: 100,
    minmov: 1,
    variableTickSize: "",
    intervals,
  }) as SymbolSession;

const SYMBOL = "TESTX:SHORT";
const OWN = "NASDAQ:AAPL";
/** Tuesday 29/12/2026 04:00 and 16:00 New York. */
const OPEN = Date.UTC(2026, 11, 29, 9) / 1000;
const CLOSE = OPEN + 12 * 3600;
const REGULAR_OPEN = OPEN + 5.5 * 3600;
const MINUTE = 60;
/** Trading in one page of 1-second bars. */
const PAGE = 29 * MINUTE;
/** A bar every minute of the extended hours of that day, and of the next morning until 06:00. */
const bar = (time: number) => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 });
const series = [
  ...Array.from({ length: 16 * 60 }, (_, i) => bar(OPEN + i * MINUTE)),
  ...Array.from({ length: 120 }, (_, i) => bar(OPEN + 86400 + i * MINUTE)),
];
const newest = (before: number) => series.filter((b) => b.time < before).slice(-100);
const times = (bars: Candle[]) => bars.map((b) => b.time!);

beforeEach(async () => {
  mocks.getSymbolSession.mockImplementation(async (s: string) => ({ status: "ok", data: session(s === OWN ? [] : ["1S", "5S", "1T", "1", "1D"]) }));
  mocks.getSecondHistory.mockReset().mockImplementation(async () => ({ status: "ok", data: { bars: newest(Infinity), partial: false } }));
  mocks.getAggregatesBefore.mockReset().mockImplementation(async (_s: string, _u: string, _n: number, before: number) => ({ status: "ok", data: newest(before) }));
  mocks.getTicks.mockReset();
  await Promise.all([symbolSessions(SYMBOL), symbolSessions(OWN)]);
});

describe("short pages of seconds bars", () => {
  it("a regular-hours chart opened before the open shows the last session", async () => {
    const { bars } = await getBars(SYMBOL, "5S", "RTH");
    expect(mocks.getAggregatesBefore).toHaveBeenCalledTimes(1);
    expect(times(bars)).toHaveLength(100);
    expect(times(bars).pop()).toBe(CLOSE - MINUTE);
  });

  it("a page out of the session is read past; the first bars end the history", async () => {
    expect(times(await getBarsBefore(SYMBOL, "5S", OPEN + 86400 + 3600, "RTH")).pop()).toBe(CLOSE - MINUTE);
    expect(await getBarsBefore(SYMBOL, "5S", REGULAR_OPEN, "RTH")).toEqual([]);
  });

  it("a window is read back to its start, without a hole", async () => {
    const from = CLOSE - 250 * MINUTE;
    const bars = await getBarsBackTo(SYMBOL, "1S", from, CLOSE, "RTH", 1);
    expect(mocks.getAggregatesBefore).toHaveBeenCalledTimes(3);
    expect(times(bars)).toEqual(Array.from({ length: 300 }, (_, i) => CLOSE - (300 - i) * MINUTE));
    // The app's own data answers the whole span at once.
    mocks.getAggregatesBefore.mockClear();
    await getBarsBackTo(OWN, "1S", from, CLOSE, "RTH", 1);
    expect(mocks.getAggregatesBefore).toHaveBeenCalledTimes(1);
  });

  it("a page read forward is short, from the next open when the session is closed", () => {
    const end = OPEN + 10 * 86400;
    expect(forwardPageEnd(SYMBOL, "1S", REGULAR_OPEN + 60, end, "RTH")).toBe(REGULAR_OPEN + 60 + PAGE);
    expect(forwardPageEnd(SYMBOL, "1S", CLOSE, end, "RTH")).toBe(REGULAR_OPEN + 86400 + PAGE);
    expect(forwardPageEnd(SYMBOL, "1S", REGULAR_OPEN, REGULAR_OPEN + 600, "RTH")).toBe(REGULAR_OPEN + 600);
    expect(forwardPageEnd(OWN, "1S", CLOSE, end, "RTH")).toBe(end);
    expect(forwardPageEnd(SYMBOL, "1", CLOSE, end, "RTH")).toBe(end);
  });
});

describe("ticks read forward", () => {
  it("start at the next open, and end there while it has not come", async () => {
    mocks.getTicks.mockResolvedValue({ status: "ok", data: [] });
    const night = Date.UTC(2024, 0, 9, 3);
    await getTicksFrom(SYMBOL, night, 100, "RTH");
    expect(mocks.getTicks).toHaveBeenCalledWith(SYMBOL, null, Date.UTC(2024, 0, 9, 14, 30), 100);
    mocks.getTicks.mockClear();
    const page = await getTicksFrom(SYMBOL, Date.now() + 30 * 86_400_000, 100, "RTH");
    expect(page).toEqual({ ticks: [], more: false, lastMs: null, atLast: 0 });
    expect(mocks.getTicks).not.toHaveBeenCalled();
  });
});
