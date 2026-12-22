/*
 * Fast local-calendar-day keys for per-bar day-rollover scans (session
 * breaks, previous-day close). The zone offset comes from the shared
 * per-zone finder (data/session/zone.ts): one Intl call per 15-minute UTC
 * slot, then one Map lookup + arithmetic per bar.
 */
import { localToUtc, zoneOffsetFinder as offsetFinder } from "../../data/session/zone";
import { parseInterval } from "../../data/interval";

/** Returns `dayKey(sec)`: the day number (days since 1970-01-01) of the local
 *  calendar date of UNIX-seconds `sec` in `timeZone`. Two times share a key iff
 *  they fall on the same local date, so it is a drop-in for comparing
 *  `Intl.DateTimeFormat` date strings. */
export function dayKeyer(timeZone: string): (sec: number) => number {
  const offsetFor = offsetFinder(timeZone);
  return (sec: number) => Math.floor((sec + offsetFor(sec)) / 86400);
}

/** A calendar date as picked in a dialog (month 0-based), read in a chart's
 *  time zone by the receiver. */
export type WallDate = { y: number; m: number; d: number };

/** A calendar date + time of day (minutes after midnight). */
export type WallTime = WallDate & { minutes: number };

/** Wall-clock date and time of UNIX-seconds `sec` in `timeZone`. */
export function utcToWall(timeZone: string, sec: number): WallTime {
  const local = sec + offsetFinder(timeZone)(sec);
  const d = new Date(local * 1000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth(), d: d.getUTCDate(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

/** UNIX seconds of a wall-clock time in `timeZone` (month 0-based). As the
 *  reference app: a time skipped by a DST jump resolves one offset step
 *  earlier (New York 02:30 on the spring change day = 01:30 standard time),
 *  a repeated time takes its first occurrence. */
export function wallTimeToUtc(timeZone: string, y: number, mo: number, d: number, h: number, mi: number): number {
  const offsetFor = offsetFinder(timeZone);
  const wall = Date.UTC(y, mo, d, h, mi) / 1000;
  const before = offsetFor(wall - 86400);
  const after = offsetFor(wall + 86400);
  if (before === after) return wall - before;
  const u = wall - before;
  return offsetFor(u) === before ? u : wall - after;
}

/** Bar time of a date picked for a chart of daily or longer bars (`interval`): a daily bar is stamped at the
 *  exchange's midnight of its day (the evening before in UTC for a zone east of it), a bar of several days, a week or
 *  a month at 00:00 UTC (chart-aggregate.ts). */
export function dateToBarTime(interval: string, exchangeZone: string, date: WallDate): number {
  const day = Date.UTC(date.y, date.m, date.d) / 86400000;
  const iv = parseInterval(interval);
  return iv?.unit === "day" && iv.count === 1 ? localToUtc(exchangeZone, day, 0) : day * 86400;
}

/** The date of a daily or longer bar stamped `sec`, the other way round. */
export function barTimeToDate(exchangeZone: string, sec: number): WallTime {
  return { ...utcToWall(sec % 86400 === 0 ? "UTC" : exchangeZone, sec), minutes: 0 };
}
