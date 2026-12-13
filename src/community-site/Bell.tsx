/*
 * The bell of a community (a ticker, General, a section): rung, the member gets a notification for each new post there.
 */
import { Show, createEffect, createSignal, on } from "solid-js";
import { api } from "../data/community/api";
import { me } from "../data/community/session";
import { errorText } from "../community-shared/parts";
import { navigate } from "./router";
import { signInPath } from "./ui";

export const BELL_ICON = (rung: boolean) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill={rung ? "currentColor" : "none"} stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
    <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
  </svg>
);

/** `belled`: known from the page's data; otherwise asked once the member is signed in. */
export function BellButton(props: { community: string; belled?: boolean; onError?: (text: string) => void }) {
  const [rung, setRung] = createSignal(props.belled ?? false);
  const [busy, setBusy] = createSignal(false);
  createEffect(on(() => [props.community, props.belled, me()?.user.id] as const, ([id, known, user]) => {
    if (known !== undefined) return setRung(known);
    if (!user) return setRung(false);
    api.community(id).then((r) => setRung(r.community.belled)).catch(() => {});
  }));
  const toggle = async () => {
    if (!me()) return navigate(signInPath());
    setBusy(true);
    try {
      await api.bell(props.community, !rung());
      setRung(!rung());
    } catch (e) {
      props.onError?.(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      class="cs-btn"
      classList={{ "is-picked": rung() }}
      aria-pressed={rung()}
      disabled={busy()}
      title={rung() ? "You get a notification for each new post here. Click to stop." : "Get a notification for each new post here."}
      onClick={() => void toggle()}
    >
      {BELL_ICON(rung())}
      <Show when={rung()} fallback="Notify me of new posts">Notified of new posts</Show>
    </button>
  );
}
