/*
 * A community's post count is the posts shown (migration 0007: removed = 0 AND deleted = 0), whatever the order in
 * which its moderators and its authors remove, restore and delete them.
 */
import { describe, expect, it } from "vitest";
import { deleteAccount, deletePost, modAction } from "../src/api";
import type { User } from "../src/auth";
import type { Env } from "../src/env";
import { addUser, d1 } from "./d1";

function server() {
  const { db, DB } = d1();
  const env = { DB } as unknown as Env;
  const admin = addUser(db, "admin1", "admin") as User;
  const author = addUser(db, "author1") as User;
  addUser(db, "other");
  db.prepare("INSERT INTO communities (id, kind, title, created_at, post_count) VALUES ('t:AAPL', 'ticker', '$AAPL', 1, 3), ('t:MSFT', 'ticker', '$MSFT', 1, 1)").run();
  const add = db.prepare("INSERT INTO posts (id, community_id, author_id, title, body, hot, created_at) VALUES (?, ?, ?, 'A post', 'text', 0, 1)");
  for (const [id, community, by] of [["p1", "t:AAPL", "author1"], ["p2", "t:AAPL", "author1"], ["p3", "t:AAPL", "other"], ["p4", "t:MSFT", "author1"]]) add.run(id, community, by);
  const count = (id = "t:AAPL") => (db.prepare("SELECT post_count FROM communities WHERE id = ?").get(id) as { post_count: number }).post_count;
  const act = (action: string) => modAction(env, admin, { action, target_type: "post", target_id: "p1", reason: "spam" });
  return { env, author, count, act };
}

describe("a community's post count", () => {
  it("leaves out a removed post, once", async () => {
    const s = server();
    await s.act("remove");
    expect(s.count()).toBe(2);
    await s.act("remove");
    expect(s.count()).toBe(2);
  });

  it("is as before once the post is restored, however often", async () => {
    const s = server();
    for (let i = 0; i < 3; i++) (await s.act("remove"), await s.act("restore"));
    await s.act("restore");
    expect(s.count()).toBe(3);
  });

  it("takes a post its author deleted off once, removed before or after", async () => {
    const removedFirst = server();
    await removedFirst.act("remove");
    await deletePost(removedFirst.env, removedFirst.author, "p1");
    expect(removedFirst.count()).toBe(2);
    await removedFirst.act("restore");
    expect(removedFirst.count()).toBe(2);

    const deletedFirst = server();
    await deletePost(deletedFirst.env, deletedFirst.author, "p1");
    await deletedFirst.act("remove");
    expect(deletedFirst.count()).toBe(2);
    await deletedFirst.act("restore");
    expect(deletedFirst.count()).toBe(2);
  });

  it("leaves out the posts of a deleted account", async () => {
    const s = server();
    await s.act("remove");
    await deleteAccount(s.env, s.author);
    expect([s.count("t:AAPL"), s.count("t:MSFT")]).toEqual([1, 0]);
  });
});
