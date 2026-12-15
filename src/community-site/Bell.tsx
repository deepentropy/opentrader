/*
 * The bell of a community (a ticker, General, a section): rung, the member gets a notification for each new post there.
 */
import { Show, createEffect, createSignal, on } from "solid-js";
import { api } from "../data/community/api";
import { me } from "../data/community/session";
import { errorText } from "../community-shared/parts";
import { navigate } from "./router";
import { signInPath } from "./ui";
import { IconSvg } from "../components/Icon";

export const BELL_ICON = (rung: boolean) => (
  <IconSvg name={rung ? "ui-bell-fill-16" : "ui-bell-16"} />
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
