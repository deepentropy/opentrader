import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPointerDrag, createResizeDrag, within } from "../resize-drag";

// The window and the document as plain event targets: the drags only listen on them and mark the body.
let win: EventTarget;
let doc: EventTarget & { body: { style: { cursor: string }; classList: { add: (c: string) => void; remove: (c: string) => void } } };
let bodyClasses: Set<string>;

beforeEach(() => {
  win = new EventTarget();
  bodyClasses = new Set();
  doc = Object.assign(new EventTarget(), {
    body: { style: { cursor: "" }, classList: { add: (c: string) => bodyClasses.add(c), remove: (c: string) => bodyClasses.delete(c) } },
  });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", doc);
});
afterEach(() => vi.unstubAllGlobals());

/** An event with the fields the drags read. */
const event = (type: string, fields: object = {}) => Object.assign(new Event(type), { clientX: 0, clientY: 0, button: 0, ...fields });

/** A press on a handle, with a spy on its preventDefault. */
function press(fields: object, handle: EventTarget | null = null) {
  const e = event("mousedown", fields);
  Object.defineProperty(e, "currentTarget", { value: handle });
  const prevented = vi.spyOn(e, "preventDefault");
  return { e: e as unknown as PointerEvent, prevented };
}

describe("within", () => {
  it("keeps a size between its limits, the maximum winning when they cross", () => {
    expect([50, 100, 200, 300, 400].map(within(100, 300))).toEqual([100, 100, 200, 300, 300]);
    expect(within(100, 80)(90)).toBe(80);
  });
});

