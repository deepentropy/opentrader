import { describe, expect, it } from "vitest";
import { mergeLiveBar, type LiveVolumeBase } from "../live-merge";
import { mergeTick, TICK_BAR_GAP } from "../tick-bars";

const last = { time: 600, open: 10, high: 12, low: 9, close: 11, volume: 100 };
const update = (o: Partial<Parameters<typeof mergeLiveBar>[1]> = {}) => ({ time: 600, open: 11, high: 11.5, low: 10.8, close: 11.2, volume: 0, ...o });
const none = () => 0;

describe("mergeLiveBar", () => {
  it("leaves out a bar older than the last one", () => {
    expect(mergeLiveBar(last, update({ time: 300 }), "5", null, none)).toBeNull();
  });

  it("appends a newer bar, and the first one, with a baseline of 0 for its day", () => {
    const bar = update({ time: 900, volume: 7, dayTime: 86400 });
    const made = { bar: { time: 900, open: 11, high: 11.5, low: 10.8, close: 11.2, volume: 7 }, appended: true, changed: true, volBase: { barTime: 900, dayTime: 86400, base: 0 } };
    expect(mergeLiveBar(last, bar, "5", null, none)).toEqual(made);
    expect(mergeLiveBar(undefined, bar, "5", null, none)).toEqual(made);
  });

  it("extends the last bar and says when nothing moved", () => {
    const m = mergeLiveBar(last, update({ high: 13, low: 8, close: 12.5, volume: 140 }), "1", null, none)!;
    expect(m).toEqual({ bar: { time: 600, open: 10, high: 13, low: 8, close: 12.5, volume: 140 }, appended: false, changed: true, volBase: null });
    expect(mergeLiveBar(m.bar, update({ high: 12, low: 9, close: 12.5, volume: 140 }), "1", null, none)!.changed).toBe(false);
  });

  it("volume by interval: replaced, added, largest seen", () => {
    const vol = (interval: string, o: Parameters<typeof update>[0]) => mergeLiveBar(last, update(o), interval, null, none)!.bar.volume;
    expect(["1", "1D", "1S", "30S"].map((iv) => vol(iv, { volume: 80 }))).toEqual([80, 80, 80, 80]);
    expect(["30S", "5", "1W", "100T"].map((iv) => vol(iv, { volume: 5, volumeIsIncrement: true }))).toEqual([105, 105, 105, 105]);
    expect(["5", "60", "1440"].map((iv) => vol(iv, { volume: 80 }))).toEqual([100, 100, 100]);
    expect(vol("5", { volume: 130 })).toBe(130);
  });

  it("weeks, months and several days: the day's volume on the days before, today's loaded part asked once a day", () => {
    for (const iv of ["1W", "1M", "3D"]) {
      const asked: number[] = [];
      const today = (day: number) => (asked.push(day), day === 1000 ? 30 : 0);
      let base: LiveVolumeBase | null = null;
      let bar: Parameters<typeof mergeLiveBar>[0] = last;
      const step = (dayTime: number, volume: number) => {
        const m = mergeLiveBar(bar, update({ dayTime, volume }), iv, base, today)!;
        base = m.volBase;
        bar = m.bar;
        return m.bar.volume;
      };
      expect(step(1000, 40)).toBe(110);
      expect(step(1000, 55)).toBe(125);
      expect(base).toEqual({ barTime: 600, dayTime: 1000, base: 70 });
      expect(step(2000, 5)).toBe(130);
      expect(asked).toEqual([1000, 2000]);
    }
  });

  it("a baseline is never negative, and a bar without volume counts as none", () => {
    expect(mergeLiveBar(last, update({ dayTime: 1, volume: 5 }), "1W", null, () => 500)!.volBase!.base).toBe(0);
    const { volume: _, ...bare } = last;
    expect(mergeLiveBar(bare, update({ dayTime: 1, volume: 5 }), "1W", null, none)!.bar.volume).toBe(5);
  });
});

describe("mergeTick", () => {
  const tick = (timeMs: number, price: number, volume = 1) => ({ timeMs, price, volume });

  it("starts a bar after one that came with the history", () => {
    expect(mergeTick(last, null, tick(700_500, 20, 3), 3)).toEqual({
      bar: { time: 700.5, open: 20, high: 20, low: 20, close: 20, volume: 3 },
      appended: true,
      fill: { time: 700.5, count: 1 },
    });
  });

  it("fills the bar it started up to N ticks, then starts the next", () => {
    let m = mergeTick(last, null, tick(700_000, 20), 3);
    m = mergeTick(m.bar, m.fill, tick(701_000, 22, 2), 3);
    expect(m).toEqual({ bar: { time: 700, open: 20, high: 22, low: 20, close: 22, volume: 3 }, appended: false, fill: { time: 700, count: 2 } });
    m = mergeTick(m.bar, m.fill, tick(702_000, 19), 3);
    expect(m.bar).toEqual({ time: 700, open: 20, high: 22, low: 19, close: 19, volume: 4 });
    m = mergeTick(m.bar, m.fill, tick(703_000, 21), 3);
    expect([m.appended, m.bar.time, m.fill]).toEqual([true, 703, { time: 703, count: 1 }]);
  });

  it("does not fill a bar that is not the one being filled", () => {
    expect(mergeTick(last, { time: 500, count: 1 }, tick(700_000, 20), 3).appended).toBe(true);
  });

  it("puts a bar of the same millisecond, or of an earlier tick, just after the last one", () => {
    expect(mergeTick(last, null, tick(600_000, 20), 1).bar.time).toBe(600 + TICK_BAR_GAP);
    expect(mergeTick(last, null, tick(599_000, 20), 1).bar.time).toBe(600 + TICK_BAR_GAP);
  });

  it("starts the series at the tick's time", () => {
    expect(mergeTick(undefined, null, tick(600_250, 20), 2).bar.time).toBe(600.25);
  });
});
