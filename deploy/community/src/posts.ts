/*
 * Posts: ideas, analyses, questions and post-mortems on a ticker or in
 * General (suggestions, backtests and announcements go through here to their
 * own communities), listed by community or as the app panel's feed, and read
 * with their replies. A member's day has limits, held in the INSERT itself.
 */
import { Env } from "./env";
import { BOT } from "./bot";
import { User } from "./auth";
import {
  ANNOUNCEMENTS, BACKTESTS, GENERAL, POST_TYPES, SUGGESTIONS,
  type Backtest, type Comment, type Idea, type Post, type PostDetail, type PostList, type PostType, type Ratings, type Reason, type RecordTotals, type SharedChart,
  type Suggestion, type SuggestionStatus,
} from "../../../src/community-shared/contract";
import { bellNotices, mailAdmins } from "./bells";
import { deleteImages, parseChart, parseImage, saveImage } from "./charts";
import { requirePostingCheck } from "./check";
import { ensureCommunity, findCommunity } from "./communities";
import { isMod, requireUser, writer } from "./guards";
import { emptyRecord, openingState, parseIdea, quotes, recordsOf, rewardRisk, rMultiple, round2 } from "./ideas";
import { notBannedIn } from "./members";
import { notifyStatement } from "./notify";
import { pageOf, readOffset } from "./paging";
import { takeSnapshot } from "./snapshots";
import { GITHUB_REPO, HttpError, LIMITS, fewerThan, hotRank, json, newId, now, senderHash, sha256Hex, str, text, type Row } from "./util";

export const POST_SELECT = `SELECT p.*, u.name AS author_name, u.role AS author_role, c.title AS community_title, c.kind AS community_kind,
    l.status AS linked_status, l.result_r AS linked_r, CASE WHEN l.removed = 0 THEN l.title END AS linked_title
  FROM posts p
  JOIN communities c ON c.id = p.community_id
  LEFT JOIN users u ON u.id = p.author_id
  LEFT JOIN posts l ON l.id = p.linked_id`;

/** The idea part of a post: levels, where it stands, and its R now (open) or final. */
export function ideaOut(r: Row): Idea | null {
  if (r.type !== "idea" || !r.direction) return null;
  const open = r.status === "open";
  return {
    direction: r.direction,
    entry: r.entry,
    stop: r.stop,
    target: r.target,
    expires: r.expires,
    entry_rule: r.entry_rule,
    /** The price when posted: the entry triggers when price crosses it from this side. */
    ref_price: r.ref_price,
    reward_risk: rewardRisk(r as any),
    status: r.status,
    triggered_at: r.triggered_at,
    trigger_price: r.trigger_price,
    resolved_at: r.resolved_at,
    exit_price: r.exit_price,
    last_price: r.last_price,
    result_r: r.result_r ?? (open && r.last_price ? round2(rMultiple(r.direction, r.entry, r.stop, r.last_price)) : null),
  };
}

/** Where a post's content came from: "journal", trades shared from the app's trade journal. Self-reported (the
 *  trades can be edited before import), so only an analysis or a post-mortem: never an idea, never in a record. */
export function postOrigin(type: string, origin: unknown): "journal" | null {
  if (origin !== "journal") return null;
  if (type !== "analysis" && type !== "postmortem") throw new HttpError(400, "Trades from the journal are shared as an analysis or a post-mortem.");
  return "journal";
}

/** A suggestion's status, the administrators' note, its GitHub issue, and who asked on GitHub (imported ones). */
export function suggestionOut(r: Row): Suggestion | null {
  if (!r.sg_status) return null;
  return {
    status: r.sg_status as SuggestionStatus,
    note: r.sg_note ?? null,
    updated_at: r.sg_updated_at ?? null,
    issue_number: r.issue_number ?? null,
    issue_url: r.issue_number ? `https://github.com/${GITHUB_REPO}/issues/${r.issue_number}` : null,
    external_author: r.external_author ?? null,
  };
}

