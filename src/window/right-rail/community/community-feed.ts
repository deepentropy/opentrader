/*
 * The list of posts of the Community panel: the first page of what is shown (one community, my tickers or all posts),
 * then "Show more". A page that arrives after the list moved on to something else is dropped. My private ideas are
 * not posts, and my tickers have none until signed in: the list is then empty without asking the server.
 */
import { createSignal } from "solid-js";
import type { Post, Sort } from "../../../community-shared/contract";
import type { Source } from "./community-source";

export type FeedPage = { posts: Post[]; next_offset: number | null };

export function createFeed(deps: {
  /** The single community shown, or null for a feed. */
  communityId: () => string | null;
  source: () => Source;
  sort: () => Sort;
  /** The member signed in, if any. */
  me: () => unknown;
  api: {
    posts: (id: string, sort: Sort, offset: number) => Promise<FeedPage>;
    feed: (kind: "following" | "all", sort: Sort, offset: number) => Promise<FeedPage>;
  };
  setError: (text: string | null) => void;
  errorText: (e: unknown) => string;
}) {
  const { communityId, source, sort, me, api, setError, errorText } = deps;

  const [posts, setPosts] = createSignal<Post[]>([]);
  const [nextOffset, setNextOffset] = createSignal<number | null>(null);
  const [loading, setLoading] = createSignal(false);
  let loadSeq = 0;

  const fetchPage = (offset: number) => {
    const id = communityId();
    const s = source();
    if (id) return api.posts(id, sort(), offset);
    if (s === "following") return api.feed("following", sort(), offset);
    if (s === "all") return api.feed("all", sort(), offset);
    return Promise.resolve({ posts: [] as Post[], next_offset: null });
  };

  const reload = async () => {
    const seq = ++loadSeq;
    setLoading(true);
    setError(null);
    try {
      if ((source() === "following" && !me()) || source() === "private") {
        setPosts([]);
        setNextOffset(null);
        return;
      }
      const r = await fetchPage(0);
      if (seq !== loadSeq) return;
      setPosts(r.posts);
      setNextOffset(r.next_offset);
    } catch (e) {
      if (seq === loadSeq) {
        setPosts([]);
        setError(errorText(e));
      }
    } finally {
      if (seq === loadSeq) setLoading(false);
    }
  };

  const loadMore = async () => {
    const offset = nextOffset();
    if (offset === null || loading()) return;
    setLoading(true);
    try {
      const r = await fetchPage(offset);
      setPosts((p) => [...p, ...r.posts.filter((n) => !p.some((o) => o.id === n.id))]);
      setNextOffset(r.next_offset);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  };

  return { posts, nextOffset, loading, reload, loadMore };
}
