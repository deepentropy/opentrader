/*
 * Popover plumbing shared by menus, selects and colour panels: placing the popover next to its anchor (or at a
 * point) fitted into the window, and closing it on a press outside or on Escape.
 *
 * Call `createPopover` while the popover component is set up and put the returned ref on the popover element. A
 * press on the anchor element is left to the anchor, so a trigger button keeps toggling its popover.
 */
import { onCleanup, onMount } from "solid-js";
import { fitToWindow } from "./menu-fit";
import { endEdge, startEdge } from "./reading-direction";

/** A point is the popover's start corner (`endX` / `endY`: its end / bottom edge, a menu opened toward the start
 *  side or above it). Start and end follow the reading direction (fitToWindow). */
export type PopoverPoint = { x: number; y: number; endX?: boolean; endY?: boolean };

export type PopoverPlacement = {
  /** Under the anchor (default) or above it. */
  side?: "below" | "above";
  /** Start edges aligned (default) or end edges: left or right, right or left right to left. */
  align?: "start" | "end";
  /** Space between the anchor and the popover, px. */
  gap?: number;
};

export type PopoverOptions = {
  onClose: () => void;
  /** How to place the popover against an anchor element; a point anchor is placed as given. Either way it is
   *  fitted into the window. `false`: the caller places it. */
  placement?: PopoverPlacement | false;
  /** More elements whose presses do not close the popover (a nested panel in its own portal). */
  inside?: () => readonly (Node | null | undefined)[];
  /** Presses on elements matching this selector do not close it either. */
  insideSelector?: string;
  /** Nor do presses inside this box of the window: an anchor that is not an element (a marker drawn on a chart,
   *  which toggles its popover itself). */
  insideBox?: () => Box | null | undefined;
  /** The press that closes: `pointerdown` (default) or `mousedown` (menus whose rows act on mouse down); `none`
   *  when the presses are someone else's (a backdrop under the popover closes it). */
  press?: "pointerdown" | "mousedown" | "none";
  /** Where the press and Escape are heard. Default: the press on the document and Escape on the window, both in
   *  the capture phase (before a dialog under the popover). In the bubble phase, a press that something stops on
   *  its way up (a panel keeping its own presses) leaves the popover open. */
  on?: { target: "window" | "document"; capture: boolean };
  /** Where Escape is heard when it differs from the press (a menu closing after the chart's own Escape). */
  keys?: { target: "window" | "document"; capture: boolean };
  /** Escape: "stop" (default) closes and keeps the key from the dialog under the popover, "pass" closes and lets
   *  it go on, "mark" closes and lets it go on marked as handled (default prevented: a panel under the popover
   *  then keeps its overlay), "none" leaves Escape alone. */
  escape?: "stop" | "pass" | "mark" | "none";
  /** Listen only while this is true (a popover kept mounted and shown by a flag). */
  active?: () => boolean;
};

type Box = { left: number; right: number; top: number; bottom: number };

/** A point of the window is inside a box, its edges included. */
export function inBox(x: number, y: number, box: Box): boolean {
  return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

/** Where a popover goes against an anchor rectangle, before it is fitted into the window. */
export function anchorPoint(r: Box, p: PopoverPlacement = {}): PopoverPoint {
  const gap = p.gap ?? 0;
  const end = p.align === "end";
  const above = p.side === "above";
  return { x: end ? endEdge(r) : startEdge(r), y: above ? r.top - gap : r.bottom + gap, endX: end, endY: above };
}

/** The side a popover `height` px tall goes on against an anchor rectangle: the side asked for, or the other one
 *  when it does not fit there and the other side has more room (a menu asked above a button near the window top). */
export function fittedSide(
  r: { top: number; bottom: number },
  p: PopoverPlacement,
  height: number,
  windowHeight: number,
): "below" | "above" {
  const gap = p.gap ?? 0;
  const side = p.side ?? "below";
  const above = r.top - gap;
  const below = windowHeight - r.bottom - gap;
  const [room, other] = side === "above" ? [above, below] : [below, above];
  if (height <= room || other <= room) return side;
  return side === "above" ? "below" : "above";
}

/** Wires a popover; returns the ref for the popover element. */
export function createPopover(
  anchor: (() => Element | PopoverPoint | null | undefined) | undefined,
  opts: PopoverOptions,
): (el: HTMLElement) => void {
  let el: HTMLElement | undefined;
  const anchorEl = () => {
    const a = anchor?.();
    return a instanceof Element ? a : undefined;
  };

  const place = () => {
    if (!el || opts.placement === false) return;
    const a = anchor?.();
    if (!a) return;
    let p: PopoverPoint;
    if (a instanceof Element) {
      const r = a.getBoundingClientRect();
      const placement = opts.placement ?? {};
      const side = fittedSide(r, placement, el.getBoundingClientRect().height, document.documentElement.clientHeight);
      p = anchorPoint(r, { ...placement, side });
    } else p = a;
    fitToWindow(el, p.x, p.y, p.endX, p.endY);
  };

  const onPress = (e: Event) => {
    if (opts.active && !opts.active()) return;
    const t = e.target as Node;
    if (el?.contains(t) || anchorEl()?.contains(t)) return;
    if (opts.inside?.().some((n) => n?.contains(t))) return;
    if (opts.insideSelector && (t as Element).closest?.(opts.insideSelector)) return;
    const box = opts.insideBox?.();
    if (box && inBox((e as MouseEvent).clientX, (e as MouseEvent).clientY, box)) return;
    opts.onClose();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || opts.escape === "none") return;
    if (opts.active && !opts.active()) return;
    if (opts.escape === "mark") e.preventDefault();
    else if (opts.escape !== "pass") e.stopPropagation();
    opts.onClose();
  };

  onMount(() => {
    // Placed once the element is in the document (a portal inserts it during the same render).
    queueMicrotask(place);
    const press = opts.press ?? "pointerdown";
    const capture = opts.on?.capture ?? true;
    const pressTarget = opts.on?.target === "window" ? window : document;
    const keyTarget = (opts.keys ?? opts.on)?.target === "document" ? document : window;
    const keyCapture = opts.keys?.capture ?? capture;
    if (press !== "none") pressTarget.addEventListener(press, onPress, capture);
    keyTarget.addEventListener("keydown", onKey as EventListener, keyCapture);
    onCleanup(() => {
      if (press !== "none") pressTarget.removeEventListener(press, onPress, capture);
      keyTarget.removeEventListener("keydown", onKey as EventListener, keyCapture);
    });
  });

  return (node: HTMLElement) => { el = node; };
}
