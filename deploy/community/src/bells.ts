/*
 * Being told of new posts and replies.
 *
 * The bell of a community (a ticker, General, a section): a member who rings it gets a notification for each new
 * post there (kind "post"), in the app's pop-ups and the website's notifications, except for their own posts.
 *
 * The administrators' e-mail: an administrator who gives an address (Account) gets one e-mail for each post and
 * reply a member writes, with a link to it. Not for their own, nor for the bot's or the project's accounts
 * (API_AUTHORS), which the project writes itself.
 */
import { Env } from "./env";
import { User } from "./auth";
import { ensureCommunity, findCommunity, requireUser } from "./api";
import { notifyStatement } from "./notify";
import { postPath } from "../../../src/community-shared/post-path";
import { HttpError, json, now, str } from "./util";

// ── The bell ────────────────────────────────────────────────────────────

/** POST / DELETE /communities/:id/bell — a notification for each new post there, or none. */
export async function bell(env: Env, user: User | null, id: string, on: boolean): Promise<Response> {
  const u = requireUser(user);
  if (on) {
    const row = await ensureCommunity(env, id);
    await env.DB.prepare("INSERT OR IGNORE INTO bells (user_id, community_id, created_at) VALUES (?, ?, ?)").bind(u.id, row.id, now()).run();
  } else {
    const row = await findCommunity(env, id);
    await env.DB.prepare("DELETE FROM bells WHERE user_id = ? AND community_id = ?").bind(u.id, row.id).run();
  }
  return json({ belled: on });
}

/** The member rang this community's bell. */
export async function belled(env: Env, user: User | null, communityId: string): Promise<boolean> {
  if (!user) return false;
  return !!(await env.DB.prepare("SELECT 1 FROM bells WHERE user_id = ? AND community_id = ?").bind(user.id, communityId).first());
}

/** The notifications of a new post for the members who rang its community's bell (not its author). */
export async function bellNotices(
  env: Env,
  communityId: string,
  post: { id: string; authorId: string; author: string; title: string },
): Promise<{ userId: string; statement: D1PreparedStatement }[]> {
  const { results } = await env.DB.prepare("SELECT user_id FROM bells WHERE community_id = ? AND user_id <> ?").bind(communityId, post.authorId).all<{ user_id: string }>();
  return results.map((b) => ({ userId: b.user_id, statement: notifyStatement(env, b.user_id, { kind: "post", postId: post.id, actor: post.author, text: post.title })! }));
}

// ── The administrators' e-mail ──────────────────────────────────────────

const MAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EXCERPT = 600;

/** PUT /me/mail-alerts {address | null} — an administrator's e-mail about each member's post and reply, on or off.
 *  Turning it on sends a first e-mail: an address that can't receive it is not kept. */
export async function setMailAlerts(env: Env, user: User | null, body: any): Promise<Response> {
  const u = requireUser(user);
  if (u.role !== "admin") throw new HttpError(403, "E-mail alerts are for administrators.");
  const address = body?.address === null ? null : str(body?.address).trim().toLowerCase();
  if (address !== null) {
    if (!MAIL_RE.test(address) || address.length > 200) throw new HttpError(400, "This e-mail address doesn't look right.");
    if (!env.EMAIL || !env.EMAIL_FROM) throw new HttpError(503, "E-mail can't be sent from this server.");
    try {
      await env.EMAIL.send({
        to: address,
        from: { email: env.EMAIL_FROM, name: "OpenTrader Community" },
        subject: "E-mail alerts are on",
        text: `You will get an e-mail for each post and reply a member writes on ${env.PUBLIC_URL}.\n\n${footer(env)}`,
      });
    } catch (e) {
      console.error("[mail-alerts]", (e as { code?: string }).code ?? e);
      throw new HttpError(502, "No e-mail could be sent to this address. Check it and try again.");
    }
  }
  await env.DB.prepare("UPDATE users SET mail_alerts = ? WHERE id = ?").bind(address, u.id).run();
  return json({ mail_alerts: address });
}

/** The address of an administrator's alerts, for their account page. */
export async function mailAlertsOf(env: Env, u: User): Promise<string | null> {
  if (u.role !== "admin") return null;
  return (await env.DB.prepare("SELECT mail_alerts FROM users WHERE id = ?").bind(u.id).first<{ mail_alerts: string | null }>())?.mail_alerts ?? null;
}

const footer = (env: Env) => `You get this because e-mail alerts are on in your Community account. To stop them: ${env.PUBLIC_URL}/account`;

/** Accounts the project writes as: their posts are not news to the administrators. */
function projectAccount(env: Env, u: User): boolean {
  return u.role === "bot" || (env.API_AUTHORS ?? "").split(",").map((s) => s.trim()).includes(u.id);
}

/** The e-mail of a member's new post or reply to the administrators who asked for it. Failures are logged only: the
 *  post is already out. */
export async function mailAdmins(
  env: Env,
  author: User,
  item: { kind: "post" | "reply"; postId: string; title: string; community: string; communityId: string; body: string },
): Promise<void> {
  if (!env.EMAIL || !env.EMAIL_FROM || projectAccount(env, author)) return;
  const { results } = await env.DB.prepare("SELECT mail_alerts FROM users WHERE role = 'admin' AND mail_alerts IS NOT NULL AND id <> ?")
    .bind(author.id)
    .all<{ mail_alerts: string }>();
  if (!results.length) return;
  const subject = (item.kind === "post" ? `New post in ${item.community}: ${item.title}` : `${author.name} replied in "${item.title}"`).slice(0, 200);
  const excerpt = item.body.length > EXCERPT ? `${item.body.slice(0, EXCERPT).trimEnd()}…` : item.body;
  const text = [
    item.kind === "post" ? `${author.name} posted in ${item.community}: ${item.title}` : `${author.name} replied in "${item.title}" (${item.community})`,
    "",
    excerpt || "(no text)",
    "",
    `${env.PUBLIC_URL}${postPath({ id: item.postId, title: item.title, community: item.communityId })}`,
    "",
    footer(env),
  ].join("\n");
  for (const r of results) {
    try {
      await env.EMAIL.send({ to: r.mail_alerts, from: { email: env.EMAIL_FROM, name: "OpenTrader Community" }, subject, text });
    } catch (e) {
      console.error("[mail-alerts]", (e as { code?: string }).code ?? e);
    }
  }
}
