-- A reply gets a thumb down as well as up, as a post does: its "not useful" ratings are counted here (reason
-- 'down'; a thumb up keeps its reason 'useful').
ALTER TABLE comments ADD COLUMN flag_count INTEGER NOT NULL DEFAULT 0;
