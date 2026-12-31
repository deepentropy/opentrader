/*
 * Community session: sign-in with an existing account, in the system browser.
 *
 * The app makes a PKCE verifier and opens the server's sign-in page; the
 * browser comes back with a one-time code — to the app's loopback address on
 * the desktop (src-tauri/src/community.rs), to public/community-auth.html in
 * a pop-up on the web — and the app trades code + verifier for a session
 * token. The token is kept in the system's credential store on the desktop,
 * in the browser's storage on the web.
 */
import { createSignal } from "solid-js";
import { openUrl } from "@tauri-apps/plugin-opener";
import { commands } from "../../bindings";
import * as kv from "../kv";
import { otherWindows } from "../window-events";
import { COMMUNITY_URL, api, request, setApiToken, setUnauthorizedHandler, type Me } from "./api";

/** In a browser: the web version, or the Community website. */
const WEB = import.meta.env.MODE === "web" || import.meta.env.MODE === "community";
const WEB_TOKEN_KEY = "ot:community:token";

const [me, setMe] = createSignal<Me | null>(null);
const [ready, setReady] = createSignal(false);
const [signingIn, setSigningIn] = createSignal(false);
/** The signed-in account (null: signed out), once `initSession` settled. */
export { me, ready, signingIn };

export const PROVIDER_LABELS: Record<string, string> = { google: "Google", github: "GitHub", discord: "Discord", email: "E-mail", dev: "Test account" };

function randomString(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function challengeOf(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function readToken(): Promise<string | null> {
  if (WEB) return kv.getItem(WEB_TOKEN_KEY);
  return commands.communityTokenGet().catch(() => null);
}

async function saveToken(token: string | null): Promise<void> {
  setApiToken(token);
  if (WEB) {
    if (token) kv.setItem(WEB_TOKEN_KEY, token);
    else kv.removeItem(WEB_TOKEN_KEY);
    return;
  }
  const r = await commands.communityTokenSet(token);
  if (r.status === "error") console.warn("[community] session kept until the app closes:", r.error);
  sessionChange.tell(null);
}

// A sign-in or sign-out made in one window of the app (or one tab of the browser) is followed by the others: the
// account sync runs in one of them only.
const sessionChange = otherWindows<null>("community://session");

async function followSession(): Promise<void> {
  const token = await readToken();
  setApiToken(token);
  if (!token) return void setMe(null);
  await refreshMe().catch(() => {});
}

function followOtherWindows(): void {
  if (WEB) return void kv.onExternalChange(WEB_TOKEN_KEY, () => void followSession());
  sessionChange.follow(() => void followSession());
}

setUnauthorizedHandler(() => {
  void saveToken(null);
  setMe(null);
});

let initStarted = false;
/** Restores the saved session (once). */
export async function initSession(): Promise<void> {
  if (initStarted) return;
  initStarted = true;
  followOtherWindows();
  const token = await readToken();
  if (token) {
    setApiToken(token);
    await refreshMe().catch(() => {});
  }
  setReady(true);
}

export async function refreshMe(): Promise<void> {
  setMe(await api.me());
}

// ── The browser's return ────────────────────────────────────────────────

let cancelWeb: (() => void) | null = null;
let cancelOwn: (() => void) | null = null;

/** A way to the browser and back: the address the sign-in ends on; `open` shows the page and gives the query the
 *  browser brings (`state`, then `code` or `error`), until `cancel` makes it reject with "cancelled". */
export type BrowserReturn = { redirect: string; open: (url: string) => Promise<string>; cancel: () => void };

/** Desktop: the loopback address and a wait for the browser's query. */
async function desktopReturn(): Promise<{ redirect: string; query: () => Promise<string> }> {
  const port = await commands.communityAuthListen();
  if (port.status === "error") throw new Error(port.error);
  return {
    redirect: `http://127.0.0.1:${port.data}/community-auth`,
    query: async () => {
      const r = await commands.communityAuthWait();
      if (r.status === "error") throw new Error(r.error);
      return r.data;
    },
  };
}

/** Web: a pop-up that posts the query back (public/community-auth.html). */
function webReturn(): { redirect: string; open: (url: string) => Promise<string> } {
  return {
    redirect: `${location.origin}/community-auth.html`,
    open: (url) =>
      new Promise<string>((resolve, reject) => {
        const popup = window.open(url, "ot-community-auth", "width=520,height=700");
        if (!popup) return reject(new Error("The browser blocked the sign-in window."));
        const done = () => {
          window.removeEventListener("message", onMessage);
          clearInterval(timer);
          cancelWeb = null;
        };
        const onMessage = (e: MessageEvent) => {
          if (e.origin !== location.origin || e.data?.type !== "community-auth") return;
          done();
          resolve(String(e.data.query ?? ""));
        };
        const timer = setInterval(() => {
          if (popup.closed) {
            done();
            reject(new Error("cancelled"));
          }
        }, 500);
        cancelWeb = () => {
          popup.close();
          done();
          reject(new Error("cancelled"));
        };
        window.addEventListener("message", onMessage);
      }),
  };
}

let attempt = 0;

/** Signs in with `provider`. Rejects with "cancelled" when the user gave up, or started again: a click while a
 *  sign-in waits for the browser (its tab was closed, or lost) ends that one and opens the browser again.
 *  `own`: the app's own way to the browser and back (the phone's), instead of the ones above. */
export async function signIn(provider: string, own?: BrowserReturn): Promise<void> {
  const mine = ++attempt;
  const stale = () => {
    if (attempt !== mine) throw new Error("cancelled");
  };
  if (signingIn()) await cancelPending();
  setSigningIn(true);
  try {
    const state = randomString();
    const verifier = randomString();
    const challenge = await challengeOf(verifier);
    stale();
    const start = (redirect: string) =>
      `${COMMUNITY_URL}/auth/start?` + new URLSearchParams({ provider, state, challenge, redirect }).toString();
    let query: string;
    if (own) {
      cancelOwn = own.cancel;
      query = await own.open(start(own.redirect));
    } else if (WEB) {
      const w = webReturn();
      query = await w.open(start(w.redirect));
    } else {
      const d = await desktopReturn();
      stale();
      await openUrl(start(d.redirect));
      // A newer sign-in may have opened its own loopback address meanwhile: this one must not wait on it.
      stale();
      query = await d.query();
    }
    stale();
    const params = new URLSearchParams(query);
    if (params.get("state") !== state) throw new Error("The sign-in answer doesn't match. Try again.");
    const code = params.get("code");
    if (!code) throw new Error(params.get("error") === "access_denied" ? "cancelled" : "The sign-in did not complete.");
    const { token } = await request<{ token: string }>("POST", "/auth/token", { code, verifier });
    await saveToken(token);
    await refreshMe();
  } finally {
    if (attempt === mine) setSigningIn(false);
  }
}

async function cancelPending(): Promise<void> {
  if (cancelOwn) {
    cancelOwn();
    cancelOwn = null;
  } else if (WEB) cancelWeb?.();
  else await commands.communityAuthCancel();
}

export function cancelSignIn(): void {
  attempt++;
  setSigningIn(false);
  void cancelPending();
}

export async function signOut(): Promise<void> {
  await api.logout().catch(() => {});
  await saveToken(null);
  setMe(null);
}

/** Deletes the account on the server, then signs out here. */
export async function deleteAccount(): Promise<void> {
  await api.deleteAccount();
  await saveToken(null);
  setMe(null);
}
