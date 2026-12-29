/*
 * Settings > Sync: the account sync of this computer (data/cloud-sync): sign-in, the switch, what it is doing, this
 * computer's name, the account's computers, and the deletion of the account's copy.
 */
import { createResource, createSignal, For, Show } from "solid-js";
import { CheckField } from "../../../components/form";
import { Icon } from "../../../components/Icon";
import { api } from "../../../data/community/api";
import { errorText } from "../../../community-shared/parts";
import { PROVIDER_LABELS, cancelSignIn, me, signIn, signOut, signingIn } from "../../../data/community/session";
import { PRIVACY_URL } from "../../../data/analytics";
import { deleteAccountCopy, setSyncEnabled, syncNow, syncOn, syncStatus, syncTooLarge, syncWindow } from "../../../data/cloud-sync";
import { renameThisDevice, syncDevices, thisDevice } from "../../../data/cloud-sync/device";
import { dateText } from "../../../i18n/format";
import { translate, translatePlural, translateWith } from "../../../i18n/translator";
import { openLink } from "./io";
import { ConfirmButton, Section } from "./parts";
import { Button } from "../../../components/Button";

const TERMS_URL = "https://opentrader.markets/terms.html";

// The month in letters: a date in figures reads two ways in English.
const timeOf = (ms: number): string => dateText(ms, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dayOf = (ms: number): string => dateText(ms, { day: "numeric", month: "short", year: "numeric" });

function Link(props: { href: string; what: string; children: string }) {
  return (
    <a
      class="app-settings-about-link"
      href={props.href}
      onClick={(e) => {
        e.preventDefault();
        openLink(props.href, props.what);
      }}
    >
      {props.children}
    </a>
  );
}

function SignIn() {
  const [providers] = createResource(() => api.providers().then((r) => r.providers, () => [] as string[]));
  const [error, setError] = createSignal<string | null>(null);
  const go = (p: string) => {
    setError(null);
    signIn(p).catch((e) => {
      const msg = errorText(e);
      if (msg !== "cancelled") setError(msg);
    });
  };
  return (
    <>
      <div class="app-settings-note app-settings-sync-note">
        Sign in to keep your settings, watchlists, layouts, drawings, scripts and alerts on your account. You find them on every computer and
        browser where you sign in. Free.
      </div>
      <Show
        when={!signingIn()}
        fallback={
          <div class="app-settings-action-row">
            <span class="app-settings-action-label">Finish signing in in your browser…</span>
            <Button size={32} tone="soft" class="app-settings-btn" onClick={cancelSignIn}>Cancel</Button>
          </div>
        }
      >
        <div class="app-settings-sync-signin">
          <Show when={providers()} fallback={<span class="app-settings-note app-settings-sync-note">Loading…</span>}>
            <Show when={providers()!.length} fallback={<span class="app-settings-note app-settings-sync-note">Sign-in is not available right now.</span>}>
              <For each={providers()!}>
                {(p) => (
                  <Button textSize={13} class="plan-signin-button" data-name={`sync-signin-${p}`} onClick={() => go(p)}>
                    <Show when={p !== "dev"}><Icon name={`signin-${p}`} size={18} class="plan-signin-logo" /></Show>
                    <span>{translateWith(p === "email" ? "Continue with e-mail" : "Continue with {0}", PROVIDER_LABELS[p] ?? p)}</span>
                  </Button>
                )}
              </For>
            </Show>
          </Show>
        </div>
      </Show>
      <Show when={error()}>{(e) => <span class="app-settings-field-error">{e()}</span>}</Show>
      <div class="app-settings-note app-settings-sync-note">By signing in you accept the terms of use. The privacy policy says what the account keeps.</div>
      <div class="app-settings-note app-settings-sync-note app-settings-sync-links">
        <Link href={TERMS_URL} what="terms">Terms of use</Link>
        <Link href={PRIVACY_URL} what="privacy">Privacy policy</Link>
      </div>
    </>
  );
}

function statusLine(): string {
  const s = syncStatus();
  switch (s.kind) {
    case "off": return translateWith("Sync is off on this computer.");
    case "signed-out": return translateWith("Signed out.");
    case "starting": return translateWith("Starting…");
    case "choosing": return translateWith("Waiting for your answer.");
    case "syncing": return translateWith("Syncing…");
    case "ok": return translateWith("Up to date. Last synced on {0}.", timeOf(s.at));
    case "error": return s.at ? translateWith("{0} Last synced on {1}.", translate(s.message), timeOf(s.at)) : translate(s.message);
  }
}

function Devices() {
  const [name, setName] = createSignal(thisDevice().name);
  const others = () =>
    Object.entries(syncDevices())
      .filter(([id]) => id !== thisDevice().id)
      .sort((a, b) => b[1].seen - a[1].seen);
  const save = () => {
    if (name().trim() && name().trim() !== thisDevice().name) renameThisDevice(name());
    setName(thisDevice().name);
  };
  return (
    <Section label="THIS COMPUTER">
      <div class="app-settings-field">
        <span class="app-settings-field-label">Name</span>
        <input
          class="app-settings-input"
          data-name="sync-device-name"
          maxLength={60}
          value={name()}
          onInput={(e) => setName(e.currentTarget.value)}
          onBlur={save}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
        <div class="app-settings-note app-settings-sync-note">Shown on your other computers, for example on the alerts that run here.</div>
      </div>
      <Show when={others().length}>
        <div class="app-settings-field">
          <span class="app-settings-field-label">Other computers of the account</span>
          <For each={others()}>
            {([, d]) => (
              <div class="app-settings-sync-device">
                <span data-no-translate>{d.name}</span>
                <span class="app-settings-sync-device-seen">{translateWith("Last synced on {0}", dayOf(d.seen))}</span>
              </div>
            )}
          </For>
        </div>
      </Show>
    </Section>
  );
}

export function SyncTab() {
  const [error, setError] = createSignal<string | null>(null);
  const [deleted, setDeleted] = createSignal(false);
  const remove = () => {
    setError(null);
    deleteAccountCopy().then(() => setDeleted(true), (e) => setError(errorText(e)));
  };
  return (
    <Show
      when={syncWindow() !== false}
      fallback={
        <Section label="ACCOUNT SYNC">
          <div class="app-settings-note app-settings-sync-note">
            {"__TAURI_INTERNALS__" in window
              ? "Sync runs in the main window. Open its settings to manage it."
              : "Sync runs in another tab of this browser. Open its settings to manage it."}
          </div>
        </Section>
      }
    >
      <Section label="ACCOUNT SYNC">
        <Show when={me()} fallback={<SignIn />}>
          <div class="app-settings-action-row">
            <span class="app-settings-action-label">{translateWith("Signed in as {0}", me()!.user.name)}</span>
            <Button size={32} tone="soft" class="app-settings-btn" data-name="sync-sign-out" onClick={() => void signOut()}>Sign out</Button>
          </div>
          <CheckField variant="settings" label="Sync this computer with my account" checked={syncOn()} onChange={() => setSyncEnabled(!syncOn())} />
          <div class="app-settings-note">
            Your settings, watchlists, layouts, drawings, scripts and alerts are kept on your account and are the same on every computer and
            browser that syncs. Panel sizes, sounds and trading settings follow too. Your windows and their tabs, plugins, webhook
            addresses and imported files stay on each computer.{" "}
            <Link href={PRIVACY_URL} what="privacy">Privacy policy</Link>
          </div>
          <Show when={syncOn()}>
            <div class="app-settings-action-row app-settings-sync-status">
              <span class="app-settings-action-label" classList={{ "is-error": syncStatus().kind === "error" }} data-name="sync-status">{statusLine()}</span>
              <Button size={32} tone="soft" class="app-settings-btn" data-name="sync-now" disabled={syncStatus().kind === "syncing" || syncStatus().kind === "choosing"} onClick={syncNow}>
                Sync now
              </Button>
            </div>
            <Show when={syncTooLarge().length}>
              <div class="app-settings-field-error">
                {translatePlural(syncTooLarge().length, {
                  one: "{0} item is too large to sync (over 2 MB): it stays on this computer.",
                  other: "{0} items are too large to sync (over 2 MB each): they stay on this computer.",
                })}
              </div>
            </Show>
          </Show>
        </Show>
      </Section>
      <Show when={me() && syncOn()}>
        <Devices />
      </Show>
      <Show when={me()}>
        <Section label="THE ACCOUNT'S COPY">
          <div class="app-settings-action-row">
            <span class="app-settings-action-label">Delete what the account keeps</span>
            <Show when={!deleted()} fallback={<Button size={32} tone="soft" class="app-settings-btn" disabled>Deleted</Button>}>
              <ConfirmButton label="Delete" confirmLabel="Confirm delete" onConfirm={remove} />
            </Show>
          </div>
          <div class="app-settings-note app-settings-sync-note">
            Each computer keeps what it has and stops syncing. Turn sync on again to start a new copy.
          </div>
          <Show when={error()}>{(e) => <span class="app-settings-field-error">{e()}</span>}</Show>
        </Section>
      </Show>
    </Show>
  );
}
