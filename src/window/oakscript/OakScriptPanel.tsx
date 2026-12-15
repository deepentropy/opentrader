/*
 * OakScriptPanel — bottom-docked OakScript editor drawer ("Move script to
 * bottom" mode).
 *
 * Vertical layout: resize handle | header | editor body | console (toggle) |
 * status bar. The header's script-name button opens the script menu (copy /
 * rename / create / recently-used / import / export / delete); scripts live
 * in the kv script store and execute in the shared worker engine.
 *
 * A built-in study's source (legend "Source code", study menu, Built-in…)
 * shows read-only, as in the reference app: its name as title, a banner
 * "This script is read-only. To edit its code you can make a copy." (the
 * link gives a new "Untitled script" with the source), "Make a copy…" in the
 * menu asks for the copy's name ("<name> copy"), "Add to chart" adds the
 * built-in study itself.
 *
 * The ⋯ button at the right of the header opens the More menu (#324): Editor settings…, Profiler mode (#312: the
 * shown script runs with a timer on each statement; the editor shows the times by line), Logs (#323: the right-side
 * panel of its log.*() messages) and Command palette.
 *
 * A study of the shown script that took close to the runtime limit to calculate shows the "Heavy script." warning
 * under the header (#325, heavy-script.ts): its link turns Profiler mode on.
 *
 * Out of its chart (#325, More menu "Open editor": in a tab, or in a window of its own, detached-editor.ts) the
 * panel fills its tab or window: no resize, minimize, maximize or close, no profiler (as the reference's), the
 * status bar says whether its chart tab is still there ("Linked"), and "In-place" puts it back under the chart.
 */
import { For, Show, Suspense, createEffect, createSignal, lazy, on, onCleanup, onMount } from "solid-js";
import oakPackage from "../../../node_modules/oakscriptjs/package.json";
import { Icon } from "../../components/Icon";
import { COMMUNITY_ENABLED, api as communityApi } from "../../data/community/api";
import { requestPostUpdate, requestShare } from "../../data/community/share";
import { newerCode, skipUpdate, takeUpdate, type PostScriptUpdate } from "../../data/community/post-scripts";
import { date as dayText } from "../../community-shared/dates";
import { Tooltip } from "../../components/Tooltip";
import * as kv from "../../data/kv";
import * as scripts from "../../data/oakscript-store";
import { getOakEngine, OakEngineError } from "./engine";
import { OakScriptMenu } from "./OakScriptMenu";
import {
  notifyScriptCompiled,
  notifyScriptRenamed,
  OAKSCRIPT_OPEN_EVENT,
  OAKSCRIPT_UPDATED_EVENT,
  userIndicatorId,
  userScriptFullRunReason,
} from "../chart/indicators/user-scripts";
import { saveFile } from "../../data/save-file";
import {
  notifyUserStrategyCompiled,
  STRATEGY_UPDATED_EVENT,
  userStrategyFullRunReason,
  userStrategyId,
} from "../chart/indicators/strategy-entries";
import { typeIdOf } from "../chart/indicators/study-id";
import { onAppEvent } from "../../data/app-events";
import { confirmDelete, showConfirm, showRename } from "../../components/Dialogs";
import { builtinName, builtinScriptId, builtinTypeOf, loadBuiltinSource } from "./builtin-sources";
import { isPluginScriptId, isPluginStrategy, onPluginScriptsChanged, pluginScript } from "../../data/plugin-scripts";
import { setOpenedScript, setShownScriptName } from "./editor-state";
import type { DetachMode } from "./detached-editor";
import { isTauri } from "../shell/window-bridge";
import { chartsShowingScript } from "../shell/tabs";
import { setShortcutsOpen } from "../shell/app-dialogs";
import { releaseNotesNew } from "./help-links";
import { BuiltinScriptDialog } from "./BuiltinScriptDialog";
import { OpenScriptDialog } from "./OpenScriptDialog";
import { OakScriptMoreMenu } from "./OakScriptMoreMenu";
import { EditorSettingsDialog } from "./EditorSettingsDialog";
import { openScriptLogs } from "./logs/script-logs";
import type { OakProfile } from "./engine-types";
import type { OakCalculation } from "./engine";
import { closeWarning, isHeavy, limitSeconds, wasClosed } from "./heavy-script";
import { translate, translateAs, translatePlural, translateWith } from "../../i18n/translator";

// Monaco (and the oakscriptjs typings) stay in this lazy chunk — nothing
// editor-sized loads until the drawer first opens.
const OakScriptEditor = lazy(() => import("./OakScriptEditor"));

const HEIGHT_KEY = "ot:oakscript:panelHeight";
const MINIMIZED_KEY = "ot:oakscript:panelMinimized";
const CONSOLE_KEY = "ot:oakscript:consoleOpen";
const MAX_LOG_ENTRIES = 200;
/** Bottom-dock default (275px on a 994px window). */
const DEFAULT_HEIGHT = 275;
const MIN_HEIGHT = 120;
/** Keep the chart at least this tall when the editor grows or maximizes off. */
const CHART_MIN = 150;
/** Engine version shown in the status bar, read from the installed package. */
const ENGINE_LABEL = `OakScript v${oakPackage.version}`;

