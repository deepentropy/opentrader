/*
 * The flows of the script menu and of the editor's dialogs: make a copy, new script (blank or from a built-in),
 * rename, open from the list, import and export a file, delete; with the Community, share the script in a post,
 * update that post, and take the newer code of the post a reader's script came from.
 *
 * Made once while the panel is set up, after the session and the runs: its effect and listener are the panel's.
 */
import { createEffect, createSignal, on, onCleanup } from "solid-js";
import { confirmDelete, showRename } from "../../../components/Dialogs";
import { COMMUNITY_ENABLED, api as communityApi } from "../../../data/community/api";
import { newerCode, skipUpdate, takeUpdate, type PostScriptUpdate } from "../../../data/community/post-scripts";
import { requestPostUpdate, requestShare } from "../../../data/community/share";
import * as scripts from "../../../data/oakscript-store";
import { saveFile } from "../../../data/save-file";
import { translate, translateWith } from "../../../i18n/translator";
import { notifyScriptRenamed } from "../../chart/indicators/user-scripts";
import { chartsShowingScript } from "../../shell/tabs";
import { loadBuiltinSource } from "../builtin-sources";
import type { ScriptLog } from "./script-console";
import { deleteScriptText, exportFileName, importedScriptName, sharePostBody } from "./script-files";
import type { ScriptSession } from "./script-session";

export type ScriptFlows = ReturnType<typeof createScriptFlows>;

export function createScriptFlows(
  props: { onScriptChange?: (change: { kind: "compiled"; scriptId: string; source: string } | { kind: "renamed"; scriptId: string }) => void },
  deps: Pick<ScriptSession, "currentScript" | "setCurrentScript" | "builtin" | "shownName" | "openScript" | "setIsStrategy"> & {
    log: ScriptLog;
    compileScript: (scriptId: string, source: string) => Promise<void>;
    setBuiltinDialog: (open: boolean) => void;
    setOpenDialog: (open: boolean) => void;
    setMinimized: (on: boolean) => void;
    /** The editor, once it is ready: its pending autosave is written before the text is read. */
    editorApi: () => { flush: () => void } | undefined;
  },
) {
  const { currentScript, setCurrentScript, builtin, shownName, openScript, setIsStrategy, log, compileScript, setBuiltinDialog, setOpenDialog, setMinimized, editorApi } = deps;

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
    editorApi()?.flush();
    return scripts.loadScript(currentScript().id) ?? currentScript();
  }

  /** A new Community post in Technical Analysis holding the script's code (and the chart it runs on); once posted,
   *  the script can update it ("Update post on Community"). */
  function shareScript(): void {
    const s = shownNow();
    requestShare({ to: "c:general", attach: true, title: s.name, body: sharePostBody(s.source), script: builtin() ? undefined : currentScript().id });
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
    editorApi()?.flush();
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
    void saveFile(exportFileName(s.name), s.source, "text/javascript");
  }

  function importScript(file: File): void {
    void file.text().then((text) => {
      const name = importedScriptName(file.name);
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
    confirmDelete({
      title: "Delete script?",
      text: deleteScriptText(name, chartsShowingScript(id)),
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

  return {
    copyScript,
    copyBuiltinQuick,
    newFromBuiltin,
    createNewScript,
    commitRename,
    shareScript,
    updatePost,
    ownPost,
    postUpdate,
    takePostUpdate,
    skipPostUpdate,
    exportScript,
    importScript,
    openFromList,
    deleteScript,
    askDeleteScript,
  };
}
