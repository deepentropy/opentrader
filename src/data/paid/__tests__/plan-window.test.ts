import { describe, expect, it, vi } from "vitest";

// A second window opens while the first one's stream is already real-time: no `market-tier` event comes, the Rust
// side tells the tier.
vi.mock("../../../bindings", () => ({
  commands: {
    marketPassSet: async () => undefined,
    marketPassResume: async () => undefined,
    marketTierNow: async () => ({ tier: "realtime", reason: null }),
  },
  events: { marketTier: { listen: async () => () => undefined } },
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: async () => undefined }));
vi.mock("../../../window/shell/window-bridge", () => ({ isTauri: () => true }));
vi.mock("../../community/api", () => ({
  CommunityError: class extends Error {},
  COMMUNITY_ENABLED: true,
  request: async (_method: string, path: string) =>
    path === "/auth/pass"
      ? { pass: "otp1.a.b", plan: "rt", exp: Math.floor(Date.now() / 1000) + 900 }
      : path === "/paid"
        ? { open: false, price: "0", beta_until: Math.floor(Date.now() / 1000) + 86_400 }
        : { plan: "rt", status: "active", renews_at: null, cancel_at_period_end: false, billing: true },
}));
vi.mock("../../community/session", () => ({ me: () => ({ user: { name: "owner" } }), ready: () => true, initSession: async () => undefined }));

import { initPaid, realtimeActive, refreshPass, tierKnown } from "../plan";

describe("initPaid", () => {
  it("starts live in a window opened while the stream is real-time", async () => {
    // initPaid listens for the window's focus.
    vi.stubGlobal("window", { addEventListener: () => undefined });
    initPaid();
    // What its sign-in effect does (effects do not run in this test's build).
    await refreshPass();
    await vi.waitFor(() => expect(realtimeActive()).toBe(true));
    expect(tierKnown()).toBe(true);
  });
});
