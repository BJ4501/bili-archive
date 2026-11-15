ALTER TABLE video ADD COLUMN comment_fetched_at DATETIME;

ALTER TABLE video ADD COLUMN comment_partial BOOLEAN;

ALTER TABLE video ADD COLUMN comment_total INTEGER;
