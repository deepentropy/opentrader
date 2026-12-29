/*
 * The previous day close (price line, the legend's last day change) is the close of the symbol's previous trading day,
 * whatever the chart's time zone: midnight of that zone can fall inside a session.
 */
import { describe, expect, it, vi } from "vitest";
import { createRoot } from "solid-js";
import type { SymbolSession } from "../../../../bindings";

const symbol = vi.hoisted(() => ({ session: null as SymbolSession | null }));

// The symbol's sessions as the data provider describes them (null: not known yet).
vi.mock("../../../../data/session", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../../data/session")>();
  return { ...real, cachedSymbolSessions: () => (symbol.session ? new real.SymbolSessions(symbol.session) : undefined) };
});

// No page here: the font is not read from it.
vi.mock("../../chart-tokens", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../chart-tokens")>()),
  readFontFamily: () => "sans-serif",
}));

import { createTimeAxis } from "../time-axis";
import { localToUtc } from "../../../../data/session/zone";
import { paneReads, type ChartCx } from "../context";
import type { OHLC } from "../../chart-types";

const NY = "America/New_York";
const sessionsOf = (timezone: string, regular: string, extended: string) =>
  ({
    timezone,
    session: regular,
    subsessions: [
      { id: "regular", description: "Regular Trading Hours", session: regular, corrections: "" },
      { id: "extended", description: "Extended Trading Hours", session: extended, corrections: "" },
    ],
    holidays: "",
    corrections: "",
    pricescale: 100,
    minmov: 1,
    variableTickSize: "",
  }) as unknown as SymbolSession;
const usStock = sessionsOf(NY, "0930-1600", "0400-2000");

const dayOf = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 86400000;
/** New York wall time in October 2026 -> epoch seconds. */
const ny = (d: number, hh: number, mm = 0) => localToUtc(NY, dayOf(2026, 10, d), hh * 60 + mm);
const bar = (time: number, close: number): OHLC => ({ time: time as OHLC["time"], open: close, high: close, low: close, close });

/** Previous day close of each bar. */
function prevCloses(raw: OHLC[], props: { interval: string; session: string; timeZone: string }): (number | null)[] {
  const noop = () => {};
  const paneProps = { symbol: "NASDAQ:AAPL", ...props };
  const cx = {
    props: paneProps,
    ...paneReads(paneProps as ChartCx["props"]),
    appearance: () => ({}),
    currentTokens: () => ({ sessionBreaksVisible: false, text: "#fff", bg: "#000" }),
    chart: null,
    series: null,
    raw,
    realTimeOf: (t: number) => t,
    syncFutureBars: noop,
    updatePrevClosePriceLine: noop,
    updateHighLowLines: noop,
  } as unknown as ChartCx;
  const axis = createRoot(() => createTimeAxis(cx));
  axis.updateSessionBreaks();
  return axis.prevDayClose;
}

describe("previous day close", () => {
  // Extended-hours 5 minute bars of Tue 13/10 (closing at 100) and Wed 14/10/2026 (around 110).
  const stock: OHLC[] = [];
  for (const d of [13, 14]) for (let m = 4 * 60; m < 20 * 60; m += 5) stock.push(bar(ny(d, 0, m), d === 13 ? 100 : 110 + (m % 7)));
  const perDay = stock.length / 2;

  it.each(["America/New_York", "Europe/Paris", "Asia/Tokyo", "America/Los_Angeles", "UTC"])("chart in %s: Tuesday's close on every bar of Wednesday", (timeZone) => {
    symbol.session = usStock;
    const got = prevCloses(stock, { interval: "5", session: "ETH", timeZone });
    expect(got.slice(0, perDay)).toEqual(Array(perDay).fill(null));
    expect(got.slice(perDay)).toEqual(Array(perDay).fill(100));
  });

  it("a session that opened the evening before (futures) keeps the previous session's close after midnight", () => {
    symbol.session = sessionsOf(NY, "1800-1700", "1800-1700");
    // Tuesday's last hour, then Wednesday's session from Tuesday 18:00.
    const raw = [bar(ny(13, 16), 50), bar(ny(13, 18), 51), bar(ny(13, 23), 52), bar(ny(14, 0), 53), bar(ny(14, 16), 54), bar(ny(14, 18), 55)];
    expect(prevCloses(raw, { interval: "60", session: "RTH", timeZone: NY })).toEqual([null, 50, 50, 50, 50, 54]);
  });

  it("daily and weekly bars: the bar before", () => {
    symbol.session = usStock;
    const daily = [12, 13, 14].map((d, i) => bar(ny(d, 0), 10 + i));
    expect(prevCloses(daily, { interval: "1D", session: "RTH", timeZone: "Asia/Tokyo" })).toEqual([null, 10, 11]);
    const weekly = [5, 12, 19].map((d, i) => bar(dayOf(2026, 10, d) * 86400, 20 + i));
    expect(prevCloses(weekly, { interval: "1W", session: "RTH", timeZone: NY })).toEqual([null, 20, 21]);
  });

  it("the calendar day of the chart's zone while the symbol's sessions are not known", () => {
    symbol.session = null;
    const got = prevCloses(stock, { interval: "5", session: "ETH", timeZone: NY });
    expect([got[0], got[perDay], got[got.length - 1]]).toEqual([null, 100, 100]);
  });
});
