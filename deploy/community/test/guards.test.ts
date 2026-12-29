/*
 * The guards every route group asks, and the page arithmetic of the lists: the status and the text of each refusal
 * are what the app and the website show.
 */
import { describe, expect, it } from "vitest";
import type { User } from "../src/auth";
import { requireAdmin, requireUser, writer } from "../src/guards";
import { pageOf, readOffset } from "../src/paging";
import { HttpError, fewerThan } from "../src/util";

const member = (over: Partial<User> = {}): User => ({ id: "u1", name: "u1", role: "user", created_at: 1, banned_until: null, ban_reason: null, post_checked: 1, token_hash: "", ...over });

/** What a guard refuses with. */
function refusal(run: () => unknown): { status: number; message: string } {
  try {
    run();
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, message: e.message };
    throw e;
  }
  throw new Error("not refused");
}

describe("guards", () => {
  it("a signed-out visitor gets 401, in the route's own words when it has some", () => {
    expect(refusal(() => requireUser(null))).toEqual({ status: 401, message: "Sign in to do this." });
    expect(refusal(() => requireUser(null, "Sign in to sync."))).toEqual({ status: 401, message: "Sign in to sync." });
    const u = member();
    expect(requireUser(u)).toBe(u);
  });

  it("an administrator's route: 401 signed out, 403 for a member", () => {
    expect(refusal(() => requireAdmin(null, "Only administrators read the messages."))).toEqual({ status: 401, message: "Sign in to do this." });
    expect(refusal(() => requireAdmin(member()))).toEqual({ status: 403, message: "Only administrators do this." });
    expect(refusal(() => requireAdmin(member(), "Only administrators ban accounts."))).toEqual({ status: 403, message: "Only administrators ban accounts." });
    const admin = member({ role: "admin" });
    expect(requireAdmin(admin)).toBe(admin);
  });

  it("a banned account does not write, and reads until when and why", () => {
    const day = Date.UTC(2090, 0, 15) / 1000;
    expect(refusal(() => writer(member({ banned_until: day, ban_reason: "spam" })))).toEqual({ status: 403, message: "Your account is banned until 2090-01-15. Reason: spam." });
    expect(refusal(() => writer(member({ banned_until: 9_999_999_999 })))).toEqual({ status: 403, message: "Your account is banned permanently. Reason: not given." });
    // A ban that ended.
    const u = member({ banned_until: 1 });
    expect(writer(u)).toBe(u);
  });
});

describe("paging", () => {
  const at = (query: string) => new URL(`https://x.test/list${query}`);

  it("reads the offset: 0 or more, no deeper than the list allows", () => {
    expect(readOffset(at(""))).toBe(0);
    expect(readOffset(at("?offset=50"))).toBe(50);
    expect(readOffset(at("?offset=-3"))).toBe(0);
    expect(readOffset(at("?offset=abc"))).toBe(0);
    expect(readOffset(at("?offset=20000"), 10_000)).toBe(10_000);
    expect(readOffset(at("?offset=20000"))).toBe(20_000);
  });

  it("a row past the page means another page", () => {
    expect(pageOf([1, 2, 3], 50, 2)).toEqual({ page: [1, 2], next_offset: 52 });
    expect(pageOf([1, 2], 50, 2)).toEqual({ page: [1, 2], next_offset: null });
    expect(pageOf([], 0, 25)).toEqual({ page: [], next_offset: null });
  });
});

describe("fewerThan", () => {
  it("is the count condition of an INSERT, with its values in order", () => {
    expect(fewerThan("messages", "sender_hash", "abc", 100, 5)).toEqual({
      sql: "(SELECT COUNT(*) FROM messages WHERE sender_hash = ? AND created_at >= ?) < ?",
      binds: ["abc", 100, 5],
    });
  });
});
