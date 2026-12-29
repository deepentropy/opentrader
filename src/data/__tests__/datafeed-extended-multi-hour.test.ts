// Two-hour and four-hour charts with extended hours: the bars are built from hours on the session's grid, in the
// history and for the live bar alike. The provider's own bars of these sizes start on even UTC hours (03:00 and
// 05:00 New York in winter, for a session that opens at 04:00) and its four-hour grid changes inside one answer.
import { describe, expect, it, vi } from "vitest";
import type { Candle, SymbolSession } from "../../bindings";

const mocks = vi.hoisted(() => ({
  getSymbolSession: vi.fn(),
  getMinuteHistory: vi.fn(async () => ({ status: "ok", data: { bars: [] as Candle[], partial: false } })),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock("../../bindings", () => ({ commands: { getSymbolSession: mocks.getSymbolSession, getMinuteHistory: mocks.getMinuteHistory } }));
vi.mock("../kv", () => ({
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
  onExternalChange: () => () => undefined,
}));

import { bucketLiveTick, getBars } from "../datafeed";
import type { ChartAggregate } from "../datafeed-live";
import { symbolSessions } from "../session";

// A US stock of the app's own data: regular 09:30-16:00, extended 04:00-20:00 New York.
const US: SymbolSession = {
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
  intervals: [],
} as SymbolSession;
mocks.getSymbolSession.mockImplementation(async () => ({ status: "ok", data: US }));

const SYM = "NASDAQ:AAPL";
const utc = (iso: string) => Date.parse(iso) / 1000;
const tick = (time: number) => ({ symbol: SYM, time, open: 1, high: 1, low: 1, close: 1, volume: 1, day: null }) as ChartAggregate;
const bar = (time: number): Candle => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 });

/** The bars of `resolution` the chart keeps of a history that has one at `time`. */
async function keptAt(resolution: string, time: number): Promise<number[]> {
  mocks.getMinuteHistory.mockResolvedValueOnce({ status: "ok", data: { bars: [bar(time)], partial: false } });
  return (await getBars(SYM, resolution, "ETH")).bars.map((b) => b.time as number);
}

describe("two-hour and four-hour extended-hours bars", () => {
  it("summer (New York on UTC-4): the bucket of a 04:30 minute is the bar that opens the session", async () => {
    await symbolSessions(SYM);
    const t = bucketLiveTick("240", tick(utc("2026-07-20T08:30:00Z")), "ETH")!.time;
    expect(t).toBe(utc("2026-07-20T08:00:00Z")); // 04:00 New York
    expect(await keptAt("240", t)).toEqual([t]);
  });

  it("winter (New York on UTC-5): the bucket of a 04:30 minute is a bar of the chart too", async () => {
    await symbolSessions(SYM);
    // Monday 21/12/2026, 04:30 New York = 09:30 UTC, half an hour after the extended session opened.
    const open = utc("2026-12-21T09:00:00Z");
    for (const res of ["240", "120"]) {
      const t = bucketLiveTick(res, tick(open + 30 * 60), "ETH")!.time;
      expect(t, `${res}: bucket start`).toBe(open);
      expect(await keptAt(res, t), `${res}: kept by the history`).toEqual([t]);
    }
  });

  it("winter: the history is asked in hours and built from the session's open, the night's hours left out", async () => {
    await symbolSessions(SYM);
    const open = utc("2026-12-21T09:00:00Z"); // 04:00 New York
    const hours = [-1, 0, 1, 2, 3, 4, 15, 16].map((h) => bar(open + h * 3600)); // 03:00 … 08:00, 19:00, 20:00
    for (const [res, starts] of [
      ["240", [0, 4, 12]],
      ["120", [0, 2, 4, 14]],
    ] as const) {
      mocks.getMinuteHistory.mockClear();
      mocks.getMinuteHistory.mockResolvedValueOnce({ status: "ok", data: { bars: hours, partial: false } });
      const bars = (await getBars(SYM, res, "ETH")).bars;
      expect((mocks.getMinuteHistory.mock.calls[0] as unknown[])[2], `${res}: bar size asked`).toBe(60);
      expect(bars.map((b) => ((b.time as number) - open) / 3600), `${res}: bar starts, hours after the open`).toEqual(starts);
    }
    // The 4-hour bar of the open holds the four hours 04:00 to 08:00.
    mocks.getMinuteHistory.mockResolvedValueOnce({ status: "ok", data: { bars: hours, partial: false } });
    expect((await getBars(SYM, "240", "ETH")).bars[0].volume).toBe(4);
  });
});
