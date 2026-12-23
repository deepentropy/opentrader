import { beforeEach, describe, expect, it, vi } from "vitest";

const page = new EventTarget();
vi.stubGlobal("window", page);
/** The selectors found on the page. */
let shown: string[] = [];
vi.stubGlobal("document", { querySelector: (q: string) => (shown.some((s) => q.split(", ").includes(s)) ? {} : null) });

const { userBusy, lastUserInput } = await import("../user-busy");
const { setArmedTool } = await import("../../drawings/drawing-tools-state");
const replay = await import("../../../data/replay");

const send = (type: string, props: object = {}) => page.dispatchEvent(Object.assign(new Event(type), props));

describe("the user is in the middle of something", () => {
  beforeEach(() => {
    shown = [];
    setArmedTool(null);
    send("pointerup");
  });

  it("while a button is held or something is dragged", () => {
    expect(userBusy("t1")).toBe(false);
    send("pointerdown");
    expect(userBusy("t1")).toBe(true);
    expect(lastUserInput()).toBeGreaterThan(0);
    send("pointerup");
    expect(userBusy("t1")).toBe(false);
    send("dragstart");
    expect(userBusy("t1")).toBe(true);
    // Its end was not seen: the pointer moves again without a button.
    send("pointermove", { buttons: 0 });
    expect(userBusy("t1")).toBe(false);
  });

  it("while a drawing tool is armed, a dialog or a menu is open", () => {
    setArmedTool("trend-line");
    expect(userBusy("t1")).toBe(true);
    setArmedTool(null);
    for (const open of ['[role="dialog"]', '[role="menu"]', ".chart-grid textarea:focus"]) {
      shown = [open];
      expect(userBusy("t1")).toBe(true);
    }
    // Typing elsewhere holds back a question only.
    shown = ["textarea:focus"];
    expect(userBusy("t1")).toBe(false);
    expect(userBusy("t1", true)).toBe(true);
  });

  it("while the tab is in Bar Replay, and that tab only", () => {
    replay.setReplayTabSource(() => "t1");
    replay.openReplay();
    expect(userBusy("t1")).toBe(true);
    expect(userBusy("t2")).toBe(false);
  });
});
