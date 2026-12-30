import { describe, expect, it } from "vitest";
import { clipLabel } from "../clip-label";

describe("clipLabel", () => {
  it("cuts the row's text around a basket's formula, keeping the price after it", () => {
    const formula = "AAPL+MSFT+NVDA+AMZN+GOOGL+META+AVGO+TSLA";
    expect(clipLabel(`Add alert on ${formula} at 2,345.10…`, formula)).toEqual(["Add alert on ", formula, " at 2,345.10…"]);
  });

  it("cuts at the name wherever the language puts it", () => {
    expect(clipLabel("AAPL के लिए अलर्ट जोड़ें", "AAPL")).toEqual(["", "AAPL", " के लिए अलर्ट जोड़ें"]);
    expect(clipLabel("Acheter 1 AAPL", "AAPL")).toEqual(["Acheter 1 ", "AAPL", ""]);
  });

  it("leaves a row without a name, or whose text does not hold it, as it is", () => {
    expect(clipLabel("Reset chart view", undefined)).toBeNull();
    expect(clipLabel("Add alert on RSI at 50…", "Relative strength index")).toBeNull();
  });
});
