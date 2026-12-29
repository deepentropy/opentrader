/*
 * The size of the script editor panel under its chart: its height (dragged, saved), minimized (saved: the header
 * alone) and maximized (not saved: the whole chart column). Out of its chart, or beside a Script Lab chart, the editor
 * fills its place: it is never minimized and has no height of its own.
 */
import { createSignal } from "solid-js";
import { within, type ResizeStart } from "../../../components/resize-drag";
import { persisted } from "../../../data/persisted";
import type { DetachMode } from "../detached-editor";

const HEIGHT_KEY = "ot:oakscript:panelHeight";
const MINIMIZED_KEY = "ot:oakscript:panelMinimized";
/** Bottom-dock default (275px on a 994px window). */
const DEFAULT_HEIGHT = 275;
const MIN_HEIGHT = 120;
/** Keep the chart at least this tall when the editor grows or maximizes off. */
const CHART_MIN = 150;

/** Where the editor is: under the chart, beside the chart of a Script Lab tab, in a tab or a window of its own. */
export type Placement = "in-place" | "lab" | DetachMode;

/** Out of this window's chart tab: no profiler, linked to its chart. */
export const isDetached = (placement: Placement | undefined) => placement === "window" || placement === "tab";
/** Not the drawer under the chart: it fills its place, no resizer, minimize, maximize or close. */
export const fillsItsPlace = (placement: Placement | undefined) => (placement ?? "in-place") !== "in-place";

/** A switch of the panel, saved as "1" / "0". */
export const savedSwitch = (key: string) => persisted<boolean>(key, { parse: (raw) => raw === "1", format: (on) => (on ? "1" : "0"), default: false });

/** The height stored: a number of pixels the panel can have. */
export function savedHeight(raw: string): number | undefined {
  const n = Number(raw);
  return Number.isFinite(n) && n >= MIN_HEIGHT ? n : undefined;
}

/** The tallest the panel can be dragged in a chart column `columnHeight` high. */
export const maxPanelHeight = (columnHeight: number) => Math.max(MIN_HEIGHT, columnHeight - CHART_MIN);

/** The CSS height of the panel. */
export function panelHeight(s: { maximized: boolean; fills: boolean; minimized: boolean; height: number }): string {
  if (s.maximized || s.fills) return "100%";
  if (s.minimized) return "auto"; // header only
  return `${s.height}px`;
}

/** The "Open editor" choices of the More menu: back under the chart from a tab or a window, else out to a tab
 *  (and to a window in the desktop app); none where the editor cannot move. */
export function openEditorChoices(o: { canMove: boolean; detached: boolean; desktop: boolean }): ("in-place" | DetachMode)[] {
  return !o.canMove
    ? []
    : o.detached
      ? ["in-place"]
      : o.desktop
        ? ["window", "tab"]
        : ["tab"];
}

export type PanelShell = ReturnType<typeof createPanelShell>;

export function createPanelShell(fills: () => boolean) {
  const [height, setHeight] = persisted<number>(HEIGHT_KEY, {
    parse: savedHeight,
    format: (h) => String(Math.round(h)),
    default: DEFAULT_HEIGHT,
  });
  const [minimizedUnder, setMinimized] = savedSwitch(MINIMIZED_KEY);
  // Minimized is the drawer's: out of its chart the editor is never minimized.
  const minimized = () => !fills() && minimizedUnder();
  // Maximized fills the chart-pane column; not persisted (restores docked).
  const [maximized, setMaximized] = createSignal(false);
  return {
    height,
    setHeight,
    minimized,
    setMinimized,
    maximized,
    styleHeight: () => panelHeight({ maximized: maximized(), fills: fills(), minimized: minimized(), height: height() }),
    /** Where a drag of the top edge starts from; no drag while minimized or maximized. */
    resizeStart: (columnHeight: () => number): ResizeStart | null =>
      minimized() || maximized() ? null : { size: height(), clamp: within(MIN_HEIGHT, maxPanelHeight(columnHeight())) },
    /** The Minimize / Restore button: a maximized panel is no longer. */
    toggleMinimized: () => {
      setMaximized(false);
      setMinimized(!minimizedUnder());
    },
    /** The Maximize / Restore button: a minimized panel is shown again. */
    toggleMaximized: () => {
      setMinimized(false);
      setMaximized((m) => !m);
    },
  };
}
