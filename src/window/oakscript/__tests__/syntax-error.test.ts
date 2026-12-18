/**
 * The place of a script's syntax error: the engine's error has none (it comes from the module import).
 */
import { describe, expect, it } from "vitest";
import { syntaxErrorPlace } from "../script-transform";

describe("syntax error place", () => {
  it("is the 1-based line and column where the source stops parsing", () => {
    expect(syntaxErrorPlace('indicator("A");\nconst x = ta.sma(close, 14));\nplot(x);\n')).toEqual({ line: 2, col: 28 });
  });
  it("is none for a source that parses, script style (top-level return, await) included", () => {
    expect(syntaxErrorPlace('indicator("A");\nif (bar_index < 1) return;\nawait 0;\nplot(close);\n')).toBeUndefined();
    expect(syntaxErrorPlace('import { ta } from "oakscriptjs";\nexport function calculate() {}\n')).toBeUndefined();
  });
});
