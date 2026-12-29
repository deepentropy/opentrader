import { describe, expect, it } from "vitest";
import { isFile } from "../src/pages";
import { postIdOf, postPath, postSlug } from "../../../src/community-shared/post-path";
import { pagePath, sitePage } from "../../../src/community-shared/site-routes";

/** The one address of the page at `path`, as the server reads it; null: not a page. */
const at = (path: string) => {
  const page = sitePage(path.split("/").filter(Boolean), "strict");
  return page && pagePath(page);
};

describe("a page's one address", () => {
  it("keeps the website's own addresses", () => {
    for (const p of ["/", "/t/AAPL", "/t/BRK.B", "/t/AAPL/about", "/c/general", "/c/general/about", "/p/b7b82f2kg6/edit", "/u/Begood", "/suggestions", "/suggestions/new", "/tickers", "/search", "/contact"]) {
      expect(at(p)).toBe(p);
    }
  });
  it("gives one address per page", () => {
    expect(at("/t/aapl")).toBe("/t/AAPL");
    expect(at("/t/AAPL/")).toBe("/t/AAPL");
    expect(at("/c/suggestions")).toBe("/suggestions");
    expect(at("/c/options")).toBe("/c/general");
    expect(at("/following")).toBe("/");
  });
  it("leaves the API's addresses and unknown ones", () => {
    for (const p of ["/home", "/me", "/feed", "/posts/abc", "/tickers/AAPL", "/suggestions/abc", "/mod/queue", "/auth/start", "/check", "/nonexistent", "/t/$AAPL", "/p/abc/extra", "/u/abc/edit", "/p/b7b82f2kg6"]) {
      expect(at(p)).toBeNull();
    }
  });
});

describe("isFile", () => {
  it("tells the website's files from its pages", () => {
    expect(isFile("/assets/index-DiFMS-cp.js")).toBe(true);
    expect(isFile("/community-auth.html")).toBe(true);
    expect(isFile("/t/BRK.B")).toBe(false);
    expect(isFile("/t/AAPL")).toBe(false);
  });
});

describe("post addresses", () => {
  const parts = (path: string) => path.split("/").filter(Boolean);
  it("writes the community, the id and the title in words", () => {
    expect(postPath({ id: "1ykprys", title: "How to tell niblings this is the last Christmas we are giving gifts?", community: "c:general" })).toBe(
      "/c/general/comments/1ykprys/how_to_tell_niblings_this_is_the_last_christmas_we",
    );
    expect(postPath({ id: "ob1pyuwnfx", title: "ICT_NWOG_ETH_NDOG", community: "t:BRK.B" })).toBe("/t/BRK.B/comments/ob1pyuwnfx/ict_nwog_eth_ndog");
    expect(postPath({ id: "abc", title: "$$$ !!!", community: "c:suggestions" })).toBe("/c/suggestions/comments/abc");
  });
  it("keeps the words short, accents dropped", () => {
    expect(postSlug("Élan: 50% off — café crème")).toBe("elan_50_off_cafe_creme");
    expect(postSlug("a".repeat(80))).toBe("a".repeat(50));
    expect(postSlug("one two three four five six seven eight nine ten eleven").length).toBeLessThanOrEqual(50);
  });
  it("finds the post of each of its addresses", () => {
    for (const p of ["/t/NVDA/comments/abc/some_words", "/t/NVDA/comments/abc", "/c/general/comments/abc/x", "/comments/abc", "/comments/abc/x", "/p/abc"]) {
      expect(postIdOf(parts(p))).toBe("abc");
    }
    for (const p of ["/p/abc/edit", "/t/NVDA", "/t/NVDA/about", "/c/general/comments", "/t/NVDA/comments/abc/x/y", "/u/abc"]) {
      expect(postIdOf(parts(p))).toBeNull();
    }
  });
});
