import { describe, expect, it } from "vitest";
import type { Env } from "../src/env";
import type { User } from "../src/auth";
import { projectVoice } from "../src/api";

const env = { API_AUTHORS: "u-owner, u-other" } as unknown as Env;
const user = (id: string, role: string) => ({ id, role }) as unknown as User;

describe("who posts announcements", () => {
  it("the administrators, the bot and the posting API's accounts", () => {
    expect(projectVoice(env, user("a1", "admin"))).toBe(true);
    expect(projectVoice(env, user("bot", "bot"))).toBe(true);
    expect(projectVoice(env, user("u-owner", "user"))).toBe(true);
    expect(projectVoice(env, user("u-other", "user"))).toBe(true);
  });
  it("not a member", () => {
    expect(projectVoice(env, user("u-member", "user"))).toBe(false);
    expect(projectVoice({} as Env, user("u-owner", "user"))).toBe(false);
  });
});
