/*
 * Drawing-panel visibility — the "Drawings panel" toggle in the profile/main
 * menu shows or hides the left vertical drawing toolbar. Module-level Solid
 * signal + kv persistence (mirrors layout-sync), so the ProfileMenu
 * toggle and App's toolbar render read the same state without prop-threading.
 */
import { persistedFlag } from "./persisted";

// Visible until switched off, in every window.
const [drawingPanelVisible, save] = persistedFlag("ot:drawing-panel-visible", true, { sync: true });

export { drawingPanelVisible };

export function setDrawingPanelVisible(visible: boolean): void {
  save(visible);
}

export function toggleDrawingPanel(): void {
  setDrawingPanelVisible(!drawingPanelVisible());
}
