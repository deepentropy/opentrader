/**
 * The report toolbar's properties before the first report: the strategy's own declaration, then the user's changes.
 */
import { describe, expect, it } from "vitest";
import { shownProperties } from "../ReportToolbar";
import { DEFAULT_PROPERTIES, type BacktestReport } from "../../../backtester/types";

describe("report toolbar properties", () => {
  const declared = { ...DEFAULT_PROPERTIES, initialCapital: 100_000 };
  it("show the strategy's own capital before the first report, the user's when changed", () => {
    expect(shownProperties(null, declared, {}).initialCapital).toBe(100_000);
    expect(shownProperties(null, declared, { initialCapital: 5_000 }).initialCapital).toBe(5_000);
    expect(shownProperties(null, undefined, {}).initialCapital).toBe(DEFAULT_PROPERTIES.initialCapital);
  });
  it("show the report's once there is one", () => {
    const report = { properties: { ...DEFAULT_PROPERTIES, initialCapital: 25_000 } } as BacktestReport;
    expect(shownProperties(report, declared, {}).initialCapital).toBe(25_000);
  });
});