function loadHeight(): number {
  const n = Number(kv.getItem(HEIGHT_KEY));
  return Number.isFinite(n) && n >= MIN_HEIGHT ? n : DEFAULT_HEIGHT;
}

type Props = {
  theme: "dark" | "light";
  /** Active pane's indicator ids — drives the Add/Remove button state. */
  indicators: string[];
  /** Same add/remove toggle the indicators dialog uses. */
  onToggleIndicator: (id: string) => void;
  /** Add a study (a new instance) to the focused chart: "Add to chart" of a built-in. */
  onAddIndicator: (id: string) => void;
  onClose: () => void;
  /** Where the editor is: under the chart (default), in a tab, in a window of its own, or beside the chart of a Script
   *  Lab tab (#444: it fills its side, its chart is in this window). */
  placement?: "in-place" | "lab" | DetachMode;
  /** Out of its chart: its chart tab is still there. */
  linked?: boolean;
  /** More menu "Open editor": New window / New tab (under the chart), In-place (out of it). */
  onOpenEditor?: (where: "in-place" | DetachMode) => void;
  /** More menu "Logs" (default: this window's logs panel). */
  onLogs?: (scriptId: string) => void;
  /** What the script runtime of the chart window must know (an editor window of its own). */
  onScriptChange?: (change: { kind: "compiled"; scriptId: string; source: string } | { kind: "renamed"; scriptId: string }) => void;
};

