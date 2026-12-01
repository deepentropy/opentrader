/*
 * Private ideas (#436): ideas kept in this app only, on any symbol (the
 * Community's own US stocks and ETFs, imported series, a data plugin's), with
 * no account. They follow the public ideas' rules (community-shared/idea-rules)
 * on the symbol's daily bars, read by the app in the symbol's exchange time.
 * The title and text can change at any time; the levels only while the entry
 * has not triggered, and changing them starts the idea again from now.
 */
import { createSignal } from "solid-js";
import * as kv from "../kv";
import { getBars } from "../datafeed";
import { symbolSessions } from "../session/symbol-sessions";
import { localDay, localToUtc } from "../session/zone";
import { serverNow } from "../server-clock";
import type { Idea, SharedChart } from "../../community-shared/contract";
import { checkIdea, openingState, rMultiple, rewardRisk, round2, stepIdea, type DayBar, type IdeaLevels, type IdeaState, type SessionClock } from "../../community-shared/idea-rules";

export type PrivateIdea = {
  id: string;
  /** The chart's symbol ("NASDAQ:AAPL", "LOCAL:RELIANCE"). */
  symbol: string;
  title: string;
  body: string;
  created_at: number;
  updated_at: number;
  /** The chart when the idea was written (symbol, interval, drawings), for "Open on my chart". */
  chart: SharedChart | null;
  state: IdeaState;
  last_price: number | null;
  /** The last session read and its close then: a different close now means the series was scaled since (a split,
   *  an adjustment, corrected data), and the levels are scaled with it. */
  anchor: { day: string; close: number } | null;
};

const KEY = "ot:community:private-ideas";
/** A session's bar is final this long after its close (the delayed data's last trades included). */
const FINAL_AFTER_SEC = 30 * 60;
const PRICE_FIELDS = ["entry", "stop", "target", "ref_price", "trigger_price", "exit_price"] as const;

