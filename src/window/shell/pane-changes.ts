/*
 * The chart tools: what the window reads of the chart in focus (symbol, interval, chart type, session, layout) and
 * what happens when one of them changes: the Sync in layout toggles, the colour-linked tabs, the undo step, the
 * picks of the symbol search and the lists, the Chart Settings commit, and the changes that reach every chart of
 * the tab (a journal trade, a chart link, the charts a note kept). One object, built once by App and handed to the
 * header, the menus, the dialogs, the screens' charts and the hosts (app-hosts.ts), so each of them calls the same
 * function. It keeps no state of its own: it reads and patches the tabs.
 */
import { batch } from "solid-js";
import { emitAppEvent, type AppEvents } from "../../data/app-events";
import type { ChartLink } from "../../data/chart-link";
import { setTimezone, timezone } from "../../data/chart-timezone";
import {
  isAdjusted,
  isChartableResolution,
  isEconomicSymbol,
  isFullSymbol,
  setAdjusted,
  symbolServesResolution,
  tickCount,
  toFullSymbol,
  type SessionId,
} from "../../data/datafeed";
import { recordRecentSymbol } from "../../data/recent-symbols";
import { displayTimeZone } from "../../data/session";
import type { NotesChartHost } from "../../data/symbol-notes";
import { findTimezone } from "../../data/timezones";
import type { ShowRequest } from "../../data/trade-journal";
import { chartFrame } from "../../data/trade-journal-calc";
import { activeChartProbe } from "../chart/active-chart";
import { chartTypeAllowed, rememberSingleValueType, type ChartTypeId } from "../chart/chart-types";
import { getIndicatorEntry, loadIndicatorLibrary } from "../chart/indicators/registry";
import { LAYOUT_SPECS, type LayoutId } from "../chart/layouts";
import { appearanceFrom, cloneDraft, saveChartSettingsDefaults, seedDraft, SETTINGS_FINGERPRINT, SETTINGS_REV, type Draft } from "../header/chart-settings";
import {
  compareTarget,
  openSymbolSearch,
  setCompareTarget,
  setIndicatorsDialogOpen,
  setIndicatorsParent,
  setIntervalDialog,
  setSymbolDialogOpen,
} from "./app-dialogs";
import type { AppTabs } from "./app-tabs";
import type { ChartEdits } from "./chart-edits";
import { reconcilePanes } from "./tabs";
import type { PaneFields, UndoHistory } from "./undo-history";

export type ChartToolDeps = {
  tabs: Pick<
    AppTabs,
    | "tabs"
    | "activeTab"
    | "tabById"
    | "activePaneState"
    | "patchActive"
    | "patchActivePane"
    | "patchAllPanes"
    | "patchSyncGroupPanes"
    | "layoutSync"
    | "activateTab"
    | "newTab"
  >;
  undo: Pick<UndoHistory, "record">;
  edits: Pick<ChartEdits, "addIndicator" | "patchStudyInputs" | "patchCompare">;
  /** A symbol or interval change of the shown tab goes to the tabs linked to it (tab-link-sync.ts). */
  broadcastLink: (field: "symbol" | "interval", value: string) => void;
};

