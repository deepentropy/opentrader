-- The bell of a community: a notification for each new post in it, for each member who rang it.
CREATE TABLE bells (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, community_id)
);
CREATE INDEX bells_community ON bells(community_id);

-- An administrator's address for an e-mail about each post and reply a member writes (NULL: none).
ALTER TABLE users ADD COLUMN mail_alerts TEXT;
