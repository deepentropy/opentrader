/*
 * Saved chart layouts on the shell side ("Manage layouts" header dropdown):
 * a saved layout snapshots the active tab's chart config (template + every
 * pane + their drawings). The tab tracks which saved layout it shows
 * (savedLayoutId) so the header badge can name it and flag unsaved edits.
 * Holds the naming / "Open layout" / "Download chart data" / unsaved-changes
 * dialog state, the save / open / create / rename operations and Autosave,
 * which also follows the saves made on another computer or in another window
 * (layout-step.ts). The store itself is data/layout-store.ts. Created once by
 * App.
 */
import { batch, createEffect, createSignal, onCleanup, untrack } from "solid-js";
import type { Drawing } from "lightweight-charts-drawing/core/types";
import { emitAppEvent } from "../../data/app-events";
import * as kv from "../../data/kv";
import {
  cloneSnapshot,
  createLayout,
  getLayout,
  isUnnamedLayout,
  layoutAutosave,
  layoutParts,
  OPEN_LAYOUT_PREFIX,
  removeLayout,
  renameLayout,
  savedLayouts,
  scopeKeyFor,
  setLayoutAutosave,
  matchesSaved,
  updateLayoutSnapshot,
  withDrawings,
  type LayoutSnapshot,
  type SavedLayout,
} from "../../data/layout-store";
import { LAYOUT_NUMBERING } from "../chart/layouts";
import { defaultLayoutSync, reviveLayoutSync } from "../chart/layout-sync";
import { makeTab, newPaneId, reviveCompare, reviveLayoutSizes, revivePaneSettings, reviveStudies, savedHiddenPanes, type PaneChart, type TabChart } from "./tabs";
import { layoutAction, type LayoutAction, type LayoutParts, type LayoutStep } from "./layout-step";
import { lastUserInput, userBusy } from "./user-busy";
import { showChoice } from "../../components/Dialogs";
import { scopeKeys, viewKeyOf } from "../drawings/drawing-store";
import { loadDrawings } from "../drawings/persistence";
import type { AppTabs } from "./app-tabs";

/** Autosave waits this long after a change, so a drag or a burst of edits saves once. */
const AUTOSAVE_DELAY_MS = 1000;
/** What the charts write by themselves this long after they took a newer save (an old symbol name completed, a chart type
 *  the symbol cannot draw) is not a change made here, unless the user acts before. */
const TAKEN_SETTLE_MS = 5000;

export type LayoutNameDialogState ={ mode: "save" | "rename" | "copy" | "create"; initial: string; persist?: boolean };

/** Drawing store access: read a scope / view key's drawings, write a scope
 *  key's (no undo record). */
type LayoutDrawings = {
  drawingsFor: (key: string) => Drawing[];
  setSlice: (key: string, next: Drawing[], meta: null) => void;
};

