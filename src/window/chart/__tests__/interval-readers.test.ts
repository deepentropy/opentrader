/*
 * What each reader of an interval id in the chart code gives, id by id: the table was written against the readers
 * each place had of its own, and holds now that they go through the one reader of `data/interval.ts`.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../bindings", () => ({ commands: {} }));
vi.mock("../../../data/kv", () => ({ getItem: () => null, setItem: () => {}, removeItem: () => {}, onExternalChange: () => () => {} }));

import type { SymbolSession } from "../../../bindings";
import { intervalKind as sharedKind, intervalSeconds, isDailyInterval, isDwm, isSecondOrMinute } from "../../../data/interval";
import { SymbolSessions } from "../../../data/session/symbol-sessions";
import { localToUtc } from "../../../data/session/zone";
import { countdownText } from "../countdown";
import { intervalKind, longIntervalLabel, shortIntervalLabel } from "../interval-favorites";
import { intervalUnit } from "../interval-visibility-mode";

const NY = "America/New_York";
const dayNo = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d) / 86400000;
const part = (id: string, session: string) => ({ id, description: id, session, corrections: "" });
const info: SymbolSession = {
  timezone: NY,
  session: "0930-1600",
  subsessions: [part("regular", "0930-1600"), part("extended", "0400-2000"), part("premarket", "0400-0930"), part("postmarket", "1600-2000")],
  holidays: "",
  corrections: "",
  pricescale: 100,
  minmov: 1,
  variableTickSize: "",
  intervals: [],
};
const SESSIONS = new SymbolSessions(info);
/** Wednesday 07/01/2026, 10:02:30 in New York. */
const NOW = localToUtc(NY, dayNo(2026, 1, 7), 10 * 60 + 2) + 30;

/**
 * id, then: menu kind and multiplier (interval-favorites), short and long label, Visibility unit and value, bar
 * seconds as the profile studies ask them (a day when the bars are not a length of time), countdown at NOW (regular
 * session, no last bar).
 */
type Row = [id: string, kind: string, n: number, short: string, long: string, unit: string | null, unitN: number, seconds: number, countdown: string | null];
const ROWS: Row[] = [
  // Seconds, the last three sizes not served.
  ["1S", "S", 1, "1s", "1 second", "seconds", 1, 1, "00:01"],
  ["10S", "S", 10, "10s", "10 seconds", "seconds", 10, 10, "00:10"],
  ["45S", "S", 45, "45s", "45 seconds", "seconds", 45, 45, "00:30"],
  ["7S", "S", 7, "7s", "7 seconds", "seconds", 7, 7, "00:01"],
  ["120S", "S", 120, "120s", "120 seconds", "minutes", 2, 120, "01:30"],
  // Minutes, whole hours among them.
  ["1", "", 1, "1m", "1 minute", "minutes", 1, 60, "00:30"],
  ["5", "", 5, "5m", "5 minutes", "minutes", 5, 300, "02:30"],
  ["15", "", 15, "15m", "15 minutes", "minutes", 15, 900, "12:30"],
  ["45", "", 45, "45m", "45 minutes", "minutes", 45, 2700, "42:30"],
  ["90", "", 90, "90m", "90 minutes", "hours", 2, 5400, "1:27:30"],
  ["60", "H", 1, "1h", "1 hour", "hours", 1, 3600, "57:30"],
  ["180", "H", 3, "3h", "3 hours", "hours", 3, 10800, "2:57:30"],
  ["240", "H", 4, "4h", "4 hours", "hours", 4, 14400, "57:30"],
  ["1440", "H", 24, "24h", "24 hours", "hours", 24, 86400, "5:57:30"],
  ["2000", "", 2000, "2000m", "2000 minutes", "hours", 33, 120000, "5:57:30"],
  // Days, weeks and months: only the single ones take a countdown.
  ["1D", "D", 1, "D", "1 day", "days", 1, 86400, "5:57:30"],
  ["3D", "D", 3, "3D", "3 days", "days", 3, 259200, null],
  ["1W", "W", 1, "W", "1 week", "weeks", 1, 604800, "2d"],
  ["2W", "W", 2, "2W", "2 weeks", "weeks", 2, 1209600, null],
  ["1M", "M", 1, "M", "1 month", "months", 1, 2592000, "24d"],
  ["12M", "M", 12, "12M", "12 months", "months", 12, 31104000, null],
  // Ticks and ranges: no bar length, a day where one is asked.
  ["1T", "T", 1, "1T", "1 tick", "ticks", 1, 86400, null],
  ["100T", "T", 100, "100T", "100 ticks", "ticks", 100, 86400, null],
  ["1000T", "T", 1000, "1000T", "1000 ticks", "ticks", 1000, 86400, null],
  ["1R", "R", 1, "1R", "1 range", "ranges", 1, 86400, null],
  ["100R", "R", 100, "100R", "100 ranges", "ranges", 100, 86400, null],
  // Not chart interval ids. Hours with a letter are a script's spelling: the shared reader gives their length,
  // where the profile studies' own reader gave a day.
  ["abc", "?", 0, "abc", "abc", null, 0, 86400, null],
  ["4H", "?", 0, "4H", "4H", null, 0, 14400, null],
];

