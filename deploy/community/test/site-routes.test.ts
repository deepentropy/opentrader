/*
 * The website's addresses, as the server answers a browser: the page it writes (told by its title), the redirect to
 * the page's one address, or nothing (the API's addresses, and "not found"). One table with what the website's script
 * shows at the same addresses (src/community-shared/__tests__/site-urls.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { page } from "../src/pages";
import { SITE_URLS, type ServerAnswer } from "../../../src/community-shared/__tests__/site-urls";
import { addCommunity, addPost, addUser, d1 } from "./d1";

const ORIGIN = "https://community.example.test";

/** The Workers' HTMLRewriter, as far as the pages use it: the answer's body is the title written in. */
class TitleRewriter {
  private title = "";
  on(selector: string, handler: { element: (e: { setInnerContent: (text: string) => void; setAttribute: () => void; append: () => void }) => void }): this {
    handler.element({ setInnerContent: (text) => void (selector === "title" && (this.title = text)), setAttribute: () => {}, append: () => {} });
    return this;
  }
  transform(shell: Response): Response {
    return new Response(this.title, { headers: shell.headers });
  }
}

function server() {
  const { db, DB } = d1();
  addUser(db, "Begood");
  addCommunity(db, "t:NVDA", 1);
  addPost(db, { id: "p1", community_id: "t:NVDA", author_id: "Begood", title: "First idea" });
  const env = { DB, ASSETS: { fetch: async () => new Response("") }, PUBLIC_URL: ORIGIN } as unknown as Env;
  return async (address: string, accept = "text/html"): Promise<ServerAnswer> => {
    const url = new URL(ORIGIN + address);
    const res = await page(env, new Request(url, { headers: { accept } }), url);
    if (!res) return null;
    const location = res.headers.get("location");
    if (location) return { status: res.status, to: location.slice(ORIGIN.length) };
    const title = (await res.text()).replace(/ · OpenTrader Community$/, "");
    return { status: res.status, title, ...(res.headers.get("X-Robots-Tag") === "noindex" ? { noindex: true } : {}) };
  };
}

describe("the website's addresses, on the server", () => {
  beforeAll(() => void vi.stubGlobal("HTMLRewriter", TitleRewriter));
  afterAll(() => void vi.unstubAllGlobals());

  it("answers each address with its page, a redirect to the page's one address, or nothing", async () => {
    const at = server();
    for (const [address, , answer] of SITE_URLS) expect(await at(address), address).toEqual(answer);
  });

  it("an address the API uses too is a page for a browser only", async () => {
    const at = server();
    for (const address of ["/search", "/tickers", "/suggestions"]) expect(await at(address, "application/json")).toBeNull();
    expect(await at("/contact", "application/json")).toEqual({ status: 200, title: "Contact and reports", noindex: true });
  });
});
