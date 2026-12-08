-- Announcements: the project's news (new features, releases), posted by the administrators and the project's accounts.
INSERT OR IGNORE INTO communities (id, kind, title, description, min_account_days, sort_order, created_at) VALUES
  ('c:announcements', 'theme', 'Announcements', 'New features and releases of OpenTrader, from the project.', 0, 4, unixepoch());
