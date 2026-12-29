/*
 * The header of the script editor panel, its toolbar: on the left the script's name, which opens the script menu
 * (copy, rename, new, recently used, open, import, export, delete) and turns into a field while renaming; on the
 * right Add to chart / Remove from chart, the More menu (editor settings, profiler, logs, command palette, where the
 * editor is), and, under the chart only, Minimize, Maximize and Close.
 *
 * The menus' open state and the rename field are the header's own; what the rows do is the panel's (session, flows,
 * runs, size).
 */
import { Show, createSignal } from "solid-js";
import { Button } from "../../../components/Button";
import { Icon, IconSvg } from "../../../components/Icon";
import { Tooltip } from "../../../components/Tooltip";
import { COMMUNITY_ENABLED } from "../../../data/community/api";
import * as scripts from "../../../data/oakscript-store";
import { pluginScript } from "../../../data/plugin-scripts";
import { translateAs } from "../../../i18n/translator";
import { setShortcutsOpen } from "../../shell/app-dialogs";
import { isTauri } from "../../shell/window-bridge";
import { builtinName, builtinTypeOf } from "../builtin-sources";
import type { DetachMode } from "../detached-editor";
import { EditorSettingsDialog } from "../EditorSettingsDialog";
import { releaseNotesNew } from "../help-links";
import { openScriptLogs } from "../logs/script-logs";
import { OakScriptMenu } from "../OakScriptMenu";
import { OakScriptMoreMenu } from "../OakScriptMoreMenu";
import { fillsItsPlace, isDetached, openEditorChoices, type PanelShell, type Placement } from "./panel-shell";
import type { ScriptFlows } from "./script-flows";
import type { ScriptRun } from "./script-run";
import type { ScriptSession } from "./script-session";

export function PanelHeader(props: {
  session: ScriptSession;
  flows: ScriptFlows;
  run: ScriptRun;
  shell: PanelShell;
  placement?: Placement;
  /** More menu "Open editor": New window / New tab (under the chart), In-place (out of it). */
  onOpenEditor?: (where: "in-place" | DetachMode) => void;
  /** More menu "Logs" (default: this window's logs panel). */
  onLogs?: (scriptId: string) => void;
  onClose: () => void;
  /** The editor, once it is ready. */
  editorApi: () => { commandPalette: () => void; flush: () => void } | undefined;
  setBuiltinDialog: (open: boolean) => void;
  setOpenDialog: (open: boolean) => void;
}) {
  // Made once by the panel: the same four objects for its whole life.
  const { currentScript, builtin, shownName, shownId, openScript } = props.session;
  const { copyScript, shareScript, ownPost, updatePost, createNewScript, exportScript, importScript, deleteScript } = props.flows;
  const { toggleOnChart, onChart, profiler, toggleProfiler } = props.run;
  const { minimized, setMinimized, maximized, toggleMinimized, toggleMaximized } = props.shell;
  const detached = () => isDetached(props.placement);
  const fills = () => fillsItsPlace(props.placement);
  const editorApi = () => props.editorApi();
  const setBuiltinDialog = (open: boolean) => props.setBuiltinDialog(open);
  const setOpenDialog = (open: boolean) => props.setOpenDialog(open);

  const [menuOpen, setMenuOpen] = createSignal(false);
  let nameBtn!: HTMLButtonElement;
  const [renaming, setRenaming] = createSignal(false);
  const [moreOpen, setMoreOpen] = createSignal(false);
  const [settingsOpen, setSettingsOpen] = createSignal(false);
  let moreBtn!: HTMLButtonElement;
  let importInputRef: HTMLInputElement | undefined;

  function commitRename(value: string): void {
    setRenaming(false);
    props.flows.commitRename(value);
  }

  return (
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
            <IconSvg name="ui-caret-up-12" />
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
        <Button size={24} tone="secondary" class="oak-panel__action-btn" onClick={toggleOnChart}>
          {!builtin() && onChart() ? "Remove from chart" : "Add to chart"}
        </Button>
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
            openEditor={openEditorChoices({ canMove: !!props.onOpenEditor, detached: detached(), desktop: isTauri() })}
            onOpenEditor={(where) => {
              // The editor opened there starts from the text shown here.
              editorApi()?.flush();
              props.onOpenEditor?.(where);
            }}
            onEditorSettings={() => setSettingsOpen(true)}
            onProfiler={toggleProfiler}
            onLogs={() => (props.onLogs ? props.onLogs(currentScript().id) : openScriptLogs({ scriptId: currentScript().id }))}
            onCommandPalette={() => {
              setMinimized(false);
              editorApi()?.commandPalette();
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
            onClick={toggleMinimized}
          >
            <IconSvg name={minimized() ? "ui-caret-up-16-s" : "ui-caret-down-16-s"} />
          </button>
        </Tooltip>
        <Tooltip text={maximized() ? "Restore" : "Maximize"} side="top">
          <button
            type="button"
            class="oak-panel__chrome-btn"
            aria-label={maximized() ? "Restore" : "Maximize"}
            onClick={toggleMaximized}
          >
            <IconSvg name={maximized() ? "ui-win-restore-16" : "ui-win-maximize-16"} />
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
  );
}
