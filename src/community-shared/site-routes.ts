/*
 * The website's pages and their addresses, written once for their two readers: the server
 * (deploy/community/src/pages.ts), which answers a browser with the page, a redirect to the page's one address, or
 * nothing when the address is no page's; and the website's script (src/community-site/router.ts), which shows the
 * page. A post is found by its id in any of its addresses (post-path.ts) before this table is read. The server's
 * bundle imports this file too: plain code only.
 *
 *   /                 home (the former /following too)    /tickers          the tickers
 *   /t/NVDA           a ticker's page                     /c/general        General
 *   /t/NVDA/about     its moderators and log              /p/<id>/edit      its author edits a post
 *   /u/<name>         a trader's profile                  /suggestions      feature suggestions
 *   /backtests        strategy backtests                  /suggestions/new  suggest a feature
 *   /announcements    the project's news                  /submit, /search, /notifications, /account,
 *                                                         /mod (moderation queue), /contact, /signin
 */
import { GENERAL, THEME_RE, TICKER_RE } from "./contract";
import { communityPrefix } from "./post-path";

export type SitePage =
  | { page: "home" }
  | { page: "ticker"; ticker: string }
  | { page: "general" }
  | { page: "backtests" }
  | { page: "announcements" }
  | { page: "about"; community: string }
  | { page: "edit"; id: string }
  | { page: "user"; name: string }
  | { page: "tickers" }
  | { page: "suggestions" }
  | { page: "suggest" }
  | { page: "submit" }
  | { page: "search" }
  | { page: "notifications" }
  | { page: "account" }
  | { page: "queue" }
  | { page: "contact" }
  | { page: "signin" };

/**
 * The page of an address, from its parts (decoded); null: no page.
 *
 * "strict" is the server's reading: the address is the page's own, or one sent to it (a ticker in small letters, a
 * former theme community, /following); a ticker or theme that cannot be one, or parts after the page's, make it no
 * page. "loose" is the script's, which runs once the server has answered: it takes the page from the parts it needs
 * and ignores the rest.
 */
export function sitePage(parts: string[], reading: "strict" | "loose"): SitePage | null {
  const strict = reading === "strict";
  const [a, b, c, ...rest] = parts;
  if (strict && rest.length) return null;
  /** A page with one part: nothing after it. */
  const alone = strict && b !== undefined;
  switch (a) {
    case undefined:
      return { page: "home" };
    case "following":
      return alone ? null : { page: "home" };
    case "t": {
      if (!b) return null;
      const ticker = b.toUpperCase();
      if (strict && (!TICKER_RE.test(ticker) || (c !== undefined && c !== "about"))) return null;
      return c === "about" ? { page: "about", community: `t:${ticker}` } : { page: "ticker", ticker };
    }
    case "c":
      if (strict && (!b || !THEME_RE.test(b) || (c !== undefined && c !== "about"))) return null;
      // Former theme communities: General took them in.
      if (c === "about") return { page: "about", community: GENERAL };
      if (b === "backtests" || b === "announcements") return { page: b };
      // Only the server sends /c/suggestions to the suggestions.
      if (strict && b === "suggestions") return { page: "suggestions" };
      return { page: "general" };
    case "p":
      // A post's edit page (its author's); the post's own addresses are post-path.ts's.
      return b && c === "edit" && parts.length === 3 ? { page: "edit", id: b } : null;
    case "u":
      return b && !(strict && c !== undefined) ? { page: "user", name: b } : null;
    case "suggestions":
      if (strict && (c !== undefined || (b !== undefined && b !== "new"))) return null;
      return b === "new" ? { page: "suggest" } : { page: "suggestions" };
    case "backtests":
    case "announcements":
    case "tickers":
    case "submit":
    case "search":
    case "notifications":
    case "account":
    case "contact":
    case "signin":
      return alone ? null : { page: a };
    case "mod":
      return alone ? null : { page: "queue" };
    default:
      return null;
  }
}

/** The page's one address: the server redirects the other addresses of the page to it. */
export function pagePath(p: SitePage): string {
  switch (p.page) {
    case "home":
      return "/";
    case "ticker":
      return `/t/${encodeURIComponent(p.ticker)}`;
    case "general":
      return "/c/general";
    case "about":
      return `${communityPrefix(p.community)}/about`;
    case "edit":
      return `/p/${encodeURIComponent(p.id)}/edit`;
    case "user":
      return `/u/${encodeURIComponent(p.name)}`;
    case "suggest":
      return "/suggestions/new";
    case "queue":
      return "/mod";
    default:
      return `/${p.page}`;
  }
}