export function postOut(r: Row, viewer: User | null, mod: boolean, withBody = true, record?: RecordTotals): Post {
  const own = !!viewer && r.author_id === viewer.id;
  const hidden = !!r.removed && !own && !mod;
  const shown = !hidden && !r.deleted;
  let chart: SharedChart | null = null;
  if (shown && r.chart) chart = JSON.parse(r.chart);
  return {
    id: r.id,
    type: (r.type ?? "analysis") as PostType,
    community: { id: r.community_id, title: r.community_title, kind: r.community_kind },
    author: r.deleted ? null : r.author_name ?? null,
    author_record: r.deleted || !record ? null : { resolved: record.resolved, hit_pct: record.hit_pct, avg_r: record.avg_r, open: record.open },
    title: hidden ? "[Removed by moderators]" : r.title,
    body: withBody && shown ? r.body : "",
    excerpt: shown ? str(r.body).slice(0, 240) : "",
    useful_count: r.useful_count ?? 0,
    flag_count: r.flag_count ?? 0,
    comment_count: r.comment_count,
    created_at: r.created_at,
    edited_at: r.edited_at,
    locked: !!r.locked,
    deleted: !!r.deleted,
    removed: !!r.removed,
    removed_reason: r.removed && (own || mod) ? r.removed_reason : null,
    own,
    source_url: r.source_url ?? null,
    /** "journal": trades from the author's trade journal, self-reported. */
    origin: (r.origin ?? null) as "journal" | null,
    /** Posted by the automatic threads' account. */
    author_bot: r.author_role === "bot",
    idea: shown ? ideaOut(r) : null,
    suggestion: suggestionOut(r),
    backtest: shown && r.backtest ? (JSON.parse(r.backtest) as Backtest) : null,
    answer_id: r.answer_id ?? null,
    linked: r.linked_id ? { id: r.linked_id, title: r.linked_title ?? null, status: r.linked_status ?? null, result_r: r.linked_r ?? null } : null,
    // The shared chart: its state in the post (lists: symbol and interval only), its picture as a path on this server.
    chart: withBody ? chart : chart ? { symbol: chart.symbol, interval: chart.interval, drawings: [] } : null,
    has_chart: shown && !!r.chart,
    // An edit can replace the picture under the same address: the edit time tells the browsers' copies apart.
    image_url: shown && r.has_image ? `/images/${r.id}${r.edited_at ? `?v=${r.edited_at}` : ""}` : null,
  };
}

/** Post rows with their authors' records, as sent. */
export async function postsOut(env: Env, rows: Row[], user: User | null): Promise<Post[]> {
  const records = await recordsOf(env, rows.map((r) => r.author_id));
  return rows.map((r) => postOut(r, user, false, false, r.author_id ? records.get(r.author_id) ?? emptyRecord() : undefined));
}

export function order(sort: string): string {
  return sort === "useful" ? "p.useful_count DESC, p.created_at DESC" : "p.created_at DESC";
}

async function listPosts(env: Env, user: User | null, where: string, binds: unknown[], url: URL): Promise<PostList> {
  const sort = url.searchParams.get("sort") ?? "new";
  const offset = readOffset(url, 10_000);
  const type = url.searchParams.get("type");
  const typed = type && (POST_TYPES as readonly string[]).includes(type);
  const { results } = await env.DB.prepare(
    `${POST_SELECT} WHERE ${where} AND p.removed = 0 AND p.deleted = 0 ${typed ? "AND p.type = ?" : ""} ORDER BY ${order(sort)} LIMIT ? OFFSET ?`,
  )
    .bind(...binds, ...(typed ? [type] : []), LIMITS.pageSize + 1, offset)
    .all<Row>();
  const { page, next_offset } = pageOf(results, offset, LIMITS.pageSize);
  return { posts: await postsOut(env, page, user), next_offset };
}

/** GET /communities/:id/posts?sort=new|useful&type=…&offset=… */
export async function communityPosts(env: Env, user: User | null, id: string, url: URL): Promise<Response> {
  const row = await findCommunity(env, id);
  if (row.virtual) return json<PostList>({ posts: [], next_offset: null });
  return json(await listPosts(env, user, "p.community_id = ?", [row.id], url));
}

