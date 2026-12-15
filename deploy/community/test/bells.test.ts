import { describe, expect, it } from "vitest";
import { bellNotices, mailAdmins, setMailAlerts } from "../src/bells";
import type { Env } from "../src/env";
import type { User } from "../src/auth";

/** A database that answers each query with `rows` and keeps what was written. */
function fakeDb(rows: Record<string, unknown>[] = []) {
  const runs: { sql: string; args: unknown[] }[] = [];
  const queries: { sql: string; args: unknown[] }[] = [];
  const DB = {
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => ({
        sql,
        args,
        all: async () => (queries.push({ sql, args }), { results: rows }),
        first: async () => (queries.push({ sql, args }), rows[0] ?? null),
        run: async () => (runs.push({ sql, args }), { meta: { changes: 1 } }),
      }),
    }),
  };
  return { DB, runs, queries };
}

function fakeMail(fail = false) {
  const sent: { to: string; subject: string; text: string }[] = [];
  return {
    sent,
    EMAIL: { send: async (m: { to: string; subject: string; text: string }) => { if (fail) throw new Error("no"); sent.push(m); } },
  };
}

const user = (over: Partial<User> = {}): User =>
  ({ id: "u1", name: "vetrivel", role: "user", created_at: 0, banned_until: null, ban_reason: null, post_checked: 1, token_hash: "", ...over }) as User;

const envOf = (db: ReturnType<typeof fakeDb>, mail = fakeMail(), over: Partial<Env> = {}) =>
  ({ DB: db.DB, EMAIL: mail.EMAIL, EMAIL_FROM: "no-reply@example.test", PUBLIC_URL: "https://community.example.test", API_AUTHORS: "proj1", ...over }) as unknown as Env;

describe("mailAdmins", () => {
  const post = { kind: "post" as const, postId: "p1", title: "Breakout on 1m", community: "General", communityId: "c:general", body: "x".repeat(700) };

  it("mails each administrator who asked, with the link and a short excerpt", async () => {
    const db = fakeDb([{ mail_alerts: "a@example.test" }, { mail_alerts: "b@example.test" }]);
    const mail = fakeMail();
    await mailAdmins(envOf(db, mail), user(), post);
    expect(mail.sent.map((m) => m.to)).toEqual(["a@example.test", "b@example.test"]);
    expect(mail.sent[0].subject).toBe("New post in General: Breakout on 1m");
    expect(mail.sent[0].text).toContain("https://community.example.test/c/general/comments/p1/breakout_on_1m");
    expect(mail.sent[0].text).toContain(`${"x".repeat(600)}…`);
    expect(mail.sent[0].text).not.toContain("x".repeat(601));
    expect(mail.sent[0].text).toContain("https://community.example.test/account");
    // Not the author's own address.
    expect(db.queries[0].args).toEqual(["u1"]);
  });

  it("names the post a reply is in", async () => {
    const mail = fakeMail();
    await mailAdmins(envOf(fakeDb([{ mail_alerts: "a@example.test" }]), mail), user(), { ...post, kind: "reply", body: "Thanks" });
    expect(mail.sent[0].subject).toBe('vetrivel replied in "Breakout on 1m"');
  });

  it("leaves out the bot and the project's accounts", async () => {
    for (const author of [user({ role: "bot" }), user({ id: "proj1" })]) {
      const db = fakeDb([{ mail_alerts: "a@example.test" }]);
      const mail = fakeMail();
      await mailAdmins(envOf(db, mail), author, post);
      expect(mail.sent).toEqual([]);
      expect(db.queries).toEqual([]);
    }
  });

  it("keeps going when a sending fails", async () => {
    const mail = fakeMail(true);
    await expect(mailAdmins(envOf(fakeDb([{ mail_alerts: "a@example.test" }]), mail), user(), post)).resolves.toBeUndefined();
  });
});

describe("setMailAlerts", () => {
  it("is for administrators", async () => {
    await expect(setMailAlerts(envOf(fakeDb()), user(), { address: "a@example.test" })).rejects.toMatchObject({ status: 403 });
  });

  it("refuses an address that doesn't look right", async () => {
    await expect(setMailAlerts(envOf(fakeDb()), user({ role: "admin" }), { address: "not an address" })).rejects.toMatchObject({ status: 400 });
  });

  it("keeps the address once a first e-mail went out", async () => {
    const db = fakeDb();
    const mail = fakeMail();
    const res = await setMailAlerts(envOf(db, mail), user({ role: "admin" }), { address: " Admin@Example.test " });
    expect(await res.json()).toEqual({ mail_alerts: "admin@example.test" });
    expect(mail.sent[0].to).toBe("admin@example.test");
    expect(db.runs[0].args).toEqual(["admin@example.test", "u1"]);
  });

  it("doesn't keep an address no e-mail reached", async () => {
    const db = fakeDb();
    await expect(setMailAlerts(envOf(db, fakeMail(true)), user({ role: "admin" }), { address: "a@example.test" })).rejects.toMatchObject({ status: 502 });
    expect(db.runs).toEqual([]);
  });

  it("turns off without an e-mail", async () => {
    const db = fakeDb();
    const mail = fakeMail();
    await setMailAlerts(envOf(db, mail), user({ role: "admin" }), { address: null });
    expect(mail.sent).toEqual([]);
    expect(db.runs[0].args).toEqual([null, "u1"]);
  });
});

describe("bellNotices", () => {
  it("gives a 'post' notification to each member who rang the bell, not to the author", async () => {
    const db = fakeDb([{ user_id: "m1" }, { user_id: "m2" }]);
    const notes = await bellNotices(envOf(db), "c:general", { id: "p1", authorId: "u1", author: "vetrivel", title: "Breakout" });
    expect(notes.map((n) => n.userId)).toEqual(["m1", "m2"]);
    expect(db.queries[0].args).toEqual(["c:general", "u1"]);
    const insert = notes[0].statement as unknown as { sql: string; args: unknown[] };
    expect(insert.args.slice(1, 7)).toEqual(["m1", "post", "p1", null, "vetrivel", "Breakout"]);
  });
});
