/*
 * A tab left open runs the script it was opened with: moves within the site load no page, so a new version of the site
 * never reached it. When the reader comes back to the tab (and now and then while it is open), the site's page is read
 * again; if it no longer names this tab's script, the next move is a page load instead (router.ts). Home, which holds
 * nothing of the reader's, loads again at once when they come back to it.
 */

/** One read of the page a minute at most; every ten minutes in a tab that stays in view. */
const CHECK_GAP = 60_000;
const CHECK_EVERY = 10 * 60_000;

let old = false;
let checkedAt = Date.now();

/** The site has a newer version than this tab's. */
export const outdated = (): boolean => old;

/** This tab's script, as the built page names it (`/assets/index-….js`; the dev server's has no such name). */
const entry = document.querySelector<HTMLScriptElement>('script[type="module"][src^="/assets/"]')?.getAttribute("src") ?? null;

export async function checkVersion(): Promise<void> {
  if (!entry || old || Date.now() - checkedAt < CHECK_GAP) return;
  checkedAt = Date.now();
  try {
    const res = await fetch("/", { cache: "no-store", headers: { accept: "text/html" } });
    if (res.ok) old = !(await res.text()).includes(entry);
  } catch {
    // No connection: the next check tells.
  }
}

export function watchVersion(): void {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    void checkVersion().then(() => {
      const typed = [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].some((i) => i.value);
      if (old && location.pathname === "/" && !typed) location.reload();
    });
  });
  setInterval(() => {
    if (document.visibilityState === "visible") void checkVersion();
  }, CHECK_EVERY);
}