/** GET /feed?scope=following|all&sort=…&type=… — the app panel's lists. */
export async function feed(env: Env, user: User | null, url: URL): Promise<Response> {
  if (url.searchParams.get("scope") === "following") {
    const u = requireUser(user);
    return json(await listPosts(env, user, "p.community_id IN (SELECT community_id FROM follows WHERE user_id = ?) AND p.community_id <> ?", [u.id, SUGGESTIONS], url));
  }
  // Suggestions have their own page.
  return json(await listPosts(env, user, "p.community_id <> ?", [SUGGESTIONS], url));
}

/** Posts and comments a connection may send a day, whatever the account. */
const PER_CONNECTION = { posts: 30, comments: 300 } as const;

/** What the member may send a day. */
function dayLimit(u: User, table: "posts" | "comments"): { young: boolean; max: number } {
  const young = now() - u.created_at < LIMITS.newAccountSeconds;
  return { young, max: table === "posts" ? (young ? LIMITS.postsPerDayNew : LIMITS.postsPerDay) : young ? LIMITS.commentsPerDayNew : LIMITS.commentsPerDay };
}

/** The limits of rateLimit as a condition of the INSERT itself: requests handled at once cannot all pass them. */
export function withinLimits(u: User, table: "posts" | "comments", sender: string): { sql: string; binds: unknown[] } {
  if (u.role === "admin") return { sql: "1", binds: [] };
  const since = now() - 86_400;
  const fromHere = fewerThan(table, "sender_hash", sender, since, PER_CONNECTION[table]);
  const byMember = fewerThan(table, "author_id", u.id, since, dayLimit(u, table).max);
  return { sql: `${fromHere.sql} AND ${byMember.sql}`, binds: [...fromHere.binds, ...byMember.binds] };
}

/** The INSERT found the day's limits reached: the same answer as before it. */
export async function refused(env: Env, u: User, table: "posts" | "comments", sender: string): Promise<never> {
  await rateLimit(env, u, table, sender);
  throw new HttpError(429, `Too many ${table} from your connection today. Try again tomorrow.`);
}

export async function rateLimit(env: Env, u: User, table: "posts" | "comments", sender: string): Promise<void> {
  if (u.role === "admin") return;
  const fromHere = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE sender_hash = ? AND created_at >= ?`).bind(sender, now() - 86_400).first<{ n: number }>();
  if ((fromHere?.n ?? 0) >= PER_CONNECTION[table]) throw new HttpError(429, `Too many ${table} from your connection today. Try again tomorrow.`);
  const { young, max } = dayLimit(u, table);
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE author_id = ? AND created_at >= ?`).bind(u.id, now() - 86_400).first<{ n: number }>();
  if ((row?.n ?? 0) >= max) {
    throw new HttpError(429, `You reached today's limit of ${max} ${table}${young ? " for new accounts" : ""}. Try again later.`);
  }
}

/** The text that identifies a post's content: title and text, lowercase, without spacing or punctuation. */
export function contentKey(title: string, body: string): string {
  return `${title}\n${body}`.toLowerCase().replace(/[^\p{L}\p{N}$]+/gu, " ").trim();
}

/** Accounts posting the same text within this time: coordinated promotion, sent to the moderators. */
const SAME_TEXT_WINDOW = 86_400;
const SAME_TEXT_AUTHORS = 3;

/** The chart attached to a post or a reply: a snapshot sent from the app earlier, or one sent with it. */
export async function attachment(env: Env, u: User, body: any): Promise<{ chart: SharedChart | null; image: { bytes: Uint8Array; type: string } | null }> {
  const snapshotId = str(body?.snapshot_id);
  if (snapshotId) {
    const s = await takeSnapshot(env, u, snapshotId);
    return { chart: s.chart, image: s.image };
  }
  return { chart: parseChart(body?.chart), image: parseImage(body?.image, body?.image_type) };
}

