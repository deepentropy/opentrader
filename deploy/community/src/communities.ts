/*
 * Communities: a US stock or ETF ticker's, or General. A ticker's community
 * exists from its first post or follower (until then it is answered as an
 * empty one); following one puts it among the member's tickers.
 */
import { Env } from "./env";
import { User } from "./auth";
import type { Community } from "../../../src/community-shared/contract";
import { me } from "./account";
import { belled } from "./bells";
import { isMod, requireUser } from "./guards";
import { reference } from "./ideas";
import { HttpError, json, now, parseCommunityId, str, type Row } from "./util";

function communityOut(row: Row, followed: boolean, mod: boolean, rung = false): Community {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    description: row.description,
    post_count: row.post_count,
    min_account_days: row.min_account_days,
    followed,
    belled: rung,
    is_mod: mod,
  };
}

/** The community row; a ticker community is a virtual one until its first post or follower. */
export async function findCommunity(env: Env, id: string): Promise<Row> {
  const parsed = parseCommunityId(id);
  if (!parsed) throw new HttpError(404, "No such community.");
  const cid = parsed.kind === "ticker" ? `t:${parsed.key}` : `c:${parsed.key}`;
  const row = await env.DB.prepare("SELECT * FROM communities WHERE id = ?").bind(cid).first<Row>();
  if (row) return row;
  if (parsed.kind === "theme") throw new HttpError(404, "No such community.");
  return { id: cid, kind: "ticker", title: `$${parsed.key}`, description: "", post_count: 0, min_account_days: 0, virtual: true };
}

/** Known checks are kept a month, unknown ones a day (a new listing). */
const KNOWN_TTL = 30 * 86_400;
const UNKNOWN_TTL = 86_400;

/** The market data lists this ticker among US stocks and ETFs. No gateway, or no answer: assumed known. */
async function tickerKnown(env: Env, ticker: string): Promise<boolean> {
  if (!env.GATEWAY_URL || !env.GATEWAY_TOKEN) return true;
  const cached = await env.DB.prepare("SELECT known, checked_at FROM ticker_checks WHERE ticker = ?").bind(ticker).first<{ known: number; checked_at: number }>();
  if (cached && now() - cached.checked_at < (cached.known ? KNOWN_TTL : UNKNOWN_TTL)) return !!cached.known;
  let known: boolean;
  try {
    known = !!(await reference(env, ticker));
  } catch {
    // Anything but an answer: the community is allowed (not kept).
    return true;
  }
  await env.DB.prepare("INSERT INTO ticker_checks (ticker, known, checked_at) VALUES (?, ?, ?) ON CONFLICT (ticker) DO UPDATE SET known = excluded.known, checked_at = excluded.checked_at")
    .bind(ticker, known ? 1 : 0, now())
    .run();
  return known;
}

export async function ensureCommunity(env: Env, id: string): Promise<Row> {
  const row = await findCommunity(env, id);
  if (row.virtual) {
    const ticker = row.id.slice(2);
    if (!(await tickerKnown(env, ticker))) throw new HttpError(404, `$${ticker} isn't a US stock or ETF.`);
    await env.DB.prepare("INSERT OR IGNORE INTO communities (id, kind, title, created_at) VALUES (?, 'ticker', ?, ?)").bind(row.id, row.title, now()).run();
    delete row.virtual;
  }
  return row;
}

/** GET /communities/:id */
export async function getCommunity(env: Env, user: User | null, id: string): Promise<Response> {
  const row = await findCommunity(env, id);
  const followed = !!user && !row.virtual && !!(await env.DB.prepare("SELECT 1 FROM follows WHERE user_id = ? AND community_id = ?").bind(user.id, row.id).first());
  const rung = !row.virtual && (await belled(env, user, row.id));
  return json({ community: communityOut(row, followed, await isMod(env, user, row.id), rung) });
}

/** POST / DELETE /communities/:id/follow — "my tickers". */
export async function follow(env: Env, user: User | null, id: string, on: boolean): Promise<Response> {
  const u = requireUser(user);
  if (on) {
    const row = await ensureCommunity(env, id);
    await env.DB.prepare("INSERT OR IGNORE INTO follows (user_id, community_id, created_at) VALUES (?, ?, ?)").bind(u.id, row.id, now()).run();
  } else {
    const row = await findCommunity(env, id);
    await env.DB.prepare("DELETE FROM follows WHERE user_id = ? AND community_id = ?").bind(u.id, row.id).run();
  }
  return json({ ok: true });
}

const MAX_TICKERS = 100;

/** PUT /me/tickers {tickers} — the app's watchlist becomes the member's tickers. */
export async function setTickers(env: Env, user: User | null, body: any): Promise<Response> {
  const u = requireUser(user);
  const list = Array.isArray(body?.tickers) ? body.tickers : null;
  if (!list) throw new HttpError(400, "tickers is a list.");
  const ids = [...new Set<string>(list.map((t: unknown) => `t:${str(t).trim().toUpperCase()}`))].filter((id) => parseCommunityId(id)).slice(0, MAX_TICKERS);
  const kept: string[] = [];
  for (const id of ids) {
    try {
      kept.push((await ensureCommunity(env, id)).id);
    } catch {
      // Not a US stock or ETF (crypto, futures, indexes): not a community.
    }
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM follows WHERE user_id = ? AND community_id LIKE 't:%'").bind(u.id),
    ...kept.map((id) => env.DB.prepare("INSERT OR IGNORE INTO follows (user_id, community_id, created_at) VALUES (?, ?, ?)").bind(u.id, id, now())),
  ]);
  return me(env, u);
}
