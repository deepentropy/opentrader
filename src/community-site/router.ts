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
 * address is "not found". The pages' addresses are written once for the
 * server and for here (community-shared/site-routes.ts), read loosely here:
 * the server has answered the address before this script runs.
 */
import { createSignal } from "solid-js";
import { postIdOf } from "../community-shared/post-path";
import { sitePage, type SitePage } from "../community-shared/site-routes";
import { checkVersion, outdated } from "./new-version";

/** A page of the website (site-routes.ts) with what its address asks for, a post, or "not found". */
export type Route =
  | Exclude<SitePage, { page: "submit" | "search" | "signin" }>
  | { page: "post"; id: string }
  | { page: "submit"; to: string | null; type: string | null }
  | { page: "search"; q: string }
  | { page: "signin"; next: string }
  | { page: "notfound" };

export function parseRoute(path: string, search: string): Route {
  const q = new URLSearchParams(search);
  const parts = path.split("/").filter(Boolean).map((p) => decodeURIComponent(p));
  const post = postIdOf(parts);
  if (post) return { page: "post", id: post };
  const at = sitePage(parts, "loose");
  if (!at) return { page: "notfound" };
  switch (at.page) {
    case "submit":
      return { page: "submit", to: q.get("to"), type: q.get("type") };
    case "search":
      return { page: "search", q: q.get("q") ?? "" };
    case "signin":
      return { page: "signin", next: q.get("next") || "/" };
    default:
      return at;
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
