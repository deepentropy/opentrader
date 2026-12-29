/*
 * Reports and moderation: members report a post or a reply; the moderators of
 * its community (and the administrators) read the queue and decide; each
 * decision is logged. Administrators ban accounts and appoint moderators.
 */
import { Env } from "./env";
import { User } from "./auth";
import { REPORT_REASONS } from "../../../src/community-shared/contract";
import { ensureCommunity } from "./communities";
import { isMod, moderated, requireAdmin, requireUser } from "./guards";
import { notifyStatement } from "./notify";
import { countPost } from "./posts";
import { HttpError, LIMITS, json, newId, now, str, type Row } from "./util";

export async function targetCommunity(env: Env, type: string, id: string): Promise<string> {
  if (type === "post") {
    const r = await env.DB.prepare("SELECT community_id FROM posts WHERE id = ?").bind(id).first<{ community_id: string }>();
    if (r) return r.community_id;
  } else if (type === "comment") {
    const r = await env.DB.prepare("SELECT p.community_id FROM comments c JOIN posts p ON p.id = c.post_id WHERE c.id = ?").bind(id).first<{ community_id: string }>();
    if (r) return r.community_id;
  }
  throw new HttpError(404, "Nothing to report there.");
}

/** POST /reports {target_type, target_id, reason, details} */
export async function report(env: Env, user: User | null, body: any): Promise<Response> {
  const u = requireUser(user);
  const type = str(body?.target_type);
  const id = str(body?.target_id);
  const reason = str(body?.reason);
  if (!(REPORT_REASONS as readonly string[]).includes(reason)) throw new HttpError(400, "Pick a reason.");
  const details = str(body?.details).trim().slice(0, LIMITS.reportDetailsMax);
  const community = await targetCommunity(env, type, id);
  await env.DB.prepare(
    `INSERT INTO reports (id, target_type, target_id, community_id, reporter_id, reason, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (reporter_id, target_type, target_id) DO UPDATE SET reason = excluded.reason, details = excluded.details, status = 'open'`,
  )
    .bind(newId(), type, id, community, u.id, reason, details, now())
    .run();
  return json({ ok: true }, 201);
}

async function modScope(env: Env, user: User | null): Promise<{ u: User; all: boolean; ids: string[] }> {
  const u = requireUser(user);
  if (u.role === "admin") return { u, all: true, ids: [] };
  const ids = await moderated(env, u);
  if (!ids.length) throw new HttpError(403, "You don't moderate any community.");
  return { u, all: false, ids };
}

/** GET /mod/queue — reported content not yet decided, oldest first. */
export async function modQueue(env: Env, user: User | null): Promise<Response> {
  const { all, ids } = await modScope(env, user);
  const scope = all ? "" : `AND community_id IN (${ids.map(() => "?").join(",")})`;
  const { results: groups } = await env.DB.prepare(
    `SELECT target_type, target_id, community_id, COUNT(*) AS reports, MIN(created_at) AS first_at
       FROM reports WHERE status = 'open' ${scope} GROUP BY target_type, target_id ORDER BY first_at LIMIT 100`,
  )
    .bind(...ids)
    .all<Row>();
  const items = await Promise.all(
    groups.map(async (g) => {
      const reasons = await env.DB.prepare("SELECT reason, details, created_at FROM reports WHERE status = 'open' AND target_type = ? AND target_id = ? ORDER BY created_at")
        .bind(g.target_type, g.target_id)
        .all<Row>();
      const content = g.target_type === "post"
        ? await env.DB.prepare("SELECT p.id, p.title, p.body, p.removed, p.locked, u.name AS author FROM posts p LEFT JOIN users u ON u.id = p.author_id WHERE p.id = ?").bind(g.target_id).first<Row>()
        : await env.DB.prepare("SELECT c.id, c.post_id, c.body, c.removed, u.name AS author FROM comments c LEFT JOIN users u ON u.id = c.author_id WHERE c.id = ?").bind(g.target_id).first<Row>();
      return { ...g, content, reasons: reasons.results };
    }),
  );
  return json({ items });
}

/** GET /mod/log?community_id= — recent decisions. */
export async function modLog(env: Env, user: User | null, url: URL): Promise<Response> {
  const { all, ids } = await modScope(env, user);
  const community = url.searchParams.get("community_id");
  if (community && !all && !ids.includes(community)) throw new HttpError(403, "You don't moderate this community.");
  const where = community ? "WHERE m.community_id = ?" : all ? "" : `WHERE m.community_id IN (${ids.map(() => "?").join(",")})`;
  const binds = community ? [community] : all ? [] : ids;
  const { results } = await env.DB.prepare(
    `SELECT m.*, u.name AS moderator FROM mod_actions m LEFT JOIN users u ON u.id = m.moderator_id ${where} ORDER BY m.created_at DESC LIMIT 100`,
  )
    .bind(...binds)
    .all<Row>();
  return json({ actions: results });
}

/**
 * POST /mod/action {action, target_type, target_id, reason, days?}
 *   post/comment: remove, restore, dismiss (the reports); post: lock, unlock
 *   user (target_id: the name; administrators): ban (days, 0 = permanent), unban
 */
