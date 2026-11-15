CREATE VIRTUAL TABLE danmaku_fts USING fts5(content, content='danmaku', content_rowid='dmid', tokenize='trigram');

CREATE TRIGGER danmaku_fts_insert AFTER INSERT ON danmaku BEGIN INSERT INTO danmaku_fts (rowid, content) VALUES (NEW.dmid, NEW.content); END;

CREATE TRIGGER danmaku_fts_update AFTER UPDATE OF content ON danmaku BEGIN INSERT INTO danmaku_fts (danmaku_fts, rowid, content) VALUES ('delete', OLD.dmid, OLD.content); INSERT INTO danmaku_fts (rowid, content) VALUES (NEW.dmid, NEW.content); END;

CREATE TRIGGER danmaku_fts_delete AFTER DELETE ON danmaku BEGIN INSERT INTO danmaku_fts (danmaku_fts, rowid, content) VALUES ('delete', OLD.dmid, OLD.content); END;

INSERT INTO danmaku_fts (danmaku_fts) VALUES ('rebuild');

CREATE VIRTUAL TABLE comment_fts USING fts5(content, content='comment', content_rowid='rpid', tokenize='trigram');

CREATE TRIGGER comment_fts_insert AFTER INSERT ON comment BEGIN INSERT INTO comment_fts (rowid, content) VALUES (NEW.rpid, NEW.content); END;

CREATE TRIGGER comment_fts_update AFTER UPDATE OF content ON comment BEGIN INSERT INTO comment_fts (comment_fts, rowid, content) VALUES ('delete', OLD.rpid, OLD.content); INSERT INTO comment_fts (rowid, content) VALUES (NEW.rpid, NEW.content); END;

CREATE TRIGGER comment_fts_delete AFTER DELETE ON comment BEGIN INSERT INTO comment_fts (comment_fts, rowid, content) VALUES ('delete', OLD.rpid, OLD.content); END;

INSERT INTO comment_fts (comment_fts) VALUES ('rebuild');
