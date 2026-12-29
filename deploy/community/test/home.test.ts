/* The home feed: the posts since the last visit, then the latest earlier ones. The bot's threads and the suggestions are in neither. */
import { describe, expect, it } from "vitest";
import type { HomeView } from "../../../src/community-shared/contract";
import type { Env } from "../src/env";
import { home } from "../src/views";
import { addCommunity, addPost, addUser, d1 } from "./d1";

const DAY = 86_400;

function server() {
  const { db, DB } = d1();
  addUser(db, "ann");
  db.prepare("INSERT OR IGNORE INTO users (id, name, name_key, provider, provider_id, role, created_at) VALUES ('bot', 'bot', 'bot', 'bot', 'bot', 'bot', 1)").run();
  for (const id of ["t:AAPL", "c:general", "c:suggestions"]) addCommunity(db, id);
  const at = Math.floor(Date.now() / 1000);
  const post = (id: string, days: number, o: { community?: string; author?: string; type?: string; removed?: number } = {}) =>
    addPost(db, { id, community_id: o.community ?? "c:general", author_id: o.author ?? "ann", type: o.type ?? "analysis", created_at: at - days * DAY, removed: o.removed ?? 0 });
  const read = async (qs = "") => {
    const v = await (await home({ DB } as unknown as Env, null, new URL(`https://x/home?${qs}`))).json<HomeView>();
    return { posts: v.posts.map((p) => p.id), earlier: v.earlier.map((p) => p.id), all: v.counts.all };
  };
  return { post, read };
}

describe("the home feed", () => {
  it("lists earlier posts, newest first, when the week had none", async () => {
    const s = server();
    s.post("old", 40);
    s.post("older", 60, { type: "question" });
    expect(await s.read()).toEqual({ posts: [], earlier: ["old", "older"], all: 0 });
  });

  it("shows a post once, and counts the new ones only", async () => {
    const s = server();
    s.post("new", 1);
    s.post("old", 20);
    expect(await s.read()).toEqual({ posts: ["new"], earlier: ["old"], all: 1 });
  });

  it("leaves the bot's threads, suggestions and removed posts out", async () => {
    const s = server();
    s.post("bot", 20, { author: "bot", community: "t:AAPL" });
    s.post("wish", 20, { community: "c:suggestions", type: "suggestion" });
    s.post("gone", 20, { removed: 1 });
    expect((await s.read()).earlier).toEqual([]);
  });

  it("filters the earlier posts by type, ten at most", async () => {
    const s = server();
    for (let i = 0; i < 12; i++) s.post(`a${i}`, 10 + i);
    s.post("q", 30, { type: "question" });
    expect((await s.read()).earlier).toHaveLength(10);
    expect((await s.read("type=question")).earlier).toEqual(["q"]);
  });
});
