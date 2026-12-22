/*
 * Splits and open ideas: the market data lists a split from its announcement, its bars are adjusted from the day it
 * is executed (New York). The levels follow the bars: untouched until that day, scaled once from it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { settleIdeas } from "../src/ideas";
import type { Env } from "../src/env";
import { addUser, d1 } from "./d1";

type Bar = { day: string; c: number };
type Split = { execution_date: string; split_from: number; split_to: number };

/** The settlement's hour (22:30 UTC) of a day. */
const settleAt = (day: string) => vi.setSystemTime(Date.parse(`${day}T22:30:00Z`));

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** A long idea on NVDA, open since 01/06/2026: entry 1000, stop 950, target 1200, read up to 05/06/2026. */
function server(splits: Split[], sessions: Bar[]) {
  const { db, DB } = d1();
  addUser(db, "author1");
  db.prepare("INSERT INTO communities (id, kind, title, created_at, post_count) VALUES ('t:NVDA', 'ticker', '$NVDA', 1, 1)").run();
  const posted = Date.parse("2026-06-01T15:00:00Z") / 1000;
  db.prepare(
    `INSERT INTO posts (id, community_id, author_id, title, body, hot, created_at, type, direction, entry, stop, target, expires, entry_rule, ref_price,
                        status, triggered_at, trigger_price, last_price, checked_day)
     VALUES ('i1', 't:NVDA', 'author1', 'NVDA long', '', 0, ?, 'idea', 'long', 1000, 950, 1200, '2026-09-01', 'close', 1000, 'open', ?, 1000, 1005, '2026-06-05')`,
  ).run(posted, posted);
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    const today = new Date().toISOString().slice(0, 10);
    // As the market data: every split listed after the date asked, and the bars adjusted for the executed ones.
    if (url.includes("/v3/reference/splits")) {
      const q = new URL(url).searchParams;
      return Response.json({ results: splits.filter((s) => s.execution_date > q.get("execution_date.gt")!) });
    }
    const results = sessions
      .filter((b) => b.day <= today)
      .map((b) => {
        const k = splits.filter((s) => s.execution_date > b.day && s.execution_date <= today).reduce((a, s) => (a * s.split_from) / s.split_to, 1);
        return { t: Date.parse(`${b.day}T04:00:00Z`), o: b.c * k, h: b.c * k * 1.005, l: b.c * k * 0.995, c: b.c * k, v: 1000 };
      });
    return Response.json({ results });
  });
  const env = { DB, GATEWAY_URL: "https://gateway.example.test", GATEWAY_TOKEN: "t" } as unknown as Env;
  const idea = () => ({ ...(db.prepare("SELECT status, entry, stop, target, last_price, split_day, result_r FROM posts WHERE id = 'i1'").get() as Record<string, unknown>) });
  return { db, env, idea, asked };
}

const TEN_FOR_ONE = { execution_date: "2026-06-10", split_from: 1, split_to: 10 };
const SESSIONS: Bar[] = [
  { day: "2026-06-05", c: 1005 }, { day: "2026-06-08", c: 1004 }, { day: "2026-06-09", c: 1010 },
  { day: "2026-06-10", c: 101 }, { day: "2026-06-11", c: 102 }, { day: "2026-06-12", c: 103 },
];
const before = { status: "open", entry: 1000, stop: 950, target: 1200, split_day: null, result_r: null };
const after = { status: "open", entry: 100, stop: 95, target: 120, split_day: "2026-06-10", result_r: null };

describe("a split of an open idea's stock", () => {
  it("announced for a later date changes nothing yet", async () => {
    const s = server([TEN_FOR_ONE], SESSIONS);
    settleAt("2026-06-08");
    await settleIdeas(s.env);
    expect(s.idea()).toMatchObject(before);
    settleAt("2026-06-09");
    await settleIdeas(s.env);
    expect(s.idea()).toMatchObject(before);
    expect(s.asked.some((u) => u.includes("execution_date.lte=2026-06-09"))).toBe(true);
  });

  it("scales the levels once from its day, whatever the runs after it", async () => {
    const s = server([TEN_FOR_ONE], SESSIONS);
    for (const day of ["2026-06-08", "2026-06-09", "2026-06-10", "2026-06-11", "2026-06-12"]) {
      settleAt(day);
      // The day's quotes are on the scale of the day (refreshPrices).
      if (day === "2026-06-10") s.db.prepare("UPDATE posts SET last_price = 101.5").run();
      await settleIdeas(s.env);
      await settleIdeas(s.env);
      if (day === "2026-06-10") expect(s.idea()).toEqual({ ...after, last_price: 101 });
    }
    expect(s.idea()).toMatchObject(after);
  });

  it("is applied once too when the job missed its day", async () => {
    const s = server([TEN_FOR_ONE], SESSIONS);
    settleAt("2026-06-08");
    await settleIdeas(s.env);
    settleAt("2026-06-12");
    await settleIdeas(s.env);
    expect(s.idea()).toEqual({ ...after, last_price: 103 });
    await settleIdeas(s.env);
    expect(s.idea()).toEqual({ ...after, last_price: 103 });
  });

  it("is applied without the next one, still to come", async () => {
    const s = server([TEN_FOR_ONE, { execution_date: "2026-07-01", split_from: 1, split_to: 2 }], SESSIONS);
    settleAt("2026-06-11");
    await settleIdeas(s.env);
    expect(s.idea()).toMatchObject(after);
  });
});
