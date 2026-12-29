/*
 * Who may do what, asked by every route group: a signed-in account, one that
 * may write (not banned), a community's moderator, an administrator. Each
 * refusal is an HttpError with the text the member reads.
 */
import type { Env } from "./env";
import type { User } from "./auth";
import { HttpError, now } from "./util";

/** The signed-in account; `message`: what the refusal says when the route has its own words. */
export function requireUser(user: User | null, message = "Sign in to do this."): User {
  if (!user) throw new HttpError(401, message);
  return user;
}

/** A signed-in administrator; `message`: what only they do, when the route has its own words. */
export function requireAdmin(user: User | null, message = "Only administrators do this."): User {
  const u = requireUser(user);
  if (u.role !== "admin") throw new HttpError(403, message);
  return u;
}

/** A signed-in user allowed to write. */
export function writer(user: User | null): User {
  const u = requireUser(user);
  if (u.banned_until && u.banned_until > now()) {
    const until = u.banned_until > 4_000_000_000 ? "permanently" : `until ${new Date(u.banned_until * 1000).toISOString().slice(0, 10)}`;
    throw new HttpError(403, `Your account is banned ${until}. Reason: ${u.ban_reason || "not given"}.`);
  }
  return u;
}

export async function isMod(env: Env, user: User | null, communityId: string): Promise<boolean> {
  if (!user) return false;
  if (user.role === "admin") return true;
  return !!(await env.DB.prepare("SELECT 1 FROM moderators WHERE community_id = ? AND user_id = ?").bind(communityId, user.id).first());
}

/** The communities a member moderates. */
export async function moderated(env: Env, user: User): Promise<string[]> {
  const { results } = await env.DB.prepare("SELECT community_id FROM moderators WHERE user_id = ?").bind(user.id).all<{ community_id: string }>();
  return results.map((r) => r.community_id);
}
