/*
 * Pieces shared by the Settings tabs.
 */
import { createSignal, onCleanup, type JSX } from "solid-js";
import { Button } from "../../../components/Button";

export function Section(props: { label: string; children: JSX.Element }) {
  return (
    <section class="app-settings-section">
      <label class="app-settings-section-label">{props.label}</label>
      <div class="app-settings-section-content">{props.children}</div>
    </section>
  );
}

/** Two-click confirm: the first click arms the button (label swaps to
 *  `confirmLabel`, the button turns red) and a timeout disarms it; the second click runs `action`.
 *  `size`: the height where the row is lower than the Settings' 32 px (a plugin's tabs). */
export function ConfirmButton(props: { label: string; confirmLabel: string; onConfirm: () => void; size?: 28 | 32 }) {
  const [armed, setArmed] = createSignal(false);
  let timer: number | undefined;
  onCleanup(() => window.clearTimeout(timer));
  return (
    <Button
      size={props.size ?? 32}
      tone={armed() ? "danger" : "soft"}
      class="app-settings-btn"
      onClick={() => {
        if (!armed()) {
          setArmed(true);
          timer = window.setTimeout(() => setArmed(false), 4000);
          return;
        }
        window.clearTimeout(timer);
        setArmed(false);
        props.onConfirm();
      }}
    >
      {armed() ? props.confirmLabel : props.label}
    </Button>
  );
}