function read(): PrivateIdea[] {
  try {
    const v = JSON.parse(kv.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

const [ideas, setIdeas] = createSignal<PrivateIdea[]>(read());
kv.onExternalChange(KEY, () => setIdeas(read()));

/** The private ideas, newest first. */
export const privateIdeas = () => [...ideas()].sort((a, b) => b.created_at - a.created_at);

function save(list: PrivateIdea[]): void {
  setIdeas(list);
  kv.setItem(KEY, JSON.stringify(list));
}

function put(idea: PrivateIdea): void {
  save([...ideas().filter((i) => i.id !== idea.id), idea]);
}

export function privateIdea(id: string): PrivateIdea | null {
  return ideas().find((i) => i.id === id) ?? null;
}

export function deletePrivateIdea(id: string): void {
  save(ideas().filter((i) => i.id !== id));
}

const isoDay = (day: number) => new Date(day * 86_400_000).toISOString().slice(0, 10);
const dayNumber = (iso: string) => Math.round(Date.parse(iso) / 86_400_000);

/** The symbol's calendar: its exchange's days and regular session closes (end of the day when it has none). */
async function clockOf(symbol: string): Promise<SessionClock> {
  const s = await symbolSessions(symbol);
  return {
    dayOf: (at) => isoDay(localDay(s.timeZone, at)),
    closeOf: (day) => s.regular.dayBounds(dayNumber(day))?.end ?? localToUtc(s.timeZone, dayNumber(day), 24 * 60),
  };
}

/** The symbol's daily bars, oldest first, each with its session day. A bar is stamped at the start of its day in the
 *  exchange's zone (an imported series may stamp midnight UTC): its middle is in the right day either way. */
async function dailyBars(symbol: string, clock: SessionClock): Promise<DayBar[]> {
  const { bars } = await getBars(symbol, "1D", "RTH");
  const out: DayBar[] = [];
  for (const b of bars) {
    if (b.time == null || b.open == null || b.high == null || b.low == null || b.close == null) continue;
    out.push({ day: clock.dayOf((b.time as number) + 12 * 3600), o: b.open, h: b.high, l: b.low, c: b.close });
  }
  return out;
}

const nowSec = () => Math.floor(serverNow() / 1000);

/** The sessions whose bar is final: before today, or today once closed. */
function finalBars(bars: DayBar[], clock: SessionClock, now: number): DayBar[] {
  const today = clock.dayOf(now);
  return bars.filter((b) => b.day < today || now >= clock.closeOf(b.day) + FINAL_AFTER_SEC);
}

/** The newest final session and its close: what a later read compares to see the series scaled. */
const anchorOf = (done: DayBar[]): PrivateIdea["anchor"] => {
  const b = done[done.length - 1];
  return b ? { day: b.day, close: b.c } : null;
};

/** The levels checked against the symbol's price now (its last bar's close); throws with what is wrong. */
async function freshState(symbol: string, draft: IdeaLevels, at: number): Promise<{ state: IdeaState; price: number; anchor: PrivateIdea["anchor"] }> {
  const clock = await clockOf(symbol);
  const bars = await dailyBars(symbol, clock);
  const last = bars[bars.length - 1];
  if (!last) throw new Error("No daily bars for this symbol: an idea needs its price.");
  const r = checkIdea(draft, last.c, clock.dayOf(at));
  if ("error" in r) throw new Error(r.error);
  return {
    state: { ...r.levels, ...openingState(r.levels, last.c, at), created_at: at, resolved_at: null, exit_price: null, result_r: null, checked_day: null },
    price: last.c,
    anchor: anchorOf(finalBars(bars, clock, at)),
  };
}

export async function createPrivateIdea(input: { symbol: string; title: string; body: string; chart: SharedChart | null; idea: IdeaLevels }): Promise<PrivateIdea> {
  const at = nowSec();
  const { state, price, anchor } = await freshState(input.symbol, input.idea, at);
  const idea: PrivateIdea = {
    id: crypto.randomUUID(),
    symbol: input.symbol,
    title: input.title.trim(),
    body: input.body,
    created_at: at,
    updated_at: at,
    chart: input.chart,
    state,
    last_price: price,
    anchor,
  };
  put(idea);
  return idea;
}

/** The levels can change while the entry has not triggered. */
export const levelsEditable = (i: PrivateIdea) => i.state.status === "pending";

/** New title and text; new levels (only while pending) start the idea again from now. */
export async function updatePrivateIdea(id: string, change: { title: string; body: string; idea?: IdeaLevels }): Promise<PrivateIdea> {
  const old = privateIdea(id);
  if (!old) throw new Error("This idea was deleted.");
  const at = nowSec();
  let next: PrivateIdea = { ...old, title: change.title.trim(), body: change.body, updated_at: at };
  const l = change.idea;
  const s = old.state;
  const moved = l && (l.direction !== s.direction || l.entry !== s.entry || l.stop !== s.stop || l.target !== s.target || l.expires !== s.expires || l.entry_rule !== s.entry_rule);
  if (moved) {
    if (!levelsEditable(old)) throw new Error("The entry triggered: the levels are locked.");
    const fresh = await freshState(old.symbol, l, at);
    next = { ...next, created_at: at, state: fresh.state, last_price: fresh.price, anchor: fresh.anchor };
  }
  put(next);
  return next;
}

/** The idea after the sessions since it was last read; unchanged when its bars can't be read. */
function settleOne(idea: PrivateIdea, clock: SessionClock, bars: DayBar[], now: number): PrivateIdea {
  let st = { ...idea.state };
  // The series was scaled since the last read: so are the levels.
  const was = idea.anchor;
  const same = was ? bars.find((b) => b.day === was.day) : undefined;
  if (was && same && was.close > 0 && Math.abs(same.c / was.close - 1) > 1e-6) {
    const k = same.c / was.close;
    for (const f of PRICE_FIELDS) if (st[f] != null) (st as any)[f] = Math.round((st[f] as number) * k * 10_000) / 10_000;
  }
  const done = finalBars(bars, clock, now);
  if (st.status === "pending" || st.status === "open") st = stepIdea(st, done, clock.dayOf(now), clock);
  const last = bars[bars.length - 1];
  const anchor = anchorOf(done) ?? (was && same ? { day: was.day, close: same.c } : was);
  return { ...idea, state: st, last_price: last?.c ?? idea.last_price, anchor };
}

let settling: Promise<void> | null = null;

/** Brings the ideas still pending or open up to date, one read of daily bars per symbol. */
export function settlePrivateIdeas(): Promise<void> {
  settling ??= (async () => {
    try {
      const live = ideas().filter((i) => i.state.status === "pending" || i.state.status === "open");
      const symbols = [...new Set(live.map((i) => i.symbol))];
      const now = nowSec();
      const updated = new Map<string, PrivateIdea>();
      await Promise.all(
        symbols.map(async (symbol) => {
          try {
            const clock = await clockOf(symbol);
            const bars = await dailyBars(symbol, clock);
            for (const i of live.filter((x) => x.symbol === symbol)) updated.set(i.id, settleOne(i, clock, bars, now));
          } catch (e) {
            console.warn(`[private ideas] ${symbol}:`, e);
          }
        }),
      );
      if (!updated.size) return;
      // Ideas edited or deleted meanwhile keep the newer version.
      save(ideas().map((i) => {
        const u = updated.get(i.id);
        return u && u.updated_at === i.updated_at ? u : i;
      }));
    } finally {
      settling = null;
    }
  })();
  return settling;
}

/** The idea in the shape the Community's idea parts show; an open idea's R is the one at the last price. */
export function asIdea(i: PrivateIdea): Idea {
  const s = i.state;
  const open = s.status === "open";
  return {
    direction: s.direction,
    entry: s.entry,
    stop: s.stop,
    target: s.target,
    expires: s.expires,
    entry_rule: s.entry_rule,
    ref_price: s.ref_price,
    reward_risk: rewardRisk(s),
    status: s.status,
    triggered_at: s.triggered_at,
    trigger_price: s.trigger_price,
    resolved_at: s.resolved_at,
    exit_price: s.exit_price,
    last_price: i.last_price,
    result_r: open && i.last_price != null ? round2(rMultiple(s.direction, s.entry, s.stop, i.last_price)) : s.result_r,
  };
}
