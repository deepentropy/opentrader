import { describe, expect, it } from "vitest";
import { TIMEZONES, findTimezone, timezonesAt } from "../timezones";
import { zoneOffsetFinder } from "../session/zone";

/** "(UTC+5:30) Kolkata" → 19800 seconds; "(UTC) Azores" → 0. */
function labelOffset(label: string): number | null {
  const m = /^\(UTC(?:([+-])(\d+)(?::(\d+))?)?\)/.exec(label);
  if (!m) return null;
  if (!m[1]) return 0;
  const sec = Number(m[2]) * 3600 + Number(m[3] ?? 0) * 60;
  return m[1] === "-" ? -sec : sec;
}

const WINTER = Date.UTC(2026, 11, 18) / 1000;
const SUMMER = Date.UTC(2026, 6, 15) / 1000;
const labelOf = (rows: { label: string; iana: string }[], iana: string) => rows.slice(2).find((t) => t.iana === iana)?.label;

describe("TIMEZONES", () => {
  it("starts with UTC and Exchange, labels are unique", () => {
    expect(TIMEZONES[0]).toEqual({ label: "UTC", iana: "UTC" });
    expect(TIMEZONES[1].label).toBe("Exchange");
    expect(new Set(TIMEZONES.map((t) => t.label)).size).toBe(TIMEZONES.length);
  });

  it("every IANA name is known to Intl", () => {
    for (const t of TIMEZONES) expect(() => new Intl.DateTimeFormat("en-US", { timeZone: t.iana }), t.iana).not.toThrow();
  });

  it("each row's UTC offset is the zone's offset at that time", () => {
    for (const at of [WINTER, SUMMER]) {
      for (const t of timezonesAt(at).slice(2)) expect(labelOffset(t.label), t.label).toBe(zoneOffsetFinder(t.iana)(at));
    }
  });

  it("labels winter and summer with their own offsets", () => {
    const winter = timezonesAt(WINTER), summer = timezonesAt(SUMMER);
    expect(labelOf(winter, "Europe/Berlin")).toBe("(UTC+1) Berlin");
    expect(labelOf(summer, "Europe/Berlin")).toBe("(UTC+2) Berlin");
    expect(labelOf(winter, "America/New_York")).toBe("(UTC-5) New York");
    expect(labelOf(winter, "Europe/London")).toBe("(UTC) London");
    expect(labelOf(winter, "Australia/Sydney")).toBe("(UTC+11) Sydney");
    expect(labelOf(summer, "Asia/Kathmandu")).toBe("(UTC+5:45) Kathmandu");
  });

  it("is ordered by offset (west to east), then by city, after the two special rows", () => {
    for (const at of [WINTER, SUMMER]) {
      const rows = timezonesAt(at).slice(2);
      const offs = rows.map((t) => labelOffset(t.label)!);
      expect([...offs].sort((a, b) => a - b)).toEqual(offs);
      for (let i = 1; i < rows.length; i++) {
        if (offs[i] === offs[i - 1]) expect(rows[i - 1].label.localeCompare(rows[i].label, "en"), rows[i].label).toBeLessThan(0);
      }
    }
  });
});

describe("findTimezone", () => {
  it("finds a row by its label", () => {
    const ny = TIMEZONES.find((t) => t.iana === "America/New_York" && t.label !== "Exchange")!;
    expect(findTimezone(ny.label)).toBe(ny);
    expect(findTimezone("Exchange")?.label).toBe("Exchange");
    expect(findTimezone("UTC")?.iana).toBe("UTC");
    expect(findTimezone("New York")).toBeUndefined();
    expect(findTimezone("")).toBeUndefined();
  });

  it("finds a label saved under another season's offset by its city", () => {
    expect(findTimezone("(UTC+2) Berlin")?.iana).toBe("Europe/Berlin");
    expect(findTimezone("(UTC+1) Berlin")?.iana).toBe("Europe/Berlin");
    expect(findTimezone("(UTC-4) New York")?.iana).toBe("America/New_York");
    expect(findTimezone("(UTC+8) Chongqing")?.label).toMatch(/\) Chongqing$/);
    expect(findTimezone("(UTC+2) Atlantis")).toBeUndefined();
  });
});
