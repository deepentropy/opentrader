/*
 * The website's addresses, each with what its two readers make of it: the script (src/community-site/router.ts,
 * `parseRoute`) and the server answering a browser (deploy/community/src/pages.ts, `page`). Both read the pages
 * from one table (../site-routes.ts); the two tests that use this list (src/community-site/__tests__/router.test.ts
 * and deploy/community/test/site-routes.test.ts) hold each of them to what it answered before they shared it.
 *
 * The server is the strict one: an address is a page in its one form, or in a form it redirects to it; anything else
 * is no page of the website (the API's address, or "not found"). The script runs after the server answered, and
 * reads loosely: parts after the ones it needs are ignored.
 *
 * The server's answers are for a database with the ticker NVDA, the member Begood and their post p1 "First idea".
 */

/** What the script shows; "error": it cannot read the address. */
export type ScriptRoute = { page: string; [more: string]: string | null } | "error";

/** What the server answers: a redirect to the page's one address; a page, told by its title (before " · OpenTrader
 *  Community"; noindex: kept out of search engines); null: not a page of the website. */
export type ServerAnswer = { status: number; to: string } | { status: number; title: string; noindex?: true } | null;

const NOT_FOUND: ScriptRoute = { page: "notfound" };
const POST: ScriptRoute = { page: "post", id: "p1" };
const POST_ADDRESS = "/t/NVDA/comments/p1/first_idea";
const hidden = (title: string, status = 200): ServerAnswer => ({ status, title, noindex: true });

