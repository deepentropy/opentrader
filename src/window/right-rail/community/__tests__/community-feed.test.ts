// The Community panel's list of posts, on a server that answers when the test says: first page, "Show more", pages
// that arrive too late, the lists that ask nothing, and what an error leaves.
import { describe, expect, it } from "vitest";
import { createSignal } from "solid-js";
import type { Post, Sort } from "../../../../community-shared/contract";
import { createFeed, type FeedPage } from "../community-feed";

const post = (id: string) => ({ id }) as Post;
const page = (ids: string[], next: number | null = null): FeedPage => ({ posts: ids.map(post), next_offset: next });
const ids = (posts: Post[]) => posts.map((p) => p.id);

/** A feed on a server whose answers are settled by hand, in the order asked. */
function setup(start: { source?: string; community?: string | null; me?: boolean } = {}) {
  const [source, setSource] = createSignal(start.source ?? "chart");
  const [communityId, setCommunityId] = createSignal<string | null>(start.community === undefined ? "t:AAPL" : start.community);
  const [sort, setSort] = createSignal<Sort>("new");
  const [me, setMe] = createSignal<unknown>(start.me ? {} : null);
  const asked: { what: string; settle: (r: FeedPage) => void; fail: (e: unknown) => void }[] = [];
  const ask = (what: string) => new Promise<FeedPage>((settle, fail) => asked.push({ what, settle, fail }));
  const errors: (string | null)[] = [];
  const feed = createFeed({
    communityId,
    source,
    sort,
    me,
    api: {
      posts: (id, s, offset) => ask(`posts ${id} ${s} ${offset}`),
      feed: (kind, s, offset) => ask(`feed ${kind} ${s} ${offset}`),
    },
    setError: (text) => errors.push(text),
    errorText: (e) => `shown: ${(e as Error).message}`,
  });
  return { feed, asked, errors, setSource, setCommunityId, setSort, setMe };
}

describe("the first page", () => {
  it("asks the community shown, in the order picked, and shows what comes back", async () => {
    const t = setup();
    const done = t.feed.reload();
    expect(t.feed.loading()).toBe(true);
    expect(t.asked.map((a) => a.what)).toEqual(["posts t:AAPL new 0"]);
    t.asked[0].settle(page(["a", "b"], 2));
    await done;
    expect(ids(t.feed.posts())).toEqual(["a", "b"]);
    expect(t.feed.nextOffset()).toBe(2);
    expect(t.feed.loading()).toBe(false);
    expect(t.errors).toEqual([null]);
  });

  it("asks my tickers' feed once signed in, and all posts' feed", async () => {
    const t = setup({ source: "following", community: null, me: true });
    void t.feed.reload();
    t.setSource("all");
    t.setSort("useful");
    void t.feed.reload();
    expect(t.asked.map((a) => a.what)).toEqual(["feed following new 0", "feed all useful 0"]);
  });

  it("replaces the list shown", async () => {
    const t = setup();
    const first = t.feed.reload();
    t.asked[0].settle(page(["a", "b"], 2));
    await first;
    const second = t.feed.reload();
    t.asked[1].settle(page(["c"]));
    await second;
    expect(ids(t.feed.posts())).toEqual(["c"]);
    expect(t.feed.nextOffset()).toBeNull();
  });

  it("shows nothing and asks nothing for my tickers when signed out", async () => {
    const t = setup({ source: "following", community: null });
    await t.feed.reload();
    expect(t.asked).toEqual([]);
    expect(t.feed.posts()).toEqual([]);
    expect(t.feed.nextOffset()).toBeNull();
    expect(t.feed.loading()).toBe(false);
  });

  it("shows nothing and asks nothing for my private ideas", async () => {
    const t = setup({ source: "private", community: null, me: true });
    await t.feed.reload();
    expect(t.asked).toEqual([]);
    expect(t.feed.posts()).toEqual([]);
    expect(t.feed.loading()).toBe(false);
  });

  it("shows nothing for the chart's source on a symbol without community", async () => {
    const t = setup({ community: null });
    await t.feed.reload();
    expect(t.asked).toEqual([]);
    expect(t.feed.posts()).toEqual([]);
    expect(t.feed.loading()).toBe(false);
  });

  it("empties what was shown when the list moves to one that asks nothing", async () => {
    const t = setup();
    const first = t.feed.reload();
    t.asked[0].settle(page(["a"], 1));
    await first;
    t.setSource("private");
    t.setCommunityId(null);
    await t.feed.reload();
    expect(t.feed.posts()).toEqual([]);
    expect(t.feed.nextOffset()).toBeNull();
  });
});

