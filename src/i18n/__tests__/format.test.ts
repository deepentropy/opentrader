import { afterEach, describe, expect, it } from "vitest";
import { formatChartTime, formatTickMark } from "../../window/chart/time-format";
import { dateText, durationText, largestUnitText, monthName, moveClass, numberText, priceText, signedPercentText } from "../format";
import { ENGLISH, languageEntry } from "../languages";
import { inEnglish, setDictionary } from "../translator";

const as = (id: string) => {
  const l = languageEntry(id)!;
  setDictionary({}, [], l.pluralLocale, l.formats);
};
afterEach(() => setDictionary({}));

// Mon 26 Oct 2026 14:30 UTC.
const SEC = Date.UTC(2026, 9, 26, 14, 30) / 1000;

describe("formats of the interface language (#288)", () => {
  it("English keeps the app's formats", () => {
    expect(formatChartTime(SEC, "UTC", true, false)).toBe("Mon 26 Oct '26   14:30");
    expect(formatChartTime(SEC, "UTC", false, false, { dayOfWeek: false })).toBe("26 Oct '26");
    expect(formatChartTime(SEC, "UTC", false, false, { dateFormat: "1997-09-29" })).toBe("Mon 2026-10-26");
    expect(formatTickMark(SEC, "Month", "UTC")).toBe("Oct");
    expect(dateText(Date.UTC(2003, 8, 10), { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })).toBe("Sep 10, 2003");
    expect(dateText(Date.UTC(2026, 10, 1), { month: "long", year: "numeric", timeZone: "UTC" })).toBe("November 2026");
    expect(monthName(9)).toBe("Sep");
    expect(numberText(1250.5)).toBe("1,250.5");
    expect(durationText(26 * 3600)).toBe("1 day and 2 hours");
    expect(largestUnitText(412 * 86_400_000)).toBe("412 days");
    expect(largestUnitText(30_000)).toBe("< 1 minute");
  });

  it("Chinese writes its dates as the text rules did", () => {
    as("zh-Hans");
    expect(formatChartTime(SEC, "UTC", true, false)).toBe("2026年10月26日 周一   14:30");
    expect(formatChartTime(SEC, "UTC", false, false, { dayOfWeek: false })).toBe("2026年10月26日");
    expect(formatTickMark(SEC, "Month", "UTC")).toBe("10月");
    expect(dateText(Date.UTC(2003, 8, 10), { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })).toBe("2003年9月10日");
    expect(dateText(Date.UTC(2026, 10, 1), { month: "long", year: "numeric", timeZone: "UTC" })).toBe("2026年11月");
    expect(numberText(1250.5)).toBe("1,250.5");
    as("zh-Hant");
    expect(formatChartTime(SEC + 86400, "UTC", false, false)).toBe("2026年10月27日 週二");
  });

  it("inEnglish formats in English", () => {
    as("zh-Hans");
    expect(inEnglish(() => formatTickMark(SEC, "Month", "UTC"))).toBe("Oct");
    expect(formatTickMark(SEC, "Month", "UTC")).toBe("10月");
  });

  it("each language has its formats and a direction", () => {
    expect(ENGLISH.direction).toBe("ltr");
    for (const id of ["zh-Hans", "zh-Hant"]) expect(languageEntry(id)?.direction).toBe("ltr");
  });
});

// One copy each of what the Scalping Desk and Themes wrote the same way: the table is what both gave.
describe("price, signed percent and move class shared by the screens", () => {
  const NONE = [NaN, Infinity, -Infinity, null, undefined];

  it("writes a price with 2 decimals, up to 4 under 1", () => {
    const table: [number, string][] = [
      [0, "0.00"],
      [-0, "-0.00"],
      [1, "1.00"],
      [-1, "-1.00"],
      [0.5, "0.50"],
      [-0.5, "-0.50"],
      [0.004, "0.004"],
      [0.12345, "0.1235"],
      [0.00004, "0.00"],
      [-0.00004, "-0.00"],
      [0.99995, "1.00"],
      [1.005, "1.01"],
      [28.79, "28.79"],
      [999.995, "1,000.00"],
      [-1234.5, "-1,234.50"],
      [2.5e9, "2,500,000,000.00"],
      [1e21, "1,000,000,000,000,000,000,000.00"],
      [Number.MIN_VALUE, "0.00"],
    ];
    for (const [n, text] of table) expect(priceText(n), String(n)).toBe(text);
    for (const n of NONE) expect(priceText(n), String(n)).toBe("—");
  });

  it("writes a change in percent with its sign, none on zero", () => {
    const table: [number, string][] = [
      [0, "0.00%"],
      [-0, "0.00%"],
      [1, "+1.00%"],
      [-1, "−1.00%"],
      [0.004, "+0.00%"],
      [-0.00004, "−0.00%"],
      [1.005, "+1.01%"],
      [12.3456, "+12.35%"],
      [-1234.5, "−1,234.50%"],
      [2.5e9, "+2,500,000,000.00%"],
      [-1e21, "−1,000,000,000,000,000,000,000.00%"],
      [Number.MIN_VALUE, "+0.00%"],
    ];
    for (const [n, text] of table) expect(signedPercentText(n), String(n)).toBe(text);
    for (const n of NONE) expect(signedPercentText(n), String(n)).toBe("—");
    expect(signedPercentText(-17.3, 1)).toBe("−17.3%");
    expect(signedPercentText(0.04, 1)).toBe("+0.0%");
  });

  it("gives the class of a move, none for no move or no value", () => {
    const table: [number | null | undefined, string][] = [
      [0, ""],
      [-0, ""],
      [1, "is-up"],
      [-1, "is-down"],
      [Number.MIN_VALUE, "is-up"],
      [-0.00004, "is-down"],
      [Number.MAX_VALUE, "is-up"],
      [-1e21, "is-down"],
      ...NONE.map((n): [number | null | undefined, string] => [n, ""]),
    ];
    for (const [n, name] of table) expect(moveClass(n), String(n)).toBe(name);
  });

  it("writes them in the language's marks", () => {
    as("fr");
    expect(priceText(1234.5)).toMatch(/^1\s234,50$/);
    expect(priceText(0.1234)).toBe("0,1234");
    expect(signedPercentText(-1.5)).toBe("−1,50%");
  });
});
