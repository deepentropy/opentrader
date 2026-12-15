/*
 * A post's address, as discussion sites write theirs: its community, then "comments", its id and its title in
 * words, /t/NVDA/comments/<id>/<title_in_words> or /c/general/comments/<id>/<title_in_words>. Only the id finds
 * the post; the community and the words are read by people and search engines, and an address with other ones
 * (an old /p/<id> link, a title edited since) is sent to this one. The server's bundle imports this file too:
 * plain code only.
 */

/** The longest the title's words get in the address; cut after a whole word. */
const SLUG_MAX = 50;

/** The title in lower-case words joined by "_", accents dropped, other characters left out. */
export function postSlug(title: string): string {
  const words = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  let slug = "";
  for (const w of words) {
    const next = slug ? `${slug}_${w}` : w;
    if (next.length > SLUG_MAX) {
      // One long first word: its start.
      if (!slug) slug = w.slice(0, SLUG_MAX);
      break;
    }
    slug = next;
  }
  return slug;
}

/** The start of a community's addresses: /t/NVDA for a ticker's, /c/general for a theme's (c:general). */
export function communityPrefix(communityId: string): string {
  const [kind, key] = [communityId.slice(0, 2), communityId.slice(2)];
  return kind === "t:" ? `/t/${encodeURIComponent(key)}` : `/c/${encodeURIComponent(key)}`;
}

/** The post's address. */
export function postPath(p: { id: string; title: string; community: string }): string {
  const slug = postSlug(p.title);
  return `${communityPrefix(p.community)}/comments/${encodeURIComponent(p.id)}${slug ? `/${slug}` : ""}`;
}

/** A post's address (postPath); /p/<id> when its title or community isn't at hand: the server and the post page
 *  then move to its own. */
export function postHref(p: { id: string; title?: string | null; community?: string | { id: string } }): string {
  const community = typeof p.community === "string" ? p.community : p.community?.id;
  return p.title != null && community ? postPath({ id: p.id, title: p.title, community }) : `/p/${encodeURIComponent(p.id)}`;
}

/** The post id of a post address (/t/X/comments/<id>[/<words>], /c/x/comments/…, /comments/<id>[/<words>],
 *  /p/<id>), from its parts; null for other addresses. */
export function postIdOf(parts: string[]): string | null {
  const [a, b, c, d] = parts;
  if ((a === "t" || a === "c") && b && c === "comments" && d && parts.length <= 5) return d;
  if (a === "comments" && b && parts.length <= 3) return b;
  if (a === "p" && b && parts.length === 2) return b;
  return null;
}
