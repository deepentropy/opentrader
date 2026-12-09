-- Account sync (sync.ts): the app's saved state kept on the account, one row per saved key. The account's revision
-- goes up by one for each key written; a computer asks for the keys written after the revision it last saw. A removed
-- key keeps its row with no value, so the other computers remove it too. A value too large for a row is a file of
-- the IMAGES bucket (sync/<user id>/<blob>). The epoch goes up when the user deletes the account's copy: the other
-- computers stop syncing.
CREATE TABLE sync_accounts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  rev INTEGER NOT NULL DEFAULT 0,
  epoch INTEGER NOT NULL DEFAULT 0,
  -- Bytes of the stored values (the account's quota).
  bytes INTEGER NOT NULL DEFAULT 0,
  -- Keys written on `day` (days since 1970, UTC): the daily quota.
  day INTEGER NOT NULL DEFAULT 0,
  day_writes INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE sync_items (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  rev INTEGER NOT NULL,
  -- The value, or NULL when it is in the bucket (`blob`) or removed (both NULL).
  value TEXT,
  blob TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);
CREATE INDEX sync_items_rev ON sync_items(user_id, rev);
