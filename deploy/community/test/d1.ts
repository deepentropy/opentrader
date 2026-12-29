/*
 * For the tests: the D1 calls the Worker makes, on a real SQLite database holding every migration.
 * A batch is one transaction, as in D1; each call takes a turn of the event loop, so requests handled at once
 * interleave at each query, as two Worker invocations do.
 */
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const turn = () => new Promise<void>((done) => setImmediate(done));

export function d1() {
  const db = new DatabaseSync(":memory:");
  const dir = fileURLToPath(new URL("../migrations/", import.meta.url).href);
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) db.exec(readFileSync(dir + f, "utf8"));
  const returns = (sql: string) => /^\s*(SELECT|WITH)/i.test(sql) || /\bRETURNING\b/i.test(sql);
  const stmt = (sql: string, args: unknown[] = []) => ({
    sql,
    args,
    bind: (...a: unknown[]) => stmt(sql, a),
    first: async () => (await turn(), db.prepare(sql).get(...(args as never[])) as unknown ?? null),
    all: async () => (await turn(), { results: db.prepare(sql).all(...(args as never[])) }),
    run: async () => (await turn(), { meta: { changes: Number(db.prepare(sql).run(...(args as never[])).changes) } }),
  });
  const batch = async (stmts: { sql: string; args: unknown[] }[]) => {
    await turn();
    db.exec("BEGIN");
    try {
      const out = stmts.map((s) => {
        const st = db.prepare(s.sql);
        if (returns(s.sql)) return { results: st.all(...(s.args as never[])), meta: { changes: 0 } };
        return { results: [], meta: { changes: Number(st.run(...(s.args as never[])).changes) } };
      });
      db.exec("COMMIT");
      return out;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  return { db, DB: { prepare: (sql: string) => stmt(sql), batch } };
}

/** A member (or an administrator) in the database, and the signed-in user the routes get. */
export function addUser(db: DatabaseSync, id: string, role = "user", createdAt = 1_600_000_000) {
  db.prepare("INSERT INTO users (id, name, name_key, provider, provider_id, role, created_at, post_checked) VALUES (?, ?, ?, 'dev', ?, ?, ?, 1)").run(id, id, id.toLowerCase(), id, role, createdAt);
  return { id, name: id, role, created_at: createdAt, banned_until: null, ban_reason: null, post_checked: 1, token_hash: "" };
}

/** A community by its id: a ticker's ("t:AAPL", titled $AAPL) or a theme's. Already there (a migration's): left. */
export function addCommunity(db: DatabaseSync, id: string, postCount = 0) {
  const ticker = id.startsWith("t:");
  db.prepare("INSERT OR IGNORE INTO communities (id, kind, title, created_at, post_count) VALUES (?, ?, ?, 1, ?)").run(id, ticker ? "ticker" : "theme", ticker ? `$${id.slice(2)}` : id, postCount);
}

/** A post: the columns given, over a plain text post made at second 1. */
export function addPost(db: DatabaseSync, row: { id: string; community_id: string; author_id: string } & Record<string, string | number | null>) {
  const full = { title: "A post", body: "text", hot: 0, created_at: 1, ...row };
  const columns = Object.keys(full);
  db.prepare(`INSERT INTO posts (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...Object.values(full));
}
