/*
 * A sign-in from the phone app: it ends on a page that opens the app, with the code the app trades for its session.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { APP_REDIRECT, callback, devLogin, redirectAllowed, start, token } from "../src/auth";
import type { Env } from "../src/env";
import { d1 } from "./d1";

const state = "s".repeat(43);
const verifier = "v".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const request = () => new Request("https://community.example.test/x", { headers: { "CF-Connecting-IP": "10.0.0.1" } });

function server(more: Partial<Env> = {}) {
  const env = { DB: d1().DB, DEV_LOGIN: "1", WEB_REDIRECTS: "", ...more } as unknown as Env;
  const begin = (provider: string) => start(env, new URL(`https://x/auth/start?${new URLSearchParams({ provider, state, challenge, redirect: APP_REDIRECT })}`));
  return { env, begin };
}
/** The address the page opens. */
const link = (html: string) => new URL(/<a id="app" href="([^"]+)"/.exec(html)![1].replaceAll("&amp;", "&"));

describe("a sign-in from the phone app", () => {
  it("ends on a page that opens the app with a code, good for a session", async () => {
    const s = server();
    expect((await s.begin("dev")).status).toBe(200);
    const end = await devLogin(s.env, request(), new URL(`https://x/auth/dev?state=${state}&name=trader`));
    expect(end.status).toBe(200);
    const html = await end.text();
    expect(html).toContain("Signed in");
    const to = link(html);
    expect(to.href.startsWith(`${APP_REDIRECT}?`)).toBe(true);
    expect(to.searchParams.get("state")).toBe(state);
    const answer = (await (await token(s.env, { code: to.searchParams.get("code"), verifier })).json()) as { token: string };
    expect(answer.token).toBeTruthy();
  });

  it("says so when the user refused", async () => {
    const s = server({ GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "secret" } as Partial<Env>);
    await s.begin("github");
    const end = await callback(s.env, request(), new URL(`https://x/auth/callback/github?state=${state}&error=access_denied`), "github");
    const html = await end.text();
    expect(html).toContain("Sign-in cancelled");
    expect(link(html).searchParams.get("error")).toBe("access_denied");
  });

  it("only the app's exact address is one of its own", () => {
    const { env } = server();
    expect(redirectAllowed(env, APP_REDIRECT)).toBe(true);
    for (const other of [`${APP_REDIRECT}/x`, `${APP_REDIRECT}?a=1`, "opentrader-mobile://other", "other-app://signed-in", "javascript:alert(1)"]) expect(redirectAllowed(env, other)).toBe(false);
  });
});
