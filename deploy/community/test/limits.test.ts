/*
 * The limits a day or an hour hold for requests handled at once, not only for one after the other: each is part of
 * the INSERT it bounds.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { contact, createComment, createPost } from "../src/api";
import { devLogin, mailSend, type User } from "../src/auth";
import type { Env } from "../src/env";
import { HttpError } from "../src/util";
import { addUser, d1 } from "./d1";

const now = () => Math.floor(Date.now() / 1000);
const times = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));
/** The statuses answered, an HttpError as the router answers it. */
const statuses = (all: Promise<Response>[]) => Promise.all(all.map((p) => p.then((r) => r.status, (e) => (e instanceof HttpError ? e.status : Promise.reject(e)))));
const from = (ip: string, body?: BodyInit) => new Request("https://community.example.test/x", { method: "POST", headers: { "CF-Connecting-IP": ip }, body });

afterEach(() => void vi.useRealTimers());

describe("sign-in codes by e-mail", () => {
  const ADDRESS = "someone@example.test";
  function server(fails = false) {
    const { db, DB } = d1();
    const sent: string[] = [];
    const send = async (m: { to: string }) => {
      if (fails) throw new Error("no such mailbox");
      sent.push(m.to);
    };
    const env = { DB, DEV_LOGIN: "1", EMAIL_FROM: "no-reply@example.test", EMAIL: { send } } as unknown as Env;
    const state = (n: number) => `state${String(n).padStart(4, "0")}${"x".repeat(32)}`;
    /** Sign-in `n`, past its start. */
    const start = (n: number) =>
      void db.prepare("INSERT INTO logins (state, provider, challenge, redirect, created_at, verified) VALUES (?, 'email', ?, 'http://127.0.0.1:1/community-auth', ?, 1)").run(state(n), "c".repeat(43), now());
    const ask = (n: number, ip = `10.0.0.${n}`, email = ADDRESS) => mailSend(env, from(ip, new URLSearchParams({ state: state(n), email })));
    const counted = () => (db.prepare("SELECT COUNT(*) AS n FROM mail_sends").get() as { n: number }).n;
    return { db, sent, start, ask, counted };
  }

  it("an address gets 5 an hour, asked one after the other or at once", async () => {
    const one = server();
    for (let n = 0; n < 12; n++) (one.start(n), await one.ask(n));
    expect(one.sent.length).toBe(5);

    const burst = server();
    times(40, burst.start);
    const answers = await statuses(times(40, (n) => burst.ask(n)));
    expect(burst.sent.length).toBe(5);
    expect(answers.filter((s) => s === 200).length).toBe(5);
    expect(answers.filter((s) => s === 429).length).toBe(35);
  });

  it("an address gets 10 a day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const s = server();
    for (let hour = 0; hour < 4; hour++) {
      times(8, (n) => s.start(hour * 8 + n));
      await Promise.all(times(8, (n) => s.ask(hour * 8 + n)));
      vi.setSystemTime(Date.now() + 3601_000);
    }
    expect(s.sent.length).toBe(10);
  });

  it("a connection has 10 an hour sent, to any addresses", async () => {
    const s = server();
    times(30, s.start);
    await Promise.all(times(30, (n) => s.ask(n, "10.0.0.1", `someone${n}@example.test`)));
    expect(s.sent.length).toBe(10);
    s.start(99);
    expect(await (await s.ask(99, "10.0.0.1", "other@example.test")).text()).toContain("Your connection asked for too many codes");
  });

  it("a form sent twice sends one code and counts once", async () => {
    const s = server();
    s.start(1);
    const answers = await statuses([s.ask(1), s.ask(1)]);
    expect(answers.sort()).toEqual([200, 429]);
    expect(s.sent.length).toBe(1);
    expect(s.counted()).toBe(1);
  });

  it("a code that could not be sent counts once, and the same sign-in may ask again a minute later", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const s = server(true);
    s.start(1);
    expect((await s.ask(1)).status).toBe(502);
    expect(s.counted()).toBe(1);
    vi.setSystemTime(Date.now() + 61_000);
    expect((await s.ask(1)).status).toBe(502);
    expect(s.counted()).toBe(2);
  });
});