export function createChartTools(d: ChartToolDeps) {
  const { activeTab, tabById, activePaneState, patchActive, patchActivePane, patchAllPanes, patchSyncGroupPanes, layoutSync } = d.tabs;
  const { broadcastLink } = d;

  const symbol = () => activePaneState().symbol;
  const interval = () => activePaneState().interval;
  const chartType = () => activePaneState().chartType;
  const session = () => activePaneState().session;
  const layout = () => activeTab().layout;
  /** The focused pane's full name "EXCHANGE:TICKER" (the pane symbol itself
   *  once saved bare tickers are migrated, see app-tabs.ts). */
  const activeFullSymbol = (): string | undefined => {
    const s = symbol();
    return s && isFullSymbol(s) ? s : undefined;
  };

  // Symbol / interval honour the Sync-in-layout toggles: when on, the change
  // mirrors to every pane of the layout instead of just the focused one. Either
  // way the change then propagates to colour-linked tabs.
  /** A symbol, interval or chart type change of the active tab's charts, as one undo step (the reference app):
   *  the charts `change` set, before and after. */
  const undoablePaneChange = (field: "symbol" | "interval" | "chartType", label: string, change: () => void) => {
    const tab = activeTab();
    const was = new Map(tab.panes.map((p) => [p.id, p[field]]));
    change();
    const before: Record<string, PaneFields> = {};
    const after: Record<string, PaneFields> = {};
    for (const p of tabById().get(tab.id)?.panes ?? []) {
      if (!was.has(p.id) || was.get(p.id) === p[field]) continue;
      before[p.id] = { [field]: was.get(p.id) };
      after[p.id] = { [field]: p[field] };
    }
    if (Object.keys(after).length) d.undo.record({ kind: "pane-fields", tabId: tab.id, before, after, label, at: Date.now() });
  };
  const setInterval = (v: string) => {
    // Source-level gate: ignore intervals the datafeed can't serve (ticks,
    // ranges, too large a multiplier). The picker greys these out and
    // getBars rejects them too; this stops the remaining paths — keyboard
    // digit-entry, a stale persisted favourite — from ever applying an
    // unservable id.
    if (!isChartableResolution(v)) return;
    undoablePaneChange("interval", "change resolution", () => {
      if (layoutSync().interval) patchSyncGroupPanes({ interval: v });
      else patchActivePane({ interval: v });
    });
    broadcastLink("interval", v);
  };
  const setSymbol = (v: string) => {
    undoablePaneChange("symbol", "change symbol", () => {
      if (layoutSync().symbol) patchSyncGroupPanes({ symbol: v });
      else patchActivePane({ symbol: v });
    });
    broadcastLink("symbol", v);
  };
  const setChartType = (v: ChartTypeId) => {
    // A type picked on a close-only symbol is the one such symbols take next.
    if (isEconomicSymbol(activePaneState().symbol)) rememberSingleValueType(v);
    undoablePaneChange("chartType", "change series style", () => patchActivePane({ chartType: v }));
  };
  // Bottom-bar RTH/ETH session — per focused pane (not a layout-sync
  // channel), so it only ever patches the active pane.
  const setSession = (v: SessionId) => patchActivePane({ session: v });
  // Switching layout grows/shrinks the pane set to the template's cell count.
  const setLayout = (v: LayoutId) => patchActive(reconcilePanes(activeTab(), v));

  /** A symbol opened from outside the chart (the agent, a shared chart): it counts as a searched one. */
  const openSymbol = (full: string) => {
    recordRecentSymbol("search", full);
    setSymbol(full);
  };

  /** A picked symbol: the full name "EXCHANGE:TICKER" from the search dialog,
   *  the watchlist and the static catalog; a bare ticker (screener rows) gets
   *  its primary listing first. */
  function onSymbolPicked(picked: string) {
    const target = compareTarget();
    setCompareTarget(null);
    setSymbolDialogOpen(false);
    const apply = (full: string) => {
      if (target) {
        recordRecentSymbol("compare", full);
        d.edits.patchCompare(target.tabId, target.paneIndex, target.id, { symbol: full });
      } else {
        recordRecentSymbol("search", full);
        setSymbol(full);
      }
    };
    if (isFullSymbol(picked)) apply(picked.toUpperCase());
    else void toFullSymbol(picked).then(apply, (e) => console.warn(`[symbol] ${picked}: ${e}`));
  }

  /** "Open chart" of a screen tab (Scalping Desk, Themes, Stock Screener): the symbol on this window's first chart tab, shown; on a
   *  new tab when the window has none. */
  const openSymbolInChartTab = (full: string) => {
    batch(() => {
      const chart = d.tabs.tabs().find((t) => t.isChart && !t.lab);
      if (chart) d.tabs.activateTab(chart.id);
      else d.tabs.newTab();
      setSymbol(full);
    });
  };

  /** The active chart's Chart Settings as a draft (the Settings dialog seed). */
  function activeSettingsDraft() {
    return seedDraft(activePaneState().settings, {
      timezone: timezone().label,
      adjusted: isAdjusted(),
      session: session(),
      scaleRatio: activeChartProbe()?.scaleRatio(),
    });
  }
  /** Commit Chart Settings to the active chart or every chart (Settings
   *  dialog Ok / Apply to all, chart template applied from the chart menu). */
  function commitChartSettings(draft: Draft, scope: "active" | "all") {
    // Symbol → Timezone drives the app-wide display timezone (one
    // axis timezone for the whole app, same signal as the bottom bar).
    const appearance = appearanceFrom(draft);
    const tzLabel = appearance.timezone;
    if (tzLabel && tzLabel !== timezone().label) {
      const tz = findTimezone(tzLabel);
      if (tz) setTimezone({ label: tz.label, iana: tz.iana });
    }
    // Symbol → "Adjust data for dividends" is the SAME app-wide flag
    // as the bottom-bar ADJ toggle — one feature,
    // two surfaces. Apply + refetch + let the button re-read.
    if (appearance.adjustDividends !== undefined && appearance.adjustDividends !== isAdjusted()) {
      setAdjusted(appearance.adjustDividends);
      emitAppEvent("chart-reload-data");
      emitAppEvent("adjusted-changed");
    }
    // Symbol → Session is the pane's RTH/ETH session (same state as
    // the bottom-bar session menu).
    const ses = appearance.session === "Extended" ? "ETH" : "RTH";
    if (ses !== session()) setSession(ses);
    (scope === "all" ? patchAllPanes : patchActivePane)({
      settings: cloneDraft(draft),
      settingsFp: SETTINGS_FINGERPRINT,
      settingsRev: SETTINGS_REV,
    });
    // Chart settings edits are saved as the defaults of new charts.
    saveChartSettingsDefaults(draft);
  }

  /** Trade journal: a trade goes to every chart of the tab (its symbol; the
   *  interval that fits it, when asked, on the active chart), then each chart
   *  frames it at its own interval once its bars are in. */
  const showTrade = (r: ShowRequest) => {
    batch(() => {
      if (activeTab().panes.some((p) => p.symbol !== r.symbol)) {
        undoablePaneChange("symbol", "change symbol", () => patchAllPanes({ symbol: r.symbol }));
        broadcastLink("symbol", r.symbol);
      }
      if (r.interval && r.interval !== interval() && symbolServesResolution(r.symbol, r.interval)) setInterval(r.interval);
    });
    const tab = activeTab();
    tab.panes.forEach((p, i) => {
      const { from, to } = chartFrame(r, p.interval);
      // Bar Replay and the caller's wait belong to the active chart.
      const own = i === tab.activePane ? { replayAt: r.replayAt, done: r.onFramed } : {};
      emitAppEvent("chart-show-range", { from, to, paneIndex: i, series: `${p.symbol}|${p.interval}`, ...own });
    });
  };

  /** The strategy a link adds (a community backtest's "Open in OpenTrader"), its inputs given by id or title, at
   *  once: no confirm points, as the settings are given. */
  const addLinkStudy = async (typeId: string, inputs: NonNullable<ChartLink["inputs"]>) => {
    await loadIndicatorLibrary();
    const entry = getIndicatorEntry(typeId);
    if (!entry) return;
    const config = (entry.inputConfig ?? []) as { id: string; title?: string }[];
    const added = d.edits.addIndicator(typeId, undefined, { confirm: false });
    const values = Object.fromEntries(
      Object.entries(inputs).flatMap(([k, v]) => {
        const c = config.find((x) => x.id === k) ?? config.find((x) => x.title === k);
        return c ? [[c.id, v]] : [];
      }),
    );
    if (added && Object.keys(values).length) d.edits.patchStudyInputs(activeTab().id, activeTab().activePane, added, values);
  };
  // Chart links (#350): the symbol and interval of a link on every chart of the shown tab (the web version opened on
  // `/chart/?symbol=…`, the reference site's way), or of a new tab (a link the desktop app opens, as the reference
  // app does). A symbol not found is still shown (its chart says so); an interval the symbol has not is left out.
  const showChartLink = (link: ChartLink, newTab: boolean) => {
    void toFullSymbol(link.symbol)
      .catch(() => link.symbol)
      .then((full) => {
        const iv = link.interval && symbolServesResolution(full, link.interval) ? link.interval : undefined;
        batch(() => {
          if (newTab || !activeTab().isChart) d.tabs.newTab();
          patchAllPanes({ symbol: full, ...(iv ? { interval: iv } : {}) });
        });
        broadcastLink("symbol", full);
        if (iv) broadcastLink("interval", iv);
        if (link.study) void addLinkStudy(link.study, link.inputs ?? {});
      });
  };

  // Symbol notes (#301): a note keeps the shown charts; a click on it puts them back, each chart framed on its span
  // once its data is in (the charts a larger template adds listen from their first frame).
  const noteCharts: NotesChartHost = {
    view: () => {
      const tab = activeTab();
      if (!tab.isChart) return null;
      const q: AppEvents["chart-view-query"] = { ranges: {} };
      emitAppEvent("chart-view-query", q);
      return {
        layout: tab.layout,
        activePane: tab.activePane,
        panes: tab.panes.map((p, i) => ({ symbol: p.symbol, interval: p.interval, ...q.ranges[i] })),
      };
    },
    show: (view) => {
      if (!(view.layout in LAYOUT_SPECS)) return;
      batch(() => {
        const r = reconcilePanes(activeTab(), view.layout as LayoutId);
        const panes = r.panes.map((p, i) => {
          const v = view.panes[i];
          if (!v) return p;
          const next = { ...p, symbol: v.symbol, interval: symbolServesResolution(v.symbol, v.interval) ? v.interval : p.interval };
          // The chart's own last view would frame it after its data loads: the note's span does.
          if (v.from !== undefined) {
            delete next.visibleLogicalRange;
            delete next.initialScale;
          }
          return next;
        });
        patchActive({ ...r, panes, activePane: Math.min(view.activePane, panes.length - 1) });
      });
      setTimeout(() => {
        view.panes.forEach((v, i) => {
          const p = activeTab().panes[i];
          if (p && v.from !== undefined && v.to !== undefined)
            emitAppEvent("chart-show-range", { from: v.from, to: v.to, paneIndex: i, series: `${p.symbol}|${p.interval}` });
        });
      }, 0);
    },
  };

  return {
    symbol,
    interval,
    chartType,
    session,
    layout,
    activeFullSymbol,
    setSymbol,
    setInterval,
    setChartType,
    setSession,
    setLayout,
    openSymbol,
    onSymbolPicked,
    openSymbolInChartTab,
    activeSettingsDraft,
    commitChartSettings,
    showTrade,
    showChartLink,
    noteCharts,
    /** The intervals and the chart types the chart in focus can take (the header's pickers grey out the others). */
    intervalAvailable: (id: string) => symbolServesResolution(symbol(), id),
    chartTypeAvailable: (id: ChartTypeId) => chartTypeAllowed(id, isEconomicSymbol(symbol()), tickCount(interval())),
    /** The time zone the chart in focus shows its times in ("Exchange" is its symbol's). */
    timeZone: () => displayTimeZone(timezone().label, timezone().iana, symbol()),
    /** The legend's symbol and interval, clicked, and the header's buttons: the app's symbol search, interval dialog
     *  and Indicators dialog, for the chart in focus. A press on a chart's legend focused its pane first (ChartGrid
     *  capture): the search changes that chart's symbol, like the header's symbol button. */
    changeSymbol: () => openSymbolSearch(null),
    changeInterval: () => setIntervalDialog({ initVal: interval(), selectOnInit: true }),
    /** A compared symbol's legend title: the symbol search replaces that entry's symbol. */
    changeCompareSymbol: (tabId: string, paneIndex: number, id: string) => {
      setCompareTarget({ tabId, paneIndex, id });
      openSymbolSearch(null);
    },
    openIndicators: () => {
      setIndicatorsParent(null);
      setIndicatorsDialogOpen(true);
    },
  };
}

export type ChartTools = ReturnType<typeof createChartTools>;