describe("readers of an interval id, id by id", () => {
  it.each(ROWS)("%s", (id, kind, n, short, long, unit, unitN, seconds, countdown) => {
    expect(intervalKind(id)).toEqual({ kind, n });
    expect(shortIntervalLabel(id)).toBe(short);
    expect(longIntervalLabel(id)).toBe(long);
    expect(intervalUnit(id)).toEqual(unit === null ? null : { unit, n: unitN });
    expect(intervalSeconds(id) ?? 86400).toBe(seconds);
    expect(countdownText(id, NOW, undefined, "RTH", SESSIONS)).toBe(countdown);
  });
});

/**
 * The tests and sizes written inside the chart view, as each place writes them. The ids are those a chart can be on
 * (seconds and minutes the feed serves, days, weeks and months, ticks) and a range.
 */
const view = {
  /** Date sync, "Go to" and the load of a compared symbol (view/history.ts, view/window-events.ts,
   *  view/compare.ts): anything but second and minute bars, so ticks and ranges too. */
  notClockBars: (iv: string) => !isSecondOrMinute(iv),
  /** The export's dates (view/snapshot.ts). */
  exportDwm: (iv: string) => isDwm(iv),
  /** The data window's time row (view/legend.tsx). */
  legendIntraday: (iv: string) => !isDwm(iv),
  /** Bar Replay's first available time and depth (view/replay.tsx). */
  replayDwm: (iv: string) => isDwm(iv),
  replaySeconds: (iv: string) => sharedKind(iv)?.kind === "second",
  /** Bar Replay: seconds of an update interval against the chart's. */
  replaySec: (id: string) => intervalSeconds(id) ?? NaN,
  /** "Go to" a date: seconds of the bar that may hold it (second and minute charts only). */
  gotoStep: (iv: string) => (isSecondOrMinute(iv) ? intervalSeconds(iv) : null),
  /** Compared symbols: the slack before more bars are asked (second and minute charts only). */
  compareStep: (iv: string) => {
    const kind = sharedKind(iv)!;
    return kind.kind === "minute" ? kind.count * 60 : 60;
  },
  /** User scripts: daily bars are put at the session open for the script (indicators/user-scripts.ts). */
  restamp: (tf: string) => isDailyInterval(tf),
};

type ViewRow = [id: string, family: "second" | "minute" | "dwm" | "tick" | "range", seconds: number];
const VIEW_ROWS: ViewRow[] = [
  ["1S", "second", 1],
  ["10S", "second", 10],
  ["45S", "second", 45],
  ["1", "minute", 60],
  ["15", "minute", 900],
  ["60", "minute", 3600],
  ["90", "minute", 5400],
  ["1440", "minute", 86400],
  ["1D", "dwm", 86400],
  ["3D", "dwm", 259200],
  ["1W", "dwm", 604800],
  ["2W", "dwm", 1209600],
  ["1M", "dwm", 2592000],
  ["12M", "dwm", 31104000],
  ["1T", "tick", NaN],
  ["100T", "tick", NaN],
  ["1000T", "tick", NaN],
  ["100R", "range", NaN],
];

describe("interval tests inside the chart view, id by id", () => {
  it.each(VIEW_ROWS)("%s", (id, family, seconds) => {
    const clock = family === "second" || family === "minute";
    // Ticks (and ranges) count as daily for the date sync, "Go to" and compared symbols…
    expect(view.notClockBars(id)).toBe(!clock);
    // …but not for the export, the data window, Bar Replay and user scripts.
    expect(view.exportDwm(id)).toBe(family === "dwm");
    expect(view.legendIntraday(id)).toBe(family !== "dwm");
    expect(view.replayDwm(id)).toBe(family === "dwm");
    expect(view.restamp(id)).toBe(family === "dwm");
    expect(view.replaySeconds(id)).toBe(family === "second");
    expect(view.replaySec(id)).toBe(seconds);
    if (clock) {
      expect(view.gotoStep(id)).toBe(seconds);
      // A second chart keeps a minute of slack.
      expect(view.compareStep(id)).toBe(family === "second" ? 60 : seconds);
    }
  });
});
