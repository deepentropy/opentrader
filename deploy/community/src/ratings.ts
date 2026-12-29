/*
 * The readers' thumbs, up or down, on a post or a reply: one a reader, never
 * the author's own.
 */
import { Env } from "./env";
import { User } from "./auth";
import { REASONS } from "../../../src/community-shared/contract";
import { commentRow } from "./comments";
import { writer } from "./guards";
import { notBannedIn } from "./members";
import { postRatings, postRow } from "./posts";
import { HttpError, json, now, str, type Row } from "./util";

/** POST /posts/:id/rate {reason: "up" | "down", on} — a thumb on or off; a reader gives one or the other. */
export async function ratePost(env: Env, user: User | null, id: string, body: any): Promise<Response> {
  const u = writer(user);
  const reason = str(body?.reason);
  if (!(REASONS as readonly string[]).includes(reason)) throw new HttpError(400, "Unknown reason.");
  const post = await postRow(env, id);
  if (post.deleted || post.removed) throw new HttpError(403, "This post can't be rated.");
  if (post.sg_status) throw new HttpError(400, "Support the suggestion instead.");
  if (post.author_id === u.id) throw new HttpError(403, "Readers rate a post, not its author.");
  await notBannedIn(env, u, post.community_id);
  const on = body?.on !== false;
  const stmts: D1PreparedStatement[] = [env.DB.prepare("DELETE FROM ratings WHERE user_id = ? AND target_type = 'post' AND target_id = ?").bind(u.id, id)];
  if (on) stmts.push(env.DB.prepare("INSERT INTO ratings (user_id, target_type, target_id, reason, created_at) VALUES (?, 'post', ?, ?, ?)").bind(u.id, id, reason, now()));
  stmts.push(
    env.DB.prepare(
      `UPDATE posts SET
         useful_count = (SELECT COUNT(*) FROM ratings WHERE target_type = 'post' AND target_id = ?1 AND reason = 'up'),
         flag_count = (SELECT COUNT(*) FROM ratings WHERE target_type = 'post' AND target_id = ?1 AND reason = 'down')
       WHERE id = ?1`,
    ).bind(id),
  );
  await env.DB.batch(stmts);
  const counts = await env.DB.prepare("SELECT useful_count, flag_count FROM posts WHERE id = ?").bind(id).first<Row>();
  return json({ useful_count: counts!.useful_count, flag_count: counts!.flag_count, ...(await postRatings(env, id, u)) });
}

/** POST /comments/:id/useful {on, reason?: "up" | "down"} — a thumb up (the app's older "useful", the default) or
 *  down on a reply, on or off; the other one goes. */
export async function rateComment(env: Env, user: User | null, id: string, body: any): Promise<Response> {
  const u = writer(user);
  const row = await commentRow(env, id);
  if (row.deleted || row.removed) throw new HttpError(403, "This comment can't be rated.");
  if (row.author_id === u.id) throw new HttpError(403, "Readers rate a reply, not its author.");
  await notBannedIn(env, u, row.community_id);
  const on = body?.on !== false;
  const reason = body?.reason === "down" ? "down" : "useful";
  const stmts: D1PreparedStatement[] = [env.DB.prepare("DELETE FROM ratings WHERE user_id = ? AND target_type = 'comment' AND target_id = ?").bind(u.id, id)];
  if (on) stmts.push(env.DB.prepare("INSERT INTO ratings (user_id, target_type, target_id, reason, created_at) VALUES (?, 'comment', ?, ?, ?)").bind(u.id, id, reason, now()));
  stmts.push(
    env.DB.prepare(
      `UPDATE comments SET
         useful_count = (SELECT COUNT(*) FROM ratings WHERE target_type = 'comment' AND target_id = ?1 AND reason = 'useful'),
         flag_count = (SELECT COUNT(*) FROM ratings WHERE target_type = 'comment' AND target_id = ?1 AND reason = 'down')
       WHERE id = ?1`,
    ).bind(id),
  );
  await env.DB.batch(stmts);
  const r = await env.DB.prepare("SELECT useful_count, flag_count FROM comments WHERE id = ?").bind(id).first<{ useful_count: number; flag_count: number }>();
  return json({ useful_count: r!.useful_count, flag_count: r!.flag_count, my_useful: on && reason === "useful", my_down: on && reason === "down" });
}
