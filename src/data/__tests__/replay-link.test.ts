import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => new Map<string, string>());
vi.mock("../kv", () => ({
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  onExternalChange: () => () => undefined,
}));
// The autoplay timer is the window's.
vi.stubGlobal("window", globalThis);
import { createSignal } from "solid-js";
import {
  closeReplay,
  isPaneInReplay,
  openReplay,
  registerReplayPane,
  replayOfTab,
  selectBar,
  setReplayActivePane,
  setReplayTabSource,
  step,
  togglePlay,
  type ReplayPane,
} from "../replay";
import { initReplayLink } from "../replay-link";
import { setLinkGroup } from "../link-groups";
import type { LinkColor } from "../../window/shell/tab-linking";

const HOUR = 3600;
const DAY = 86400;
const T0 = 1_700_006_400; // a day boundary

/** A chart whose updates are `stepSec` apart. */
function pane(paneId: number, tab: string, stepSec: number): ReplayPane & { cut: number | null; upd: string | null } {
  const p: ReplayPane & { cut: number | null; upd: string | null } = {
    paneId,
    tab,
    cut: null,
    upd: null,
    interval: () => (stepSec === DAY ? "1D" : "60"),
    unavailable: () => null,
    firstAvailable: () => 0,
    depthOf: () => 0,
    start: async (pt, upd) => {
      p.cut = pt;
      p.upd = upd;
      return true;
    },
    next: async () => (p.cut === null ? null : (Math.floor(p.cut / stepSec) + 1) * stepSec),
    advanceTo: (t) => {
      if (p.cut !== null && t > p.cut) p.cut = t;
    },
    shownUntil: () => p.cut,
    stop: () => {
      p.cut = null;
    },
    dateOnly: () => stepSec === DAY,
    wallToTime: () => 0,
    timeToWall: () => ({ y: 2024, m: 0, d: 1, minutes: 0 }),
    inSession: () => true,
    uid: () => `uid-${paneId}`,
    symbol: () => "AAA",
    session: () => "RTH",
  };
  return p;
}

const [tab, setTab] = createSignal("A");
setReplayTabSource(tab);
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
};

describe("Bar Replay shared by linked tabs (#439)", () => {
  const cleanups: (() => void)[] = [];
  let colors: Record<string, LinkColor | undefined>;

  beforeEach(() => {
    store.clear();
    setLinkGroup("Red", { channels: { symbol: true, interval: false, time: false, dateRange: false, replay: true } });
    colors = { A: "Red", B: "Red", C: undefined };
    cleanups.push(initReplayLink({ tabs: () => Object.entries(colors).map(([id, color]) => ({ id, color })), win: "w1" }));
  });
  afterEach(async () => {
    vi.useRealTimers();
    for (const t of ["A", "B", "C", "D"]) {
      setTab(t);
      closeReplay();
    }
    await flush();
    while (cleanups.length) cleanups.pop()!();
    setTab("A");
  });

  const setup = () => {
    const a = pane(1, "A", DAY);
    const b = pane(2, "B", HOUR);
    const c = pane(3, "C", DAY);
    cleanups.push(registerReplayPane(a), registerReplayPane(b), registerReplayPane(c));
    for (const id of [1, 2, 3]) setReplayActivePane(id);
    return { a, b, c };
  };

  it("opening and a start point in one tab open and cut the linked tab at the same time; an unlinked tab stays live", async () => {
    const { a, b, c } = setup();
    setTab("A");
    openReplay();
    await flush();
    expect(replayOfTab("B").enabled()).toBe(true);
    expect(replayOfTab("C").enabled()).toBe(false);
    selectBar(1, T0);
    await flush();
    expect(a.cut).toBe(T0 - 1);
    expect(b.cut).toBe(T0 - 1);
    expect(isPaneInReplay(2)).toBe(true);
    expect(c.cut).toBeNull();
  });

  it("a step goes to the earliest next update of all linked tabs", async () => {
    const { a, b } = setup();
    setTab("A");
    openReplay();
    selectBar(1, T0);
    await flush();
    // A (daily) steps to B's next hourly update, not a whole day.
    await step();
    await flush();
    expect(replayOfTab("A").point()).toBe(T0);
    expect(b.cut).toBe(T0);
    await step();
    await flush();
    expect(replayOfTab("A").point()).toBe(T0 + HOUR);
    expect(replayOfTab("B").point()).toBe(T0 + HOUR);
    expect(a.cut).toBe(T0 + HOUR);
  });

  it("the daily tab steps on an update interval that fits the hourly chart of the linked tab", async () => {
    const { a, b } = setup();
    setTab("A");
    openReplay();
    selectBar(1, T0);
    await flush();
    expect(a.upd).toBe("60");
    expect(b.upd).toBe("60");
  });

  it("the tab that plays runs the clock, the linked one shows it playing and its Pause stops it", async () => {
    const { b } = setup();
    setTab("A");
    openReplay();
    selectBar(1, T0);
    await flush();
    vi.useFakeTimers();
    togglePlay();
    expect(replayOfTab("A").playing()).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(replayOfTab("B").playing()).toBe(true);
    await vi.advanceTimersByTimeAsync(3500);
    const moved = b.cut!;
    expect(moved).toBeGreaterThan(T0);
    setTab("B");
    togglePlay();
    await vi.advanceTimersByTimeAsync(0);
    expect(replayOfTab("A").playing()).toBe(false);
    expect(replayOfTab("B").playing()).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(b.cut).toBe(moved);
  });

  it("a linked tab never shown starts at the replay time when its charts come; closing closes the linked tabs", async () => {
    setup();
    colors.D = "Red";
    setTab("A");
    openReplay();
    selectBar(1, T0);
    await flush();
    await step();
    await flush();
    expect(replayOfTab("D").enabled()).toBe(true);
    const d = pane(4, "D", HOUR);
    cleanups.push(registerReplayPane(d));
    setReplayActivePane(4);
    // The catch-up polls every 100 ms until the tab's charts are ready: a few zero timeouts may end before it.
    await vi.waitFor(() => expect(d.cut).toBe(T0));
    setTab("A");
    closeReplay();
    await flush();
    expect(replayOfTab("B").enabled()).toBe(false);
    expect(replayOfTab("D").enabled()).toBe(false);
    expect(d.cut).toBeNull();
  });
});