export function createSavedLayouts(t: Pick<AppTabs, "tabs" | "setTabs" | "activeTab" | "patchActive" | "activateTab">, d: LayoutDrawings) {
  const { tabs, setTabs, activeTab, patchActive, activateTab } = t;

  const snapshotOf = (tab: TabChart): LayoutSnapshot => {
    // Capture each unique pane scope key's drawings so the layout carries them.
    // Reading drawingsFor here keeps the dirty check reactive to drawing edits.
    const drawings: Record<string, Drawing[]> = {};
    // Hidden charts are saved once edited, with their drawings.
    const hiddenPanes = savedHiddenPanes(tab.hiddenPanes);
    for (const p of hiddenPanes ? [...tab.panes, ...hiddenPanes] : tab.panes) {
      for (const key of scopeKeys(viewKeyOf(p, tab.id))) {
        if (key in drawings) continue;
        // The drawings of a tab not shown yet since the start are not in the store: read as they are kept.
        const list = d.drawingsFor(key);
        drawings[key] = list.length ? list : loadDrawings(key);
      }
    }
    return { layout: tab.layout, activePane: tab.activePane, panes: tab.panes, hiddenPanes, drawings, sync: tab.sync, layoutSizes: tab.layoutSizes, numbering: LAYOUT_NUMBERING };
  };
  const snapshotActive = () => snapshotOf(activeTab());
  const activeSaved = () => {
    const id = activeTab().savedLayoutId;
    return id ? getLayout(id) : undefined;
  };
  // Dirty = no saved layout yet, or the live snapshot differs from the saved one.
  const layoutDirty = () => {
    const saved = activeSaved();
    return saved ? !matchesSaved(snapshotActive(), saved.snapshot) : true;
  };
  const layoutName = () => activeTab().savedLayoutName ?? "Unnamed";
  // "SYMBOL, INTERVAL" of a saved layout's focused pane (the recent-list suffix).
  const summaryOfLayout = (l: SavedLayout) => {
    const p = l.snapshot.panes[l.snapshot.activePane] ?? l.snapshot.panes[0];
    return p ? `${p.symbol}, ${p.interval}` : "";
  };

  // Naming-dialog state: null = closed. `mode` selects the submit behaviour.
  const [layoutNameDialog, setLayoutNameDialog] = createSignal<null | LayoutNameDialogState>(null);
  // "Create layout" dialog: its "Open in new tab" box is remembered (default on).
  const CREATE_NEW_TAB_KEY = "ot:create-layout-new-tab";
  const [createInNewTab, setCreateInNewTab] = createSignal(kv.getItem(CREATE_NEW_TAB_KEY) !== "false");
  kv.onExternalChange(CREATE_NEW_TAB_KEY, (v) => setCreateInNewTab(v !== "false"));
  // "Open layout" browser modal (lists every saved layout; load / delete).
  const [layoutBrowserOpen, setLayoutBrowserOpen] = createSignal(false);
  // Manage layouts → "Download chart data…" (CSV export dialog).
  const [downloadDataOpen, setDownloadDataOpen] = createSignal(false);

  // Delete a saved layout; if it's the one the active tab shows, detach the tab
  // (the badge falls back to "Untitled").
  function deleteSavedLayout(id: string) {
    removeLayout(id);
    if (activeTab().savedLayoutId === id) {
      patchActive({ savedLayoutId: undefined, savedLayoutName: undefined });
    }
  }

  // Persist the active snapshot into its saved layout; untitled charts open the
  // name dialog first (Save As), otherwise overwrite in place. Returns true
  // when saved at once, false when a name dialog was opened.
  function saveActiveLayout(): boolean {
    const tab = activeTab();
    const saved = tab.savedLayoutId ? getLayout(tab.savedLayoutId) : undefined;
    // A named layout overwrites in place silently; a still-"Unnamed" (or unsaved)
    // one prompts for a real name first — an Unnamed is never saved silently.
    if (saved && !isUnnamedLayout(saved.name)) {
      saveInto(saved.id, tab);
      return true;
    } else if (saved) {
      // Existing but still "Unnamed" → the rename popup (persist the snapshot on
      // submit), not the "Save new chart layout" dialog.
      setLayoutNameDialog({ mode: "rename", initial: "", persist: true });
    } else {
      setLayoutNameDialog({ mode: "save", initial: "" });
    }
    return false;
  }
  // Create a fresh saved layout from the current snapshot (Save As / Make a
  // copy) and point the active tab at it.
  function saveActiveLayoutAs(name: string) {
    const created = createLayout(name, snapshotActive());
    patchActive({ savedLayoutId: created.id, savedLayoutName: created.name });
    stepped(created.id, activeTab().id);
  }
  // Switching layouts with unsaved changes asks first ("Save layout before
  // switching?"). `pendingOpenId` = the layout waiting on
  // that answer; `openAfterNaming` = the one to open once a Save that needed a
  // name dialog is submitted (cleared if that dialog is cancelled).
  const [pendingOpenId, setPendingOpenId] = createSignal<string | null>(null);
  let openAfterNaming: string | null = null;
  function requestOpenLayout(id: string) {
    if (!getLayout(id)) return;
    if (layoutDirty()) setPendingOpenId(id);
    else openSavedLayout(id);
  }
  function resolvePendingOpen(choice: "save" | "dontSave" | "cancel") {
    const id = pendingOpenId();
    setPendingOpenId(null);
    if (!id || choice === "cancel") return;
    if (choice === "dontSave") {
      openSavedLayout(id);
      return;
    }
    if (saveActiveLayout()) openSavedLayout(id);
    else openAfterNaming = id;
  }
  // Load a saved layout's snapshot into the active tab, restoring its captured
  // drawings into the live per-symbol store. NOTE: drawings are symbol-keyed
  // globally, so this overwrites those symbols' drawings everywhere (any other
  // tab/pane on the same symbol) — the cost of layout-scoped drawings on top of
  // the symbol-keyed model. See data/layout-store.ts.
  function openSavedLayout(id: string) {
    const l = getLayout(id);
    if (!l) return;
    const tab = activeTab();
    putLayout(tab, l);
    stepped(id, tab.id, false);
  }
  /** `taking`: the tab shows the layout already and takes a newer save of it, made elsewhere. It keeps the chart in
   *  focus and the view of the charts whose symbol and interval stay, and leaves alone the drawings it shares with the
   *  tab that saved the layout: they come by themselves, and may be newer than the layout's copy. */
  function putLayout(tab: TabChart, l: SavedLayout, taking = false) {
    // Another tab showing the layout has its charts' ids: this tab's charts take new ones (or keep the ones they had),
    // or the two tabs would share the drawings kept for one chart only.
    const tabId = tab.id;
    const taken = new Set(tabs().flatMap((x) => (x.id === tabId ? [] : [...x.panes, ...(x.hiddenPanes ?? [])].map((p) => p.id))));
    const shown = [...tab.panes, ...(tab.hiddenPanes ?? [])];
    const saved = [...l.snapshot.panes, ...(l.snapshot.hiddenPanes ?? [])].map((p) => p.id);
    const newIds = new Map<string, string>();
    const idOf = (id: string | undefined): string => {
      if (id === undefined) return newPaneId();
      if (taken.has(id) && !newIds.has(id)) {
        const own = taking ? shown[saved.indexOf(id)]?.id : undefined;
        newIds.set(id, own && !taken.has(own) && !saved.includes(own) ? own : newPaneId());
      }
      return newIds.get(id) ?? id;
    };
    const revive = (p: PaneChart): PaneChart => {
      const pane = { ...p, id: idOf(p.id), ...reviveStudies(p), compare: reviveCompare(p.compare), ...revivePaneSettings(p) };
      const was = taking ? shown.find((x) => x.id === pane.id) : undefined;
      if (was && was.symbol === pane.symbol && was.interval === pane.interval) pane.visibleLogicalRange = was.visibleLogicalRange;
      return pane;
    };
    batch(() => {
      patchTab(tabId, {
        layout: l.snapshot.layout,
        panes: l.snapshot.panes.map(revive),
        hiddenPanes: savedHiddenPanes(l.snapshot.hiddenPanes?.map(revive)),
        activePane: Math.min(taking ? tab.activePane : l.snapshot.activePane, l.snapshot.panes.length - 1),
        // Layouts saved before per-tab sync keep the tab's current toggles.
        sync: l.snapshot.sync ? reviveLayoutSync(l.snapshot.sync) : tab.sync,
        layoutSizes: reviveLayoutSizes(l.snapshot.layoutSizes),
        savedLayoutId: l.id,
        savedLayoutName: l.name,
      });
      for (const [key, list] of Object.entries(l.snapshot.drawings ?? {})) {
        // The layout's and the charts' own drawings go to this tab and its charts, whichever tab saved them.
        const to = scopeKeyFor(key, tabId, (id) => newIds.get(id) ?? id);
        if (taking && (to === key || JSON.stringify(d.drawingsFor(to)) === JSON.stringify(list))) continue;
        // Clone so later edits never mutate the stored snapshot's arrays.
        d.setSlice(to, JSON.parse(JSON.stringify(list)) as Drawing[], null);
      }
    });
  }
  // "Create new layout…" (the "Create layout" dialog): a default single-pane
  // chart on the first chart's symbol and interval, saved under `name`, in a
  // new tab or in the active one.
  function createNewLayoutNamed(name: string, inNewTab: boolean) {
    const first = activeTab().panes[0];
    const fresh = makeTab({ symbol: first?.symbol, interval: first?.interval });
    if (inNewTab) {
      setTabs([...tabs(), fresh]);
      activateTab(fresh.id);
    }
    patchActive({
      layout: fresh.layout,
      panes: fresh.panes,
      hiddenPanes: undefined,
      activePane: 0,
      sync: defaultLayoutSync(),
      layoutSizes: undefined,
      savedLayoutId: undefined,
      savedLayoutName: undefined,
    });
    const created = createLayout(name, snapshotActive());
    patchActive({ savedLayoutId: created.id, savedLayoutName: created.name });
    stepped(created.id, activeTab().id);
  }
  function submitLayoutName(name: string) {
    const dlg = layoutNameDialog();
    if (!dlg) return;
    if (dlg.mode === "create") {
      kv.setItem(CREATE_NEW_TAB_KEY, String(createInNewTab()));
      createNewLayoutNamed(name, createInNewTab());
      return;
    }
    if (dlg.mode === "rename") {
      const id = activeTab().savedLayoutId;
      if (id) {
        renameLayout(id, name);
        // Saving an Unnamed layout reuses this popup with `persist`, so also
        // commit the current snapshot (a plain rename leaves it untouched).
        if (dlg.persist) saveInto(id, activeTab());
        patchActive({ savedLayoutName: name });
      } else {
        saveActiveLayoutAs(name);
      }
    } else {
      // "save" (Save As) and "copy" create a new named layout from the snapshot.
      saveActiveLayoutAs(name);
    }
    if (openAfterNaming) {
      const id = openAfterNaming;
      openAfterNaming = null;
      openSavedLayout(id);
    }
  }
  /** The naming dialog closed (submitted or cancelled). */
  function closeLayoutNameDialog() {
    openAfterNaming = null;
    setLayoutNameDialog(null);
  }
  // ── Autosave ─────────────────────────────────────────────────────────────
  // When on, a NAMED layout is saved a moment after its tab changed; an untitled chart is never made a layout silently.
  // A layout saved elsewhere (another window, or another computer through the account sync) is taken by the tabs that
  // show it when nothing was changed in them since they were last in step with it (layout-step.ts); when both changed,
  // the user says which one to keep, and nothing is saved or taken until then.
  // Everything runs a moment later, outside the effects, on the state of that moment: a save made inside the effect ran
  // it again at once, nested, until the stack overflowed (0.5.3/0.5.4 error reports).
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Tabs that took a newer save, and when: see TAKEN_SETTLE_MS. */
  const takenAt = new Map<string, number>();
  /** Tabs whose question was asked, and what closes it. */
  const asked = new Map<string, () => void>();

  const patchTab = (id: string, patch: Partial<TabChart>) => setTabs(tabs().map((t) => (t.id === id ? { ...t, ...patch } : t)));
  const keepStep = (tab: TabChart, step: LayoutStep) => {
    if (JSON.stringify(tab.layoutStep) !== JSON.stringify(step)) patchTab(tab.id, { layoutStep: step });
  };
  const liveParts = (tab: TabChart) => layoutParts(cloneSnapshot(snapshotOf(tab)));
  const savedParts = new WeakMap<LayoutSnapshot, LayoutParts>();
  const partsOfSaved = (s: LayoutSnapshot): LayoutParts => {
    let parts = savedParts.get(s);
    if (!parts) savedParts.set(s, (parts = layoutParts(s)));
    return parts;
  };

  /** Where the tab stands with its layout, its step brought up to date. */
  function actionFor(tab: TabChart): LayoutAction {
    const layoutId = tab.savedLayoutId;
    const snapshot = layoutId ? getLayout(layoutId)?.snapshot : undefined;
    if (!layoutId || !snapshot) return "same";
    const live = liveParts(tab);
    const saved = partsOfSaved(snapshot);
    let step: LayoutStep = tab.layoutStep?.layoutId === layoutId ? tab.layoutStep : { layoutId, live, saved, apart: true, unsure: true };
    const taken = takenAt.get(tab.id);
    if (taken !== undefined) {
      if (lastUserInput() > taken || Date.now() - taken > TAKEN_SETTLE_MS) takenAt.delete(tab.id);
      else step = { ...step, live, apart: true };
    }
    const action = layoutAction(step, live, saved);
    keepStep(tab, action === "same" ? { layoutId, live, saved } : step);
    if (action !== "ask") {
      asked.get(tab.id)?.();
      asked.delete(tab.id);
    }
    return action;
  }

  /** The tab's chart and its layout were just made the same here (saved, opened or taken). `others`: by a save, which the
   *  other tabs of this window that show the layout know of and do not take. */
  function stepped(layoutId: string, tabId: string, others = true) {
    const snapshot = getLayout(layoutId)?.snapshot;
    if (!snapshot) return;
    const saved = partsOfSaved(snapshot);
    for (const tab of tabs()) {
      if (tab.savedLayoutId !== layoutId) continue;
      const own = tab.id === tabId;
      if (!own && !others) continue;
      const step = !own && tab.layoutStep?.layoutId === layoutId ? tab.layoutStep : { layoutId, live: liveParts(tab) };
      // "same" at the next check when it is.
      keepStep(tab, { ...step, saved, apart: true });
    }
  }
  function saveInto(layoutId: string, tab: TabChart) {
    updateLayoutSnapshot(layoutId, snapshotOf(tab));
    stepped(layoutId, tab.id);
  }
  /** The tab takes the layout as it was saved elsewhere. No undo step: the older chart would come back over it. */
  function takeLayout(tab: TabChart) {
    const l = tab.savedLayoutId ? getLayout(tab.savedLayoutId) : undefined;
    if (!l) return;
    putLayout(tab, l, true);
    stepped(l.id, tab.id, false);
    takenAt.set(tab.id, Date.now());
    emitAppEvent("layout-taken", { tabId: tab.id });
  }
  function askWhich(tab: TabChart) {
    const answer = (then: (tab: TabChart) => void) => () => {
      const now = tabs().find((x) => x.id === tab.id);
      if (now && now.savedLayoutId === tab.savedLayoutId) then(now);
    };
    asked.set(
      tab.id,
      showChoice({
        title: "Layout changed elsewhere",
        text: "This layout was also changed on another computer or in another window. Which one do you want to keep? If you cancel, Autosave waits until you save this chart or open the layout again.",
        choices: [
          { label: "Keep the current chart", onPick: answer((now) => saveInto(now.savedLayoutId!, now)) },
          { label: "Open the newer layout", onPick: answer(takeLayout) },
        ],
      }),
    );
  }

  function follow() {
    timer = undefined;
    let waiting = false;
    for (const { id } of tabs()) {
      const tab = tabs().find((x) => x.id === id);
      if (!tab) continue;
      const active = id === activeTab().id;
      const action = actionFor(tab);
      if (action === "load") {
        if (userBusy(id)) waiting = true;
        else takeLayout(tabs().find((x) => x.id === id)!);
      } else if (active && layoutAutosave()) {
        if (action === "save") saveInto(tab.savedLayoutId!, tab);
        else if (action === "ask" && !asked.has(id)) {
          if (userBusy(id, true)) waiting = true;
          else askWhich(tab);
        }
      }
    }
    if (waiting) followSoon();
  }
  const followSoon = () => {
    if (timer === undefined) timer = setTimeout(follow, AUTOSAVE_DELAY_MS);
  };
  onCleanup(() => clearTimeout(timer));
  createEffect(() => {
    const tab = activeTab();
    // Followed with Autosave off too: turned on, it saves the changes made until then.
    const action = actionFor(tab);
    if (action === "load" || (layoutAutosave() && (action === "save" || (action === "ask" && !asked.has(tab.id))))) followSoon();
  });
  // The tabs not shown: a layout saved elsewhere. Their own changes are saved once they are shown, as before.
  createEffect(() => {
    savedLayouts();
    untrack(() => {
      for (const { id } of tabs()) {
        const tab = tabs().find((x) => x.id === id)!;
        if (id !== activeTab().id && actionFor(tab) === "load") followSoon();
      }
    });
  });
  // Drawings changed elsewhere show here too: not a change made here.
  onCleanup(kv.onExternalChangePrefix("ot:drawings:", (storeKey) => {
    const key = storeKey.slice("ot:drawings:".length);
    for (const tab of tabs()) {
      if (!tab.layoutStep || ![...tab.panes, ...(tab.hiddenPanes ?? [])].some((p) => scopeKeys(viewKeyOf(p, tab.id)).includes(key))) continue;
      keepStep(tab, { ...tab.layoutStep, live: withDrawings(tab.layoutStep.live, tab, key, loadDrawings(key)) });
    }
  }));

  /** Dispatch a "Manage layouts" row click. Saved-layout rows carry their id in
   *  the `open-layout:<id>` row id; the rest are fixed action ids. */
  function onManageLayoutsSelect(rowId: string) {
    if (rowId.startsWith(OPEN_LAYOUT_PREFIX)) {
      requestOpenLayout(rowId.slice(OPEN_LAYOUT_PREFIX.length));
      return;
    }
    switch (rowId) {
      case "save-load-menu-item-save":
        saveActiveLayout();
        break;
      case "save-load-menu-item-auto-save":
        setLayoutAutosave(!layoutAutosave());
        break;
      case "save-load-menu-item-clone":
        setLayoutNameDialog({ mode: "copy", initial: `${layoutName()} copy` });
        break;
      case "save-load-menu-item-rename":
        setLayoutNameDialog({
          mode: "rename",
          initial: activeTab().savedLayoutName ?? "",
        });
        break;
      case "save-load-menu-item-download":
        setDownloadDataOpen(true);
        break;
      case "save-load-menu-item-create":
        setLayoutNameDialog({ mode: "create", initial: "" });
        break;
      case "save-load-menu-item-load":
        setLayoutBrowserOpen(true);
        break;
      // The empty placeholder row: nothing to do.
      default:
        break;
    }
  }

  return {
    layoutDirty,
    layoutName,
    summaryOfLayout,
    layoutNameDialog,
    createInNewTab,
    setCreateInNewTab,
    layoutBrowserOpen,
    setLayoutBrowserOpen,
    downloadDataOpen,
    setDownloadDataOpen,
    pendingOpenId,
    deleteSavedLayout,
    saveActiveLayout,
    saveActiveLayoutAs,
    requestOpenLayout,
    resolvePendingOpen,
    submitLayoutName,
    closeLayoutNameDialog,
    onManageLayoutsSelect,
  };
}

export type SavedLayouts = ReturnType<typeof createSavedLayouts>;
