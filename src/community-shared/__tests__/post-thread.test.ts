/*
 * The live replies of a post thread (post-thread.ts) when the reader goes from one post to another in the same view:
 * the website's post page and the app's panel keep their thread while the post's id changes.
 *
 * The browser build of Solid is used (the node one runs no effects), and a WebSocket that records what is opened.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// @ts-expect-error The browser build has no types of its own.
vi.mock("solid-js", async () => await import("../../../node_modules/solid-js/dist/solid.js"));
vi.mock("../../data/community/api", () => ({
  COMMUNITY_URL: "https://community.example.test",
  api: {
    post: async (id: string) => ({
      post: { id, comment_count: 0, own: false, community: { id: "c:general" } },
      comments: [],
      ratings: { reasons: {}, mine: [] },
      is_mod: false,
    }),
  },
}));
vi.mock("../../data/community/posting-check", () => ({ withPostingCheck: (send: () => unknown) => send() }));
vi.mock("../../data/community/session", () => ({ me: () => null }));
vi.mock("../parts", () => ({ errorText: (e: unknown) => String(e) }));

import { createRoot, createSignal } from "solid-js";
import { createPostThread } from "../post-thread";

class FakeSocket {
  static all: FakeSocket[] = [];
  open = true;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
  }
  /** As a browser's: the close event comes after the call returns. */
  close(): void {
    if (!this.open) return;
    this.open = false;
    setTimeout(() => this.onclose?.(), 0);
  }
  get post(): string {
    return /\/posts\/([^/]+)\/live$/.exec(this.url)![1];
  }
}

const openPosts = () => FakeSocket.all.filter((s) => s.open).map((s) => s.post);

beforeEach(() => {
  FakeSocket.all = [];
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeSocket);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function thread(first: string) {
  let setId!: (id: string) => void;
  let t!: ReturnType<typeof createPostThread>;
  const dispose = createRoot((d) => {
    const [id, set] = createSignal(first);
    setId = set;
    t = createPostThread({ id, onNeedSignIn: () => {} });
    return d;
  });
  return { setId, t, dispose };
}

describe("live replies after going to another post", () => {
  it("the thread listens to its post", async () => {
    const { dispose } = thread("aaa");
    await vi.advanceTimersByTimeAsync(10);
    expect(openPosts()).toEqual(["aaa"]);
    dispose();
  });

  it("stays on the new post's room", async () => {
    const { setId, dispose } = thread("aaa");
    await vi.advanceTimersByTimeAsync(10);
    setId("bbb");
    await vi.advanceTimersByTimeAsync(10);
    expect(openPosts()).toEqual(["bbb"]);
    // Two seconds later the first post's closed socket "reconnects" and closes the new post's.
    await vi.advanceTimersByTimeAsync(3000);
    expect(openPosts()).toEqual(["bbb"]);
    dispose();
  });

  it("a reply to the post left behind is not added to the post shown", async () => {
    const { setId, t, dispose } = thread("aaa");
    await vi.advanceTimersByTimeAsync(10);
    setId("bbb");
    await vi.advanceTimersByTimeAsync(3000);
    const before = t.comments.list.length;
    // Whatever room is listened to now: only post bbb's replies belong in this thread.
    for (const s of FakeSocket.all.filter((x) => x.open && x.post === "aaa")) {
      s.onmessage?.({ data: JSON.stringify({ type: "comment", comment: { id: "c-of-aaa", body: "a reply to the other post" } }) });
    }
    expect(t.comments.list.length).toBe(before);
    dispose();
  });

  it("a lost connection comes back to the post shown", async () => {
    const { setId, dispose } = thread("aaa");
    await vi.advanceTimersByTimeAsync(10);
    setId("bbb");
    await vi.advanceTimersByTimeAsync(10);
    // Lost, not closed by the page.
    FakeSocket.all.find((x) => x.open)!.close();
    await vi.advanceTimersByTimeAsync(100);
    expect(openPosts()).toEqual([]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(openPosts()).toEqual(["bbb"]);
    dispose();
  });

  it("another post opened while the connection is lost is the only one listened to", async () => {
    const { setId, dispose } = thread("aaa");
    await vi.advanceTimersByTimeAsync(10);
    FakeSocket.all[0].close();
    await vi.advanceTimersByTimeAsync(100);
    setId("bbb");
    await vi.advanceTimersByTimeAsync(5000);
    expect(openPosts()).toEqual(["bbb"]);
    expect(FakeSocket.all.length).toBe(2);
    dispose();
  });

  it("leaving the page after three posts leaves no socket open", async () => {
    const { setId, dispose } = thread("aaa");
    await vi.advanceTimersByTimeAsync(10);
    setId("bbb");
    await vi.advanceTimersByTimeAsync(10);
    setId("ccc");
    await vi.advanceTimersByTimeAsync(10);
    dispose();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(openPosts()).toEqual([]);
  });
});
