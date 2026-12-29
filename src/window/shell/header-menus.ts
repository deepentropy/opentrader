/*
 * The header's dropdowns as the window fills them: each menu's rows when they come from live state (otherwise the
 * registry entry, window/header/header-menus/registry.ts), the row shown as the current choice, and what picking a
 * row does. The open menu itself is app-dialogs' (`openMenu`). Built once by App.
 */
import { emitAppEvent } from "../../data/app-events";
import { requestShare } from "../../data/community/share";
import { buildFavoriteIndicatorsMenu } from "../../data/indicator-favorites";
import { APPLY_TEMPLATE_PREFIX, buildIndicatorTemplatesMenu, SAVE_TEMPLATE_ROW_ID } from "../../data/indicator-template-store";
import { buildSaveLoadMenu, layoutAutosave } from "../../data/layout-store";
import { CHART_TYPE_IDS, type ChartTypeId } from "../chart/chart-types";
import { buildIntervalMenu } from "../chart/custom-intervals";
import { layoutFromVariantId, variantIdForLayout } from "../chart/layouts";
import { HEADER_MENUS, type HeaderMenuDef } from "../header/header-menus/registry";
import { openMenu, setTemplateNameDialogOpen } from "./app-dialogs";
import type { AppTabs } from "./app-tabs";
import type { ChartEdits } from "./chart-edits";
import type { ChartTools } from "./pane-changes";
import type { SavedLayouts } from "./saved-layouts";

export type HeaderMenuDeps = {
  tabs: Pick<AppTabs, "activeTab">;
  chart: Pick<ChartTools, "interval" | "setInterval" | "chartType" | "setChartType" | "layout" | "setLayout">;
  layouts: Pick<SavedLayouts, "layoutDirty" | "summaryOfLayout" | "onManageLayoutsSelect">;
  edits: Pick<ChartEdits, "addIndicator" | "applyIndicatorTemplate">;
  /** An embedded chart (#338) has no community to share to. */
  embedded: boolean;
};

/** A menu without its community rows (an embedded chart's snapshot menu); a section left empty goes. */
export function withoutCommunityRows(def: HeaderMenuDef): HeaderMenuDef {
  return { ...def, sections: def.sections.map((s) => ({ ...s, items: s.items.filter((i) => !i.id.includes("community")) })).filter((s) => s.items.length) };
}

export function createHeaderMenus(d: HeaderMenuDeps) {
  /** Snapshot menu rows (the link and tweet rows are cloud actions, not offered). "Open in new tab" opens the PNG
   *  in the OS default viewer (temp file via the open_snapshot command). */
  const snapshotRows: Record<string, () => void> = {
    "save-chart-image": () => emitAppEvent("chart-snapshot", { action: "download" }),
    "copy-chart-image": () => emitAppEvent("chart-snapshot", { action: "copy" }),
    "open-image-in-new-tab": () => emitAppEvent("chart-snapshot", { action: "open" }),
    "share-to-community": () => requestShare({ attach: true }),
    "snapshot-to-community": () => requestShare({ snapshotOnly: true }),
  };

  /** Each header dropdown in one place: its rows when they come from live state (otherwise the registry entry), the
   *  row shown as the current choice, and what picking a row does. A menu missing here only shows its rows. */
  const headerMenus: Record<string, { build?: () => HeaderMenuDef; selected?: () => string | undefined; onSelect?: (rowId: string) => void }> = {
    "chart-interval": { build: buildIntervalMenu, selected: d.chart.interval, onSelect: d.chart.setInterval },
    candles: {
      selected: d.chart.chartType,
      onSelect: (rowId) => {
        if (CHART_TYPE_IDS.has(rowId as ChartTypeId)) d.chart.setChartType(rowId as ChartTypeId);
      },
    },
    "layout-setup": { selected: () => variantIdForLayout(d.chart.layout()), onSelect: (rowId) => d.chart.setLayout(layoutFromVariantId(rowId)) },
    "save-load-menu": {
      // Built from the live autosave state and the saved-layouts list.
      build: () =>
        buildSaveLoadMenu({
          activeId: d.tabs.activeTab().savedLayoutId,
          autosave: layoutAutosave(),
          dirty: d.layouts.layoutDirty(),
          summaryOf: d.layouts.summaryOfLayout,
        }),
      onSelect: (rowId) => d.layouts.onManageLayoutsSelect(rowId),
    },
    "take-a-snapshot": {
      build: d.embedded ? () => withoutCommunityRows(HEADER_MENUS["take-a-snapshot"]) : undefined,
      onSelect: (rowId) => snapshotRows[rowId]?.(),
    },
    // A favourite row adds that study to the focused pane (one more instance when it is already on the chart).
    "show-favorite-indicators": { build: buildFavoriteIndicatorsMenu, onSelect: (rowId) => d.edits.addIndicator(rowId) },
    "indicator-templates": {
      build: buildIndicatorTemplatesMenu,
      onSelect: (rowId) => {
        if (rowId === SAVE_TEMPLATE_ROW_ID) setTemplateNameDialogOpen(true);
        else if (rowId.startsWith(APPLY_TEMPLATE_PREFIX)) d.edits.applyIndicatorTemplate(rowId.slice(APPLY_TEMPLATE_PREFIX.length));
      },
    },
  };

  return {
    /** Rows of the open dropdown. */
    openDef(): HeaderMenuDef | undefined {
      const id = openMenu();
      if (!id) return undefined;
      return headerMenus[id]?.build?.() ?? HEADER_MENUS[id];
    },
    /** The open dropdown's row shown as the current choice. */
    selectedRow(): string | undefined {
      const id = openMenu();
      return id ? headerMenus[id]?.selected?.() : undefined;
    },
    /** A row of the open dropdown, picked. */
    select(rowId: string): void {
      const id = openMenu();
      if (id) headerMenus[id]?.onSelect?.(rowId);
    },
  };
}