export function OakScriptPanel(props: Props) {
  /** Out of this window's chart tab: no profiler, linked to its chart. */
  const detached = () => props.placement === "window" || props.placement === "tab";
  /** Not the drawer under the chart: it fills its place, no resizer, minimize, maximize or close. */
  const fills = () => (props.placement ?? "in-place") !== "in-place";
  const [height, setHeight] = createSignal<number>(loadHeight());
  const [minimizedUnder, setMinimized] = createSignal(kv.getItem(MINIMIZED_KEY) === "1");
  // Minimized is the drawer's: out of its chart the editor is never minimized.
  const minimized = () => !fills() && minimizedUnder();
  // Maximized fills the chart-pane column; not persisted (restores docked).
  const [maximized, setMaximized] = createSignal(false);
  const [cursor, setCursor] = createSignal<{ line: number; col: number } | null>(null);
  let rootRef: HTMLElement | undefined;

  // ── Script store state ────────────────────────────────────────────────────
  // The editor's current item: a built-in or a plugin's script shown read-only, else the stored script
  // `currentScript` (kept as the one to come back to).
  const startBuiltin = builtinTypeOf(scripts.currentScriptId() ?? "");
  const startPlugin = isPluginScriptId(scripts.currentScriptId() ?? "") ? scripts.currentScriptId() : null;
  const [currentScript, setCurrentScript] = createSignal(startBuiltin || startPlugin ? storedFallback() : scripts.ensureCurrentScript());
  /** The read-only item shown: `typeId` is what Add to chart adds; `script`, a plugin's script id (#402). */
  const [builtin, setBuiltin] = createSignal<{ typeId: string; name: string; source: string; script?: string } | null>(null);
  const [menuOpen, setMenuOpen] = createSignal(false);
  let nameBtn!: HTMLButtonElement;
  const [renaming, setRenaming] = createSignal(false);
  const [builtinDialog, setBuiltinDialog] = createSignal(false);
  const [openDialog, setOpenDialog] = createSignal(false);
  const [moreOpen, setMoreOpen] = createSignal(false);
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  let moreBtn!: HTMLButtonElement;
  let editorApi: { commandPalette: () => void; flush: () => void } | undefined;
  let importInputRef: HTMLInputElement | undefined;

  /** A stored script to hold while a built-in is current (the current id stays the built-in's); none stored: an
   *  empty placeholder, not saved (opening a built-in creates no script). */
  function storedFallback(): scripts.OakScript {
    const first = scripts.listScripts()[0];
    return (first && scripts.loadScript(first.id)) || { id: "", name: "", source: "", createdAt: 0, updatedAt: 0 };
  }

  /** Name and id of what the editor shows. */
  const shownName = () => builtin()?.name ?? currentScript().name;
  const shownId = () => {
    const b = builtin();
    return b ? (b.script ?? builtinScriptId(b.typeId)) : currentScript().id;
  };

  function openScript(id: string): void {
    const typeId = builtinTypeOf(id);
    if (typeId) {
      void openBuiltin(typeId);
      return;
    }
    if (isPluginScriptId(id)) {
      openPluginScript(id);
      return;
    }
    const s = scripts.loadScript(id);
    if (!s) return;
    scripts.setCurrentScriptId(id);
    // Back from a built-in to the held script: the id does not change, so log here.
    if (builtin() && s.id === currentScript().id) {
      log("info", translateWith("\"{0}\" opened", s.name));
      void compileScript(s.id, s.source);
    }
    setBuiltin(null);
    setCurrentScript(s);
    setIsStrategy(!!s.meta?.strategy);
  }

  /** Show built-in `typeId` read-only (its source loads first). */
  async function openBuiltin(typeId: string): Promise<void> {
    const source = await loadBuiltinSource(typeId);
    if (source === undefined) return;
    const name = builtinName(typeId);
    scripts.setCurrentScriptId(builtinScriptId(typeId));
    const was = builtin();
    setBuiltin({ typeId, name, source });
    setIsStrategy(false);
    // A built-in is not profiled: the stored script held behind it runs without the timers again.
    applyProfiler(null);
    setProfile(null);
    if (was?.typeId !== typeId) log("info", translateWith("\"{0}\" opened", name));
  }
  if (startBuiltin) onMount(() => void openBuiltin(startBuiltin));

  /** Show a data plugin's script read-only: Add to chart adds it as the Indicators dialog does. */
  function openPluginScript(id: string): void {
    const s = scripts.loadScript(id);
    if (!s) return;
    scripts.setCurrentScriptId(id);
    const was = builtin();
    setBuiltin({ typeId: isPluginStrategy(id) ? userStrategyId(id) : userIndicatorId(id), name: s.name, source: s.source, script: id });
    setIsStrategy(false);
    applyProfiler(null);
    setProfile(null);
    if (was?.script !== id) log("info", translateWith("\"{0}\" opened", s.name));
  }
  if (startPlugin) onMount(() => openPluginScript(startPlugin));
  // The plugin sent another version of the shown script (shown then), or took it back (the held script is shown).
  onCleanup(
    onPluginScriptsChanged((ids) => {
      const id = builtin()?.script;
      if (!id || !ids.has(id)) return;
      if (scripts.loadScript(id)) openPluginScript(id);
      else if (currentScript().id) openScript(currentScript().id);
      else setBuiltin(null);
    }),
  );

  // The legends show "Opened in OakScript Editor" on the studies of the shown script; its name titles an editor tab
  // or window.
  createEffect(() => setOpenedScript(shownId()));
  createEffect(() => setShownScriptName(shownName()));
  onCleanup(() => setOpenedScript(null));

  // Legend "Source code" of a study: its script in the editor, the panel
  // restored when minimized.
  onCleanup(
    onAppEvent(OAKSCRIPT_OPEN_EVENT, (d) => {
      const id = d?.scriptId;
      if (!id) return;
      openScript(id);
      setMinimized(false);
    }),
  );

  // ── Console + execution engine ────────────────────────────────────────────
  type LogEntry = {
    time: string;
    kind: "info" | "error";
    text: string;
    loc?: { line: number; col: number };
  };
  const [consoleOpen, setConsoleOpen] = createSignal(kv.getItem(CONSOLE_KEY) === "1");
  const [logs, setLogs] = createSignal<LogEntry[]>([]);
  let consoleRef: HTMLDivElement | undefined;
  // Shared with the chart layer — a script compiled here is hot for chart runs.
  const engine = getOakEngine();
  // A script that declares strategy() goes on the chart as a strategy
  // (Strategy Tester) rather than as an indicator.
  const [isStrategy, setIsStrategy] = createSignal(!!currentScript().meta?.strategy);
  const chartIdsOf = (scriptId: string) => [userIndicatorId(scriptId), userStrategyId(scriptId)];
  /** The type id this script is on the chart with (any instance), if any. */
  const idOnChart = () => chartIdsOf(currentScript().id).find((id) => props.indicators.some((x) => typeIdOf(x) === id));
  const onChart = () => idOnChart() !== undefined;
  function toggleOnChart(): void {
    // A built-in: "Add to chart" adds the built-in study (one more instance), as the reference does.
    const b = builtin();
    if (b) {
      props.onAddIndicator(b.typeId);
      log("info", translateWith("\"{0}\" added to chart.", b.name));
      return;
    }
    const id = currentScript().id;
    props.onToggleIndicator(idOnChart() ?? (isStrategy() ? userStrategyId(id) : userIndicatorId(id)));
  }

  function log(kind: LogEntry["kind"], text: string, loc?: LogEntry["loc"]): void {
    const time = new Date().toLocaleTimeString("en-GB", { hour12: false });
    setLogs((l) => [...l.slice(-(MAX_LOG_ENTRIES - 1)), { time, kind, text, loc }]);
  }

  // ── Profiler mode (#312) ─────────────────────────────────────────────────
  // On for the editor; the shown stored script is the one compiled with the timers, its runs' profile is shown.
  const [profiler, setProfiler] = createSignal(false);
  const [profile, setProfile] = createSignal<OakProfile | null>(null);
  const [revealSlowest, setRevealSlowest] = createSignal(0);
  let profiledId: string | null = null;
  onCleanup(
    engine.onProfile((scriptId, p) => {
      if (profiler() && !builtin() && scriptId === currentScript().id) setProfile(p);
    }),
  );
  /** Script `id` (null: none) is the one compiled with the timers; the one before is compiled without them again. */
  function applyProfiler(id: string | null): void {
    if (profiledId === id) return;
    const before = profiledId;
    profiledId = id;
    if (id) engine.setProfiled(id, true);
    if (before) {
      engine.setProfiled(before, false);
      const s = scripts.loadScript(before);
      if (s) {
        void engine.compile(before, s.source).then(
          (meta) => {
            notifyScriptCompiled(before, meta);
            notifyUserStrategyCompiled(before, meta);
          },
          () => {},
        );
      }
    }
  }
  function toggleProfiler(): void {
    if (builtin()) {
      showConfirm({
        title: "Read-only script",
        text: "A read-only script cannot be profiled. Make a copy of it to profile it.",
        mainText: "Make a copy",
        cancelText: null,
        onConfirm: copyBuiltinQuick,
      });
      return;
    }
    const on = !profiler();
    setProfiler(on);
    setProfile(null);
    if (on) setRevealSlowest((n) => n + 1);
    const s = currentScript();
    if (!on) applyProfiler(null);
    else void compileScript(s.id, scripts.loadScript(s.id)?.source ?? s.source);
    if (on && !onChart()) log("info", "Profiler mode: add the script to a chart to see the times of its lines.");
  }
  // Another script shown: its own profile comes with its runs.
  createEffect(on(() => currentScript().id, () => setProfile(null), { defer: true }));

  // ── Heavy script warning (#325) ──────────────────────────────────────────
  // The last whole calculation of the shown script's study on a chart; the warning shows while it took close to the
  // limit, unless closed for that script less than a day ago (`closedTick` re-reads that after a close).
  const [calculation, setCalculation] = createSignal<OakCalculation | undefined>();
  const [closedTick, setClosedTick] = createSignal(0);
  createEffect(on(() => currentScript().id, (id) => setCalculation(engine.calculation(id))));
  onCleanup(
    engine.onCalculation((scriptId, c) => {
      if (scriptId === currentScript().id) setCalculation(c);
    }),
  );
  const heavy = () => {
    closedTick();
    const c = calculation();
    // Out of its chart there is no profiler to point to (as the reference's).
    return !detached() && !builtin() && isHeavy(c) && !wasClosed(currentScript().id) ? c : undefined;
  };
  function closeHeavyWarning(): void {
    closeWarning(currentScript().id);
    setClosedTick((n) => n + 1);
  }
  /** The warning's "the profiler." link: Profiler mode on, the warning closed (nothing while the mode is on). */
  function profileHeavyScript(): void {
    if (profiler()) return;
    toggleProfiler();
    closeHeavyWarning();
  }

  async function compileScript(scriptId: string, source: string): Promise<void> {
    const name = scripts.loadScript(scriptId)?.name ?? "script";
    // The shown script compiles with the timers in profiler mode (a script switch moves them).
    if (scriptId === currentScript().id && !builtin()) applyProfiler(profiler() ? scriptId : null);
    log("info", "Compiling...");
    try {
      const meta = await engine.compile(scriptId, source);
      // Persist the compiled shape and redraw the study on any chart using it.
      notifyScriptCompiled(scriptId, meta);
      notifyUserStrategyCompiled(scriptId, meta);
      props.onScriptChange?.({ kind: "compiled", scriptId, source });
      if (scriptId === currentScript().id) setIsStrategy(!!meta.strategy);
      log("info", translateWith("\"{0}\" compiled.", name));
    } catch (err) {
      if (err instanceof OakEngineError) {
        const { line, col } = err.detail;
        log("error", err.detail.message, line !== undefined ? { line, col: col ?? 1 } : undefined);
      } else {
        log("error", String(err));
      }
    }
  }

  // Why the shown script, on a chart, calculates every bar on each live update instead of the newest bars only (the
  // runtime names what it cannot resume): shown in the status bar and logged once per reason.
  const [fullRun, setFullRun] = createSignal<string | null>(null);
  function readFullRun(): void {
    const id = currentScript().id;
    const reason = builtin() ? null : (userScriptFullRunReason(id) ?? userStrategyFullRunReason(id));
    if (reason === fullRun()) return;
    setFullRun(reason);
    if (reason) log("info", translateWith("Live updates recalculate every bar: {0}.", reason));
  }
  onCleanup(onAppEvent(OAKSCRIPT_UPDATED_EVENT, readFullRun));
  onCleanup(onAppEvent(STRATEGY_UPDATED_EVENT, readFullRun));
  createEffect(on(() => [currentScript().id, builtin()], readFullRun));

  // Opening a script (including the initial one) logs + compiles it. When the
  // editor opens on a built-in, the held stored script is not "opened".
  let holding = !!startBuiltin;
  createEffect(
    on(
      () => currentScript().id,
      (id) => {
        if (holding) {
          holding = false;
          return;
        }
        const s = scripts.loadScript(id);
        if (!s) return;
        log("info", translateWith("\"{0}\" opened", s.name));
        void compileScript(id, s.source);
      },
    ),
  );

  // ── Script menu actions ───────────────────────────────────────────────────
  /** "Make a copy…": the reference's "Make copy of script" dialog, name "<name> copy" selected; the copy is a
   *  stored script, opened. */
  function copyScript(): void {
    const b = builtin();
    const held = currentScript();
    showRename({
      title: "Make copy of script",
      label: "New script name",
      maxLength: 128,
      names: [],
      replaceText: () => "",
      initialValue: `${shownName()} copy`,
      saveText: "Make copy",
      onSave: (name) => {
        const copy = b ? scripts.createScript(name, b.source) : scripts.duplicateScript(held.id, name);
        if (copy) openScript(copy.id);
      },
    });
  }

  /** Banner link "make a copy.": a new script with the built-in's source, named as a new script is
   *  ("Untitled script"; the reference opens an unsaved "Untitled script"). */
  function copyBuiltinQuick(): void {
    const b = builtin();
    if (!b) return;
    openScript(scripts.createScript(undefined, b.source).id);
  }

  /** Built-in… dialog pick: a new script with that built-in's source. */
  async function newFromBuiltin(typeId: string): Promise<void> {
    setBuiltinDialog(false);
    const source = await loadBuiltinSource(typeId);
    if (source === undefined) return;
    openScript(scripts.createScript(undefined, source).id);
  }

  function createNewScript(): void {
    const s = scripts.createScript();
    openScript(s.id);
  }

  function commitRename(value: string): void {
    setRenaming(false);
    const id = currentScript().id;
    scripts.renameScript(id, value);
    const s = scripts.loadScript(id);
    if (!s) return;
    notifyScriptRenamed(id);
    props.onScriptChange?.({ kind: "renamed", scriptId: id });
    setCurrentScript(s);
  }

  /** What the editor shows with its latest text: the pending autosave written first (the held script object keeps
   *  the text it was opened with). */
  function shownNow(): { name: string; source: string } {
    const b = builtin();
    if (b) return b;
    editorApi?.flush();
    return scripts.loadScript(currentScript().id) ?? currentScript();
  }

  /** A new Community post in Technical Analysis holding the script's code (and the chart it runs on); once posted,
   *  the script can update it ("Update post on Community"). */
  function shareScript(): void {
    const s = shownNow();
    requestShare({ to: "c:general", attach: true, title: s.name, body: "```js\n" + s.source.trim() + "\n```\n", script: builtin() ? undefined : currentScript().id });
  }

  /** The post the script was shared in (or opened from, its own post) takes its new code: the post opens in the
   *  Community panel's editor to review and save. */
  function updatePost(): void {
    shownNow();
    const s = scripts.loadScript(currentScript().id);
    if (s?.post?.own) requestPostUpdate(s.post.id, s.id);
  }
  const ownPost = () => (!builtin() && scripts.loadScript(currentScript().id)?.post?.own) || false;

  // A reader's script opened from a Community post: the post's newer code, when its author changed it since.
  const [postUpdate, setPostUpdate] = createSignal<{ scriptId: string; update: PostScriptUpdate } | null>(null);
  createEffect(
    on(
      () => (builtin() ? null : currentScript().id),
      (id) => {
        setPostUpdate(null);
        const link = id ? scripts.loadScript(id)?.post : undefined;
        if (!id || !link || link.own || !COMMUNITY_ENABLED) return;
        void communityApi.post(link.id).then(
          ({ post }) => {
            const s = scripts.loadScript(id);
            const update = s && !builtin() && currentScript().id === id ? newerCode(s, post) : null;
            if (update) setPostUpdate({ scriptId: id, update });
          },
          () => {}, // offline, or the post is gone: the script stays as it is
        );
      },
    ),
  );
  function takePostUpdate(): void {
    const u = postUpdate();
    if (!u) return;
    setPostUpdate(null);
    editorApi?.flush();
    takeUpdate(u.scriptId, u.update);
    log("info", translate("The code from the post is in the editor. Undo (Ctrl+Z) brings your version back."));
    const s = scripts.loadScript(u.scriptId);
    if (s) void compileScript(s.id, s.source);
  }
  function skipPostUpdate(): void {
    const u = postUpdate();
    if (!u) return;
    setPostUpdate(null);
    skipUpdate(u.scriptId, u.update.version);
  }

  function exportScript(): void {
    const s = shownNow();
    void saveFile(`${s.name.replace(/[\\/:*?"<>|]/g, "_")}.js`, s.source, "text/javascript");
  }

  function importScript(file: File): void {
    void file.text().then((text) => {
      const name = file.name.replace(/\.[^.]*$/, "") || "Imported script";
      const s = scripts.createScript(name);
      scripts.saveSource(s.id, text);
      openScript(s.id);
    });
  }

  /** Open script… pick: the stored script, made the current one. */
  function openFromList(id: string): void {
    setOpenDialog(false);
    openScript(id);
    setMinimized(false);
  }

  /** Script menu "Delete script": the current one (a built-in cannot be deleted). */
  function deleteScript(): void {
    if (builtin()) return;
    const { id, name } = currentScript();
    askDeleteScript(id, name);
  }

  /** Asks first (reference rule): the source cannot be had back. */
  function askDeleteScript(id: string, name: string): void {
    const charts = chartsShowingScript(id);
    confirmDelete({
      title: "Delete script?",
      text: charts
        ? translatePlural(
            charts,
            {
              one: "\"{1}\" will be deleted with its source code, and removed from {0} chart. This cannot be undone.",
              other: "\"{1}\" will be deleted with its source code, and removed from {0} charts. This cannot be undone.",
            },
            charts,
            name,
          )
        : translateWith("\"{0}\" will be deleted with its source code. This cannot be undone.", name),
      // The charts drop its studies on the store's notice (editor-placements).
      onConfirm: () => scripts.deleteScript(id),
    });
  }
  // The script the editor holds was deleted (here or in another window): the next stored one, or a fresh template.
  const offDeleted = scripts.onScriptDeleted((id) => {
    const s = currentScript();
    if (s.id !== id) return;
    log("info", translateWith("\"{0}\" deleted.", s.name));
    // Behind a built-in: the script to come back to, the built-in stays shown.
    if (builtin()) {
      const shown = scripts.currentScriptId();
      setCurrentScript(scripts.ensureCurrentScript());
      if (shown) scripts.setCurrentScriptId(shown);
      return;
    }
    const next = scripts.listScripts().find((m) => scripts.loadScript(m.id));
    if (next) openScript(next.id);
    else {
      const fresh = scripts.ensureCurrentScript();
      setCurrentScript(fresh);
      setIsStrategy(!!fresh.meta?.strategy);
    }
  });
  onCleanup(offDeleted);

  // Pin the console to its newest entry.
  createEffect(() => {
    logs();
    if (consoleRef) consoleRef.scrollTop = consoleRef.scrollHeight;
  });

  createEffect(() => {
    kv.setItem(HEIGHT_KEY, String(Math.round(height())));
    kv.setItem(MINIMIZED_KEY, minimizedUnder() ? "1" : "0");
    kv.setItem(CONSOLE_KEY, consoleOpen() ? "1" : "0");
  });

  /** Parent is the chart-pane flex column (chart canvas + this + BottomBar). */
  const maxHeight = () => Math.max(MIN_HEIGHT, (rootRef?.parentElement?.clientHeight ?? 0) - CHART_MIN);

  function beginResize(e: MouseEvent) {
    if (minimized() || maximized()) return;
    e.preventDefault();
    const startY = e.clientY;
    const startH = height();
    const maxH = maxHeight();
    const onMove = (ev: MouseEvent) =>
      setHeight(Math.min(maxH, Math.max(MIN_HEIGHT, startH + (startY - ev.clientY))));
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
    };
    document.body.style.cursor = "row-resize";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  const styleHeight = () => {
    if (maximized() || fills()) return "100%";
    if (minimized()) return "auto"; // header only
    return `${height()}px`;
  };

  return (
    <section
      ref={rootRef}
      class={fills() ? "oak-panel oak-panel--detached" : "oak-panel"}
      style={{ height: styleHeight() }}
      aria-label="OakScript Editor"
    >
      <Show when={!minimized() && !maximized() && !fills()}>
        <div
          class="oak-panel__resizer"
          onMouseDown={beginResize}
          role="separator"
          aria-orientation="horizontal"
          title="Resize"
        />
      </Show>
      <header class="oak-panel__header">
        <div class="oak-panel__header-left">
          <Show
            when={!renaming()}
            fallback={
              <input
                class="oak-panel__rename-input"
                value={currentScript().name}
                ref={(el) => setTimeout(() => { el.focus(); el.select(); })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitRename((e.currentTarget as HTMLInputElement).value);
                  else if (e.key === "Escape") setRenaming(false);
                }}
                onBlur={(e) => commitRename((e.currentTarget as HTMLInputElement).value)}
              />
            }
          >
            <button
              ref={nameBtn}
              type="button"
              class="oak-panel__name-btn"
              aria-haspopup="menu"
              aria-expanded={menuOpen()}
              onClick={() => setMenuOpen((o) => !o)}
            >
              <span class="oak-panel__logo">
                <Icon name="oak-editor-logo" size={18} />
              </span>
              <span class="oak-panel__title">{shownName()}</span>
              <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                <path d="M2.5 7.5 6 4l3.5 3.5" stroke="currentColor" stroke-width="1.2" />
              </svg>
            </button>
          </Show>
          <Show when={menuOpen()}>
            <OakScriptMenu
              anchor={nameBtn}
              scriptsList={scripts.recentScripts((id) => {
                const t = builtinTypeOf(id);
                return t ? builtinName(t) : pluginScript(id)?.name;
              })}
              currentId={shownId()}
              readOnly={builtin() !== null}
              onSelect={openScript}
              onCopy={copyScript}
              onShare={COMMUNITY_ENABLED ? shareScript : undefined}
              onUpdatePost={COMMUNITY_ENABLED && ownPost() ? updatePost : undefined}
              onRename={() => setRenaming(true)}
              onCreateNew={createNewScript}
              onBuiltin={() => setBuiltinDialog(true)}
              onOpen={() => setOpenDialog(true)}
              onExport={exportScript}
              onImport={() => importInputRef?.click()}
              onDelete={deleteScript}
              onClose={() => setMenuOpen(false)}
            />
          </Show>
          <input
            ref={importInputRef}
            type="file"
            accept=".js,.mjs,.ts,text/javascript"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = (e.currentTarget as HTMLInputElement).files?.[0];
              if (file) importScript(file);
              (e.currentTarget as HTMLInputElement).value = "";
            }}
          />
        </div>
        <div class="oak-panel__header-right">
          <button
            type="button"
            class="oak-panel__action-btn"
            onClick={toggleOnChart}
          >
            {!builtin() && onChart() ? "Remove from chart" : "Add to chart"}
          </button>
          <Tooltip text="More" side="top">
            <button
              ref={moreBtn}
              type="button"
              class="oak-panel__chrome-btn oak-panel__more-btn"
              aria-label="More"
              aria-haspopup="menu"
              aria-expanded={moreOpen()}
              onClick={() => setMoreOpen((o) => !o)}
            >
              <Icon name="dt-more" size={22} />
              {/* The release notes of this engine version are not read yet. */}
              <Show when={releaseNotesNew()}>
                <span class="oak-panel__more-dot" aria-hidden="true" />
              </Show>
            </button>
          </Tooltip>
          <Show when={moreOpen()}>
            <OakScriptMoreMenu
              anchor={moreBtn}
              profiler={detached() ? null : profiler()}
              openEditor={
                !props.onOpenEditor
                  ? []
                  : detached()
                    ? ["in-place"]
                    : isTauri()
                      ? ["window", "tab"]
                      : ["tab"]
              }
              onOpenEditor={(where) => props.onOpenEditor?.(where)}
              onEditorSettings={() => setSettingsOpen(true)}
              onProfiler={toggleProfiler}
              onLogs={() => (props.onLogs ? props.onLogs(currentScript().id) : openScriptLogs({ scriptId: currentScript().id }))}
              onCommandPalette={() => {
                setMinimized(false);
                editorApi?.commandPalette();
              }}
              onShortcuts={props.placement === "window" ? undefined : () => setShortcutsOpen(true)}
              onClose={() => setMoreOpen(false)}
            />
          </Show>
          <Show when={settingsOpen()}>
            <EditorSettingsDialog onClose={() => setSettingsOpen(false)} />
          </Show>
          <Show when={!fills()}>
          <Tooltip text={minimized() ? "Restore" : "Minimize"} side="top">
            <button
              type="button"
              class="oak-panel__chrome-btn"
              aria-label={minimized() ? "Restore" : "Minimize"}
              onClick={() => {
                setMaximized(false);
                setMinimized((m) => !m);
              }}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d={minimized() ? "M4 9.5 8 5.5l4 4" : "M4 6.5l4 4 4-4"}
                  stroke="currentColor"
                  stroke-width="1.2"
                />
              </svg>
            </button>
          </Tooltip>
          <Tooltip text={maximized() ? "Restore" : "Maximize"} side="top">
            <button
              type="button"
              class="oak-panel__chrome-btn"
              aria-label={maximized() ? "Restore" : "Maximize"}
              onClick={() => {
                setMinimized(false);
                setMaximized((m) => !m);
              }}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <Show
                  when={maximized()}
                  fallback={<rect x="3.5" y="3.5" width="9" height="9" stroke="currentColor" stroke-width="1.2" />}
                >
                  <path d="M5.5 3.5h7v7M3.5 5.5h7v7h-7z" stroke="currentColor" stroke-width="1.2" />
                </Show>
              </svg>
            </button>
          </Tooltip>
          <Tooltip text={translateAs("Close", "action")} side="top">
            <button
              type="button"
              class="oak-panel__chrome-btn"
              aria-label="Close"
              onClick={props.onClose}
            >
              <Icon name="tab-close" size={16} />
            </button>
          </Tooltip>
          </Show>
        </div>
      </header>
      <Show when={builtin() && !minimized()}>
        <div class="oak-panel__readonly" role="note" data-qa-id="oakscript-readonly">
          <span class="oak-panel__readonly-icon" aria-hidden="true">
            <svg viewBox="0 0 18 18" width="22" height="22">
              <path fill="currentColor" fill-rule="evenodd" d="M9 1a8 8 0 1 1 0 16A8 8 0 0 1 9 1Zm-.9 3.5h1.8l-.3 6.2H8.4l-.3-6.2ZM9 12a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z" />
            </svg>
          </span>
          <span>
            <span class="oak-panel__readonly-header">This script is read-only.</span>
            <span>To edit its code you can</span>
            <a class="oak-panel__readonly-link" role="button" onClick={copyBuiltinQuick}>make a copy.</a>
          </span>
        </div>
      </Show>
      <Show when={!minimized() && postUpdate()}>
        {(u) => (
          <div class="oak-panel__readonly" role="note" data-qa-id="oakscript-post-update">
            <span class="oak-panel__readonly-icon" aria-hidden="true">
              <svg viewBox="0 0 18 18" width="22" height="22">
                <path fill="currentColor" fill-rule="evenodd" d="M9 1a8 8 0 1 1 0 16A8 8 0 0 1 9 1Zm-.9 3.5h1.8l-.3 6.2H8.4l-.3-6.2ZM9 12a1 1 0 1 1 0 2 1 1 0 0 1 0-2Z" />
              </svg>
            </span>
            <span>
              <span class="oak-panel__readonly-header">New version in the post.</span>
              <span>{translateWith("{0} changed this script's code in the Community post on {1}.", u().update.author ?? translate("The author"), dayText(u().update.version))}</span>{" "}
              <a class="oak-panel__readonly-link" role="button" onClick={takePostUpdate}>Use the new code.</a>
            </span>
            <button type="button" class="oak-panel__readonly-close" aria-label="Keep my version" title="Keep my version" onClick={skipPostUpdate}>
              <svg viewBox="0 0 14 14" width="12" height="12" aria-hidden="true">
                <path stroke="currentColor" stroke-width="1.2" d="M2 2l10 10M12 2 2 12" vector-effect="non-scaling-stroke" />
              </svg>
            </button>
          </div>
        )}
      </Show>
      <Show when={!minimized() && heavy()}>
        {(c) => (
          <div class="oak-panel__readonly is-error" role="note" data-qa-id="oakscript-heavy">
            <span class="oak-panel__readonly-icon" aria-hidden="true">
              <Icon name="oak-profiler-hot" size={22} />
            </span>
            <span>
              <span class="oak-panel__readonly-header">Heavy script.</span>
              <span>{translateWith("This script is close to its runtime limit ({0}s). Optimize it with", limitSeconds(c()))}</span>
              <a class="oak-panel__readonly-link" role="button" onClick={profileHeavyScript}>the profiler.</a>
            </span>
            <button type="button" class="oak-panel__readonly-close" aria-label="Close" onClick={closeHeavyWarning}>
              <svg viewBox="0 0 14 14" width="12" height="12" aria-hidden="true">
                <path stroke="currentColor" stroke-width="1.2" d="M2 2l10 10M12 2 2 12" vector-effect="non-scaling-stroke" />
              </svg>
            </button>
          </div>
        )}
      </Show>
      <Show when={builtinDialog()}>
        <BuiltinScriptDialog onPick={(t) => void newFromBuiltin(t)} onClose={() => setBuiltinDialog(false)} />
      </Show>
      <Show when={openDialog()}>
        <OpenScriptDialog
          currentId={builtin() ? "" : currentScript().id}
          onPick={openFromList}
          onDelete={askDeleteScript}
          onClose={() => setOpenDialog(false)}
        />
      </Show>
      <Show when={!minimized()}>
        <div class="oak-panel__body">
          <Suspense fallback={<div class="ot-empty-state">Loading editor…</div>}>
            <OakScriptEditor
              theme={props.theme}
              scriptId={currentScript().id}
              readOnly={builtin() ? { id: shownId(), source: builtin()!.source } : null}
              onCursor={(line, col) => setCursor({ line, col })}
              onSaved={(scriptId, source) => void compileScript(scriptId, source)}
              profile={profiler() && !builtin() ? profile() : null}
              revealSlowest={revealSlowest()}
              onReady={(api) => (editorApi = api)}
              onOpenScript={() => setOpenDialog(true)}
              onOpenEditor={!detached() && props.onOpenEditor ? (where) => props.onOpenEditor?.(where) : undefined}
              canOpenWindow={isTauri()}
            />
          </Suspense>
        </div>
        <Show when={consoleOpen()}>
          <div class="oak-console" ref={consoleRef} role="log" aria-label="OakScript console">
            <For each={logs()}>
              {(e) => (
                <div class={"oak-console__row" + (e.kind === "error" ? " oak-console__row--error" : "")}>
                  <span class="oak-console__time">{e.time}</span>
                  <span class="oak-console__msg">
                    <Show when={e.loc}>
                      <span class="oak-console__badge">{translateWith("Error at {0}:{1}", e.loc!.line, e.loc!.col)}</span>
                    </Show>
                    {e.text}
                  </span>
                </div>
              )}
            </For>
          </div>
        </Show>
        <footer class="oak-panel__status">
          <div class="oak-panel__status-left">
            <Tooltip text="Console" side="top">
              <button
                type="button"
                class="oak-panel__chrome-btn"
                aria-label="Console"
                aria-pressed={consoleOpen()}
                onClick={() => setConsoleOpen((o) => !o)}
              >
                <Icon name="oak-console" size={16} />
              </button>
            </Tooltip>
          </div>
          <div class="oak-panel__status-right">
            <Show when={detached()}>
              <Tooltip
                text={props.linked ? "Linked with chart, all is fine." : "Link with chart was lost. Open the editor in the closed tab to relink."}
                side="top"
              >
                <span class="oak-panel__status-item oak-panel__link" classList={{ "is-linked": !!props.linked }} data-qa-id="oakscript-link-status">
                  {props.linked ? "Linked" : "Unlinked"}
                  <span class="oak-panel__link-mark">
                    <Icon name="oak-linked" size={14} />
                  </span>
                </span>
              </Tooltip>
            </Show>
            <Show when={fullRun()}>
              {(reason) => (
                <Tooltip text={translateWith("Live updates recalculate every bar: {0}", translate(reason()))} side="top">
                  <span class="oak-panel__status-item">Full recalculation</span>
                </Tooltip>
              )}
            </Show>
            <Show when={cursor()}>
              {(c) => (
                <span class="oak-panel__status-item">{translateWith("Line {0}, Col {1}", c().line, c().col)}</span>
              )}
            </Show>
            <span class="oak-panel__status-item" data-no-translate>{ENGINE_LABEL}</span>
          </div>
        </footer>
      </Show>
    </section>
  );
}
