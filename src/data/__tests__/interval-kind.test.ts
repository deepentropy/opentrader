import { describe, expect, it } from "vitest";
import { intervalKind, isDwm, isSecondOrMinute } from "../interval";

describe("intervalKind", () => {
  it("reads the time units of a chart interval id, hours being minutes", () => {
    expect(intervalKind("10S")).toEqual({ count: 10, kind: "second" });
    expect(intervalKind("5")).toEqual({ count: 5, kind: "minute" });
    expect(intervalKind("240")).toEqual({ count: 240, kind: "minute" });
    expect(intervalKind("1D")).toEqual({ count: 1, kind: "day" });
    expect(intervalKind("2W")).toEqual({ count: 2, kind: "week" });
    expect(intervalKind("12M")).toEqual({ count: 12, kind: "month" });
  });

  it("reads ticks and ranges", () => {
    expect(intervalKind("1T")).toEqual({ count: 1, kind: "tick" });
    expect(intervalKind("100T")).toEqual({ count: 100, kind: "tick" });
    expect(intervalKind("100R")).toEqual({ count: 100, kind: "range" });
  });

  it("refuses the spellings a chart interval is never written in", () => {
    for (const id of ["", "D", "T", "1d", "5m", "100t", "4H", " 15 ", "1 D", "0", "0T", "0D", "1.5", "abc"]) expect(intervalKind(id)).toBeNull();
  });
});

describe("isDwm / isSecondOrMinute", () => {
  const ids = ["10S", "5", "240", "1D", "3D", "1W", "12M", "100T", "100R", "abc"];
  it("day, week and month bars only: ticks and ranges are neither", () => {
    expect(ids.filter(isDwm)).toEqual(["1D", "3D", "1W", "12M"]);
    expect(ids.filter(isSecondOrMinute)).toEqual(["10S", "5", "240"]);
  });
});
