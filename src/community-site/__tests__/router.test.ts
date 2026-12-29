/*
 * The website's addresses, as its script reads them: the page shown at each. One table with what the server answers
 * at the same addresses (src/community-shared/__tests__/site-urls.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { SITE_URLS } from "../../community-shared/__tests__/site-urls";

describe("the website's addresses, in the script", () => {
  let parseRoute: typeof import("../router").parseRoute;

  beforeAll(async () => {
    // The router reads the browser's address as it loads: a page at "/" stands in for the browser.
    vi.stubGlobal("location", { pathname: "/", search: "" });
    vi.stubGlobal("window", { addEventListener: () => {}, scrollTo: () => {} });
    vi.stubGlobal("document", { querySelector: () => null });
    ({ parseRoute } = await import("../router"));
  });
  afterAll(() => void vi.unstubAllGlobals());

  it("shows the page of each address, reading loosely", () => {
    for (const [address, script] of SITE_URLS) {
      const [path, search = ""] = address.split("?");
      const read = () => parseRoute(path, search && `?${search}`);
      if (script === "error") expect(read, address).toThrow();
      else expect(read(), address).toEqual(script);
    }
  });
});
