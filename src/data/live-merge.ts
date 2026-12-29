/*
 * A live bar into the last bar of a loaded series: the forming bar's prices, and its volume by what the update's
 * volume covers on the series' interval. The chart and the bars a study reads of another symbol merge through it;
 * each finds today's loaded volume its own way.
 */
import type { LiveBar } from "./datafeed";
import { intervalKind } from "./interval";

/** The volume a forming bar held before the current trading day (weeks, months, several days): an update's volume
 *  is that day's so far and goes on top. `barTime` and `dayTime` say which bar and day it was taken for. */
export type LiveVolumeBase = { barTime: number; dayTime: number; base: number };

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

/**
 * The live bar `bar` (bucketed on `interval`) into a series whose last bar is `last`: null when it is older than
 * `last`, a new bar when it is newer, else `last` extended.
 *
 * Volume of an extended bar, by what the update's volume covers:
 *  - a part of the bar (`volumeIsIncrement`: a second of a wider seconds bar, a tick): added;
 *  - the whole bar (1 minute, 1 day, seconds bars): it replaces the bar's. Seconds must not add up: each refresh of
 *    their tail gives the same bars again;
 *  - the current trading day only (weeks, months, several days): it goes on top of the days before, `volBase`,
 *    taken when the day starts as the bar's volume less `todayVolume(day)`, the part of today the loaded bar
 *    already held;
 *  - the current minute only (other minute bars): the largest seen, which does not count a repeated update twice
 *    and undercounts the bar.
 */
export function mergeLiveBar(
  last: BarLike | undefined,
  bar: LiveBar,
  interval: string,
  volBase: LiveVolumeBase | null,
  todayVolume: (dayTime: number) => number,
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
      volBase: { barTime: bar.time, dayTime: bar.dayTime ?? 0, base: 0 },
    };
  }
  const kind = intervalKind(interval)?.kind;
  let volume: number;
  if (bar.volumeIsIncrement) volume = (last.volume ?? 0) + bar.volume;
  else if (interval === "1" || interval === "1D" || kind === "second") volume = bar.volume;
  else if (kind !== "minute") {
    const day = bar.dayTime ?? 0;
    if (!volBase || volBase.barTime !== bar.time || volBase.dayTime !== day) {
      volBase = { barTime: bar.time, dayTime: day, base: Math.max(0, (last.volume ?? 0) - todayVolume(day)) };
    }
    volume = volBase.base + bar.volume;
  } else volume = Math.max(last.volume ?? 0, bar.volume);
  const next = { time: bar.time, open: last.open, high: Math.max(last.high, bar.high), low: Math.min(last.low, bar.low), close: bar.close, volume };
  const changed = next.high !== last.high || next.low !== last.low || next.close !== last.close || next.volume !== last.volume;
  return { bar: next, appended: false, changed, volBase };
}
