/*
 * The notices under the header of the script editor panel, none while it is minimized: a read-only script (its link
 * makes a copy), a newer version of the code in the Community post the script came from, and "Heavy script." (#325),
 * whose link turns Profiler mode on.
 */
import { Show } from "solid-js";
import { date as dayText } from "../../../community-shared/dates";
import { Icon, IconSvg } from "../../../components/Icon";
import { Tooltip } from "../../../components/Tooltip";
import { translate, translateWith } from "../../../i18n/translator";
import { limitSeconds } from "../heavy-script";
import type { PanelShell } from "./panel-shell";
import type { ScriptFlows } from "./script-flows";
import type { ScriptRun } from "./script-run";
import type { ScriptSession } from "./script-session";

export function PanelNotices(props: { session: ScriptSession; flows: ScriptFlows; run: ScriptRun; shell: PanelShell }) {
  // Made once by the panel: the same four objects for its whole life.
  const { builtin } = props.session;
  const { copyBuiltinQuick, postUpdate, takePostUpdate, skipPostUpdate } = props.flows;
  const { heavy, profileHeavyScript, closeHeavyWarning } = props.run;
  const { minimized } = props.shell;

  return (
    <>
      <Show when={builtin() && !minimized()}>
        <div class="oak-panel__readonly" role="note" data-qa-id="oakscript-readonly">
          <span class="oak-panel__readonly-icon" aria-hidden="true">
            <IconSvg name="ui-warning-circle-fill-22" />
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
              <IconSvg name="ui-warning-circle-fill-22" />
            </span>
            <span>
              <span class="oak-panel__readonly-header">New version in the post.</span>
              <span>{translateWith("{0} changed this script's code in the Community post on {1}.", u().update.author ?? translate("The author"), dayText(u().update.version))}</span>{" "}
              <a class="oak-panel__readonly-link" role="button" onClick={takePostUpdate}>Use the new code.</a>
            </span>
            <Tooltip text="Keep my version" side="top">
              <button type="button" class="oak-panel__readonly-close" aria-label="Keep my version" onClick={skipPostUpdate}>
                <IconSvg name="ui-x-12" />
              </button>
            </Tooltip>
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
              <IconSvg name="ui-x-12" />
            </button>
          </div>
        )}
      </Show>
    </>
  );
}
