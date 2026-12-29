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
 *
 * This file is the panel's frame and what ties its parts (panel/): its size (panel-shell.ts), what it shows
 * (script-session.ts), the script's runs (script-run.ts), the menu's flows (script-flows.ts), the console
 * (script-console.ts), and the views: PanelHeader, PanelNotices, PanelConsole, PanelStatus.
 */
import { Show, Suspense, createEffect, createSignal, lazy } from "solid-js";
import { createResizeDrag } from "../../components/resize-drag";
import type { DetachMode } from "./detached-editor";
import { BuiltinScriptDialog } from "./BuiltinScriptDialog";
import { OpenScriptDialog } from "./OpenScriptDialog";
import { isTauri } from "../shell/window-bridge";
import { PanelConsole } from "./panel/PanelConsole";
import { PanelHeader } from "./panel/PanelHeader";
import { PanelNotices } from "./panel/PanelNotices";
import { PanelStatus } from "./panel/PanelStatus";
import { createPanelShell, fillsItsPlace, isDetached, type Placement } from "./panel/panel-shell";
import { createScriptConsole } from "./panel/script-console";
import { createScriptFlows, type ScriptFlows } from "./panel/script-flows";
import { createScriptRun, type ScriptRun } from "./panel/script-run";
import { createScriptSession } from "./panel/script-session";

// Monaco (and the oakscriptjs typings) stay in this lazy chunk — nothing
// editor-sized loads until the drawer first opens.
const OakScriptEditor = lazy(() => import("./OakScriptEditor"));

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
  placement?: Placement;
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
  const detached = () => isDetached(props.placement);
  const fills = () => fillsItsPlace(props.placement);
  const shell = createPanelShell(fills);
  const { minimized, maximized, setMinimized, styleHeight } = shell;
  const [cursor, setCursor] = createSignal<{ line: number; col: number } | null>(null);
  let rootRef: HTMLElement | undefined;
  // The dialogs are opened from the script menu and from the editor (Ctrl+O).
  const [builtinDialog, setBuiltinDialog] = createSignal(false);
  const [openDialog, setOpenDialog] = createSignal(false);
  let editorApi: { commandPalette: () => void; flush: () => void } | undefined;

  const { consoleOpen, setConsoleOpen, logs, log } = createScriptConsole();
  let consoleRef: HTMLDivElement | undefined;

  // What is shown, its runs and the menu's flows, made in this order (their effects run in it). They call each
  // other: the ones made later are reached through a function, called once the panel is set up.
  const session = createScriptSession({
    log,
    compileScript: (scriptId, source) => run.compileScript(scriptId, source),
    applyProfiler: (id) => run.applyProfiler(id),
    setProfile: (p) => run.setProfile(p),
    setMinimized,
  });
  const { currentScript, builtin, shownId } = session;
  const run: ScriptRun = createScriptRun(props, { ...session, log, detached, copyBuiltinQuick: () => flows.copyBuiltinQuick() });
  const { compileScript, profiler, profile, revealSlowest, fullRun } = run;
  const flows: ScriptFlows = createScriptFlows(props, { ...session, log, compileScript, setBuiltinDialog, setOpenDialog, setMinimized, editorApi: () => editorApi });
  const { newFromBuiltin, openFromList, askDeleteScript } = flows;

  // Pin the console to its newest entry, also when it opens (its list is made again, at the top).
  createEffect(() => {
    logs();
    if (consoleOpen() && consoleRef) consoleRef.scrollTop = consoleRef.scrollHeight;
  });

  /** Parent is the chart-pane flex column (chart canvas + this + BottomBar). */
  const columnHeight = () => rootRef?.parentElement?.clientHeight ?? 0;

  const beginResize = createResizeDrag({
    axis: "y",
    direction: -1,
    cursor: "row-resize",
    start: () => shell.resizeStart(columnHeight),
    onMove: (h) => shell.setHeight(h),
  });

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
      <PanelHeader
        session={session}
        flows={flows}
        run={run}
        shell={shell}
        placement={props.placement}
        onOpenEditor={props.onOpenEditor}
        onLogs={props.onLogs}
        onClose={props.onClose}
        editorApi={() => editorApi}
        setBuiltinDialog={setBuiltinDialog}
        setOpenDialog={setOpenDialog}
      />
      <PanelNotices session={session} flows={flows} run={run} shell={shell} />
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
          <PanelConsole logs={logs()} ref={(el) => (consoleRef = el)} />
        </Show>
        <PanelStatus consoleOpen={consoleOpen()} setConsoleOpen={setConsoleOpen} detached={detached()} linked={props.linked} fullRun={fullRun()} cursor={cursor()} />
      </Show>
    </section>
  );
}