describe("posts, replies, accounts and messages sent at once", () => {
  function server() {
    const { db, DB } = d1();
    const deleted: string[] = [];
    const IMAGES = { put: async () => undefined, delete: async (k: string[]) => void deleted.push(...k) };
    const env = { DB, IMAGES, DEV_LOGIN: "1" } as unknown as Env;
    const n = (sql: string, ...args: string[]) => (db.prepare(sql).get(...args) as { n: number }).n;
    db.prepare("INSERT INTO communities (id, kind, title, created_at) VALUES ('t:AAPL', 'ticker', '$AAPL', 1)").run();
    const young = addUser(db, "young", "user", now() - 60) as User;
    const old = addUser(db, "old") as User;
    return { db, env, n, young, old, deleted };
  }
  const post = (s: ReturnType<typeof server>, u: User, i: number, ip: string, more: object = {}) =>
    createPost(s.env, u, from(ip), "t:AAPL", { type: "question", title: `Question number ${i}`, body: `text ${i}`, ...more });

  it("a new account posts 3 a day; a refused post leaves no count, notice or picture", async () => {
    const s = server();
    s.db.prepare("INSERT INTO bells (user_id, community_id, created_at) VALUES ('old', 't:AAPL', 1)").run();
    const picture = { image: Buffer.from("RIFF0000WEBPVP8 ").toString("base64"), image_type: "image/webp" };
    const answers = await statuses(times(12, (i) => post(s, s.young, i, `10.0.1.${i}`, picture)));
    expect(answers.filter((x) => x === 201).length).toBe(3);
    expect(answers.filter((x) => x === 429).length).toBe(9);
    expect(s.n("SELECT COUNT(*) AS n FROM posts")).toBe(3);
    expect(s.n("SELECT post_count AS n FROM communities WHERE id = 't:AAPL'")).toBe(3);
    expect(s.n("SELECT COUNT(*) AS n FROM notifications WHERE user_id = 'old'")).toBe(3);
    expect(s.deleted.length).toBe(9);
  });

  it("a connection posts 30 a day, whatever the accounts", async () => {
    const s = server();
    const users = times(4, (i) => addUser(s.db, `member${i}`) as User);
    await statuses(times(60, (i) => post(s, users[i % 4], i, "10.0.0.1")));
    expect(s.n("SELECT COUNT(*) AS n FROM posts")).toBe(30);
  });

  it("a new account replies 30 times a day, and the post counts the replies made", async () => {
    const s = server();
    const { post: p } = (await (await post(s, s.old, 0, "10.0.0.9")).json()) as { post: { id: string } };
    const answers = await statuses(times(50, (i) => createComment(s.env, s.young, from(`10.0.2.${i}`), p.id, { body: `reply ${i}` })));
    expect(answers.filter((x) => x === 201).length).toBe(30);
    expect(s.n("SELECT COUNT(*) AS n FROM comments")).toBe(30);
    expect(s.n("SELECT comment_count AS n FROM posts WHERE id = ?", p.id)).toBe(30);
  });

  it("a connection makes 3 accounts a day", async () => {
    const s = server();
    times(10, (i) => s.db.prepare("INSERT INTO logins (state, provider, challenge, redirect, created_at) VALUES (?, 'dev', 'c', 'http://127.0.0.1:1/community-auth', ?)").run(`s${i}`, now()));
    const answers = await statuses(times(10, (i) => devLogin(s.env, from("10.0.0.1"), new URL(`https://x/auth/dev?state=s${i}&name=trader${i}`))));
    expect(answers.filter((x) => x === 302).length).toBe(3);
    expect(answers.filter((x) => x === 429).length).toBe(7);
    expect(s.n("SELECT COUNT(*) AS n FROM users WHERE name LIKE 'trader%'")).toBe(3);
  });

  it("a taken name still gets another one", async () => {
    const s = server();
    s.db.prepare("INSERT INTO logins (state, provider, challenge, redirect, created_at) VALUES ('s', 'dev', 'c', 'http://127.0.0.1:1/community-auth', ?)").run(now());
    s.db.prepare("UPDATE users SET provider = 'github' WHERE id = 'old'").run();
    expect((await devLogin(s.env, from("10.0.0.1"), new URL("https://x/auth/dev?state=s&name=old_"))).status).toBe(302);
    expect(s.n("SELECT COUNT(*) AS n FROM users WHERE provider = 'dev' AND name LIKE 'old%'")).toBe(1);
  });

  it("a connection sends 5 messages a day to the contact point", async () => {
    const s = server();
    const answers = await statuses(times(20, () => contact(s.env, null, from("10.0.0.1"), { kind: "other", body: "a message long enough" })));
    expect(answers.filter((x) => x === 201).length).toBe(5);
    expect(s.n("SELECT COUNT(*) AS n FROM messages")).toBe(5);
  });
});
