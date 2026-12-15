import { describe, expect, it } from "vitest";
import readme from "../../../README.md?raw";
import legalPage from "../../../docs/legal.html?raw";
import loader from "../../../public/embed.js?raw";
import { CHART_LIBRARY_NOTICE, OPEN_SOURCE_CREDITS } from "../open-source-notices";

// The charting library's licence asks for its notice, as its NOTICE file writes it, and a link to its owner's site
// where the users see the product: each of those places carries the same text.
describe("charting library notice", () => {
  const { name, copyright, url } = CHART_LIBRARY_NOTICE;

  it("is the NOTICE file's text", () => {
    expect(name).toBe("TradingView Lightweight Charts™");
    // The "c" of "(c)" is the NOTICE file's Cyrillic letter.
    expect(copyright).toBe("Copyright (с) 2025 TradingView, Inc.");
    expect(url).toBe("https://www.tradingview.com/");
  });

  it("is in the README and on the website's legal page, with the link", () => {
    for (const text of [readme, legalPage]) {
      expect(text).toContain(name);
      expect(text).toContain(copyright);
      expect(text).toContain(url);
    }
    expect(legalPage).toContain(`<a href="${url}">${url}</a>`);
  });

  it("is under the embeds that draw a chart, and only those", () => {
    const text = /var CHART_NOTICE = ("[^"]+");/.exec(loader)?.[1];
    expect(JSON.parse(text ?? '""')).toBe(`${name} ${copyright}`);
    expect(loader).toContain(`var CHART_NOTICE_URL = "${url}";`);
    const widgets = [...loader.matchAll(/^\s+"?([a-z-]+)"?: \{ tag: "opentrader-[^}]*\}/gm)].map((m) => [m[1], /chart: true/.test(m[0])]);
    expect(widgets).toEqual([["chart", true], ["ticker-tape", false], ["mini-chart", true], ["quote", false]]);
  });
});

describe("open-source credits", () => {
  it("are on the website's legal page and in the README", () => {
    for (const c of OPEN_SOURCE_CREDITS.flatMap((g) => g.credits)) {
      for (const text of [readme, legalPage.replace(/&amp;/g, "&")]) {
        expect(text, c.name).toContain(c.url);
        // A copyright line ends with its owner's address on some: the line itself is what both carry.
        for (const line of c.copyright) expect(text, c.name).toContain(line.replace(/ \(https:[^)]+\)$/, ""));
      }
    }
  });
});
