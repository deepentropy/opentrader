import { beforeEach, describe, expect, it, vi } from "vitest";

// The loopback wait as src-tauri/src/community.rs does it: one listener at a time, taken by the wait; a cancel
// ends the waiting one.
const desk = vi.hoisted(() => ({
  port: 40000,
  listener: null as number | null,
  waiters: [] as { port: number; resolve: (q: string) => void; reject: (e: Error) => void }[],
  opened: [] as string[],
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: async (url: string) => void desk.opened.push(url) }));
vi.mock("../../../bindings", () => ({
  commands: {
    communityAuthListen: async () => {
      desk.listener = ++desk.port;
      return { status: "ok", data: desk.port };
    },
    communityAuthWait: () => {
      const port = desk.listener;
      desk.listener = null;
      if (port === null) return Promise.resolve({ status: "error", error: "no sign-in in progress" });
      return new Promise((resolve) =>
        desk.waiters.push({
          port,
          resolve: (q) => resolve({ status: "ok", data: q }),
          reject: (e) => resolve({ status: "error", error: e.message }),
        }),
      );
    },
    communityAuthCancel: async () => {
      desk.listener = null;
      for (const w of desk.waiters.splice(0)) w.reject(new Error("cancelled"));
    },
    communityTokenSet: async () => ({ status: "ok", data: null }),
    communityTokenGet: async () => null,
  },
}));
vi.mock("../api", () => ({
  COMMUNITY_URL: "https://community.test",
  api: { me: async () => ({ id: "u1" }) },
  request: async () => ({ token: "t1" }),
  setApiToken: () => {},
  setUnauthorizedHandler: () => {},
}));
vi.mock("@tauri-apps/api/event", () => ({ emit: async () => {}, listen: async () => () => {} }));

import { me, signIn, signingIn } from "../session";

/** The browser was opened `n` times and the wait for its answer runs: what comes before (random values, a hash) takes an unknown time. */
const opened = (n: number) => vi.waitFor(() => { expect(desk.opened).toHaveLength(n); expect(desk.waiters).toHaveLength(1); });
const stateOf = (url: string) => new URL(url).searchParams.get("state");

describe("sign-in in the browser", () => {
  beforeEach(() => {
    desk.opened.length = 0;
    desk.waiters.length = 0;
  });

  it("starts over when a provider is clicked again while the first sign-in waits for a closed browser", async () => {
    const first = signIn("google");
    await opened(1);
    expect(signingIn()).toBe(true);

    // The browser tab was closed: nothing comes back. A second click opens the browser again.
    const second = signIn("google");
    await expect(first).rejects.toThrow("cancelled");
    await opened(2);
    expect(signingIn()).toBe(true);

    desk.waiters[0].resolve(`state=${stateOf(desk.opened[1])}&code=c1`);
    await second;
    expect(me()).toEqual({ id: "u1" });
    expect(signingIn()).toBe(false);
  });

  it("goes the app's own way when it has one", async () => {
    const shown: string[] = [];
    let answer: { resolve: (q: string) => void; reject: (e: Error) => void };
    const own = {
      redirect: "opentrader-mobile://signed-in",
      open: (url: string) => (shown.push(url), new Promise<string>((resolve, reject) => (answer = { resolve, reject }))),
      cancel: () => answer.reject(new Error("cancelled")),
    };
    const first = signIn("google", own);
    await vi.waitFor(() => expect(shown).toHaveLength(1));
    expect(new URL(shown[0]).searchParams.get("redirect")).toBe(own.redirect);
    expect(desk.opened).toHaveLength(0);

    const second = signIn("google", own);
    await expect(first).rejects.toThrow("cancelled");
    await vi.waitFor(() => expect(shown).toHaveLength(2));
    answer!.resolve(`state=${stateOf(shown[1])}&code=c1`);
    await second;
    expect(signingIn()).toBe(false);
  });
});
