/*
 * What the script editor shows: a stored script, or a built-in's or a data plugin's source read-only, with the stored
 * script kept behind it to come back to. Opening one (the script menu, a study's "Source code", a plugin's new
 * version) logs it and compiles a stored script; the legends and the editor's tab are told what is shown.
 *
 * Made once while the panel is set up: its effects and listeners are the panel's.
 */
import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import * as scripts from "../../../data/oakscript-store";
import { onAppEvent } from "../../../data/app-events";
import { isPluginScriptId, isPluginStrategy, onPluginScriptsChanged } from "../../../data/plugin-scripts";
import { translateWith } from "../../../i18n/translator";
import { OAKSCRIPT_OPEN_EVENT, userIndicatorId } from "../../chart/indicators/user-scripts";
import { userStrategyId } from "../../chart/indicators/strategy-entries";
import { builtinName, builtinScriptId, builtinTypeOf, loadBuiltinSource } from "../builtin-sources";
import { setOpenedScript, setShownScriptName } from "../editor-state";
import type { OakProfile } from "../engine-types";
import type { ScriptLog } from "./script-console";

export type ScriptSession = ReturnType<typeof createScriptSession>;

export function createScriptSession(deps: {
  log: ScriptLog;
  /** The script's runs (script-run.ts), made after the session: called once the panel is set up. */
  compileScript: (scriptId: string, source: string) => Promise<void>;
  applyProfiler: (id: string | null) => void;
  setProfile: (p: OakProfile | null) => void;
  setMinimized: (on: boolean) => void;
}) {
  const { log, compileScript, applyProfiler, setProfile, setMinimized } = deps;

  // The editor's current item: a built-in or a plugin's script shown read-only, else the stored script
  // `currentScript` (kept as the one to come back to).
  const startBuiltin = builtinTypeOf(scripts.currentScriptId() ?? "");
  const startPlugin = isPluginScriptId(scripts.currentScriptId() ?? "") ? scripts.currentScriptId() : null;
  const [currentScript, setCurrentScript] = createSignal(startBuiltin || startPlugin ? storedFallback() : scripts.ensureCurrentScript());
  /** The read-only item shown: `typeId` is what Add to chart adds; `script`, a plugin's script id (#402). */
  const [builtin, setBuiltin] = createSignal<{ typeId: string; name: string; source: string; script?: string } | null>(null);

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
  // A script that declares strategy() goes on the chart as a strategy
  // (Strategy Tester) rather than as an indicator.
  const [isStrategy, setIsStrategy] = createSignal(!!currentScript().meta?.strategy);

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

  return {
    /** The editor opened on a built-in: the stored script held behind it is not "opened". */
    startedOnBuiltin: !!startBuiltin,
    currentScript,
    setCurrentScript,
    builtin,
    isStrategy,
    setIsStrategy,
    shownName,
    shownId,
    openScript,
  };
}
