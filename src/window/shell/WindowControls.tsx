/*
 * WindowControls — minimize / maximize-restore / close buttons for the
 * frameless window. Now that native decorations are off (tauri.conf.json),
 * these live at the right edge of the `.tab-bar`, merging the OS title bar
 * into the chart-tab strip.
 *
 * Tauri-only: outside the shell (plain browser / verify harness) the native
 * chrome — if any — still applies, so we render nothing and stay a no-op.
 */
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { isTauri } from "./window-bridge";
import { IconSvg } from "../../components/Icon";

export function WindowControls() {
  if (!isTauri()) return null;

  const appWindow = getCurrentWindow();
  const [maximized, setMaximized] = createSignal(false);

  const sync = () => appWindow.isMaximized().then(setMaximized).catch(() => {});

  onMount(() => {
    void sync();
    // Track OS-driven size changes (snap, drag-to-edge, double-click) so the
    // maximize/restore glyph stays correct.
    const unlisten = appWindow.onResized(() => void sync());
    onCleanup(() => void unlisten.then((f) => f()).catch(() => {}));
  });

  return (
    <div class="window-controls">
      <button
        class="window-control"
        aria-label="Minimize"
        title="Minimize"
        tabIndex={-1}
        onClick={() => void appWindow.minimize()}
      >
        <IconSvg name="ui-win-minimize-10" />
      </button>
      <button
        class="window-control"
        aria-label={maximized() ? "Restore" : "Maximize"}
        title={maximized() ? "Restore" : "Maximize"}
        tabIndex={-1}
        onClick={() => void appWindow.toggleMaximize()}
      >
        <Show
          when={maximized()}
          fallback={
            <IconSvg name="ui-win-maximize-10" />
          }
        >
          {/* Restore — two offset squares. */}
          <IconSvg name="ui-win-restore-10" />
        </Show>
      </button>
      <button
        class="window-control window-control-close"
        aria-label="Close"
        tabIndex={-1}
        onClick={() => void appWindow.close()}
      >
        <IconSvg name="ui-win-close-10" />
      </button>
    </div>
  );
}