describe("createResizeDrag", () => {
  it("sizes from the press, against the pointer when the direction is -1, and commits at the release", () => {
    const moves: number[] = [];
    const commits: number[] = [];
    const begin = createResizeDrag({
      axis: "x",
      direction: -1,
      cursor: "ew-resize",
      start: () => ({ size: 300 }),
      onMove: (w) => moves.push(w),
      onCommit: (w) => commits.push(w),
    });
    const { e, prevented } = press({ clientX: 500, clientY: 9 });
    begin(e);
    expect(prevented).toHaveBeenCalled();
    expect(doc.body.style.cursor).toBe("ew-resize");
    win.dispatchEvent(event("mousemove", { clientX: 450, clientY: 70 }));
    win.dispatchEvent(event("mousemove", { clientX: 520 }));
    expect(moves).toEqual([350, 280]);
    win.dispatchEvent(event("mouseup", { clientX: 440 }));
    expect(commits).toEqual([360]);
    expect(doc.body.style.cursor).toBe("");
    // The listeners are gone.
    win.dispatchEvent(event("mousemove", { clientX: 100 }));
    win.dispatchEvent(event("mouseup", { clientX: 100 }));
    expect(moves).toEqual([350, 280]);
    expect(commits).toEqual([360]);
  });

  it("follows y for a height and applies the limits made at the press", () => {
    const moves: number[] = [];
    const begin = createResizeDrag({
      axis: "y",
      direction: 1,
      start: () => ({ size: 200, clamp: within(150, 260) }),
      onMove: (h) => moves.push(h),
    });
    begin(press({ clientX: 3, clientY: 100 }).e);
    for (const clientY of [130, 300, 0]) win.dispatchEvent(event("mousemove", { clientX: 999, clientY }));
    expect(moves).toEqual([230, 260, 150]);
    // No cursor asked: the body's is left alone.
    expect(doc.body.style.cursor).toBe("");
  });

  it("leaves a press that does not resize alone", () => {
    const onMove = vi.fn();
    const begin = createResizeDrag({ axis: "x", direction: 1, cursor: "ew-resize", start: (e) => (e.button === 0 ? { size: 10 } : null), onMove });
    const { e, prevented } = press({ button: 2 });
    begin(e);
    win.dispatchEvent(event("mousemove", { clientX: 40 }));
    expect(prevented).not.toHaveBeenCalled();
    expect(onMove).not.toHaveBeenCalled();
    expect(doc.body.style.cursor).toBe("");
  });

  it("reads a direction given as a function at the press", () => {
    let sign: 1 | -1 = -1;
    const moves: number[] = [];
    const begin = createResizeDrag({ axis: "x", direction: () => sign, start: () => ({ size: 100 }), onMove: (w) => moves.push(w) });
    begin(press({ clientX: 0 }).e);
    sign = 1;
    win.dispatchEvent(event("mousemove", { clientX: 30 }));
    expect(moves).toEqual([70]);
  });

  it("hears pointer events on the document when asked", () => {
    const moves: number[] = [];
    const commits: number[] = [];
    const begin = createResizeDrag<PointerEvent>({
      axis: "x",
      direction: 1,
      events: "pointer",
      start: () => ({ size: 80 }),
      onMove: (w) => moves.push(w),
      onCommit: (w) => commits.push(w),
    });
    begin(press({ clientX: 10 }).e);
    win.dispatchEvent(event("mousemove", { clientX: 50 }));
    win.dispatchEvent(event("pointermove", { clientX: 50 }));
    expect(moves).toEqual([]);
    doc.dispatchEvent(event("pointermove", { clientX: 25 }));
    doc.dispatchEvent(event("pointerup", { clientX: 30 }));
    doc.dispatchEvent(event("pointermove", { clientX: 90 }));
    expect(moves).toEqual([95]);
    expect(commits).toEqual([100]);
  });

  it("captures the pointer on the handle, a cancelled pointer ending the drag", () => {
    const handle = Object.assign(new EventTarget(), { setPointerCapture: vi.fn() });
    const moves: number[] = [];
    const onCommit = vi.fn();
    const begin = createResizeDrag<PointerEvent>({
      axis: "x",
      direction: -1,
      cursor: "ew-resize",
      events: "captured",
      start: () => ({ size: 331 }),
      onMove: (w) => moves.push(w),
      onCommit,
    });
    begin(press({ clientX: 900, pointerId: 7 }, handle).e);
    expect(handle.setPointerCapture).toHaveBeenCalledWith(7);
    doc.dispatchEvent(event("pointermove", { clientX: 800 }));
    handle.dispatchEvent(event("pointermove", { clientX: 880 }));
    expect(moves).toEqual([351]);
    handle.dispatchEvent(event("pointercancel", { clientX: 880 }));
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(doc.body.style.cursor).toBe("");
    handle.dispatchEvent(event("pointermove", { clientX: 700 }));
    handle.dispatchEvent(event("pointerup", { clientX: 700 }));
    expect(moves).toEqual([351]);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("marks the body with a class while dragging, and stop ends the drag without committing", () => {
    const onMove = vi.fn();
    const onCommit = vi.fn();
    const begin = createResizeDrag({ axis: "x", direction: 1, bodyClass: "is-resizing", start: () => ({ size: 1 }), onMove, onCommit });
    begin.stop();
    begin(press({}).e);
    expect([...bodyClasses]).toEqual(["is-resizing"]);
    begin.stop();
    expect([...bodyClasses]).toEqual([]);
    win.dispatchEvent(event("mousemove", { clientX: 5 }));
    win.dispatchEvent(event("mouseup", { clientX: 5 }));
    expect(onMove).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe("createPointerDrag", () => {
  function setup() {
    const calls: string[] = [];
    const drag = createPointerDrag({ threshold: 4, cursor: "grabbing" });
    const begin = (x: number, y: number) =>
      drag.begin(press({ clientX: x, clientY: y }).e, {
        onStart: (ev) => calls.push(`start ${ev.clientX},${ev.clientY}`),
        onMove: (ev) => calls.push(`move ${ev.clientX},${ev.clientY}`),
        onEnd: (commit, started) => calls.push(`end ${commit ? "commit" : "cancel"}${started ? "" : " (not started)"}`),
      });
    return { calls, drag, begin };
  }

  it("starts past the threshold, then follows the pointer and commits at the release", () => {
    const { calls, begin } = setup();
    begin(10, 10);
    win.dispatchEvent(event("pointermove", { clientX: 12, clientY: 12 }));
    expect(calls).toEqual([]);
    expect(doc.body.style.cursor).toBe("");
    win.dispatchEvent(event("pointermove", { clientX: 10, clientY: 14 }));
    expect(doc.body.style.cursor).toBe("grabbing");
    win.dispatchEvent(event("pointermove", { clientX: 11, clientY: 11 }));
    win.dispatchEvent(event("pointerup"));
    expect(calls).toEqual(["start 10,14", "move 11,11", "end commit"]);
    expect(doc.body.style.cursor).toBe("");
    win.dispatchEvent(event("pointermove", { clientX: 90, clientY: 90 }));
    win.dispatchEvent(event("pointerup"));
    expect(calls).toHaveLength(3);
  });

  it("is cancelled by Escape, which goes no further", () => {
    const { calls, begin } = setup();
    const under = vi.fn();
    win.addEventListener("keydown", under);
    begin(0, 0);
    // Not yet a drag: the key is someone else's.
    win.dispatchEvent(event("keydown", { key: "Escape" }));
    expect(under).toHaveBeenCalledTimes(1);
    expect(calls).toEqual([]);
    win.dispatchEvent(event("pointermove", { clientX: 0, clientY: 30 }));
    win.dispatchEvent(event("keydown", { key: "a" }));
    expect(under).toHaveBeenCalledTimes(2);
    const escape = event("keydown", { key: "Escape" });
    const stopped = vi.spyOn(escape, "stopPropagation");
    win.dispatchEvent(escape);
    expect(stopped).toHaveBeenCalled();
    expect(calls).toEqual(["start 0,30", "end cancel"]);
    expect(doc.body.style.cursor).toBe("");
    win.dispatchEvent(event("pointerup"));
    expect(calls).toHaveLength(2);
  });

  it("ends a press that never moved far as a click", () => {
    const { calls, begin } = setup();
    begin(5, 5);
    win.dispatchEvent(event("pointermove", { clientX: 6, clientY: 6 }));
    win.dispatchEvent(event("pointerup"));
    expect(calls).toEqual(["end commit (not started)"]);
  });

  it("stop cancels the drag in progress", () => {
    const { calls, drag, begin } = setup();
    drag.stop();
    begin(0, 0);
    win.dispatchEvent(event("pointermove", { clientX: 50, clientY: 0 }));
    drag.stop();
    drag.stop();
    expect(calls).toEqual(["start 50,0", "end cancel"]);
  });
});