/** Who speaks for the project: the administrators, the bot and the accounts the posting API writes as (API_AUTHORS). */
export function projectVoice(env: Env, u: User): boolean {
  if (u.role === "admin" || u.role === "bot") return true;
  return (env.API_AUTHORS ?? "").split(",").map((s) => s.trim()).includes(u.id);
}

/** POST /communities/:id/posts {type, title, body, idea?, linked_id?, origin?, snapshot_id? | chart+image}; a backtest
 *  comes from the posting API only, with its summary checked (backtests.ts). */
export async function createPost(env: Env, user: User | null, request: Request, id: string, body: any, backtest?: string, ctx?: ExecutionContext): Promise<Response> {
  const u = writer(user);
  // Apps from before post types send none: an analysis; their theme communities are General now.
  const type = (str(body?.type) || "analysis") as PostType;
  // A suggestion goes to Suggestions, a backtest to Backtests, an announcement to Announcements, and only they do
  // (suggestions.ts, backtests.ts).
  const suggestion = type === "suggestion";
  const isBacktest = type === "backtest";
  const announcement = type === "announcement";
  if (suggestion !== (id === SUGGESTIONS)) throw new HttpError(400, "Suggestions go on the Suggestions page.");
  if (isBacktest !== (id === BACKTESTS) || isBacktest !== !!backtest) throw new HttpError(400, "Backtests are posted by the project.");
  if (announcement !== (id === ANNOUNCEMENTS) || (announcement && !projectVoice(env, u))) throw new HttpError(403, "Announcements are posted by the project.");
  const section = suggestion || isBacktest || announcement;
  if (!section && !(POST_TYPES as readonly string[]).includes(type)) throw new HttpError(400, "Pick what kind of post this is.");
  if (id.startsWith("c:") && !section) id = GENERAL;
  const origin = postOrigin(type, body?.origin);
  const title = text(body?.title, "The title", LIMITS.titleMin, LIMITS.titleMax);
  const content = str(body?.body).trim();
  if (content.length > LIMITS.bodyMax) throw new HttpError(400, `The text is longer than ${LIMITS.bodyMax} characters.`);
  if (!id.startsWith("t:") && id !== GENERAL && !section) throw new HttpError(400, "Post on a ticker, or in General.");
  const community = await ensureCommunity(env, id);
  await notBannedIn(env, u, community.id);
  requirePostingCheck(env, u);
  const ageDays = (now() - u.created_at) / 86_400;
  if (ageDays < community.min_account_days && !(await isMod(env, u, community.id))) {
    throw new HttpError(403, `Posting in ${community.title} needs an account at least ${community.min_account_days} days old.`);
  }
  const at = now();
  // An idea: its levels against the price now.
  let idea: Row = {};
  if (type === "idea") {
    if (!community.id.startsWith("t:")) throw new HttpError(400, "An idea is on a ticker.");
    const ticker = community.id.slice(2);
    const q = (await quotes(env, [ticker]).catch(() => new Map())).get(ticker);
    if (!q) throw new HttpError(503, `No price for $${ticker} right now, so the idea can't be tracked. Try again later.`);
    const levels = parseIdea(body?.idea, q.last, at);
    idea = { ...levels, ...openingState(levels, q.last, at), last_price: q.last };
  }
  let linked: string | null = null;
  if (type === "postmortem" && str(body?.linked_id)) {
    const l = await env.DB.prepare("SELECT id, author_id, type FROM posts WHERE id = ?").bind(str(body.linked_id)).first<Row>();
    if (!l || l.author_id !== u.id || l.type !== "idea") throw new HttpError(400, "A post-mortem links one of your own ideas.");
    linked = l.id;
  }
  const { chart, image } = await attachment(env, u, body);
  const sender = await senderHash(request);
  await rateLimit(env, u, "posts", sender);
  const contentHash = await sha256Hex(contentKey(title, content));
  const repeat = await env.DB.prepare("SELECT 1 FROM posts WHERE author_id = ? AND content_hash = ? AND created_at >= ? AND deleted = 0")
    .bind(u.id, contentHash, now() - 7 * 86_400)
    .first();
  if (repeat) throw new HttpError(409, suggestion ? "You already suggested this." : "You already posted this text. Post it once, on the ticker it fits best.");
  const postId = newId();
  if (image) await saveImage(env, postId, image);
  const cols: Row = {
    id: postId, community_id: community.id, author_id: u.id, title, body: content, score: 0, hot: hotRank(0, at), created_at: at,
    chart: chart ? JSON.stringify(chart) : null, has_image: image ? 1 : 0, sender_hash: sender, content_hash: contentHash,
    type, linked_id: linked, origin, backtest: backtest ?? null, ...idea,
    // Its author is its first supporter.
    ...(suggestion ? { sg_status: "review", sg_updated_at: at, useful_count: 1 } : {}),
  };
  const keys = Object.keys(cols);
  const watchers = type === "idea"
    ? (await env.DB.prepare("SELECT user_id FROM watches WHERE author_id = ?").bind(u.id).all<{ user_id: string }>()).results
    : [];
  // The bell of the community: once per member, a watcher of the author already hears of the idea.
  const watching = new Set(watchers.map((w) => w.user_id));
  const rung = (await bellNotices(env, community.id, { id: postId, authorId: u.id, author: u.name, title })).filter((b) => !watching.has(b.userId));
  const limits = withinLimits(u, "posts", sender);
  // What goes with the post is written only when the post was: the limits may refuse it.
  const [inserted] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO posts (${keys.join(", ")}) SELECT ${keys.map(() => "?").join(", ")} WHERE ${limits.sql}`).bind(...keys.map((k) => cols[k]), ...limits.binds),
    env.DB.prepare("UPDATE communities SET post_count = post_count + 1 WHERE id = ? AND EXISTS (SELECT 1 FROM posts WHERE id = ?)").bind(community.id, postId),
    ...(suggestion
      ? [env.DB.prepare("INSERT INTO ratings (user_id, target_type, target_id, reason, created_at) SELECT ?1, 'post', ?2, 'support', ?3 WHERE EXISTS (SELECT 1 FROM posts WHERE id = ?2)").bind(u.id, postId, at)]
      : []),
    // "Notify me of new ideas".
    ...watchers.map((w) => notifyStatement(env, w.user_id, { kind: "idea", postId, actor: u.name, text: title })!),
    ...rung.map((b) => b.statement),
  ]);
  if (!inserted.meta.changes) {
    if (image) await deleteImages(env, [postId]);
    await refused(env, u, "posts", sender);
  }
  await flagSameText(env, contentHash);
  const mail = mailAdmins(env, u, { kind: "post", postId, title, community: community.title, communityId: community.id, body: content });
  if (ctx) ctx.waitUntil(mail);
  else await mail;
  return getPost(env, user, postId, 201);
}

/** The same text from several accounts in a day: each copy goes to the moderation queue (a report with no reporter). */
async function flagSameText(env: Env, contentHash: string): Promise<void> {
  const { results } = await env.DB.prepare(
    "SELECT id, community_id, author_id FROM posts WHERE content_hash = ? AND created_at >= ? AND removed = 0 AND deleted = 0",
  )
    .bind(contentHash, now() - SAME_TEXT_WINDOW)
    .all<{ id: string; community_id: string; author_id: string | null }>();
  const authors = new Set(results.map((r) => r.author_id));
  if (authors.size < SAME_TEXT_AUTHORS) return;
  const details = `The same text was posted by ${authors.size} accounts within 24 hours (possible coordinated promotion).`;
  await env.DB.batch(
    results.map((r) =>
      env.DB.prepare(
        `INSERT INTO reports (id, target_type, target_id, community_id, reporter_id, reason, details, created_at)
         SELECT ?, 'post', ?, ?, NULL, 'spam', ?, ? WHERE NOT EXISTS
           (SELECT 1 FROM reports WHERE target_type = 'post' AND target_id = ? AND reporter_id IS NULL AND status = 'open')`,
      ).bind(newId(), r.id, r.community_id, details, now(), r.id),
    ),
  );
}

export async function postRow(env: Env, id: string): Promise<Row> {
  const row = await env.DB.prepare(`${POST_SELECT} WHERE p.id = ?`).bind(id).first<Row>();
  if (!row) throw new HttpError(404, "This post doesn't exist.");
  return row;
}

export function commentOut(r: Row, viewer: User | null, mod: boolean, postAuthor: string | null, record?: RecordTotals): Comment {
  const own = !!viewer && r.author_id === viewer.id;
  const hidden = !!r.removed && !own && !mod;
  const shown = !hidden && !r.deleted;
  return {
    id: r.id,
    parent_id: r.parent_id,
    author: r.deleted ? null : r.author_name ?? null,
    author_record: r.deleted || !record ? null : { resolved: record.resolved, hit_pct: record.hit_pct, avg_r: record.avg_r, open: record.open },
    author_bot: !r.deleted && r.author_id === BOT,
    /** Written by the post's author. */
    by_op: !r.deleted && !!postAuthor && r.author_id === postAuthor,
    kind: r.kind ?? null,
    body: shown ? r.body : "",
    useful_count: r.useful_count ?? 0,
    flag_count: r.flag_count ?? 0,
    my_useful: !!r.my_useful,
    my_down: !!r.my_down,
    created_at: r.created_at,
    edited_at: r.edited_at,
    deleted: !!r.deleted,
    removed: !!r.removed,
    removed_reason: r.removed && (own || mod) ? r.removed_reason : null,
    own,
    chart: shown && r.chart ? JSON.parse(r.chart) : null,
    image_url: shown && r.has_image ? `/images/c/${r.id}` : null,
  };
}

/** How many readers gave each reason, and the viewer's. */
export async function postRatings(env: Env, postId: string, user: User | null): Promise<Ratings> {
  const { results } = await env.DB.prepare("SELECT reason, COUNT(*) AS n FROM ratings WHERE target_type = 'post' AND target_id = ? GROUP BY reason").bind(postId).all<{ reason: Reason; n: number }>();
  const mine = user
    ? (await env.DB.prepare("SELECT reason FROM ratings WHERE user_id = ? AND target_type = 'post' AND target_id = ?").bind(user.id, postId).all<{ reason: Reason }>()).results.map((r) => r.reason)
    : [];
  return { reasons: Object.fromEntries(results.map((r) => [r.reason, r.n])), mine };
}

/** GET /posts/:id — the post, its replies (the client builds the tree), the viewer's ratings (a suggestion: whether the viewer supports it). */
export async function getPost(env: Env, user: User | null, id: string, status = 200): Promise<Response> {
  const row = await postRow(env, id);
  const mod = await isMod(env, user, row.community_id);
  const { results } = await env.DB.prepare(
    `SELECT c.*, u.name AS author_name, r.reason = 'useful' AS my_useful, r.reason = 'down' AS my_down FROM comments c
       LEFT JOIN users u ON u.id = c.author_id
       LEFT JOIN ratings r ON r.user_id = ? AND r.target_type = 'comment' AND r.target_id = c.id AND r.reason IN ('useful', 'down')
      WHERE c.post_id = ? ORDER BY c.created_at LIMIT ?`,
  )
    .bind(user?.id ?? "", id, LIMITS.commentsPerPost)
    .all<Row>();
  const records = await recordsOf(env, [row.author_id, ...results.map((c) => c.author_id)]);
  const rec = (a: string | null) => (a ? records.get(a) ?? emptyRecord() : undefined);
  return json<PostDetail>(
    {
      post: postOut(row, user, mod, true, rec(row.author_id)),
      comments: results.map((c) => commentOut(c, user, mod, row.author_id, rec(c.author_id))),
      ratings: await postRatings(env, id, user),
      is_mod: mod,
      ...(row.sg_status ? { supported: !!user && !!(await env.DB.prepare("SELECT 1 FROM ratings WHERE user_id = ? AND target_type = 'post' AND target_id = ? AND reason = 'support'").bind(user.id, id).first()) } : {}),
    },
    status,
  );
}

/** PATCH /posts/:id {body} — the author edits the text (the title and an idea's levels stay). */
/** PATCH /posts/:id {body?, snapshot_id? | chart+image?, remove_chart?} — by its author: the text, and the chart
 *  replaced (a snapshot, or the chart sent with the edit) or taken off. A text left out stays; an idea keeps the chart
 *  it was posted with, like its levels, and a backtest's charts are part of it. */
export async function editPost(env: Env, user: User | null, id: string, body: any): Promise<Response> {
  const u = writer(user);
  const row = await postRow(env, id);
  if (row.author_id !== u.id || row.deleted || row.removed) throw new HttpError(403, "You can't edit this post.");
  const content = typeof body?.body === "string" ? body.body.trim() : row.body;
  if (content.length > LIMITS.bodyMax) throw new HttpError(400, `The text is longer than ${LIMITS.bodyMax} characters.`);
  const removeChart = body?.remove_chart === true;
  const { chart, image } = removeChart ? { chart: null, image: null } : await attachment(env, u, body);
  const chartChange = removeChart || !!chart || !!image;
  if (chartChange && (row.type === "idea" || row.type === "backtest")) {
    throw new HttpError(400, row.type === "idea" ? "An idea keeps the chart it was posted with." : "A backtest's charts come with it.");
  }
  // A new picture under the same address: the post's edit time is in the address it is shown at (postOut).
  if (image) await saveImage(env, id, image);
  else if (removeChart && row.has_image) await deleteImages(env, [id]);
  const sets = ["body = ?", "edited_at = ?"];
  const values: unknown[] = [content, now()];
  if (chartChange) {
    sets.push("chart = ?", "has_image = ?");
    values.push(chart ? JSON.stringify(chart) : null, image ? 1 : 0);
  }
  await env.DB.prepare(`UPDATE posts SET ${sets.join(", ")} WHERE id = ?`).bind(...values, id).run();
  return getPost(env, user, id);
}

/** Its community counts one post less (it is about to be removed or deleted) or one more (about to be restored). To
 *  run before the change: nothing when the post is already on that side, or deleted. */
export function countPost(env: Env, id: string, by: 1 | -1): D1PreparedStatement {
  return env.DB.prepare(
    "UPDATE communities SET post_count = MAX(post_count + ?, 0) WHERE id = (SELECT community_id FROM posts WHERE id = ? AND deleted = 0 AND removed = ?)",
  ).bind(by, id, by > 0 ? 1 : 0);
}

/** DELETE /posts/:id — by its author: the text and name go, the comments stay. An idea stays in its author's record. */
export async function deletePost(env: Env, user: User | null, id: string): Promise<Response> {
  const u = requireUser(user);
  const row = await postRow(env, id);
  if (row.author_id !== u.id) throw new HttpError(403, "You can't delete this post.");
  if (row.type === "idea" && row.status && row.status !== "untriggered" && row.status !== "pending") {
    throw new HttpError(403, "A triggered idea stays in your record: edit its text, or add an update.");
  }
  if (!row.deleted) {
    if (row.has_image) await deleteImages(env, [id]);
    await env.DB.batch([
      countPost(env, id, -1),
      env.DB.prepare("UPDATE posts SET deleted = 1, body = '', chart = NULL, has_image = 0 WHERE id = ?").bind(id),
    ]);
  }
  return json({ ok: true });
}

/** POST /posts/:id/answer {comment_id | null} — the asker marks the reply that answers the question. */
export async function markAnswer(env: Env, user: User | null, id: string, body: any): Promise<Response> {
  const u = writer(user);
  const row = await postRow(env, id);
  if (row.author_id !== u.id || row.type !== "question") throw new HttpError(403, "Only the person who asked marks the answer.");
  const commentId = str(body?.comment_id) || null;
  if (commentId) {
    const c = await env.DB.prepare("SELECT post_id, deleted, removed FROM comments WHERE id = ?").bind(commentId).first<Row>();
    if (!c || c.post_id !== id || c.deleted || c.removed) throw new HttpError(400, "This reply isn't in the question.");
  }
  await env.DB.prepare("UPDATE posts SET answer_id = ? WHERE id = ?").bind(commentId, id).run();
  return json({ answer_id: commentId });
}