export async function modAction(env: Env, user: User | null, body: any): Promise<Response> {
  const u = requireUser(user);
  const action = str(body?.action);
  const type = str(body?.target_type);
  const targetId = str(body?.target_id);
  const reason = str(body?.reason).trim().slice(0, LIMITS.reasonMax);
  const at = now();
  if ((action === "remove" || action === "ban") && !reason) throw new HttpError(400, "Give a reason: it is shown to the author.");

  if (type === "user") {
    requireAdmin(u, "Only administrators ban accounts.");
    const target = await env.DB.prepare("SELECT id FROM users WHERE name_key = ?").bind(targetId.toLowerCase()).first<{ id: string }>();
    if (!target) throw new HttpError(404, "No such user.");
    let stmt: D1PreparedStatement;
    if (action === "ban") {
      const days = Math.max(0, Number(body?.days) || 0);
      stmt = env.DB.prepare("UPDATE users SET banned_until = ?, ban_reason = ? WHERE id = ?").bind(days ? at + days * 86_400 : 9_999_999_999, reason, target.id);
    } else if (action === "unban") {
      stmt = env.DB.prepare("UPDATE users SET banned_until = NULL, ban_reason = NULL WHERE id = ?").bind(target.id);
    } else throw new HttpError(400, "Unknown action.");
    const days = Math.max(0, Number(body?.days) || 0);
    const notice = notifyStatement(env, target.id, {
      kind: "banned",
      text: action === "ban" ? `Your account is banned ${days ? `for ${days} day${days === 1 ? "" : "s"}` : "permanently"}. Reason: ${reason}` : "Your account's ban was lifted.",
    });
    await env.DB.batch([
      stmt,
      env.DB.prepare("INSERT INTO mod_actions (id, moderator_id, action, target_type, target_id, reason, created_at) VALUES (?, ?, ?, 'user', ?, ?, ?)").bind(newId(), u.id, action, target.id, reason, at),
      ...(notice ? [notice] : []),
    ]);
    return json({ ok: true });
  }

  if (type !== "post" && type !== "comment") throw new HttpError(400, "Unknown target.");
  const community = await targetCommunity(env, type, targetId);
  if (!(await isMod(env, u, community))) throw new HttpError(403, "You don't moderate this community.");
  const table = type === "post" ? "posts" : "comments";
  const stmts: D1PreparedStatement[] = [];
  const settle = (status: string) =>
    env.DB.prepare("UPDATE reports SET status = ?, resolved_by = ?, resolved_at = ? WHERE status = 'open' AND target_type = ? AND target_id = ?").bind(status, u.id, at, type, targetId);
  switch (action) {
    case "remove": {
      // Before the removal: a post already removed, or deleted by its author, is no longer counted.
      if (type === "post") stmts.push(countPost(env, targetId, -1));
      stmts.push(env.DB.prepare(`UPDATE ${table} SET removed = 1, removed_reason = ? WHERE id = ?`).bind(reason, targetId), settle("actioned"));
      const authored = await env.DB.prepare(`SELECT author_id${type === "comment" ? ", post_id" : ""} FROM ${table} WHERE id = ?`).bind(targetId).first<Row>();
      const notice = notifyStatement(env, authored?.author_id, {
        kind: "removed",
        postId: type === "post" ? targetId : authored?.post_id,
        commentId: type === "comment" ? targetId : null,
        text: `Your ${type} was removed by the moderators. Reason: ${reason}`,
      });
      if (notice) stmts.push(notice);
      break;
    }
    case "restore":
      if (type === "post") stmts.push(countPost(env, targetId, 1));
      stmts.push(env.DB.prepare(`UPDATE ${table} SET removed = 0, removed_reason = NULL WHERE id = ?`).bind(targetId), settle("actioned"));
      break;
    case "dismiss":
      stmts.push(settle("dismissed"));
      break;
    case "lock":
    case "unlock":
      if (type !== "post") throw new HttpError(400, "Only posts are locked.");
      stmts.push(env.DB.prepare("UPDATE posts SET locked = ? WHERE id = ?").bind(action === "lock" ? 1 : 0, targetId));
      break;
    default:
      throw new HttpError(400, "Unknown action.");
  }
  stmts.push(
    env.DB.prepare("INSERT INTO mod_actions (id, moderator_id, action, target_type, target_id, community_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(
      newId(), u.id, action, type, targetId, community, reason, at,
    ),
  );
  await env.DB.batch(stmts);
  return json({ ok: true });
}

/** POST /mod/moderators {community_id, name, add} — administrators appoint moderators. */
export async function setModerator(env: Env, user: User | null, body: any): Promise<Response> {
  requireAdmin(user, "Only administrators appoint moderators.");
  const community = await ensureCommunity(env, str(body?.community_id));
  const target = await env.DB.prepare("SELECT id FROM users WHERE name_key = ?").bind(str(body?.name).toLowerCase()).first<{ id: string }>();
  if (!target) throw new HttpError(404, "No such user.");
  await env.DB.prepare(body?.add === false ? "DELETE FROM moderators WHERE community_id = ? AND user_id = ?" : "INSERT OR IGNORE INTO moderators (community_id, user_id) VALUES (?, ?)")
    .bind(community.id, target.id)
    .run();
  return json({ ok: true });
}
