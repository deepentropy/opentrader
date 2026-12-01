import { beforeEach, describe, expect, it, vi } from "vitest";
import { localToUtc } from "../../session/zone";

const store = vi.hoisted(() => new Map<string, string>());
vi.mock("../../kv", () => ({
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  onExternalChange: () => () => undefined,
}));
// The market: an imported series on Indian time, its daily bars stamped at midnight UTC (as a CSV file's dates).
const market = vi.hoisted(() => ({ now: 0, bars: [] as { time: number; open: number; high: number; low: number; close: number }[] }));
vi.mock("../../server-clock", () => ({ serverNow: () => market.now * 1000 }));
vi.mock("../../datafeed", () => ({ getBars: async () => ({ bars: market.bars, daily: null, aggregate: null }) }));
vi.mock("../../session/symbol-sessions", async () => {
  const { localToUtc: toUtc } = await import("../../session/zone");
  const tz = "Asia/Kolkata";
  return { symbolSessions: async () => ({ timeZone: tz, regular: { dayBounds: (day: number) => ({ start: toUtc(tz, day, 555), end: toUtc(tz, day, 930) }) } }) };
});

const { createPrivateIdea, privateIdea, settlePrivateIdeas, updatePrivateIdea, asIdea } = await import("../private-ideas");

const TZ = "Asia/Kolkata";
const dayNum = (iso: string) => Math.round(Date.parse(iso) / 86_400_000);
/** A time on that day, Indian time. */
const at = (iso: string, hh: number, mm = 0) => localToUtc(TZ, dayNum(iso), hh * 60 + mm);
const bar = (iso: string, o: number, h: number, l: number, c: number) => ({ time: Date.parse(`${iso}T00:00:00Z`) / 1000, open: o, high: h, low: l, close: c });
const levels = { direction: "long" as const, entry: 1010, stop: 990, target: 1050, expires: "2026-12-31", entry_rule: "close" as const };

beforeEach(() => {
  store.clear();
  market.bars = [bar("2026-11-27", 990, 1002, 985, 1000)];
  market.now = at("2026-11-30", 10);
});

describe("private ideas", () => {
  it("settles on the symbol's own days and session close", async () => {
    const idea = await createPrivateIdea({ symbol: "LOCAL:RELIANCE", title: "Breakout above 1010", body: "", chart: null, idea: levels });
    expect(idea.state).toMatchObject({ status: "pending", ref_price: 1000 });
    market.bars.push(bar("2026-11-30", 1000, 1008, 998, 1005), bar("2026-12-01", 1005, 1015, 1003, 1012), bar("2026-12-02", 1012, 1055, 1010, 1040));
    // 30 November, 16:30: that session is final; 1 and 2 December are not there yet.
    market.now = at("2026-11-30", 16, 30);
    await settlePrivateIdeas();
    expect(privateIdea(idea.id)!.state).toMatchObject({ status: "pending", checked_day: "2026-11-30" });
    market.now = at("2026-12-02", 16, 30);
    await settlePrivateIdeas();
    const done = privateIdea(idea.id)!;
    expect(done.state).toMatchObject({ status: "target", trigger_price: 1012, result_r: 2 });
    expect(done.state.triggered_at).toBe(at("2026-12-01", 15, 30));
    expect(asIdea(done)).toMatchObject({ reward_risk: 2, result_r: 2 });
  });

  it("scales the levels with the series (a split after the idea)", async () => {
    const idea = await createPrivateIdea({ symbol: "LOCAL:RELIANCE", title: "Split test", body: "", chart: null, idea: levels });
    market.bars = [bar("2026-11-27", 495, 501, 492.5, 500), bar("2026-11-30", 500, 504, 499, 502)];
    market.now = at("2026-11-30", 17);
    await settlePrivateIdeas();
    expect(privateIdea(idea.id)!.state).toMatchObject({ entry: 505, stop: 495, target: 525, ref_price: 500, status: "pending" });
  });

  it("doesn't take the session in progress for a scaled series", async () => {
    market.bars.push(bar("2026-11-30", 1000, 1002, 999, 1001));
    const idea = await createPrivateIdea({ symbol: "LOCAL:RELIANCE", title: "Intraday", body: "", chart: null, idea: levels });
    expect(idea.anchor).toEqual({ day: "2026-11-27", close: 1000 });
    market.bars[market.bars.length - 1] = bar("2026-11-30", 1000, 1004, 999, 1003);
    market.now = at("2026-11-30", 12);
    await settlePrivateIdeas();
    expect(privateIdea(idea.id)!).toMatchObject({ state: { entry: 1010, stop: 990, target: 1050 }, last_price: 1003 });
  });

  it("changes the levels while pending only, starting again from now", async () => {
    const idea = await createPrivateIdea({ symbol: "LOCAL:RELIANCE", title: "Edit test", body: "", chart: null, idea: levels });
    market.now = at("2026-11-30", 11);
    const moved = await updatePrivateIdea(idea.id, { title: "Edit test, new entry", body: "Now 1020.", idea: { ...levels, entry: 1020 } });
    expect(moved.state).toMatchObject({ entry: 1020, created_at: market.now, status: "pending" });
    expect(moved.title).toBe("Edit test, new entry");
    market.bars.push(bar("2026-11-30", 1000, 1025, 998, 1022));
    market.now = at("2026-11-30", 17);
    await settlePrivateIdeas();
    expect(privateIdea(idea.id)!.state.status).toBe("open");
    await expect(updatePrivateIdea(idea.id, { title: "x", body: "", idea: { ...levels, entry: 1030 } })).rejects.toThrow(/locked/);
    expect((await updatePrivateIdea(idea.id, { title: "Text only", body: "b", idea: { ...privateIdea(idea.id)!.state } })).title).toBe("Text only");
  });

  it("refuses levels the public ideas refuse", async () => {
    await expect(createPrivateIdea({ symbol: "LOCAL:RELIANCE", title: "Bad", body: "", chart: null, idea: { ...levels, stop: 1020 } })).rejects.toThrow(/stop below/);
  });
});
