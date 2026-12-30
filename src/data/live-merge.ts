/*
 * A live bar into the last bar of a loaded series: the forming bar's prices, and its volume by what the update's
 * volume covers on the series' interval. The chart and the bars a study reads of another symbol merge through it;
 * each finds today's loaded volume its own way.
 */
import type { LiveBar } from "./datafeed";
import { dataDelaySec } from "./datafeed-resolutions";
import { intervalKind } from "./interval";
import { serverNow } from "./server-clock";

/** The volume a forming bar held before the part of it an update covers: the current trading day (weeks, months,
 *  several days) or the current minute (bars of several minutes). An update's volume is that part's so far and goes on
 *  top. `barTime` and `part` (the day's or the minute's start) say which bar and part it was taken for. */
export type LiveVolumeBase = { barTime: number; part: number; base: number };

/** What the loaded series held when the live bars started. */
export type LoadedSeries = {
  /** Up to when its data goes (UNIX seconds): the time of the load, less the feed's delay. It has nothing of a minute
   *  that started later. */
  end: number;
  /** Up to when the updates' data goes now: the time, less the feed's delay. */
  now: number;
  /** The volume of the trading day `dayTime` in it. */
  todayVolume: (dayTime: number) => number;
};

type BarLike = { time: unknown; open: number; high: number; low: number; close: number; volume?: number };
export type MergedBar = { time: number; open: number; high: number; low: number; close: number; volume: number };

export type LiveMerge = {
  /** The last bar with the update in it, or the update as a new bar. */
  bar: MergedBar;
  appended: boolean;
  /** False when the feed repeated a bar that did not move. */
  changed: boolean;
  /** The baseline to keep for the next update. */
  volBase: LiveVolumeBase | null;
};

/** The `end` and `now` of `symbol`'s bars loaded at `loadedAt` (UNIX seconds). */
export function loadedSpan(symbol: string | undefined, loadedAt: number): { end: number; now: number } {
  const delay = dataDelaySec(symbol);
  return { end: loadedAt - delay, now: serverNow() / 1000 - delay };
}

/** The part of `volume`, a minute's so far, that the loaded series holds already: none of a minute that started after
 *  its data ends, all of one that was over, else in proportion to the time. */
function minuteHeld(minute: number, volume: number, loaded: LoadedSeries): number {
  const before = loaded.end - minute;
  if (before <= 0) return 0;
  const passed = Math.min(60, loaded.now - minute);
  return passed <= before ? volume : (volume * before) / passed;
}

/**
 * The live bar `bar` (bucketed on `interval`) into a series whose last bar is `last`: null when it is older than
 * `last`, a new bar when it is newer, else `last` extended.
 *
 * Volume of an extended bar, by what the update's volume covers:
 *  - a part of the bar (`volumeIsIncrement`: a second of a wider seconds bar, a tick): added;
 *  - the whole bar (1 minute, 1 day, seconds bars): it replaces the bar's. Seconds must not add up: each refresh of
 *    their tail gives the same bars again;
 *  - the current trading day only (weeks, months, several days): it goes on top of the days before, `volBase`,
 *    taken when the day starts as the bar's volume less `loaded.todayVolume(day)`, the part of today the loaded bar
 *    already held;
 *  - the current minute only (other minute bars): it goes on top of the minutes before, `volBase`, taken when the
 *    minute starts (#475). A minute under way when the series was loaded is in the loaded bar in part. How much is not
 *    known: it is taken as the share of the minute that had passed (`minuteHeld`).
 */
export function mergeLiveBar(
  last: BarLike | undefined,
  bar: LiveBar,
  interval: string,
  volBase: LiveVolumeBase | null,
  loaded: LoadedSeries,
): LiveMerge | null {
  const lastTime = last ? (last.time as number) : -1;
  if (bar.time < lastTime) return null;
  if (!last || bar.time > lastTime) {
    return {
      bar: { time: bar.time, open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume },
      appended: true,
      changed: true,
      // A new week or month bar starts with today's volume only: a base of 0, so the day's next update does not
      // take today's volume as the days before.
      // A bar of several minutes likewise, with its first minute.
      volBase: { barTime: bar.time, part: bar.minuteTime ?? bar.dayTime ?? 0, base: 0 },
    };
  }
  const kind = intervalKind(interval)?.kind;
  const held = last.volume ?? 0;
  let volume: number;
  /** An update of a minute before the one the bar is at (the stream sends a minute's bar after the next one's first
   *  trades): its volume and close are past. */
  let late = false;
  if (kind === "minute" && interval !== "1" && bar.minuteTime !== undefined) {
    const minute = bar.minuteTime;
    const known = volBase?.barTime === bar.time ? volBase : null;
    late = known !== null && minute < known.part;
    if (!known || minute > known.part) {
      // Of a minute under way at the load, a trade does not tell how much the bar holds: the minute's bar will.
      volBase = bar.volumeIsIncrement && minute < loaded.end ? null : { barTime: bar.time, part: minute, base: Math.max(0, held - minuteHeld(minute, bar.volume, loaded)) };
    }
    if (bar.volumeIsIncrement) volume = held + bar.volume;
    // Never less than the bar has: a polled minute can be behind the trades already added.
    else volume = late ? held : Math.max(held, volBase!.base + bar.volume);
  } else if (bar.volumeIsIncrement) volume = held + bar.volume;
  else if (interval === "1" || interval === "1D" || kind === "second") volume = bar.volume;
  else if (kind !== "minute") {
    const day = bar.dayTime ?? 0;
    if (!volBase || volBase.barTime !== bar.time || volBase.part !== day) {
      volBase = { barTime: bar.time, part: day, base: Math.max(0, held - loaded.todayVolume(day)) };
    }
    volume = volBase.base + bar.volume;
  } else volume = Math.max(held, bar.volume);
  const next = { time: bar.time, open: last.open, high: Math.max(last.high, bar.high), low: Math.min(last.low, bar.low), close: late && !bar.volumeIsIncrement ? last.close : bar.close, volume };
  const changed = next.high !== last.high || next.low !== last.low || next.close !== last.close || next.volume !== last.volume;
  return { bar: next, appended: false, changed, volBase };
}
