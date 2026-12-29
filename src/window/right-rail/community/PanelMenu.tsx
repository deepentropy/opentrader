/*
 * The More menu of the Community panel: sign in, or the member's rows (notifications, profile, account, send a
 * snapshot, sync the tickers, moderation queue, sign out), then the website's links.
 */
import { Show } from "solid-js";
import { openUrl } from "@tauri-apps/plugin-opener";
import { CONTACT_URL, RULES_URL } from "../../../community-shared/parts";
import { chartBridge } from "../../../data/community/chart-share";
import { unread } from "../../../data/community/notifications";
import { me, signOut } from "../../../data/community/session";
import { WEBSITE } from "./community-source";
import type { PanelContext } from "./panel-context";

export function PanelMenu(props: { panel: Pick<PanelContext, "setMenuOpen" | "setView" | "needSignIn" | "sendSnapshot" | "syncTickers"> }) {
  // Made once by the panel: the same object for its whole life.
  const { setMenuOpen, setView, needSignIn, sendSnapshot, syncTickers } = props.panel;

  const isMod = () => {
    const m = me()?.moderates;
    return m === "all" || (Array.isArray(m) && m.length > 0);
  };

  const item = (text: string, fn: () => void) => (
    <button type="button" class="ot-menu-item" onClick={() => { setMenuOpen(false); fn(); }}><span class="ot-menu-item__label">{text}</span></button>
  );

  return (
    <div class="ot-popover cm-menu" role="menu">
      <Show when={me()} fallback={item("Sign in", needSignIn)}>
        <div class="cm-menu-user">Signed in as <strong>{me()!.user.name}</strong></div>
        <button type="button" class="ot-menu-item" onClick={() => { setMenuOpen(false); setView({ kind: "notifications" }); }}>
          <span class="ot-menu-item__label">Notifications<Show when={unread() > 0}><span class="cm-count">{unread()}</span></Show></span>
        </button>
        {item("My profile and record", () => void openUrl(`${WEBSITE}/u/${encodeURIComponent(me()!.user.name)}`))}
        {item("Account", () => setView({ kind: "account" }))}
        <Show when={chartBridge()}>{item("Send snapshot to Community", () => void sendSnapshot())}</Show>
        {item("Sync my tickers with the watchlist", () => void syncTickers())}
        <Show when={isMod()}>{item("Moderation queue", () => setView({ kind: "queue" }))}</Show>
        {item("Sign out", () => void signOut())}
      </Show>
      <div class="ot-popover-separator cm-menu-separator" />
      {item("Open the Community website", () => void openUrl(WEBSITE))}
      {item("Suggest a feature", () => void openUrl(`${WEBSITE}/suggestions`))}
      {item("Community guidelines", () => void openUrl(RULES_URL))}
      {item("Contact and reports", () => void openUrl(CONTACT_URL))}
    </div>
  );
}
