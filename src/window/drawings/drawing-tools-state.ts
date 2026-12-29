/*
 * Drawing tool state of the window, set from the left drawing toolbar: the
 * armed tool and glyph, the Cursor group's interaction mode, the drawing sync
 * scope, the magnet and "stay in drawing mode" toggles, the Hide / Lock modes
 * and the locked-drawings removal choices. Module-level signals (one App per
 * window); the persisted ones follow other windows' writes through kv.
 */
import { createSignal } from "solid-js";
import * as kv from "../../data/kv";
import { oneOf, persisted } from "../../data/persisted";
import type { CursorMode } from "../../data/drawing-toolbar";
import type { ObjectsMode, SyncMode } from "./DrawingToolbar";

const [armedTool, setArmedTool] = createSignal<string | null>(null);
// Chart interaction mode set by the Cursor group (cross / dot / arrow /
// eraser / demonstration). Shared with the chart host + overlay. The last
// pointer (cross, dot or arrow) is a saved preference the app starts with;
// the eraser and the demonstration pointer are not kept (reference rule).
const SAVED_CURSORS: readonly CursorMode[] = ["cross", "dot", "arrow"];
const [cursorMode, setCursorModeRaw] = createSignal<CursorMode>(
  ((): CursorMode => {
    const v = kv.getItem("ot:cursor-mode") as CursorMode | null;
    return v && SAVED_CURSORS.includes(v) ? v : "cross";
  })(),
);
const setCursorMode = (m: CursorMode): void => {
  setCursorModeRaw(m);
  if (SAVED_CURSORS.includes(m)) kv.setItem("ot:cursor-mode", m);
};
// Glyph staged by the FontIconPicker, consumed when a `font-icon` is placed.
const [armedGlyph, setArmedGlyph] = createSignal<string>("");
export { armedTool, setArmedTool, cursorMode, setCursorMode, armedGlyph, setArmedGlyph };

// ── Drawing sync scope ───────────────────────────────────────────────────
// Drawing-sync scope (drawingSyncMode button), persisted so the toolbar
// dropdown and the store key agree. Default "global" = the out-of-box
// behaviour. Live cross-window sync of the choice itself.
const [syncMode, setSyncMode] = persisted<SyncMode>("ot:drawing-sync", {
  parse: oneOf("none", "layout", "global"),
  format: String,
  default: "global",
  sync: true,
});
export { syncMode, setSyncMode };

// ── Magnet + stay in drawing mode ────────────────────────────────────────
// Bottom-rail toggles for the drawing toolbar. Both are saved preferences, like
// the magnet's sub-options (the reference keeps them in its drawing defaults).
/** A switch saved as "true" / "false": anything else is off. */
const savedSwitch = (key: string) => persisted<boolean>(key, { parse: (raw) => raw === "true", format: String, default: false, sync: true });
const [magnetOn, setMagnetOn] = savedSwitch("ot:magnet-on");
export { magnetOn, setMagnetOn };
// Magnet strength + "snap to indicator" — the split-control sub-options.
const [magnetMode, setMagnetMode] = persisted<"weak" | "strong">("ot:magnet-mode", {
  parse: (raw) => (raw === "strong" ? "strong" : "weak"),
  format: String,
  default: "weak",
  sync: true,
});
export { magnetMode, setMagnetMode };
const [magnetSnapsToIndicators, setMagnetSnapsToIndicators] = savedSwitch("ot:magnet-snap-indicators");
export { magnetSnapsToIndicators, setMagnetSnapsToIndicators };
const [stayMode, setStayMode] = savedSwitch("ot:stay-in-drawing-mode");
export { stayMode, setStayMode };

// ── Hide / Lock ──────────────────────────────────────────────────────────
// Lock-all / Hide-all are PERSISTENT toggle modes: they stay on even with
// zero drawings and auto-apply to drawings placed later (see the drawing
// store's addDrawingToSymbol), so the buttons are always meaningful to
// click. The mode signals — not a derived "every drawing has the flag" read —
// drive the buttons' active visual. `indicatorsHidden` mirrors this for
// studies.
const [lockDrawingsMode, setLockDrawingsMode] = createSignal(false);
const [hideDrawingsMode, setHideDrawingsMode] = createSignal(false);
const [indicatorsHidden, setIndicatorsHidden] = createSignal(false);
/** Lock indicators: studies cannot be dragged on the chart. */
const [indicatorsLocked, setIndicatorsLocked] = createSignal(false);
export {
  lockDrawingsMode,
  setLockDrawingsMode,
  hideDrawingsMode,
  setHideDrawingsMode,
  indicatorsHidden,
  setIndicatorsHidden,
  indicatorsLocked,
  setIndicatorsLocked,
};
// Each button keeps one mode (drawings, indicators or all; saved); see the
// drawing store's toggleHide / toggleLock.
const savedMode = (key: string, def: ObjectsMode) =>
  persisted<ObjectsMode>(key, { parse: oneOf("drawings", "indicators", "all"), format: String, default: def, sync: true });
const [hideMode, setHideMode] = savedMode("ot:hide-mode", "drawings");
const [lockMode, setLockMode] = savedMode("ot:lock-mode", "all");
export { hideMode, setHideMode, lockMode, setLockMode };

// ── Removal of locked drawings ───────────────────────────────────────────
// Locked drawings in a removal (reference rules): a confirm asks whether
// to remove them too ("Don't show again" stores the answer of the next
// click); with "Always remove locked drawings" (Remove options switch) or a
// stored answer, no question. Kept locked drawings stay; the rest goes.
/** A choice saved as "1" / "0". */
const savedChoice = (key: string) =>
  persisted<boolean>(key, { parse: (raw) => raw === "1", format: (v) => (v ? "1" : "0"), default: false, sync: true });
const [alwaysRemoveLocked, storeAlwaysRemoveLocked] = savedChoice("ot:delete-locked-drawings");
const [lockedNoConfirm, storeLockedNoConfirm] = savedChoice("ot:delete-locked-no-confirm");
export { alwaysRemoveLocked, lockedNoConfirm, storeAlwaysRemoveLocked, storeLockedNoConfirm };
/** Remove options switch: on also stops the question. */
export function toggleAlwaysRemoveLocked(): void {
  const next = !alwaysRemoveLocked();
  storeAlwaysRemoveLocked(next);
  if (next) storeLockedNoConfirm(true);
}
