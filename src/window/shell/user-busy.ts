/*
 * True while the user is in the middle of something the charts must not change under: a press or a drag, a drawing being
 * placed or its text typed, an open dialog or menu, Bar Replay. What wants to change a chart by itself (a layout saved
 * elsewhere, saved-layouts.ts) waits for the end of it.
 */
import { replayOfTab } from "../../data/replay";
import { armedTool } from "../drawings/drawing-tools-state";

let pressed = false;
/** When the user last pressed a key or a button in this window (epoch ms). */
let lastInput = 0;
export const lastUserInput = () => lastInput;

if (typeof window !== "undefined") {
  const on = (type: string, fn: (e: Event) => void) => window.addEventListener?.(type, fn, { capture: true, passive: true });
  on("pointerdown", () => { pressed = true; lastInput = Date.now(); });
  on("keydown", () => { lastInput = Date.now(); });
  // A native drag takes the pointer over (pointercancel) and ends with dragend.
  on("dragstart", () => { pressed = true; });
  for (const type of ["pointerup", "dragend", "drop"]) on(type, () => { pressed = false; });
  // The release was not seen (outside the window, the dragged element gone).
  on("pointermove", (e) => { if (!(e as PointerEvent).buttons) pressed = false; });
}

const OPEN = '[role="dialog"], [role="menu"]';
const TYPED_IN_CHART = ".chart-grid input:focus, .chart-grid textarea:focus";
const TYPED = 'input:focus, textarea:focus, [contenteditable="true"]:focus';

/** `question`: about to open a dialog, which would take the keys the user is typing anywhere in the window. */
export function userBusy(tabId: string, question = false): boolean {
  if (pressed || armedTool() !== null || replayOfTab(tabId).enabled()) return true;
  return typeof document !== "undefined" && document.querySelector(`${OPEN}, ${question ? TYPED : TYPED_IN_CHART}`) !== null;
}
