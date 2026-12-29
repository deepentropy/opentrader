/*
 * The member's account: what the app reads at sign-in, the name and the bio,
 * and its deletion.
 */
import { Env } from "./env";
import { User } from "./auth";
import type { CommunityRef, Me } from "../../../src/community-shared/contract";
import { mailAlertsOf } from "./bells";
import { cancelForDeletedAccount } from "./billing";
import { deleteImages } from "./charts";
import { moderated, requireUser, writer } from "./guards";
import { deleteAll as deleteAllSynced } from "./sync";
import { HttpError, NAME_RE, json } from "./util";

/** GET /me */
export async function me(env: Env, user: User | null): Promise<Response> {
  const u = requireUser(user);
  const { results: follows } = await env.DB.prepare(
    "SELECT c.id, c.kind, c.title FROM follows f JOIN communities c ON c.id = f.community_id WHERE f.user_id = ? ORDER BY c.kind DESC, c.title",
  )
    .bind(u.id)
    .all<CommunityRef>();
  const bio = (await env.DB.prepare("SELECT bio FROM users WHERE id = ?").bind(u.id).first<{ bio: string }>())?.bio ?? "";
  return json<Me>({
    user: { id: u.id, name: u.name, role: u.role, created_at: u.created_at, banned_until: u.banned_until, ban_reason: u.ban_reason, post_checked: !!u.post_checked, bio },
    moderates: u.role === "admin" ? "all" : await moderated(env, u),
    follows,
    ...(u.role === "admin" ? { mail_alerts: await mailAlertsOf(env, u) } : {}),
  });
}

const BIO_MAX = 160;

/** PATCH /me {name?, bio?} */
export async function rename(env: Env, user: User | null, body: any): Promise<Response> {
  const u = writer(user);
  if (typeof body?.bio === "string") {
    await env.DB.prepare("UPDATE users SET bio = ? WHERE id = ?").bind(body.bio.trim().replace(/\s+/g, " ").slice(0, BIO_MAX), u.id).run();
  }
  if (typeof body?.name !== "string") return me(env, u);
  const name = body.name.trim();
  if (!NAME_RE.test(name)) throw new HttpError(400, "A name has 3 to 20 letters, digits, - or _.");
  const res = await env.DB.prepare("UPDATE users SET name = ?, name_key = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM users WHERE name_key = ? AND id <> ?)")
    .bind(name, name.toLowerCase(), u.id, name.toLowerCase(), u.id)
    .run();
  if (!res.meta.changes) throw new HttpError(409, "This name is taken.");
  return me(env, { ...u, name });
}

/** DELETE /me — the account, its sessions, ratings, snapshots, follows and synced data; its posts and comments are emptied. */
export async function deleteAccount(env: Env, user: User | null): Promise<Response> {
  const u = requireUser(user);
  // A paid subscription ends first: the account is not charged again.
  await cancelForDeletedAccount(env, u.id);
  const { results: pictured } = await env.DB.prepare("SELECT id FROM posts WHERE author_id = ? AND has_image = 1").bind(u.id).all<{ id: string }>();
  await deleteImages(env, pictured.map((p) => p.id));
  const { results: replies } = await env.DB.prepare("SELECT id FROM comments WHERE author_id = ? AND has_image = 1").bind(u.id).all<{ id: string }>();
  await deleteImages(env, replies.map((c) => c.id), "comments");
  const { results: snaps } = await env.DB.prepare("SELECT id FROM snapshots WHERE user_id = ?").bind(u.id).all<{ id: string }>();
  await deleteImages(env, snaps.map((s) => s.id), "snapshots");
  // The synced settings, watchlists, layouts… and their files.
  await deleteAllSynced(env, u.id);
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE communities SET post_count = MAX(post_count - (SELECT COUNT(*) FROM posts WHERE community_id = communities.id AND author_id = ?1 AND removed = 0 AND deleted = 0), 0)
        WHERE id IN (SELECT community_id FROM posts WHERE author_id = ?1 AND removed = 0 AND deleted = 0)`,
    ).bind(u.id),
    env.DB.prepare("UPDATE posts SET deleted = 1, title = '[deleted]', body = '', chart = NULL, has_image = 0 WHERE author_id = ?").bind(u.id),
    env.DB.prepare("UPDATE comments SET deleted = 1, body = '', chart = NULL, has_image = 0 WHERE author_id = ?").bind(u.id),
    env.DB.prepare("DELETE FROM users WHERE id = ?").bind(u.id),
  ]);
  return json({ ok: true });
}
