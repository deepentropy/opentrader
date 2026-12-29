import { translateWith } from "../../i18n/translator";
/*
 * Shell requests from the charts and the panels (app events): open the Chart
 * settings / Indicators / alert dialog or a right-rail page, chart templates
 * (save as, apply, remove), clear the indicators, the price-scale menu's
 * settings rows, the session and the time zone, installed on mount; a symbol's
 * info dialog and a script's source in the editor, listened to from the
 * window's creation (app-hosts.ts installs both).
 */
import { onAppEvent } from "../../data/app-events";
import type { SessionId } from "../../data/datafeed";
import { findTimezone } from "../../data/timezones";
import { setTimezone } from "../../data/chart-timezone";
import { showConfirm, showRename } from "../../components/Dialogs";
import { chartTemplateDraft, chartTemplates, removeChartTemplate, saveChartTemplate } from "../header/chart-templates";
import { patchDraftScales, saveChartSettingsDefaults, SETTINGS_FINGERPRINT, SETTINGS_REV, type Draft } from "../header/chart-settings";
import type { AppTabs } from "./app-tabs";
import {
  oakPanelOpen,
  setActiveRailTab,
  setAlertDialog,
  setIndicatorsDialogOpen,
  setIndicatorsParent,
  setOakPanelOpen,
  setSettingsDialogOpen,
  setSettingsDialogTab,
  setSymbolInfoFor,
} from "./app-dialogs";
import * as oakScripts from "../../data/oakscript-store";
import { OAKSCRIPT_OPEN_EVENT } from "../chart/indicators/user-scripts";
import { alertStore, isScreenRule } from "../../data/alert-store";
import { openScreenAlertDialog } from "../alerts/screen-alert-dialog";

export type RequestActions = {
  tabs: Pick<AppTabs, "activePaneState" | "patchActivePane">;
  /** The active chart's Chart Settings as a draft. */
  activeSettingsDraft: () => Draft;
  commitChartSettings: (draft: Draft, scope: "active" | "all") => void;
  removeAllIndicators: () => void;
  setSession: (id: SessionId) => void;
};

/** Listen to the requests. Returns the disposer. */
export function installAppRequests(a: RequestActions): () => void {
  const { activePaneState, patchActivePane } = a.tabs;
  const offs = [
    // Window events from the chart right-click menu (ChartContextMenu).
    onAppEvent("chart-open-settings", (d) => {
      setSettingsDialogTab(d?.tab);
      setSettingsDialogOpen(true);
    }),
    // Chart menu "Chart template": "Save as…" saves the active chart's
    // settings as a chart template ("Save template as" name dialog, the
    // Settings dialog Template menu's); a template row applies it to the
    // active chart; its trash removes it (confirmation).
    onAppEvent("chart-save-template", () =>
      showRename({
        title: "Save template as",
        label: "Template name:",
        maxLength: 128,
        names: chartTemplates().map((t) => t.name),
        replaceText: (n) => `Template '${n}' already exists. Do you really want to replace it?`,
        onSave: (name) => saveChartTemplate(name, a.activeSettingsDraft()),
      }),
    ),
    onAppEvent("chart-apply-template", (d) => {
      const name = d?.name;
      const t = chartTemplates().find((x) => x.name === name);
      const draft = t ? chartTemplateDraft(t) : undefined;
      if (draft) a.commitChartSettings(draft, "active");
    }),
    onAppEvent("chart-remove-template", (d) => {
      const name = d?.name;
      if (!name) return;
      showConfirm({ text: translateWith("Do you really want to delete Chart Template '{0}' ?", name), onConfirm: () => removeChartTemplate(name) });
    }),
    onAppEvent("chart-clear-indicators", () => a.removeAllIndicators()),
    onAppEvent("chart-open-panel", (d) => {
      const id = d?.id;
      if (id) setActiveRailTab(id);
    }),
    // Chart context-menu "Add alert", AlertsPanel "edit", header "Create alert".
    onAppEvent("chart-open-alert-dialog", (detail) => {
      const d = detail ?? {};
      // An alert on a stock screen has its own dialog (it is made from the screener).
      const rule = d.editId ? alertStore.rules().find((r) => r.id === d.editId) : undefined;
      if (rule && isScreenRule(rule)) {
        openScreenAlertDialog({ editId: rule.id });
        return;
      }
      setAlertDialog({ editId: d.editId, symbol: d.symbol, price: d.price, indicatorId: d.indicatorId, compareSymbol: d.compareSymbol, drawingId: d.drawingId });
    }),
    // Price-scale context menu (right-click on the price axis): checkable
    // Labels/Lines rows + "Move scale" fold into the focused pane's Settings
    // draft (same rows the dialog edits); Session radios reuse setSession.
    onAppEvent("chart-patch-scale-settings", (d) => {
      const patch = d?.patch;
      if (!patch) return;
      const settings = patchDraftScales(activePaneState().settings, patch);
      patchActivePane({ settings, settingsFp: SETTINGS_FINGERPRINT, settingsRev: SETTINGS_REV });
      // Price-scale menu edits are chart setting edits too (saved as the
      // defaults of new charts).
      saveChartSettingsDefaults(settings);
    }),
    onAppEvent("chart-set-session", (d) => {
      const id = d?.id;
      if (id === "RTH" || id === "ETH") a.setSession(id);
    }),
    // Time-axis menu → "Time zone" row: the app-wide display timezone (same
    // signal as the bottom-bar timezone menu).
    onAppEvent("chart-set-timezone", (d) => {
      const tz = d?.label ? findTimezone(d.label) : undefined;
      if (tz) setTimezone({ label: tz.label, iana: tz.iana });
    }),
    // Legend series More → "Add indicator/strategy on …".
    // Study / compared symbol More → "Add indicator/strategy on …": the dialog adds studies calculated on it.
    onAppEvent("chart-open-indicators", (d) => {
      setIndicatorsParent(d?.parent ?? null);
      setIndicatorsDialogOpen(true);
    }),
  ];
  return () => offs.forEach((off) => off());
}

/** Listen to the two requests taken from the window's creation, before its mount. Returns the disposer. */
export function installOpenRequests(): () => void {
  const offs = [
    // Main series / compared symbol menu "Symbol info…".
    onAppEvent("chart-open-symbol-info", (d) => {
      if (d?.symbol) setSymbolInfoFor(d.symbol);
    }),
    // Legend "Source code": the script becomes the editor's current one and the
    // panel opens (an open panel switches to it itself).
    onAppEvent(OAKSCRIPT_OPEN_EVENT, (d) => {
      const id = d?.scriptId;
      if (!id) return;
      oakScripts.setCurrentScriptId(id);
      if (!oakPanelOpen()) setOakPanelOpen(true);
    }),
  ];
  return () => offs.forEach((off) => off());
}
