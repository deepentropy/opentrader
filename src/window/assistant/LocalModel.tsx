/*
 * First open of the assistant: one sentence, a beta warning and Activate, which downloads its model
 * (src/data/assistant/local.ts).
 * Nothing comes with the installer; Remove is in the panel's menu once it is there.
 */
import { Show, onMount } from "solid-js";
import { Button } from "../../components/Button";
import { translateWith } from "../../i18n/translator";
import { cancelLocal, gb, installLocal, localBlocker, localError, localInfo, localProgress, refreshLocal } from "../../data/assistant/local";

export function AssistantSetup() {
  onMount(() => void refreshLocal());
  const busy = () => !!localInfo()?.installing || !!localProgress();
  const pct = () => {
    const p = localProgress();
    return p && p.total ? Math.round(((p.done ?? 0) / p.total) * 100) : 0;
  };
  return (
    <div class="asst-column asst-models">
      <div class="asst-empty asst-setup">
        <p class="asst-greeting">Your assistant works the app for you: charts, indicators, screens and alerts.</p>
        <Show when={localInfo()}>
          {(i) => (
            <Show
              when={!busy()}
              fallback={
                <div class="asst-progress-block">
                  <div class="asst-progress"><div style={{ width: `${pct()}%` }} /></div>
                  <div class="asst-inline">
                    <span class="asst-muted">{translateWith("Activating… {0}%", pct())}</span>
                    <Button size={30} data-i18n-sense="action" onClick={cancelLocal}>Stop</Button>
                  </div>
                </div>
              }
            >
              <Show when={localBlocker(i())} fallback={
                <>
                  <p class="asst-beta">
                    <span class="asst-beta-tag">Beta</span>
                    It can make mistakes and some steps may fail.
                  </p>
                  <Button size={30} tone="primary" class="asst-main-action" onClick={() => void installLocal()}>
                    {translateWith("Activate ({0})", gb(i().downloadBytes))}
                  </Button>
                </>
              }>
                {(why) => <span class="asst-muted">{why()}</span>}
              </Show>
            </Show>
          )}
        </Show>
        <Show when={localError()}>{(e) => <p class="asst-status is-error">{e()}</p>}</Show>
      </div>
    </div>
  );
}
