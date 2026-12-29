/*
 * The chart the user focused last, as the tools reach it: what App hands them, its pane and tab, adding a study to it,
 * the waits for what the chart does on its next frames and the rounding of the values read on it.
 */
import type { AppTabs } from "../window/shell/app-tabs";
import type { DrawingStore } from "../window/drawings/drawing-store";
import type { createChartEdits } from "../window/shell/chart-edits";
import { AgentError } from "./mcp";
import type { LayoutHost } from "./layout-tools";

/** What App hands the tools. */
export type AgentHost = {
  tabs: Pick<AppTabs, "activeTab" | "activePaneState" | "tabs" | "activateTab">;
  edits: Pick<ReturnType<typeof createChartEdits>, "addIndicator" | "removeIndicatorFromPane" | "patchStudyInputs">;
  drawings: Pick<DrawingStore, "drawingKeyFor" | "drawingsFor" | "addDrawingToSymbol" | "updateDrawingForSymbol" | "removeDrawingForSymbol">;
  setSymbol: (symbol: string) => void;
  setInterval: (interval: string) => void;
  layouts: LayoutHost["layouts"];
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `get()` once it gives a value, else null after `ms`. */
export async function waitFor<T>(get: () => T | null | undefined, ms: number): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) {
    const v = get();
    if (v !== null && v !== undefined) return v;
    if (Date.now() >= end) return null;
    await sleep(100);
  }
}

/** Rounds to 6 significant digits (enough to read, a third of the tokens). */
export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Number(v.toPrecision(6)) : null);

/** The focused pane and tab of `host`, the key its drawings are kept under, and adding a study to it. */
export function focusedChart(host: AgentHost) {
  const pane = () => host.tabs.activePaneState();
  const tab = () => host.tabs.activeTab();
  const drawingKey = () => host.drawings.drawingKeyFor(pane(), tab().id);

  /** Add a study type to the focused chart and give its instance id. */
  function addStudy(typeId: string): string {
    // Added at once: an agent sets the inputs itself (no confirm points or dialog).
    const added = host.edits.addIndicator(typeId, undefined, { confirm: false });
    if (!added) throw new AgentError(`"${typeId}" was not added. Call list_indicators for the ids.`);
    return added;
  }

  return { pane, tab, drawingKey, addStudy };
}
