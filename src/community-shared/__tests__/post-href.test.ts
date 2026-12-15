import { describe, expect, it } from "vitest";
import { postHref } from "../post-path";

describe("postHref", () => {
  it("gives the post's address when its title and community are known", () => {
    expect(postHref({ id: "abc", title: "Gap up", community: { id: "t:NVDA" } })).toBe("/t/NVDA/comments/abc/gap_up");
    expect(postHref({ id: "abc", title: "Gap up", community: "c:general" })).toBe("/c/general/comments/abc/gap_up");
  });
  it("falls back to /p/<id> without them", () => {
    expect(postHref({ id: "abc" })).toBe("/p/abc");
    expect(postHref({ id: "abc", title: null, community: "t:NVDA" })).toBe("/p/abc");
    expect(postHref({ id: "abc", title: "Gap up" })).toBe("/p/abc");
  });
});
