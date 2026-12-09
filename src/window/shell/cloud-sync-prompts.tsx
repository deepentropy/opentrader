/*
 * Account sync's questions (data/cloud-sync), in the window that syncs: before a computer's first sync (nothing
 * leaves it without a yes; when both it and the account hold something, what to do with each), and the notice when
 * the account's copy was deleted from another computer.
 */
import { createEffect, on } from "solid-js";
import { showConfirm, showNotice } from "../../components/Dialogs";
import { finishFirstSync, firstSyncAsk, onSyncWiped, plainFirstSync, type FirstSyncAsk } from "../../data/cloud-sync";
import type { FirstSyncMode } from "../../data/cloud-sync/engine";

function Choice(props: { mode: FirstSyncMode; title: string; text: string; onPick: (mode: FirstSyncMode) => void }) {
  return (
    <button type="button" class="sync-choice" data-name={`sync-choice-${props.mode}`} onClick={() => props.onPick(props.mode)}>
      <span class="sync-choice-title">{props.title}</span>
      <span class="sync-choice-text">{props.text}</span>
    </button>
  );
}

function ask(q: FirstSyncAsk): void {
  const plain = plainFirstSync(q);
  if (plain) {
    showConfirm({
      title: "Sync with your account",
      text:
        plain === "local"
          ? "Keep this computer's settings, watchlists, layouts, drawings, scripts and alerts on your account? You find them on every computer and browser where you sign in."
          : "Your account keeps your settings, watchlists, layouts, drawings, scripts and alerts. Put them on this computer and keep it in sync?",
      mainText: "Sync this computer",
      cancelText: "Not now",
      onConfirm: () => void finishFirstSync(plain),
      onCancel: () => void finishFirstSync("off"),
    });
    return;
  }
  const pick = (mode: FirstSyncMode): void => {
    close();
    void finishFirstSync(mode);
  };
  const close = showConfirm({
    title: "Sync with your account",
    text: "Your account keeps settings and data from another computer, and this computer has its own. What should happen here?",
    mainText: "Not now",
    cancelText: null,
    intent: "neutral",
    body: () => (
      <div class="sync-choices">
        <Choice
          mode="combine"
          title="Combine both"
          text="Keeps the watchlists, layouts, drawings, scripts and alerts of both. Where both changed the same setting, the account's is kept."
          onPick={pick}
        />
        <Choice mode="cloud" title="Use the account's" text="Replaces what this computer has with the account's copy." onPick={pick} />
        <Choice mode="local" title="Use this computer's" text="Replaces the account's copy with what this computer has. Your other computers follow." onPick={pick} />
      </div>
    ),
    onConfirm: () => void finishFirstSync("off"),
    onCancel: () => void finishFirstSync("off"),
  });
}

/** Shows the sync's questions as they come (called once, by the app's window). */
export function installCloudSyncPrompts(): void {
  createEffect(on(firstSyncAsk, (q) => q && ask(q)));
  onSyncWiped(() =>
    showNotice({
      title: "Sync is off",
      text: "The copy your account kept was deleted from another computer. This computer keeps what it has. Turn sync on again in Settings > Sync to start a new copy.",
    }),
  );
}
