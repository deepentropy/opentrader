/*
 * Windows of past bars read whole: the bars around a date, the newer page of a chart that shows past bars, the bars Bar
 * Replay plays. The app's own data answers any span at once; a data plugin's broker may give seconds bars little by
 * little (#473), and a long span is then answered by its newest bars only.
 */
import type { Candle } from "../bindings";
import { getBarsBefore, shortPageSecs } from "./datafeed";
import { cachedSymbolSessions, type SessionId } from "./session";

/** Pages one window of bars takes at most. */
const WINDOW_PAGES = 12;

/** The end of the page of bars read forward from `fromSec`, `end` at most: a source of short pages has one from the
 *  first bar on, or from the next open. */
export function forwardPageEnd(symbol: string, resolution: string, fromSec: number, end: number, session: SessionId): number {
  const secs = shortPageSecs(symbol, resolution);
  if (secs === null) return end;
  const next = cachedSymbolSessions(symbol)?.spec(session).currentOrNext(fromSec);
  return Math.min(end, Math.max(fromSec, next?.start ?? fromSec) + secs);
}

/** The bars before `beforeSec`, all of them back to `fromSec` (older ones may come too): getBarsBefore over
 *  `spanDays`, read on for a source that answers the newest bars of a span only. */
export async function getBarsBackTo(symbol: string, resolution: string, fromSec: number, beforeSec: number, session: SessionId, spanDays: number): Promise<Candle[]> {
  let bars = await getBarsBefore(symbol, resolution, beforeSec, session, spanDays);
  if (shortPageSecs(symbol, resolution) === null) return bars;
  for (let page = 1; page < WINDOW_PAGES && bars.length > 0 && bars[0].time! > fromSec; page++) {
    const first = bars[0].time!;
    const older = (await getBarsBefore(symbol, resolution, first, session, spanDays)).filter((b) => b.time! < first);
    if (older.length === 0) break;
    bars = [...older, ...bars];
  }
  return bars;
}