describe("a page that arrives too late", () => {
  it("is dropped: the list keeps the page asked last", async () => {
    const t = setup();
    const slow = t.feed.reload();
    t.setCommunityId("t:MSFT");
    const fast = t.feed.reload();
    t.asked[1].settle(page(["m1"], 1));
    await fast;
    expect(t.feed.loading()).toBe(false);
    t.asked[0].settle(page(["a1", "a2"], 2));
    await slow;
    expect(ids(t.feed.posts())).toEqual(["m1"]);
    expect(t.feed.nextOffset()).toBe(1);
    expect(t.feed.loading()).toBe(false);
  });

  it("keeps the wheel until the page asked last is there", async () => {
    const t = setup();
    const slow = t.feed.reload();
    const last = t.feed.reload();
    t.asked[0].settle(page(["old"]));
    await slow;
    expect(t.feed.loading()).toBe(true);
    expect(t.feed.posts()).toEqual([]);
    t.asked[1].settle(page(["new"]));
    await last;
    expect(t.feed.loading()).toBe(false);
    expect(ids(t.feed.posts())).toEqual(["new"]);
  });

  it("says nothing of its error", async () => {
    const t = setup();
    const slow = t.feed.reload();
    const last = t.feed.reload();
    t.asked[1].settle(page(["new"]));
    await last;
    t.asked[0].fail(new Error("too late"));
    await slow;
    expect(ids(t.feed.posts())).toEqual(["new"]);
    expect(t.errors).toEqual([null, null]);
  });
});

describe("a first page that cannot be read", () => {
  it("empties the list and says why", async () => {
    const t = setup();
    const first = t.feed.reload();
    t.asked[0].settle(page(["a"], 1));
    await first;
    const second = t.feed.reload();
    t.asked[1].fail(new Error("unreachable"));
    await second;
    expect(t.feed.posts()).toEqual([]);
    expect(t.errors).toEqual([null, null, "shown: unreachable"]);
    expect(t.feed.loading()).toBe(false);
    // The offset of the page before stays: "Show more" is hidden with the empty list, not by it.
    expect(t.feed.nextOffset()).toBe(1);
  });
});

describe("Show more", () => {
  const shown = async (next: number | null = 2) => {
    const t = setup();
    const first = t.feed.reload();
    t.asked[0].settle(page(["a", "b"], next));
    await first;
    return t;
  };

  it("asks the next page and adds it under the list", async () => {
    const t = await shown();
    const more = t.feed.loadMore();
    expect(t.feed.loading()).toBe(true);
    expect(t.asked[1].what).toBe("posts t:AAPL new 2");
    t.asked[1].settle(page(["c", "d"], 4));
    await more;
    expect(ids(t.feed.posts())).toEqual(["a", "b", "c", "d"]);
    expect(t.feed.nextOffset()).toBe(4);
    expect(t.feed.loading()).toBe(false);
  });

  it("leaves out a post the list already shows (one posted meanwhile moved the pages)", async () => {
    const t = await shown();
    const more = t.feed.loadMore();
    t.asked[1].settle(page(["b", "c"]));
    await more;
    expect(ids(t.feed.posts())).toEqual(["a", "b", "c"]);
    expect(t.feed.nextOffset()).toBeNull();
  });

  it("does nothing when there is no next page", async () => {
    const t = await shown(null);
    await t.feed.loadMore();
    expect(t.asked.length).toBe(1);
    expect(t.feed.loading()).toBe(false);
  });

  it("does nothing while a page is being read", async () => {
    const t = await shown();
    const more = t.feed.loadMore();
    await t.feed.loadMore();
    expect(t.asked.length).toBe(2);
    t.asked[1].settle(page(["c"]));
    await more;
    expect(ids(t.feed.posts())).toEqual(["a", "b", "c"]);
  });

  it("keeps the list and says why when the page cannot be read", async () => {
    const t = await shown();
    const more = t.feed.loadMore();
    t.asked[1].fail(new Error("unreachable"));
    await more;
    expect(ids(t.feed.posts())).toEqual(["a", "b"]);
    expect(t.feed.nextOffset()).toBe(2);
    expect(t.errors).toEqual([null, "shown: unreachable"]);
    expect(t.feed.loading()).toBe(false);
  });
});
