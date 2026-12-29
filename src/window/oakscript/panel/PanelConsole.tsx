/*
 * The console of the script editor panel, between the editor and the status bar: one row per entry, its time, and
 * for an error the line and column it is at.
 */
import { For, Show } from "solid-js";
import { translateWith } from "../../../i18n/translator";
import type { LogEntry } from "./script-console";

export function PanelConsole(props: { logs: LogEntry[]; ref: (el: HTMLDivElement) => void }) {
  const logs = () => props.logs;

  return (
    <div class="oak-console" ref={props.ref} role="log" aria-label="OakScript console">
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
  );
}
