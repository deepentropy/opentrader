/*
 * A post removed by the moderators: its title is hidden wherever the server gives it to someone else than its
 * author, as in the post itself, and shows again once the post is restored.
 */
import { describe, expect, it } from "vitest";
import { getPost, modAction } from "../src/api";
import type { User } from "../src/auth";
import type { Env } from "../src/env";
import { publicLog } from "../src/members";
import { list, notify } from "../src/notify";
import { page } from "../src/pages";
import type { Notice } from "../../../src/community-shared/contract";
import { addUser, d1 } from "./d1";

const TITLE = "John Smith of 12 Elm Street runs this pump";

async function server() {
  const { db, DB } = d1();
  const env = { DB, ASSETS: {}, PUBLIC_URL: "https://community.example.test" } as unknown as Env;
  const admin = addUser(db, "admin1", "admin") as User;
  const author = addUser(db, "author1") as User;
  const reader = addUser(db, "reader1") as User;
  db.prepare("INSERT INTO communities (id, kind, title, created_at, post_count) VALUES ('t:AAPL', 'ticker', '$AAPL', 1, 1)").run();
  const add = db.prepare("INSERT INTO posts (id, community_id, author_id, title, body, hot, created_at, type, linked_id) VALUES (?, 't:AAPL', 'author1', ?, 'text', 0, 1, ?, ?)");
  add.run("p1", TITLE, "idea", null);
  add.run("p2", "What I learned", "postmortem", "p1");
  db.prepare("INSERT INTO comments (id, post_id, author_id, body, created_at) VALUES ('k1', 'p1', 'reader1', 'a reply', 1)").run();
  for (const to of ["reader1", "author1"]) {
    await notify(env, to, { kind: "reply", postId: "p1", commentId: "k1", actor: "someone", text: "I agree" });
    await notify(env, to, { kind: "idea", postId: "p1", actor: "author1", text: TITLE });
    await notify(env, to, { kind: "post", postId: "p1", actor: "author1", text: TITLE });
    await notify(env, to, { kind: "status", postId: "p1", actor: "admin1", text: `Planned: ${TITLE}` });
  }
  const act = (action: string, type = "post", id = "p1") => modAction(env, admin, { action, target_type: type, target_id: id, reason: "personal data" });
  const notices = async (u: User) => ((await (await list(env, u)).json()) as { notifications: Notice[] }).notifications;
  const at = async (path: string) => {
    const r = await page(env, new Request(`https://community.example.test${path}`), new URL(`https://community.example.test${path}`));
    return { status: r?.status, location: r?.headers.get("location") };
  };
  const log = async () => (await publicLog(env, "t:AAPL")).text();
  return { env, author, reader, act, notices, at, log };
}

describe("a removed post's title", () => {
  it("is not in the public moderation log, for the post or a reply in it", async () => {
    const s = await server();
    await s.act("remove", "comment", "k1");
    expect(await s.log()).toContain("John Smith");
    await s.act("remove");
    const text = await s.log();
    expect(text).not.toContain("John Smith");
    // The decisions stay, on their post.
    expect((JSON.parse(text) as { actions: { post_id: string }[] }).actions.map((a) => a.post_id)).toEqual(["p1", "p1"]);
    await s.act("restore");
    expect(await s.log()).toContain("John Smith");
  });

  it("is not in the address the website sends to", async () => {
    const s = await server();
    const words = "/t/AAPL/comments/p1/john_smith_of_12_elm_street_runs_this_pump";
    expect(await s.at("/p/p1")).toEqual({ status: 301, location: `https://community.example.test${words}` });
    await s.act("remove");
    // Not kept by the browser: a restored post has its words again.
    for (const path of ["/p/p1", words]) expect(await s.at(path)).toEqual({ status: 302, location: "https://community.example.test/t/AAPL/comments/p1" });
  });

  it("is not in others' notifications, its author keeps it", async () => {
    const s = await server();
    await s.act("remove");
    const seen = await s.notices(s.reader);
    expect(seen.length).toBe(4);
    expect(JSON.stringify(seen)).not.toContain("John Smith");
    expect(seen.find((n) => n.kind === "reply")).toMatchObject({ text: "I agree", post_id: "p1", post_title: null });
    expect((await s.notices(s.author)).filter((n) => n.post_title === TITLE).length).toBe(5);
    await s.act("restore");
    expect((await s.notices(s.reader)).filter((n) => n.text.includes(TITLE)).length).toBe(3);
  });

  it("is not in a post-mortem that links it", async () => {
    const s = await server();
    const linked = async () => ((await (await getPost(s.env, null, "p2")).json()) as { post: { linked: { id: string; title: string | null } } }).post.linked;
    expect(await linked()).toMatchObject({ id: "p1", title: TITLE });
    await s.act("remove");
    expect(await linked()).toMatchObject({ id: "p1", title: null });
  });
});
