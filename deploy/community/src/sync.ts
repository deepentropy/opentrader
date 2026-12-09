/*
 * Account sync: the app's saved state (settings, watchlists, layouts, drawings, scripts, alerts) kept on the account,
 * so every computer and browser signed in to it shares it (src/data/cloud-sync in the app).
 *
 * The app sends the keys it changed and asks for the keys written after the revision it last saw. Each key written
 * takes the account's next revision, so a computer that read up to revision N misses nothing written later, whoever
 * wrote it. A computer cannot overwrite a key it has not read the latest of: it reads it and combines it with its own
 * first. A removed key keeps its row without a value. Values too large for a row are files of the bucket. The
 * account's copy can be deleted; its epoch then changes, and the other computers stop.
 *
 * Limits keep one account (or a broken app) from running up the bill: the size of a value, of the account's copy,
 * of a request, and the keys written a day.
 */
import type { Env } from "./env";
import type { User } from "./auth";
import { HttpError, json, newId, now } from "./util";

export const SYNC_LIMITS = {
  /** Keys a request may write. */
  batch: 200,
  /** Bytes of one value. */
  value: 2_000_000,
  /** Bytes of the account's copy. */
  account: 100_000_000,
  /** Keys written a day (UTC). */
  daily: 20_000,
  /** Larger values go to the bucket. */
  inline: 16_000,
  /** Keys and bytes of one answer to a read. */
  pageItems: 500,
  pageBytes: 8_000_000,
} as const;

/** A request body of /sync can carry a batch of large values. */
export const MAX_SYNC_BODY = 10_000_000;

const KEY_MAX = 300;

export type SyncItem = { key: string; rev: number; value: string | null };
export type SyncRead = { rev: number; epoch: number; items: SyncItem[]; more: boolean };
export type SyncWrite = { rev: number; epoch: number; caught_up: boolean };

function requireUser(user: User | null): User {
  if (!user) throw new HttpError(401, "Sign in to sync.");
  return user;
}

const encoder = new TextEncoder();
const byteLength = (s: string): number => encoder.encode(s).length;
const blobPath = (userId: string, blob: string): string => `sync/${userId}/${blob}`;

/** A saved key of the app: "ot:" and printable characters. */
export function validKey(key: unknown): key is string {
  return typeof key === "string" && key.startsWith("ot:") && key.length <= KEY_MAX && !/[\u0000-\u001f\u007f]/.test(key);
}

/** The changes of a write, checked: unique keys, a string value or null (removed). */
export function readChanges(body: any): { key: string; value: string | null }[] {
  const changes = body?.changes;
  if (!Array.isArray(changes) || !changes.length) throw new HttpError(400, "No changes.");
  if (changes.length > SYNC_LIMITS.batch) throw new HttpError(413, `At most ${SYNC_LIMITS.batch} keys a request.`);
  const seen = new Set<string>();
  return changes.map((c: any) => {
    if (!validKey(c?.key)) throw new HttpError(400, "A key is not valid.");
    if (seen.has(c.key)) throw new HttpError(400, "A key is sent twice.");
    seen.add(c.key);
    if (c.value !== null && typeof c.value !== "string") throw new HttpError(400, "A value is not valid.");
    if (c.value !== null && byteLength(c.value) > SYNC_LIMITS.value) throw new HttpError(413, "A value is too large to sync.");
    return { key: c.key, value: c.value };
  });
}

const today = (): number => Math.floor(Date.now() / 86_400_000);

/** GET /sync?since=N — the keys written after revision N, oldest first; `more`: ask again from the last one's revision. */
export async function read(env: Env, user: User | null, url: URL): Promise<Response> {
  const u = requireUser(user);
  const since = Number(url.searchParams.get("since") ?? "0");
  if (!Number.isSafeInteger(since) || since < 0) throw new HttpError(400, "since is not valid.");
  // One read of both: the account's revision bounds the keys, so a write between the two is not half seen.
  const [acc, rows] = await env.DB.batch([
    env.DB.prepare("SELECT rev, epoch FROM sync_accounts WHERE user_id = ?").bind(u.id),
    env.DB.prepare("SELECT key, rev, value, blob, size FROM sync_items WHERE user_id = ? AND rev > ? ORDER BY rev LIMIT ?").bind(u.id, since, SYNC_LIMITS.pageItems + 1),
  ]);
  const account = (acc.results[0] as { rev: number; epoch: number } | undefined) ?? { rev: 0, epoch: 0 };
  const all = (rows.results as { key: string; rev: number; value: string | null; blob: string | null; size: number }[]).filter((r) => r.rev <= account.rev);
  const page: typeof all = [];
  let bytes = 0;
  for (const r of all) {
    if (page.length === SYNC_LIMITS.pageItems || (page.length && bytes + r.size > SYNC_LIMITS.pageBytes)) break;
    page.push(r);
    bytes += r.size;
  }
  const items = await Promise.all(
    page.map(async (r): Promise<SyncItem> => {
      if (!r.blob) return { key: r.key, rev: r.rev, value: r.value };
      const obj = await env.IMAGES?.get(blobPath(u.id, r.blob));
      if (!obj) throw new HttpError(503, "The account's copy is not readable now. Try again later.");
      return { key: r.key, rev: r.rev, value: await obj.text() };
    }),
  );
  const more = page.length < all.length;
  return json<SyncRead>({ rev: more ? page[page.length - 1].rev : account.rev, epoch: account.epoch, items, more });
}

