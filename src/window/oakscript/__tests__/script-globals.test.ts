import { describe, expect, it } from "vitest";
import { scriptGlobalNames, scriptGlobalsLib } from "../script-globals";

const ENTRY = "/node_modules/oakscriptjs/dist/esm/script/index.d.ts";

describe("script globals of the editor", () => {
  it("declares every value export but executeScript, with the doc comment of each variable", () => {
    const files = {
      [ENTRY]: [
        "/** Closing price of each bar. */",
        "export declare const close: Series;",
        "/** Draws a Series. */",
        "export declare function plot(source: Series): void;",
        "export declare function executeScript(): void;",
        "export { shape, size as sizes } from './constants.js';",
        "export type { Bar } from '../types/index.js';",
      ].join("\n"),
      "/node_modules/oakscriptjs/dist/esm/script/constants.d.ts": [
        "/** Shapes of plotshape(). */",
        "export declare const shape: { readonly circle: 'circle' };",
        "/**",
        " * Sizes.",
        " */",
        "export declare const size: { readonly small: 'small' };",
      ].join("\n"),
    };
    expect(scriptGlobalNames(files[ENTRY]).sort()).toEqual(["close", "plot", "shape", "sizes"]);
    const lib = scriptGlobalsLib(files, ENTRY)!;
    expect(lib).toContain('/** Closing price of each bar. */\n  const close: typeof import("oakscriptjs/script").close;');
    expect(lib).toContain('/** Shapes of plotshape(). */\n  const shape:');
    expect(lib).toContain('/**\n   * Sizes.\n   */\n  const sizes:');
    // a function's signature carries its doc: not copied
    expect(lib).toContain('\n  const plot: typeof import("oakscriptjs/script").plot;');
    expect(lib).not.toContain("Draws a Series");
    expect(lib).not.toContain("executeScript");
  });

  it("gives the installed package's price series and namespaces their description", () => {
    const installed = import.meta.glob("../../../../node_modules/oakscriptjs/dist/esm/**/*.d.ts", {
      query: "?raw",
      import: "default",
      eager: true,
    }) as Record<string, string>;
    const files = Object.fromEntries(
      Object.entries(installed).map(([p, s]) => [p.slice(p.indexOf("/node_modules/")), s]),
    );
    const lib = scriptGlobalsLib(files, ENTRY)!;
    for (const name of ["close", "bar_index", "ta", "shape", "strategy"]) {
      expect(lib, name).toMatch(new RegExp(`\\*/\\n  const ${name}: typeof import`));
    }
  });
});
