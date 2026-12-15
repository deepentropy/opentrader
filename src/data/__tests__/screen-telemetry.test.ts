import { describe, expect, it, vi } from "vitest";

const sent: { event: string; props: Record<string, unknown> }[] = [];
vi.mock("../analytics", () => ({ track: (event: string, props: Record<string, unknown> = {}) => sent.push({ event, props }) }));

import { trackScreenAction, trackScreenShown, trackTabCreated } from "../screen-telemetry";

describe("beta screen statistics", () => {
  it("counts a screen shown once per run, a tab made each time", () => {
    sent.length = 0;
    trackScreenShown("themes");
    trackScreenShown("themes");
    trackScreenShown("desk");
    trackTabCreated("script_lab");
    trackTabCreated("script_lab");
    expect(sent).toEqual([
      { event: "beta_screen_shown", props: { screen: "themes" } },
      { event: "beta_screen_shown", props: { screen: "desk" } },
      { event: "beta_tab_created", props: { screen: "script_lab" } },
      { event: "beta_tab_created", props: { screen: "script_lab" } },
    ]);
  });

  it("counts a repeated action once per 30 s, each detail apart", () => {
    sent.length = 0;
    trackScreenAction("script_lab", "run", {}, 1_000);
    trackScreenAction("script_lab", "run", {}, 20_000);
    trackScreenAction("desk", "window_added", { window: "tape" }, 20_000);
    trackScreenAction("desk", "window_added", { window: "quote" }, 20_000);
    trackScreenAction("script_lab", "run", {}, 31_001);
    expect(sent.map((s) => s.props)).toEqual([
      { screen: "script_lab", action: "run" },
      { screen: "desk", action: "window_added", window: "tape" },
      { screen: "desk", action: "window_added", window: "quote" },
      { screen: "script_lab", action: "run" },
    ]);
  });
});
