import { describe, expect, it } from "vitest";
import page from "../../../../docs/script-api.html?raw";
import oakPackage from "../../../../node_modules/oakscriptjs/package.json";
import { HELP_SECTIONS } from "../help-links";

// docs/script-api.html is generated from the installed oakscriptjs (scripts/script-api-page.mjs): after a bump of the
// package, `npm run docs:script-api` writes it again.
describe("script API page of the website", () => {
  it("is generated from the installed oakscriptjs", () => {
    const version = page.match(/<meta name="oakscriptjs-version" content="([^"]+)">/)?.[1];
    expect(version, "run npm run docs:script-api").toBe(oakPackage.version);
  });

  it("describes the namespaces, functions, series and their methods", () => {
    for (const id of ["ta.sma", "close", "strategy.entry", "input.int", "plot", "series.offset", "chart.point.now"]) {
      expect(page, id).toContain(`id="${id}"`);
    }
  });

  it("names no other platform or its language", () => {
    expect(page).not.toMatch(/\bPine(\s?Script)?\b|Trading\s?View/i);
  });

  it("is the editor's Reference manual", () => {
    const links = HELP_SECTIONS.flatMap((s) => s.items);
    expect(links.find((l) => l.label === "Reference manual")?.url).toBe("https://opentrader.markets/script-api.html");
  });
});
