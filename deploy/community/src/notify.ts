/*
 * Notifications (#208): a reply to your post or comment, a moderation
 * decision about your content or account, a new idea from a trader you
 * asked to hear from ('proposal': past answers to community proposals), a new
 * status of a suggestion you made or support, a new post where you rang the bell (bells.ts). The app asks for the unread count now and then and lists them.
 */
import { Env } from "./env";
import { User } from "./auth";
import type { Notice, NoticeKind } from "../../../src/community-shared/contract";
import { HttpError, json, newId, now } from "./util";

const KEEP = 90 * 86_400;

/** A notification for `userId` (none for one's own actions). One about a post is made only when the post is there: a
 *  new post and its notices are one batch, and the day's limit may refuse the post (api.ts createPost). */
export function notifyStatement(
  env: Env,
  userId: string | null | undefined,
  n: { kind: NoticeKind; postId?: string | null; commentId?: string | null; actor?: string | null; text?: string },
): D1PreparedStatement | null {
  if (!userId) return null;
  return env.DB.prepare(
    `INSERT INTO notifications (id, user_id, kind, post_id, comment_id, actor, text, created_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
      WHERE ?4 IS NULL OR EXISTS (SELECT 1 FROM posts WHERE id = ?4)`,
  ).bind(newId(), userId, n.kind, n.postId ?? null, n.commentId ?? null, n.actor ?? null, (n.text ?? "").slice(0, 300), now());
}

export async function notify(env: Env, userId: string | null | undefined, n: Parameters<typeof notifyStatement>[2]): Promise<void> {
  const stmt = notifyStatement(env, userId, n);
  if (stmt) await stmt.run();
}

function requireUser(user: User | null): User {
  if (!user) throw new HttpError(401, "Sign in to do this.");
  return user;
}

/** GET /me/unread — how many are unread (cheap: the app asks every minute), and the account sync's revision and epoch
 *  (sync.ts): the app reads the synced keys only when they changed. */
export async function unread(env: Env, user: User | null): Promise<Response> {
  const u = requireUser(user);
  const [n, acc] = await env.DB.batch([
    env.DB.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL").bind(u.id),
    env.DB.prepare("SELECT rev, epoch FROM sync_accounts WHERE user_id = ?").bind(u.id),
  ]);
  const sync = (acc.results[0] as { rev: number; epoch: number } | undefined) ?? { rev: 0, epoch: 0 };
  return json({ unread: (n.results[0] as { n: number } | undefined)?.n ?? 0, sync_rev: sync.rev, sync_epoch: sync.epoch });
}

/** GET /me/notifications — the latest 50, newest first. The title of a post removed since is left out, but for its
 *  author, and so is the text of the notices that hold it (a new idea or post, a suggestion's status). */
export async function list(env: Env, user: User | null): Promise<Response> {
  const u = requireUser(user);
  const { results } = await env.DB.prepare(
    `SELECT n.id, n.kind, n.post_id, n.comment_id, n.actor, n.created_at, n.read_at, c.title AS community_title,
            CASE WHEN p.removed = 1 AND p.author_id IS NOT n.user_id AND n.kind IN ('idea', 'post', 'status') THEN '' ELSE n.text END AS text,
            CASE WHEN p.removed = 1 AND p.author_id IS NOT n.user_id THEN NULL ELSE p.title END AS post_title
       FROM notifications n LEFT JOIN posts p ON p.id = n.post_id LEFT JOIN communities c ON c.id = p.community_id
      WHERE n.user_id = ? ORDER BY n.created_at DESC, n.rowid DESC LIMIT 50`,
  )
    .bind(u.id)
    .all<Notice>();
  return json<{ notifications: Notice[] }>({ notifications: results });
}

/** POST /me/notifications/read — all read; old ones go. */
export async function markRead(env: Env, user: User | null): Promise<Response> {
  const u = requireUser(user);
  await env.DB.batch([
    env.DB.prepare("UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL").bind(now(), u.id),
    env.DB.prepare("DELETE FROM notifications WHERE user_id = ? AND created_at < ?").bind(u.id, now() - KEEP),
  ]);
  return json({ ok: true });
}
