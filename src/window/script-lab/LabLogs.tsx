/*
 * Script Lab's Logs tab (#444): the Logs panel in the footer, on the script shown in the Lab's editor.
 */
import { createEffect } from "solid-js";
import { ScriptLogsPanel } from "../oakscript/logs/ScriptLogsPanel";
import { setScriptLogsTarget } from "../oakscript/logs/script-logs";
import { openedScript } from "../oakscript/editor-state";
import { BUILTIN_SCRIPT_PREFIX } from "../oakscript/builtin-sources";

export function LabLogs(props: { timeZone: string; onClose: () => void }) {
  createEffect(() => {
    const id = openedScript();
    // A built-in shown read-only has no study of its own to log.
    if (id && !id.startsWith(BUILTIN_SCRIPT_PREFIX)) setScriptLogsTarget({ scriptId: id });
  });
  return (
    <div class="lab-logs">
      <ScriptLogsPanel timeZone={props.timeZone} onClose={props.onClose} />
    </div>
  );
}
