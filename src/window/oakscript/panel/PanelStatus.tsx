/*
 * The status bar of the script editor panel: the console's switch on the left; on the right whether an editor out of
 * its chart is still linked to it, "Full recalculation" when the script's live updates recalculate every bar, the
 * cursor's place and the engine's version.
 */
import { Show } from "solid-js";
import oakPackage from "../../../../node_modules/oakscriptjs/package.json";
import { Icon } from "../../../components/Icon";
import { Tooltip } from "../../../components/Tooltip";
import { translate, translateWith } from "../../../i18n/translator";

/** Engine version shown in the status bar, read from the installed package. */
const ENGINE_LABEL = `OakScript v${oakPackage.version}`;

export function PanelStatus(props: {
  consoleOpen: boolean;
  setConsoleOpen: (open: boolean) => void;
  /** Out of its chart, in a tab or a window of its own. */
  detached: boolean;
  /** Out of its chart: its chart tab is still there. */
  linked?: boolean;
  /** Why the script's live updates recalculate every bar, if they do. */
  fullRun: string | null;
  cursor: { line: number; col: number } | null;
}) {
  const consoleOpen = () => props.consoleOpen;
  const setConsoleOpen = (open: boolean) => props.setConsoleOpen(open);
  const detached = () => props.detached;
  const fullRun = () => props.fullRun;
  const cursor = () => props.cursor;

  return (
    <footer class="oak-panel__status">
      <div class="oak-panel__status-left">
        <Tooltip text="Console" side="top">
          <button
            type="button"
            class="oak-panel__chrome-btn"
            aria-label="Console"
            aria-pressed={consoleOpen()}
            onClick={() => setConsoleOpen(!consoleOpen())}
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
  );
}
