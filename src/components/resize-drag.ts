/*
 * Drags that start with a press on a handle: resizing a panel or a column by its edge (createResizeDrag) and
 * picking an item up to move it (createPointerDrag). Each panel had its own copy of the same steps: follow the
 * pointer, show a cursor on the whole page meanwhile, take the listeners away at the release.
 *
 * A resize handle that keeps its side (a panel's edge) gives a fixed `direction`; one inside a component gives
 * `inlineSign()` so that it follows the reading direction (./reading-direction).
 */

/** What a resize needs from the press. */
export type ResizeStart = {
  /** The size when the press lands, px. */
  size: number;
  /** Keeps a dragged size inside the limits: made at the press, so it holds what is measured once (the room
   *  beside the panel) and may read at each move what can change. */
  clamp?: (size: number) => number;
};

export type ResizeDragOptions<E extends MouseEvent> = {
  /** The pointer coordinate that sizes: x for a width, y for a height. */
  axis: "x" | "y";
  /** 1: the size grows as the pointer goes right or down; -1: left or up. A function is read at the press. */
  direction: 1 | -1 | (() => 1 | -1);
  /** Cursor of the whole page while dragging. */
  cursor?: string;
  /** Class on the body while dragging, for a cursor given by the styles. */
  bodyClass?: string;
  /** Where the moves and the release are heard: "mouse" (default) mouse events on the window; "pointer" pointer
   *  events on the document; "captured" the handle captures the pointer and hears it itself, a cancelled pointer
   *  ending the drag as a release does. */
  events?: "mouse" | "pointer" | "captured";
  /** The press: the size dragged from, or nothing when this press does not resize (another button, a collapsed
   *  panel); the press is then left alone. */
  start: (e: E) => ResizeStart | null | undefined;
  /** The size under the pointer, at each move. */
  onMove: (size: number, ev: E) => void;
  /** The size at the release, once the listeners and the cursor are gone. */
  onCommit?: (size: number, ev: E) => void;
};

/** The press handler of a resize handle; `stop` ends a drag in progress without committing it. */
export type ResizeDrag<E extends MouseEvent> = ((e: E) => void) & { stop: () => void };

export function createResizeDrag<E extends MouseEvent = MouseEvent>(opts: ResizeDragOptions<E>): ResizeDrag<E> {
  let stop: (() => void) | null = null;
  const begin = (e: E) => {
    const from = opts.start(e);
    if (!from) return;
    e.preventDefault();
    const at = (ev: MouseEvent) => (opts.axis === "x" ? ev.clientX : ev.clientY);
    const origin = at(e);
    const sign = typeof opts.direction === "function" ? opts.direction() : opts.direction;
    const sizeAt = (ev: MouseEvent) => {
      const size = from.size + sign * (at(ev) - origin);
      return from.clamp ? from.clamp(size) : size;
    };
    const onMove = (ev: Event) => opts.onMove(sizeAt(ev as E), ev as E);
    const onUp = (ev: Event) => {
      end();
      opts.onCommit?.(sizeAt(ev as E), ev as E);
    };
    const events = opts.events ?? "mouse";
    const handle = e.currentTarget as HTMLElement;
    const target: EventTarget = events === "captured" ? handle : events === "pointer" ? document : window;
    const names = events === "mouse" ? ["mousemove", "mouseup"] : ["pointermove", "pointerup"];
    if (events === "captured") {
      handle.setPointerCapture((e as MouseEvent as PointerEvent).pointerId);
      names.push("pointercancel");
    }
    const [move, ...ups] = names;
    const end = () => {
      target.removeEventListener(move, onMove);
      for (const name of ups) target.removeEventListener(name, onUp);
      if (opts.cursor !== undefined) document.body.style.cursor = "";
      if (opts.bodyClass) document.body.classList.remove(opts.bodyClass);
      if (stop === end) stop = null;
    };
    stop = end;
    if (opts.cursor !== undefined) document.body.style.cursor = opts.cursor;
    if (opts.bodyClass) document.body.classList.add(opts.bodyClass);
    target.addEventListener(move, onMove);
    for (const name of ups) target.addEventListener(name, onUp);
  };
  return Object.assign(begin, { stop: () => stop?.() });
}

/** `min` ≤ size ≤ `max`, the maximum winning when the two cross (a panel with no room left). */
export const within = (min: number, max: number) => (size: number) => Math.min(max, Math.max(min, size));

export type PointerDragOptions = {
  /** How far the pointer travels before the press becomes a drag, px: under it, the press stays a click. */
  threshold: number;
  /** Cursor of the whole page once the drag has started. */
  cursor?: string;
};

/** What one press does once it becomes a drag. */
export type PointerDragSteps = {
  /** The move that crosses the threshold. */
  onStart: (ev: PointerEvent) => void;
  /** Each later move. */
  onMove: (ev: PointerEvent) => void;
  /** The end: `commit` at the release, not on Escape or when stopped; `started` false when the press never
   *  became a drag. */
  onEnd: (commit: boolean, started: boolean) => void;
};

/**
 * A press that becomes a drag past a threshold and that Escape cancels (the key is then kept from what is under
 * the drag). `begin` at each press, with that press's steps; `stop` cancels the drag in progress.
 */
export function createPointerDrag(opts: PointerDragOptions): { begin: (e: PointerEvent, steps: PointerDragSteps) => void; stop: () => void } {
  let stop: (() => void) | null = null;
  const begin = (e: PointerEvent, steps: PointerDragSteps) => {
    const x0 = e.clientX;
    const y0 = e.clientY;
    let started = false;
    const onMove = (ev: PointerEvent) => {
      if (started) return steps.onMove(ev);
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < opts.threshold) return;
      started = true;
      if (opts.cursor !== undefined) document.body.style.cursor = opts.cursor;
      steps.onStart(ev);
    };
    const finish = (commit: boolean) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("keydown", onKey, true);
      stop = null;
      if (started && opts.cursor !== undefined) document.body.style.cursor = "";
      steps.onEnd(commit, started);
    };
    const onUp = () => finish(true);
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !started) return;
      ev.stopPropagation();
      finish(false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("keydown", onKey, true);
    stop = () => finish(false);
  };
  return { begin, stop: () => stop?.() };
}
