/*
 * Ideas: a trade with locked levels, settled against daily bars. The same
 * rules settle the Community's public ideas (on the server, New York time) and
 * the private ideas kept in the app (in each symbol's own exchange time).
 *
 *   - The entry triggers when price crosses it from the side it was on when
 *     the idea was posted: on a daily close through it ('close') or on a
 *     trade through it ('touch'). An entry at the price triggers at once.
 *   - Once open, a daily bar reaching the stop settles it at −1R (worse on a
 *     gap through the stop), one reaching the target at the target's R. A bar
 *     reaching both counts as stopped.
 *   - On its last day it settles at that day's close (expired), or, never
 *     triggered, ends without a result (untriggered: not in the record).
 *
 * Pure code: the server's bundle imports this file too.
 */
import type { Direction, EntryRule, IdeaStatus } from "./contract";

export type IdeaLevels = { direction: Direction; entry: number; stop: number; target: number; expires: string; entry_rule: EntryRule };

export type IdeaState = IdeaLevels & {
  ref_price: number;
  created_at: number;
  status: IdeaStatus;
  triggered_at: number | null;
  trigger_price: number | null;
  resolved_at: number | null;
  exit_price: number | null;
  result_r: number | null;
  checked_day: string | null;
};

/** A daily bar: its session (YYYY-MM-DD, exchange time) and prices. */
export type DayBar = { day: string; o: number; h: number; l: number; c: number };

/** The exchange's calendar: the session day (YYYY-MM-DD) of a UNIX time, and the UNIX time a session closes. */
export type SessionClock = { dayOf: (at: number) => string; closeOf: (day: string) => number };

/** An entry this close to the price (fraction) is taken at once. */
const AT_PRICE = 0.002;
/** Levels further than this from the price (fraction) are refused. */
const MAX_DISTANCE = 0.6;
const MAX_DAYS = 366;

export const round2 = (v: number) => Math.round(v * 100) / 100;

/** The R multiple of a price for these levels. */
export function rMultiple(direction: Direction, entry: number, stop: number, price: number): number {
  const risk = Math.abs(entry - stop);
  if (!risk) return 0;
  return (direction === "long" ? price - entry : entry - price) / risk;
}

export function rewardRisk(l: Pick<IdeaLevels, "entry" | "stop" | "target">): number {
  return round2(Math.abs(l.target - l.entry) / Math.abs(l.entry - l.stop));
}

const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN);

/** The levels of a new idea checked against the price now and today (YYYY-MM-DD, exchange time): the levels, or
 *  what is wrong with them. */
export function checkIdea(input: any, price: number, today: string): { levels: IdeaLevels } | { error: string } {
  const direction = input?.direction;
  if (direction !== "long" && direction !== "short") return { error: "Pick long or short." };
  const entry = num(input?.entry), stop = num(input?.stop), target = num(input?.target);
  if (![entry, stop, target].every((v) => Number.isFinite(v) && v > 0)) return { error: "Entry, stop and target are prices above zero." };
  if (direction === "long" && !(stop < entry && entry < target)) return { error: "A long idea has its stop below the entry and its target above." };
  if (direction === "short" && !(target < entry && entry < stop)) return { error: "A short idea has its stop above the entry and its target below." };
  for (const v of [entry, stop, target]) {
    if (Math.abs(v - price) / price > MAX_DISTANCE) return { error: `Levels must be within ${MAX_DISTANCE * 100}% of the price now (${price}).` };
  }
  const expires = typeof input?.expires === "string" ? input.expires : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expires)) return { error: "Give the date the idea expires." };
  const days = (Date.parse(expires) - Date.parse(today)) / 86_400_000;
  if (!(days >= 1)) return { error: "The idea expires after today." };
  if (days > MAX_DAYS) return { error: "An idea expires within a year." };
  const entry_rule: EntryRule = input?.entry_rule === "touch" ? "touch" : "close";
  return { levels: { direction, entry, stop, target, expires, entry_rule } };
}

/** A new idea's first state: open at once when the entry is at the price. */
export function openingState(l: IdeaLevels, price: number, at: number): Pick<IdeaState, "status" | "triggered_at" | "trigger_price" | "ref_price"> {
  const atPrice = Math.abs(price - l.entry) / l.entry <= AT_PRICE;
  return { status: atPrice ? "open" : "pending", triggered_at: atPrice ? at : null, trigger_price: atPrice ? price : null, ref_price: price };
}

/**
 * The idea after these sessions' bars (oldest first, past `checked_day` only).
 * Bars before the idea could act are skipped: the posting day counts for a
 * 'close' entry posted before the close; a trade-through entry and the levels
 * after a trigger start the next session (the bar's order within the day is
 * unknown).
 */
export function stepIdea(s: IdeaState, bars: DayBar[], lastDay: string, clock: SessionClock): IdeaState {
  let st = { ...s };
  const postedDay = clock.dayOf(s.created_at);
  const postedAfterClose = s.created_at >= clock.closeOf(postedDay);
  for (const b of bars) {
    if (st.status !== "pending" && st.status !== "open") break;
    if (st.checked_day && b.day <= st.checked_day) continue;
    if (b.day < postedDay) continue;
    if (b.day === postedDay && (st.entry_rule === "touch" || postedAfterClose || st.status === "open")) {
      st.checked_day = b.day;
      continue;
    }
    if (st.status === "pending") {
      const fromBelow = st.ref_price < st.entry;
      const hit = st.entry_rule === "close" ? (fromBelow ? b.c >= st.entry : b.c <= st.entry) : fromBelow ? b.h >= st.entry : b.l <= st.entry;
      if (hit) {
        st.status = "open";
        st.triggered_at = clock.closeOf(b.day);
        st.trigger_price = st.entry_rule === "close" ? b.c : st.entry;
      } else if (b.day >= st.expires) {
        st = { ...st, status: "untriggered", resolved_at: clock.closeOf(b.day), result_r: null, exit_price: null };
      }
      st.checked_day = b.day;
      continue;
    }
    // Open.
    const long = st.direction === "long";
    const stopHit = long ? b.l <= st.stop : b.h >= st.stop;
    const targetHit = long ? b.h >= st.target : b.l <= st.target;
    if (stopHit) {
      const gap = long ? b.o < st.stop : b.o > st.stop;
      const exit = gap ? b.o : st.stop;
      st = { ...st, status: "stopped", exit_price: exit, result_r: round2(rMultiple(st.direction, st.entry, st.stop, exit)), resolved_at: clock.closeOf(b.day) };
    } else if (targetHit) {
      st = { ...st, status: "target", exit_price: st.target, result_r: round2(rMultiple(st.direction, st.entry, st.stop, st.target)), resolved_at: clock.closeOf(b.day) };
    } else if (b.day >= st.expires) {
      st = { ...st, status: "expired", exit_price: b.c, result_r: round2(rMultiple(st.direction, st.entry, st.stop, b.c)), resolved_at: clock.closeOf(b.day) };
    }
    st.checked_day = b.day;
  }
  // No session since the last day (a halted or delisted symbol): ends a week after it.
  if ((st.status === "pending" || st.status === "open") && Date.parse(lastDay) - Date.parse(st.expires) > 7 * 86_400_000) {
    const exit = st.status === "open" ? (bars.length ? bars[bars.length - 1].c : null) : null;
    st = {
      ...st,
      status: st.status === "open" ? "expired" : "untriggered",
      exit_price: exit,
      result_r: exit == null ? null : round2(rMultiple(st.direction, st.entry, st.stop, exit)),
      resolved_at: clock.closeOf(st.expires),
    };
  }
  return st;
}