export const SITE_URLS: [address: string, script: ScriptRoute, server: ServerAnswer][] = [
  // Home; the former "following" feed is home.
  ["/", { page: "home" }, { status: 200, title: "OpenTrader Community" }],
  ["/following", { page: "home" }, { status: 301, to: "/" }],
  ["/following/x", { page: "home" }, null],

  // Tickers.
  ["/tickers", { page: "tickers" }, { status: 200, title: "Tickers" }],
  ["/tickers/", { page: "tickers" }, { status: 301, to: "/tickers" }],
  ["/tickers/AAPL", { page: "tickers" }, null],
  ["/t/NVDA", { page: "ticker", ticker: "NVDA" }, { status: 200, title: "NVDA" }],
  ["/t/nvda", { page: "ticker", ticker: "NVDA" }, { status: 301, to: "/t/NVDA" }],
  ["/t/nvda?sort=new", { page: "ticker", ticker: "NVDA" }, { status: 301, to: "/t/NVDA?sort=new" }],
  // No member wrote about it: not indexed.
  ["/t/BRK.B", { page: "ticker", ticker: "BRK.B" }, hidden("BRK.B")],
  ["/t/NVDA/about", { page: "about", community: "t:NVDA" }, hidden("About $NVDA")],
  ["/t/nvda/about", { page: "about", community: "t:NVDA" }, { status: 301, to: "/t/NVDA/about" }],
  ["/t/NVDA/other", { page: "ticker", ticker: "NVDA" }, null],
  ["/t/$NVDA", { page: "ticker", ticker: "$NVDA" }, null],
  ["/t/NV%20DA", { page: "ticker", ticker: "NV DA" }, null],
  ["/t", NOT_FOUND, null],

  // General; the former theme communities are General, and the sections have their own pages.
  ["/c/general", { page: "general" }, { status: 200, title: "General" }],
  ["/c/general/about", { page: "about", community: "c:general" }, hidden("About General")],
  ["/c/options", { page: "general" }, { status: 301, to: "/c/general" }],
  ["/c/options/about", { page: "about", community: "c:general" }, { status: 301, to: "/c/general/about" }],
  ["/c/backtests", { page: "backtests" }, { status: 301, to: "/backtests" }],
  ["/c/announcements", { page: "announcements" }, { status: 301, to: "/announcements" }],
  ["/c/suggestions", { page: "general" }, { status: 301, to: "/suggestions" }],
  ["/c/suggestions/about", { page: "about", community: "c:general" }, { status: 301, to: "/c/general/about" }],
  ["/c", { page: "general" }, null],
  ["/c/Bad_Theme", { page: "general" }, null],
  ["/c/general/other", { page: "general" }, null],

  // Backtests, announcements, suggestions.
  ["/backtests", { page: "backtests" }, { status: 200, title: "Backtests" }],
  ["/announcements", { page: "announcements" }, { status: 200, title: "Announcements" }],
  ["/backtests/x", { page: "backtests" }, null],
  ["/suggestions", { page: "suggestions" }, { status: 200, title: "Suggestions" }],
  ["/suggestions/new", { page: "suggest" }, hidden("Suggest a feature")],
  ["/suggestions/abc", { page: "suggestions" }, null],
  ["/suggestions/new/x", { page: "suggest" }, null],

  // A post: its id finds it, in its own address, an old /p/<id> link or another community's or title's words.
  [POST_ADDRESS, POST, { status: 200, title: "First idea · $NVDA" }],
  ["/t/NVDA/comments/p1", POST, { status: 301, to: POST_ADDRESS }],
  ["/t/AAPL/comments/p1/other_words", POST, { status: 301, to: POST_ADDRESS }],
  ["/c/general/comments/p1", POST, { status: 301, to: POST_ADDRESS }],
  ["/comments/p1", POST, { status: 301, to: POST_ADDRESS }],
  ["/comments/p1/words", POST, { status: 301, to: POST_ADDRESS }],
  ["/p/p1", POST, { status: 301, to: POST_ADDRESS }],
  ["/p/p1?reply=k1", POST, { status: 301, to: `${POST_ADDRESS}?reply=k1` }],
  ["/p/nope", { page: "post", id: "nope" }, hidden("Post not found", 404)],
  ["/t/NVDA/comments/p1/a/b", { page: "ticker", ticker: "NVDA" }, null],

  // A post's edit page.
  ["/p/p1/edit", { page: "edit", id: "p1" }, hidden("Edit post")],
  ["/p/p1/edit/x", NOT_FOUND, null],
  ["/p/p1/other", NOT_FOUND, null],
  ["/p", NOT_FOUND, null],

  // A member: the name as they wrote it.
  ["/u/Begood", { page: "user", name: "Begood" }, { status: 200, title: "Begood" }],
  ["/u/begood", { page: "user", name: "begood" }, { status: 301, to: "/u/Begood" }],
  ["/u/nobody", { page: "user", name: "nobody" }, hidden("Member not found", 404)],
  ["/u/Begood/edit", { page: "user", name: "Begood" }, null],
  ["/u", NOT_FOUND, null],

  // The pages about the reader's own visit: never indexed.
  ["/submit", { page: "submit", to: null, type: null }, hidden("New post")],
  ["/submit?to=t:NVDA&type=idea", { page: "submit", to: "t:NVDA", type: "idea" }, hidden("New post")],
  ["/search", { page: "search", q: "" }, hidden("Search")],
  ["/search?q=nvda%20earnings", { page: "search", q: "nvda earnings" }, hidden("Search")],
  ["/notifications", { page: "notifications" }, hidden("Notifications")],
  ["/account", { page: "account" }, hidden("Account")],
  ["/mod", { page: "queue" }, hidden("Moderation queue")],
  ["/mod/queue", { page: "queue" }, null],
  ["/contact", { page: "contact" }, hidden("Contact and reports")],
  ["/signin", { page: "signin", next: "/" }, hidden("Sign in")],
  ["/signin?next=/t/NVDA", { page: "signin", next: "/t/NVDA" }, hidden("Sign in")],
  ["/signin/x", { page: "signin", next: "/" }, null],

  // The API's addresses and unknown ones.
  ["/home", NOT_FOUND, null],
  ["/me", NOT_FOUND, null],
  ["/feed", NOT_FOUND, null],
  ["/posts/abc", NOT_FOUND, null],
  ["/auth/start", NOT_FOUND, null],
  ["/nonexistent", NOT_FOUND, null],
  ["/x/y/z", NOT_FOUND, null],
  // Not an address (a cut percent sequence): the server says so; the script cannot read it.
  ["/%E0%A4%A", "error", hidden("Page not found", 404)],
];
