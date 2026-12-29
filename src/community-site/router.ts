/*
 * The website's addresses and moves between them (history API).
 *
 *   /                 home: posts since the last visit   /tickers          the tickers
 *   /t/NVDA           a ticker's page                    /c/general        General
 *   /t/NVDA/about     its moderators and log             /p/<id>/edit      its author edits a post
 *   /t/NVDA/comments/<id>/<title_in_words>, /c/general/comments/<id>/<title_in_words>: a post (postPath; /p/<id>
 *                     and other forms find it too, the page then shows its own address)
 *   /submit?to=&type= new post                           /search?q=        search
 *   /u/<name>         a trader's profile                 /suggestions      feature suggestions
 *   /backtests        strategy backtests (one opens at /p/<id>)
 *   /announcements    the project's news: new features, releases
 *   /suggestions/new  suggest a feature (a suggestion opens at /p/<id>)
 *   /notifications, /account, /mod (moderation queue), /contact, /signin?next=
 *
 * Addresses of the former communities (/c/options, /following) land on
 * General and on the home page (the server redirects them); any other
 * address is "not found".
 */
import { createSignal } from "solid-js";
import { postIdOf } from "../community-shared/post-path";
import { checkVersion, outdated } from "./new-version";

export type Route =
  | { page: "home" }
  | { page: "ticker"; ticker: string }
  | { page: "general" }
  | { page: "backtests" }
  | { page: "announcements" }
  | { page: "about"; community: string }
  | { page: "post"; id: string }
  | { page: "edit"; id: string }
  | { page: "submit"; to: string | null; type: string | null }
  | { page: "search"; q: string }
  | { page: "user"; name: string }
  | { page: "tickers" }
  | { page: "suggestions" }
  | { page: "suggest" }
  | { page: "notifications" }
  | { page: "account" }
  | { page: "queue" }
  | { page: "contact" }
  | { page: "signin"; next: string }
  | { page: "notfound" };

export function parseRoute(path: string, search: string): Route {
  const q = new URLSearchParams(search);
  const parts = path.split("/").filter(Boolean).map((p) => decodeURIComponent(p));
  const [a, b, c] = parts;
  const post = postIdOf(parts);
  if (post) return { page: "post", id: post };
  if (a === "t" && b) return c === "about" ? { page: "about", community: `t:${b.toUpperCase()}` } : { page: "ticker", ticker: b.toUpperCase() };
  if (a === "c") return c === "about" ? { page: "about", community: "c:general" } : b === "backtests" || b === "announcements" ? { page: b } : { page: "general" };
  switch (a) {
    case undefined:
    case "following":
      return { page: "home" };
    case "p":
      return b && c === "edit" && parts.length === 3 ? { page: "edit", id: b } : { page: "notfound" };
    case "u":
      return b ? { page: "user", name: b } : { page: "notfound" };
    case "submit":
      return { page: "submit", to: q.get("to"), type: q.get("type") };
    case "search":
      return { page: "search", q: q.get("q") ?? "" };
    case "suggestions":
      return b === "new" ? { page: "suggest" } : { page: "suggestions" };
    case "backtests":
    case "announcements":
      return { page: a };
    case "tickers":
    case "notifications":
    case "account":
    case "contact":
      return { page: a };
    case "mod":
      return { page: "queue" };
    case "signin":
      return { page: "signin", next: q.get("next") || "/" };
    default:
      return { page: "notfound" };
  }
}

const [route, setRoute] = createSignal<Route>(parseRoute(location.pathname, location.search));
export { route };

window.addEventListener("popstate", () => {
  if (outdated()) return location.reload();
  setRoute(parseRoute(location.pathname, location.search));
  window.scrollTo(0, 0);
});

export function navigate(path: string, opts: { replace?: boolean; keepScroll?: boolean } = {}): void {
  // A new version of the site is out: the move is a page load, which brings it.
  if (outdated() && !opts.replace) {
    if (path === location.pathname + location.search) location.reload();
    else location.assign(path);
    return;
  }
  void checkVersion();
  if (path !== location.pathname + location.search) {
    if (opts.replace) history.replaceState(null, "", path);
    else history.pushState(null, "", path);
  }
  setRoute(parseRoute(location.pathname, location.search));
  if (!opts.keepScroll) window.scrollTo(0, 0);
}

/** Click handler of an in-site link: moves without a page load (modifier clicks open a tab as usual). */
export function go(path: string) {
  return (e: MouseEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    navigate(path);
  };
}
