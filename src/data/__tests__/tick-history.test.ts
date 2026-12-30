// A page of a tick chart when the source answers fewer ticks than asked while it has older ones (#473).
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SymbolSession } from "../../bindings";

const mocks = vi.hoisted(() => ({ getSymbolSession: vi.fn(), getTicks: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock("../../bindings", () => ({ commands: { getSymbolSession: mocks.getSymbolSession, getTicks: mocks.getTicks } }));
vi.mock("../kv", () => ({
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
  onExternalChange: () => () => undefined,
}));

import { getBars, getBarsBefore } from "../datafeed";
import { symbolSessions } from "../session";

const STOCK: SymbolSession = {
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
  intervals: ["1T", "1", "1D"],
} as SymbolSession;

const SYMBOL = "TESTX:ABC";
/** 29/12/2026 10:00 New York, and the next morning's 05:00, before the open. */
const DAY = Date.UTC(2026, 11, 29, 15);
const MORNING = Date.UTC(2026, 11, 30, 10);
let tape: { timeMs: number; price: number; volume: number }[] = [];

/** `count` ticks a millisecond apart from `at`, priced by their rank. */
const ticks = (at: number, count: number) => Array.from({ length: count }, (_, i) => ({ timeMs: at + i, price: i + 1, volume: 1 }));

beforeEach(async () => {
  mocks.getSymbolSession.mockImplementation(async () => ({ status: "ok", data: STOCK }));
  // At most 700 ticks an answer.
  mocks.getTicks.mockReset().mockImplementation(async (_s: string, before: number | null, _from: null, count: number) => ({
    status: "ok",
    data: tape.filter((t) => before === null || t.timeMs < before).slice(-Math.min(count, 700)),
  }));
  await symbolSessions(SYMBOL);
});

describe("tick pages shorter than asked", () => {
  it("keeps whole bars, the rest for the next page", async () => {
    tape = ticks(DAY, 1500);
    const { bars } = await getBars(SYMBOL, "100T", "ETH");
    expect(mocks.getTicks).toHaveBeenCalledTimes(1);
    expect(bars.map((b) => [b.open, b.volume])).toEqual([800, 900, 1000, 1100, 1200, 1300, 1400].map((p) => [p + 1, 100]));
    const three = (await getBars(SYMBOL, "300T", "ETH")).bars;
    expect(three.map((b) => [b.open, b.volume])).toEqual([[901, 300], [1201, 300]]);
    const older = await getBarsBefore(SYMBOL, "300T", three[0].time!, "ETH");
    expect(older.map((b) => [b.open, b.volume])).toEqual([[301, 300], [601, 300]]);
  });

  it("reads on until it has a bar", async () => {
    tape = ticks(DAY, 1500);
    const { bars } = await getBars(SYMBOL, "1000T", "ETH");
    expect(mocks.getTicks).toHaveBeenCalledTimes(2);
    expect(bars.map((b) => [b.open, b.volume])).toEqual([[501, 1000]]);
  });

  it("reads past the ticks out of the session", async () => {
    tape = [...ticks(DAY, 400), ...ticks(MORNING, 900)];
    const { bars } = await getBars(SYMBOL, "100T", "RTH");
    expect(bars.map((b) => b.open)).toEqual([1, 101, 201, 301]);
  });

  it("ends with the oldest ticks, fewer than a bar", async () => {
    tape = ticks(DAY, 50);
    const { bars } = await getBars(SYMBOL, "100T", "ETH");
    expect(bars.map((b) => [b.open, b.volume])).toEqual([[1, 50]]);
    expect(await getBarsBefore(SYMBOL, "100T", bars[0].time!, "ETH")).toEqual([]);
  });
});
