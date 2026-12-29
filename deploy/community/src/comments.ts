/*
 * Replies to a post: written, edited and deleted by their author. A new one
 * reaches the person replied to and the readers who have the post open.
 */
import { Env } from "./env";
import { User } from "./auth";
import { REPLY_KINDS } from "../../../src/community-shared/contract";
import { mailAdmins } from "./bells";
import { deleteImages, saveImage } from "./charts";
import { requirePostingCheck } from "./check";
import { isMod, requireUser, writer } from "./guards";
import { emptyRecord, recordsOf } from "./ideas";
import { broadcast } from "./live";
import { notBannedIn } from "./members";
import { notify } from "./notify";
import { attachment, commentOut, postRow, rateLimit, refused, withinLimits } from "./posts";
import { HttpError, LIMITS, json, newId, now, senderHash, str, text, type Row } from "./util";

/** POST /posts/:id/comments {body, parent_id?, kind?, snapshot_id? | chart+image} */
export async function createComment(env: Env, user: User | null, request: Request, postId: string, body: any, ctx?: ExecutionContext): Promise<Response> {
  const u = writer(user);
  const post = await postRow(env, postId);
  if (post.deleted || post.removed) throw new HttpError(403, "This post no longer takes comments.");
  if (post.locked && !(await isMod(env, u, post.community_id))) throw new HttpError(403, "This post is locked: no new comments.");
  await notBannedIn(env, u, post.community_id);
  requirePostingCheck(env, u);
  const content = text(body?.body, "The comment", 1, LIMITS.commentMax);
  const kind = str(body?.kind) || null;
  if (kind && !(REPLY_KINDS as readonly string[]).includes(kind)) throw new HttpError(400, "Unknown kind of reply.");
  if (kind === "update" && post.author_id !== u.id) throw new HttpError(400, "Updates are by the post's author.");
  if (kind === "support" && !post.sg_status) throw new HttpError(400, "Unknown kind of reply.");
  const parentId = str(body?.parent_id) || null;
  let parentAuthor: string | null = null;
  if (parentId) {
    const parent = await env.DB.prepare("SELECT post_id, author_id FROM comments WHERE id = ?").bind(parentId).first<{ post_id: string; author_id: string | null }>();
    if (!parent || parent.post_id !== postId) throw new HttpError(400, "The comment you reply to isn't in this post.");
    parentAuthor = parent.author_id;
  }
  const { chart, image } = await attachment(env, u, body);
  const sender = await senderHash(request);
  await rateLimit(env, u, "comments", sender);
  const id = newId();
  if (image) await saveImage(env, id, image, "comments");
  const limits = withinLimits(u, "comments", sender);
  const [inserted] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO comments (id, post_id, parent_id, author_id, body, score, created_at, sender_hash, kind, chart, has_image) SELECT ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ? WHERE ${limits.sql}`,
    ).bind(id, postId, parentId, u.id, content, now(), sender, kind, chart ? JSON.stringify(chart) : null, image ? 1 : 0, ...limits.binds),
    env.DB.prepare("UPDATE posts SET comment_count = comment_count + 1 WHERE id = ? AND EXISTS (SELECT 1 FROM comments WHERE id = ?)").bind(postId, id),
  ]);
  if (!inserted.meta.changes) {
    if (image) await deleteImages(env, [id], "comments");
    await refused(env, u, "comments", sender);
  }
  const row = await env.DB.prepare("SELECT c.*, ? AS author_name, 0 AS my_useful, 0 AS my_down FROM comments c WHERE c.id = ?").bind(u.name, id).first<Row>();
  const record = (await recordsOf(env, [u.id])).get(u.id) ?? emptyRecord();
  // The person replied to hears of it; the post's readers see it come in.
  const to = parentId ? parentAuthor : post.author_id;
  if (to && to !== u.id) await notify(env, to, { kind: "reply", postId, commentId: id, actor: u.name, text: content.slice(0, 200) });
  const live = broadcast(env, postId, { type: "comment", comment: commentOut(row!, null, false, post.author_id, record) });
  const community = await env.DB.prepare("SELECT title FROM communities WHERE id = ?").bind(post.community_id).first<{ title: string }>();
  const mail = mailAdmins(env, u, { kind: "reply", postId, title: post.title, community: community?.title ?? "", communityId: post.community_id, body: content });
  if (ctx) ctx.waitUntil(Promise.all([live, mail]));
  else await Promise.all([live, mail]);
  return json({ comment: commentOut(row!, u, false, post.author_id, record) }, 201);
}

export async function commentRow(env: Env, id: string): Promise<Row> {
  const row = await env.DB.prepare("SELECT c.*, p.community_id, p.author_id AS post_author FROM comments c JOIN posts p ON p.id = c.post_id WHERE c.id = ?").bind(id).first<Row>();
  if (!row) throw new HttpError(404, "This comment doesn't exist.");
  return row;
}

/** PATCH /comments/:id {body} */
export async function editComment(env: Env, user: User | null, id: string, body: any): Promise<Response> {
  const u = writer(user);
  const row = await commentRow(env, id);
  if (row.author_id !== u.id || row.deleted || row.removed) throw new HttpError(403, "You can't edit this comment.");
  const content = text(body?.body, "The comment", 1, LIMITS.commentMax);
  await env.DB.prepare("UPDATE comments SET body = ?, edited_at = ? WHERE id = ?").bind(content, now(), id).run();
  return json({ comment: commentOut({ ...row, body: content, edited_at: now(), author_name: u.name }, u, false, row.post_author) });
}

/** DELETE /comments/:id — by its author; the replies stay. */
export async function deleteComment(env: Env, user: User | null, id: string): Promise<Response> {
  const u = requireUser(user);
  const row = await commentRow(env, id);
  if (row.author_id !== u.id) throw new HttpError(403, "You can't delete this comment.");
  if (row.has_image) await deleteImages(env, [id], "comments");
  await env.DB.prepare("UPDATE comments SET deleted = 1, body = '', chart = NULL, has_image = 0 WHERE id = ?").bind(id).run();
  return json({ ok: true });
}