/** The account's copy was deleted: a computer still on the old one stops. */
const wiped = (epoch: number) => new HttpError(409, "The account's copy was deleted.", { epoch });
/** Another computer wrote one of the keys after the computer last read: it reads it, combines and sends again. */
const behind = () => new HttpError(409, "Another computer changed some of these keys. Read them first.", { behind: true });

/**
 * POST /sync {since, epoch, changes: [{key, value | null}]} — writes the keys, each at the account's next revision.
 * `caught_up`: nothing else was written since `since`, so the computer has read everything up to `rev`.
 * A key written after `since` by another computer is not overwritten: the write is refused (409 `behind`). A write
 * of an epoch the account no longer has (its copy was deleted) is refused too (409 `epoch`). Both are checked again
 * inside the write's transaction, so a write racing another one or the deletion cannot pass them.
 */
export async function write(env: Env, user: User | null, body: any): Promise<Response> {
  const u = requireUser(user);
  const changes = readChanges(body);
  const since = Number.isSafeInteger(body?.since) && body.since >= 0 ? (body.since as number) : null;
  const epoch = Number.isSafeInteger(body?.epoch) ? (body.epoch as number) : null;
  const day = today();
  const keys = JSON.stringify(changes.map((c) => c.key));

  // The account and the rows the write replaces, as they are now.
  const [accRows, itemRows] = await env.DB.batch([
    env.DB.prepare("SELECT bytes, day, day_writes, epoch FROM sync_accounts WHERE user_id = ?").bind(u.id),
    env.DB.prepare("SELECT key, rev, size FROM sync_items WHERE user_id = ? AND key IN (SELECT value FROM json_each(?))").bind(u.id, keys),
  ]);
  const acc = accRows.results[0] as { bytes: number; day: number; day_writes: number; epoch: number } | undefined;
  const current = itemRows.results as { key: string; rev: number; size: number }[];
  if (epoch !== null && acc && epoch !== acc.epoch) throw wiped(acc.epoch);
  if (since !== null && current.some((r) => r.rev > since)) throw behind();

  // The quotas (a write racing this one can pass them by one batch). The size counts what the write adds, less what
  // it replaces: rewriting a key of a full account is not refused when it does not grow it.
  const written = acc && acc.day === day ? acc.day_writes : 0;
  if (written + changes.length > SYNC_LIMITS.daily) throw new HttpError(429, "This account synced too many changes today. Sync starts again tomorrow.");
  const sizes = changes.map((c) => (c.value === null ? 0 : byteLength(c.value)));
  const added = sizes.reduce((a, b) => a + b, 0);
  const replaced = current.reduce((a, r) => a + r.size, 0);
  if (added > replaced && (acc?.bytes ?? 0) + added - replaced > SYNC_LIMITS.account) {
    throw new HttpError(413, "The account's copy is full. Delete layouts, drawings or scripts you no longer use.");
  }

  // Large values go to the bucket first, under new names: a write of the same key racing this one keeps its own file.
  const blobs = await Promise.all(
    changes.map(async (c, i) => {
      if (c.value === null || sizes[i] <= SYNC_LIMITS.inline || !env.IMAGES) return null;
      const blob = newId(16);
      await env.IMAGES.put(blobPath(u.id, blob), c.value, { httpMetadata: { contentType: "application/json" } });
      return blob;
    }),
  );

  const at = now();
  const stmts: D1PreparedStatement[] = [env.DB.prepare("INSERT OR IGNORE INTO sync_accounts (user_id) VALUES (?)").bind(u.id)];
  // The checks inside the transaction: each inserts the account's row again when it fails, which fails the write.
  if (epoch !== null) {
    stmts.push(env.DB.prepare("INSERT INTO sync_accounts (user_id) SELECT user_id FROM sync_accounts WHERE user_id = ? AND epoch != ?").bind(u.id, epoch));
  }
  if (since !== null) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO sync_accounts (user_id) SELECT user_id FROM sync_accounts WHERE user_id = ?
         AND EXISTS (SELECT 1 FROM sync_items WHERE user_id = ? AND rev > ? AND key IN (SELECT value FROM json_each(?)))`,
      ).bind(u.id, u.id, since, keys),
    );
  }
  const beforeAt = stmts.push(env.DB.prepare("SELECT rev, epoch FROM sync_accounts WHERE user_id = ?").bind(u.id)) - 1;
  stmts.push(
    env.DB.prepare("UPDATE sync_accounts SET day_writes = CASE WHEN day = ? THEN day_writes + ? ELSE ? END, day = ? WHERE user_id = ?").bind(day, changes.length, changes.length, day, u.id),
  );
  const replacedAt: number[] = [];
  changes.forEach((c, i) => {
    const blob = blobs[i];
    // The file the write replaces, read in the same transaction.
    replacedAt.push(stmts.push(env.DB.prepare("SELECT blob FROM sync_items WHERE user_id = ? AND key = ?").bind(u.id, c.key)) - 1);
    stmts.push(
      env.DB.prepare("UPDATE sync_accounts SET rev = rev + 1, bytes = MAX(0, bytes + ? - COALESCE((SELECT size FROM sync_items WHERE user_id = ? AND key = ?), 0)) WHERE user_id = ?").bind(
        sizes[i], u.id, c.key, u.id,
      ),
      env.DB.prepare(
        `INSERT INTO sync_items (user_id, key, rev, value, blob, size, updated_at)
         VALUES (?, ?, (SELECT rev FROM sync_accounts WHERE user_id = ?), ?, ?, ?, ?)
         ON CONFLICT (user_id, key) DO UPDATE SET rev = excluded.rev, value = excluded.value, blob = excluded.blob, size = excluded.size, updated_at = excluded.updated_at`,
      ).bind(u.id, c.key, u.id, blob ? null : c.value, blob, sizes[i], at),
    );
  });
  stmts.push(env.DB.prepare("SELECT rev, epoch FROM sync_accounts WHERE user_id = ?").bind(u.id));
  let results: D1Result[];
  try {
    results = await env.DB.batch(stmts);
  } catch (e) {
    await deleteBlobs(env, u.id, blobs.filter((b): b is string => !!b));
    if (!/UNIQUE constraint failed: sync_accounts/i.test(String(e))) throw e;
    const latest = await state(env, u.id);
    throw epoch !== null && latest.epoch !== epoch ? wiped(latest.epoch) : behind();
  }
  const before = results[beforeAt].results[0] as { rev: number };
  const after = results[results.length - 1].results[0] as { rev: number; epoch: number };
  const replacedBlobs = replacedAt.map((n) => (results[n].results[0] as { blob: string | null } | undefined)?.blob).filter((b): b is string => !!b);
  await deleteBlobs(env, u.id, replacedBlobs);
  return json<SyncWrite>({ rev: after.rev, epoch: after.epoch, caught_up: before.rev === since });
}

/** DELETE /sync — the account's copy: every key and file. The other computers see the new epoch and stop syncing. */
export async function wipe(env: Env, user: User | null): Promise<Response> {
  const u = requireUser(user);
  await env.DB.prepare("INSERT OR IGNORE INTO sync_accounts (user_id) VALUES (?)").bind(u.id).run();
  await deleteAll(env, u.id);
  return json(await state(env, u.id));
}

/** Every key and file of an account (its copy deleted, or the account). The epoch moves first: a write racing the
 *  deletion is refused from then on (it checks the epoch in its transaction), so nothing it wrote is left after. */
export async function deleteAll(env: Env, userId: string): Promise<void> {
  await env.DB.prepare("UPDATE sync_accounts SET epoch = epoch + 1 WHERE user_id = ?").bind(userId).run();
  const { results } = await env.DB.prepare("SELECT blob FROM sync_items WHERE user_id = ? AND blob IS NOT NULL").bind(userId).all<{ blob: string }>();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sync_items WHERE user_id = ?").bind(userId),
    env.DB.prepare("UPDATE sync_accounts SET bytes = 0 WHERE user_id = ?").bind(userId),
  ]);
  await deleteBlobs(env, userId, results.map((r) => r.blob));
}

async function deleteBlobs(env: Env, userId: string, blobs: string[]): Promise<void> {
  if (!env.IMAGES || !blobs.length) return;
  // The bucket deletes up to 1,000 objects a call.
  for (let i = 0; i < blobs.length; i += 1000) await env.IMAGES.delete(blobs.slice(i, i + 1000).map((b) => blobPath(userId, b)));
}

/** The account's revision and epoch, sent with the unread count the app asks for every minute. */
export async function state(env: Env, userId: string): Promise<{ rev: number; epoch: number }> {
  const acc = await env.DB.prepare("SELECT rev, epoch FROM sync_accounts WHERE user_id = ?").bind(userId).first<{ rev: number; epoch: number }>();
  return { rev: acc?.rev ?? 0, epoch: acc?.epoch ?? 0 };
}
