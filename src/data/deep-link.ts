/*
 * `opentrader://` links (src-tauri/src/deep_link.rs):
 *  - `opentrader://post/<id>` (#233), "Open in OpenTrader" on the Community website: the post opens in the
 *    Community panel and its shared chart on the active chart;
 *  - `opentrader://chart?symbol=…&interval=…` (#350): a new chart tab on that symbol and interval.
 * The window a link is for takes it from the app's queue when told; main also takes the ones the app was started
 * with.
 */
import { getCurrentWindow } from "@tauri-apps/api/window";
import { commands, events } from "../bindings";
import { COMMUNITY_ENABLED, COMMUNITY_URL } from "./community/api";
import { chartLinkOfUrl, type ChartLink } from "./chart-link";
import { postIdOf } from "../community-shared/post-path";

/** The post of a link: `opentrader://post/<id>`; null for anything else. */
export function linkedPost(url: string): string | null {
  const m = /^opentrader:\/\/(?:post|p)\/([a-z0-9]{4,20})\/?(?:[?#].*)?$/i.exec(url.trim());
  return m ? m[1].toLowerCase() : null;
}

/** The post of a link the app opens: `opentrader://post/<id>` or one of the post's addresses on the Community
 *  website (`<site>/t/NVDA/comments/<id>/<words>`, `<site>/p/<id>`…, postIdOf); null for anything else or when the
 *  Community is off. "Open link from clipboard" in the main menu. */
export function postOfLink(url: string, site = COMMUNITY_URL): string | null {
  if (!COMMUNITY_ENABLED) return null;
  const text = url.trim();
  const deep = linkedPost(text);
  if (deep) return deep;
  if (!text.toLowerCase().startsWith(`${site.toLowerCase()}/`)) return null;
  const path = text.slice(site.length).replace(/[?#].*$/, "");
  let parts: string[];
  try {
    parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  const id = postIdOf(parts);
  return id && /^[a-z0-9]{4,20}$/i.test(id) ? id.toLowerCase() : null;
}

/** What a link the app opens is: a Community post or a chart; null for anything else. */
export type OpenedLink = { post: string } | { chart: ChartLink };

/** A link the app opens (a deep link, "Open link from clipboard"). */
export function openedLink(url: string): OpenedLink | null {
  const post = postOfLink(url);
  if (post) return { post };
  const chart = chartLinkOfUrl(url);
  return chart ? { chart } : null;
}

/** Starts taking this window's links; returns the stop. */
export async function startDeepLinks(open: (link: OpenedLink) => void): Promise<() => void> {
  const label = getCurrentWindow().label;
  const take = async () => {
    for (const url of await commands.deepLinkTake()) {
      const link = openedLink(url);
      if (link) open(link);
    }
  };
  const stop = await events.deepLinkOpened.listen((e) => {
    if (e.payload.window === label) void take();
  });
  if (label === "main") void take();
  return stop;
}
