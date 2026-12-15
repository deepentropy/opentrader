/*
 * Web version: a new build of the site was deployed while this page stayed open (#362). The old build's files are gone
 * from the server, so a worker or a part of the code loaded on demand cannot load any more: studies stay empty, a
 * panel does not open. When such a load fails, the site's page is read again; if it no longer loads this page's
 * script, the window offers to reload (NewBuildBanner). The layout is saved as it changes, so a reload loses nothing.
 */
import { createSignal } from "solid-js";

const WEB = import.meta.env.MODE === "web";

const [shown, setShown] = createSignal(false);
/** A newer build is on the server: the banner shows. */
export const newBuild = shown;
export const dismissNewBuild = (): void => void setShown(false);

let asked: Promise<boolean> | null = null;

/** This page's entry script, as the built page names it (`/assets/index-….js`). */
function entryScript(): string | null {
  return document.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute("src") ?? null;
}

/** Web version: is the build on the server another than this page's? Answers false when the page cannot be read. */
export function checkNewBuild(): Promise<boolean> {
  if (!WEB || typeof document === "undefined") return Promise.resolve(false);
  if (shown()) return Promise.resolve(true);
  const entry = entryScript();
  if (!entry) return Promise.resolve(false);
  // Several loads fail together (a pool of workers, chunks): one read of the page for all of them.
  asked ??= (async () => {
    try {
      const res = await fetch("/", { cache: "no-store" });
      if (!res.ok) return false;
      const changed = !(await res.text()).includes(entry);
      if (changed) setShown(true);
      return changed;
    } catch {
      return false;
    } finally {
      asked = null;
    }
  })();
  return asked;
}

/** A page this young has nothing of the user's to lose: on a new build it reloads by itself. */
const FRESH_PAGE_MS = 20_000;
const RELOADED_KEY = "ot:new-build-reloaded";

/** Code loaded on demand that did not load (the bundler's `vite:preloadError`): maybe a new build. A page opened on
 *  an old build (a tab the browser restored, a page left from before a deploy) fails as it starts: it reloads once on
 *  its own; later the banner asks. */
export function installNewBuildCheck(): void {
  if (!WEB) return;
  window.addEventListener("vite:preloadError", () => {
    const fresh = performance.now() < FRESH_PAGE_MS;
    void checkNewBuild().then((changed) => {
      if (!changed || !fresh) return;
      // Once per tab (the session store is the tab's own): a page still on an old build after a reload stays put,
      // and so does one whose store cannot be written (no way to tell it reloaded).
      try {
        if (sessionStorage.getItem(RELOADED_KEY) === entryScript()) return;
        sessionStorage.setItem(RELOADED_KEY, entryScript() ?? "");
      } catch {
        return;
      }
      location.reload();
    });
  });
}
