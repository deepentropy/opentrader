/*
 * A line plot's row in the Style tab's draft of the study Settings dialog: what it holds, the palette entries of a
 * plot coloured per point, the line width a row starts with and the plot types that have a line style.
 */
import type { PlotConfig } from "lightweight-charts-indicators";
import type { PlotLineStyle } from "../indicators/study-drawing";
import type { PlotPalette } from "../indicators/volume";

/** Materialised per-plot style row in the draft (always fully populated). */
export type StyleRow = { color: string; lineWidth: number; lineStyle: PlotLineStyle; visible: boolean; plotType: string; priceLine: boolean; palette?: string[] };
/** Palette entries of a plot coloured per point (PlotPalette): named entries, or a plain colour list named
 *  "Color 0", "Color 1", ... as the reference names them. */
export const paletteOf = (p: PlotConfig): { name: string; color: string }[] | undefined => {
  const pal = (p as PlotConfig & PlotPalette).palette;
  return pal?.map((c, i) => (typeof c === "string" ? { name: `Color ${i}`, color: c } : c));
};

/** Clamp a registry line width into the 1-4 range the renderer draws. */
export function seedWidth(w: number | undefined): number {
  return w && w >= 1 && w <= 4 ? w : 1;
}

/** Line styles in the order of the colour control's index (0 solid, 1 dashed, 2 dotted). */
export const LINE_STYLES: readonly PlotLineStyle[] = ["solid", "dashed", "dotted"];

/** Plot types drawn without a continuous line: a line style would change nothing. */
const PLOT_TYPES_WITHOUT_LINE = new Set(["histogram", "columns", "cross", "circles"]);

/** Whether the line of a plot type can be solid, dashed or dotted. */
export function hasLineStyle(plotType: string): boolean {
  return !PLOT_TYPES_WITHOUT_LINE.has(plotType);
}
