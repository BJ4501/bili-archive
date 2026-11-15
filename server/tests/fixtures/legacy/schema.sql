CREATE TABLE alembic_version (
	version_num VARCHAR(32) NOT NULL,
	CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num)
);

CREATE TABLE account (
	id INTEGER NOT NULL,
	mode VARCHAR(4) NOT NULL,
	mid BIGINT,
	target_mid BIGINT,
	cookie_enc BLOB,
	refresh_token_enc BLOB,
	ua VARCHAR(512) NOT NULL,
	fingerprint_enc BLOB,
	status VARCHAR(10) NOT NULL,
	is_current BOOLEAN NOT NULL,
	updated_at DATETIME NOT NULL,
	CONSTRAINT pk_account PRIMARY KEY (id),
	CONSTRAINT ck_account_account_mode CHECK (mode IN ('main', 'alt')),
	CONSTRAINT ck_account_account_status CHECK (status IN ('logged_out', 'active', 'expired'))
);

CREATE UNIQUE INDEX uq_account_is_current ON account (is_current) WHERE is_current = 1;

CREATE TABLE api_token (
	id INTEGER NOT NULL,
	name VARCHAR(128) NOT NULL,
	scopes JSON NOT NULL,
	hash VARCHAR(128) NOT NULL,
	created_at DATETIME NOT NULL,
	revoked_at DATETIME,
	CONSTRAINT pk_api_token PRIMARY KEY (id),
	CONSTRAINT uq_api_token_hash UNIQUE (hash)
);

CREATE TABLE bili_user (
	mid BIGINT NOT NULL,
	uname VARCHAR(128) NOT NULL,
	face_path VARCHAR(512),
	updated_at DATETIME NOT NULL, face_url VARCHAR(512),
	CONSTRAINT pk_bili_user PRIMARY KEY (mid)
);

CREATE TABLE comment (
	rpid BIGINT NOT NULL,
	type INTEGER NOT NULL,
	oid BIGINT NOT NULL,
	root BIGINT NOT NULL,
	parent BIGINT NOT NULL,
	dialog BIGINT NOT NULL,
	mid BIGINT,
	content TEXT NOT NULL,
	"like" INTEGER NOT NULL,
	ctime DATETIME,
	reply_count INTEGER NOT NULL,
	flags INTEGER NOT NULL,
	first_seen_at DATETIME NOT NULL,
	last_seen_at DATETIME NOT NULL,
	raw_json_zst BLOB,
	CONSTRAINT pk_comment PRIMARY KEY (rpid)
);

CREATE INDEX ix_comment_type_oid_ctime ON comment (type, oid, ctime);

CREATE INDEX ix_comment_type_oid_like ON comment (type, oid, "like");

CREATE INDEX ix_comment_type_oid_root ON comment (type, oid, root);

CREATE TABLE favorite_folder (
	media_id BIGINT NOT NULL,
	title VARCHAR(256) NOT NULL,
	owner_mid BIGINT,
	monitored BOOLEAN NOT NULL,
	quality_policy VARCHAR(32),
	full_comment_mode BOOLEAN NOT NULL,
	media_count INTEGER,
	mtime DATETIME,
	last_synced_at DATETIME,
	CONSTRAINT pk_favorite_folder PRIMARY KEY (media_id)
);

CREATE TABLE job (
	id INTEGER NOT NULL,
	type VARCHAR(64) NOT NULL,
	target VARCHAR(128) NOT NULL,
	dedup_key VARCHAR(256) NOT NULL,
	priority INTEGER NOT NULL,
	payload_json JSON NOT NULL,
	status VARCHAR(9) NOT NULL,
	attempts INTEGER NOT NULL,
	next_run_at DATETIME NOT NULL,
	lease_owner VARCHAR(128),
	lease_expires_at DATETIME,
	error TEXT,
	created_at DATETIME NOT NULL, sort_key BIGINT DEFAULT '0' NOT NULL,
	CONSTRAINT pk_job PRIMARY KEY (id),
	CONSTRAINT ck_job_attempts_non_negative CHECK (attempts >= 0),
	CONSTRAINT ck_job_priority_range CHECK (priority BETWEEN 0 AND 4),
	CONSTRAINT ck_job_job_status CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled'))
);

CREATE INDEX ix_job_lease_expires_at ON job (lease_expires_at);

CREATE INDEX ix_job_status_priority_next_run_at ON job (status, priority, next_run_at);

CREATE UNIQUE INDEX uq_job_active_dedup_key ON job (dedup_key) WHERE status IN ('queued', 'running');

CREATE TABLE refresh_schedule (
	target_type VARCHAR(7) NOT NULL,
	target_id VARCHAR(64) NOT NULL,
	next_run_at DATETIME NOT NULL,
	interval_policy VARCHAR(64) NOT NULL,
	last_ok_at DATETIME,
	CONSTRAINT pk_refresh_schedule PRIMARY KEY (target_type, target_id),
	CONSTRAINT ck_refresh_schedule_refresh_target CHECK (target_type IN ('danmaku', 'comment', 'meta', 'quality'))
);

CREATE INDEX ix_refresh_schedule_next_run_at ON refresh_schedule (next_run_at);

CREATE TABLE setting (
	"key" VARCHAR(64) NOT NULL,
	value_json JSON NOT NULL,
	updated_at DATETIME NOT NULL,
	CONSTRAINT pk_setting PRIMARY KEY ("key")
);

CREATE TABLE video (
	aid BIGINT NOT NULL,
	bvid VARCHAR(16) NOT NULL,
	owner_mid BIGINT,
	pubdate DATETIME,
	duration INTEGER,
	remote_status VARCHAR(13) NOT NULL,
	remote_status_candidate VARCHAR(13),
	remote_status_hits INTEGER NOT NULL,
	archive_status VARCHAR(13) NOT NULL,
	first_seen_at DATETIME NOT NULL,
	last_checked_at DATETIME, incomplete_reason VARCHAR(32), comment_fetched_at DATETIME, comment_partial BOOLEAN, comment_total INTEGER, comment_full_fetched_at DATETIME, comment_full_capped BOOLEAN,
	CONSTRAINT pk_video PRIMARY KEY (aid),
	CONSTRAINT uq_video_bvid UNIQUE (bvid),
	CONSTRAINT ck_video_remote_status CHECK (remote_status IN ('normal', 'reviewing', 'invisible', 'deleted', 'region_locked', 'charge_only', 'paid', 'converted_pgc')),
	CONSTRAINT ck_video_remote_status_candidate CHECK (remote_status_candidate IN ('normal', 'reviewing', 'invisible', 'deleted', 'region_locked', 'charge_only', 'paid', 'converted_pgc')),
	CONSTRAINT ck_video_archive_status CHECK (archive_status IN ('pending', 'partial', 'complete', 'unsalvageable'))
);

CREATE INDEX ix_video_archive_status ON video (archive_status);

CREATE INDEX ix_video_owner_mid ON video (owner_mid);

CREATE INDEX ix_video_remote_status ON video (remote_status);

CREATE TABLE favorite_item (
	media_id BIGINT NOT NULL,
	resource_type INTEGER NOT NULL,
	resource_id BIGINT NOT NULL,
	fav_time DATETIME,
	unfavorited_at DATETIME,
	CONSTRAINT pk_favorite_item PRIMARY KEY (media_id, resource_type, resource_id),
	CONSTRAINT fk_favorite_item_media_id_favorite_folder FOREIGN KEY(media_id) REFERENCES favorite_folder (media_id) ON DELETE CASCADE
);

CREATE INDEX ix_favorite_item_resource_type_resource_id ON favorite_item (resource_type, resource_id);

CREATE TABLE page (
	cid BIGINT NOT NULL,
	aid BIGINT NOT NULL,
	page_no INTEGER NOT NULL,
	part_title TEXT NOT NULL,
	duration INTEGER,
	first_seen_at DATETIME NOT NULL,
	removed_at DATETIME, history_backfill_to TEXT, history_done_at DATETIME,
	CONSTRAINT pk_page PRIMARY KEY (cid),
	CONSTRAINT fk_page_aid_video FOREIGN KEY(aid) REFERENCES video (aid) ON DELETE CASCADE
);

CREATE INDEX ix_page_aid_page_no ON page (aid, page_no);

CREATE TABLE stat_snapshot (
	aid BIGINT NOT NULL,
	captured_at DATETIME NOT NULL,
	"view" BIGINT,
	"like" BIGINT,
	coin BIGINT,
	fav BIGINT,
	danmaku BIGINT,
	reply BIGINT,
	CONSTRAINT pk_stat_snapshot PRIMARY KEY (aid, captured_at),
	CONSTRAINT fk_stat_snapshot_aid_video FOREIGN KEY(aid) REFERENCES video (aid) ON DELETE CASCADE
);

CREATE TABLE video_revision (
	id INTEGER NOT NULL,
	aid BIGINT NOT NULL,
	title TEXT NOT NULL,
	"desc" TEXT NOT NULL,
	cover_path VARCHAR(512),
	tags_json JSON NOT NULL,
	raw_json JSON NOT NULL,
	captured_at DATETIME NOT NULL,
	CONSTRAINT pk_video_revision PRIMARY KEY (id),
	CONSTRAINT fk_video_revision_aid_video FOREIGN KEY(aid) REFERENCES video (aid) ON DELETE CASCADE
);

CREATE INDEX ix_video_revision_aid_captured_at ON video_revision (aid, captured_at);

CREATE TABLE danmaku (
	dmid BIGINT NOT NULL,
	cid BIGINT NOT NULL,
	progress_ms INTEGER NOT NULL,
	mode INTEGER NOT NULL,
	fontsize INTEGER NOT NULL,
	color INTEGER NOT NULL,
	ctime DATETIME,
	mid_hash VARCHAR(32),
	content TEXT NOT NULL,
	pool INTEGER NOT NULL,
	weight INTEGER NOT NULL,
	attr INTEGER NOT NULL,
	source VARCHAR(7) NOT NULL,
	first_seen_at DATETIME NOT NULL,
	last_seen_at DATETIME NOT NULL,
	CONSTRAINT pk_danmaku PRIMARY KEY (dmid),
	CONSTRAINT fk_danmaku_cid_page FOREIGN KEY(cid) REFERENCES page (cid) ON DELETE CASCADE,
	CONSTRAINT ck_danmaku_danmaku_source CHECK (source IN ('seg', 'xml', 'history'))
);

CREATE INDEX ix_danmaku_cid_progress_ms ON danmaku (cid, progress_ms);

CREATE TABLE media_track (
	id INTEGER NOT NULL,
	cid BIGINT NOT NULL,
	kind VARCHAR(5) NOT NULL,
	bili_id INTEGER NOT NULL,
	codecid INTEGER,
	codecs VARCHAR(64),
	bandwidth INTEGER,
	width INTEGER,
	height INTEGER,
	frame_rate VARCHAR(32),
	init_range VARCHAR(32),
	index_range VARCHAR(32),
	path VARCHAR(1024) NOT NULL,
	size BIGINT,
	created_at DATETIME NOT NULL,
	is_primary BOOLEAN NOT NULL,
	CONSTRAINT pk_media_track PRIMARY KEY (id),
	CONSTRAINT fk_media_track_cid_page FOREIGN KEY(cid) REFERENCES page (cid) ON DELETE CASCADE,
	CONSTRAINT uq_media_track_path UNIQUE (path),
	CONSTRAINT ck_media_track_track_kind CHECK (kind IN ('video', 'audio'))
);

CREATE INDEX ix_media_track_cid_kind ON media_track (cid, kind);

CREATE VIRTUAL TABLE video_fts USING fts5(title, description, tags, uname, tokenize='trigram');

CREATE TRIGGER video_fts_revision_insert AFTER INSERT ON video_revision BEGIN DELETE FROM video_fts WHERE rowid IN (SELECT v.aid FROM video v WHERE v.aid = NEW.aid); INSERT INTO video_fts (rowid, title, description, tags, uname) SELECT v.aid, r.title, r."desc", coalesce((SELECT group_concat(CASE WHEN type = 'object' THEN json_extract(value, '$.tag_name') ELSE value END, ' ') FROM json_each(r.tags_json)), ''), coalesce(u.uname, '') FROM video v JOIN video_revision r ON r.aid = v.aid LEFT JOIN bili_user u ON u.mid = v.owner_mid WHERE r.id = (SELECT max(id) FROM video_revision WHERE aid = v.aid) AND v.aid = NEW.aid; END;

CREATE TRIGGER video_fts_revision_update AFTER UPDATE ON video_revision BEGIN DELETE FROM video_fts WHERE rowid IN (SELECT v.aid FROM video v WHERE v.aid IN (OLD.aid, NEW.aid)); INSERT INTO video_fts (rowid, title, description, tags, uname) SELECT v.aid, r.title, r."desc", coalesce((SELECT group_concat(CASE WHEN type = 'object' THEN json_extract(value, '$.tag_name') ELSE value END, ' ') FROM json_each(r.tags_json)), ''), coalesce(u.uname, '') FROM video v JOIN video_revision r ON r.aid = v.aid LEFT JOIN bili_user u ON u.mid = v.owner_mid WHERE r.id = (SELECT max(id) FROM video_revision WHERE aid = v.aid) AND v.aid IN (OLD.aid, NEW.aid); END;

CREATE TRIGGER video_fts_revision_delete AFTER DELETE ON video_revision BEGIN DELETE FROM video_fts WHERE rowid IN (SELECT v.aid FROM video v WHERE v.aid = OLD.aid); INSERT INTO video_fts (rowid, title, description, tags, uname) SELECT v.aid, r.title, r."desc", coalesce((SELECT group_concat(CASE WHEN type = 'object' THEN json_extract(value, '$.tag_name') ELSE value END, ' ') FROM json_each(r.tags_json)), ''), coalesce(u.uname, '') FROM video v JOIN video_revision r ON r.aid = v.aid LEFT JOIN bili_user u ON u.mid = v.owner_mid WHERE r.id = (SELECT max(id) FROM video_revision WHERE aid = v.aid) AND v.aid = OLD.aid; END;

CREATE TRIGGER video_fts_video_owner AFTER UPDATE OF owner_mid ON video BEGIN DELETE FROM video_fts WHERE rowid IN (SELECT v.aid FROM video v WHERE v.aid = NEW.aid); INSERT INTO video_fts (rowid, title, description, tags, uname) SELECT v.aid, r.title, r."desc", coalesce((SELECT group_concat(CASE WHEN type = 'object' THEN json_extract(value, '$.tag_name') ELSE value END, ' ') FROM json_each(r.tags_json)), ''), coalesce(u.uname, '') FROM video v JOIN video_revision r ON r.aid = v.aid LEFT JOIN bili_user u ON u.mid = v.owner_mid WHERE r.id = (SELECT max(id) FROM video_revision WHERE aid = v.aid) AND v.aid = NEW.aid; END;

CREATE TRIGGER video_fts_video_delete AFTER DELETE ON video BEGIN DELETE FROM video_fts WHERE rowid = OLD.aid; END;

CREATE TRIGGER video_fts_user_insert AFTER INSERT ON bili_user BEGIN DELETE FROM video_fts WHERE rowid IN (SELECT v.aid FROM video v WHERE v.owner_mid = NEW.mid); INSERT INTO video_fts (rowid, title, description, tags, uname) SELECT v.aid, r.title, r."desc", coalesce((SELECT group_concat(CASE WHEN type = 'object' THEN json_extract(value, '$.tag_name') ELSE value END, ' ') FROM json_each(r.tags_json)), ''), coalesce(u.uname, '') FROM video v JOIN video_revision r ON r.aid = v.aid LEFT JOIN bili_user u ON u.mid = v.owner_mid WHERE r.id = (SELECT max(id) FROM video_revision WHERE aid = v.aid) AND v.owner_mid = NEW.mid; END;

CREATE TRIGGER video_fts_user_update AFTER UPDATE OF uname ON bili_user BEGIN DELETE FROM video_fts WHERE rowid IN (SELECT v.aid FROM video v WHERE v.owner_mid = NEW.mid); INSERT INTO video_fts (rowid, title, description, tags, uname) SELECT v.aid, r.title, r."desc", coalesce((SELECT group_concat(CASE WHEN type = 'object' THEN json_extract(value, '$.tag_name') ELSE value END, ' ') FROM json_each(r.tags_json)), ''), coalesce(u.uname, '') FROM video v JOIN video_revision r ON r.aid = v.aid LEFT JOIN bili_user u ON u.mid = v.owner_mid WHERE r.id = (SELECT max(id) FROM video_revision WHERE aid = v.aid) AND v.owner_mid = NEW.mid; END;

CREATE TRIGGER video_fts_user_delete AFTER DELETE ON bili_user BEGIN DELETE FROM video_fts WHERE rowid IN (SELECT v.aid FROM video v WHERE v.owner_mid = OLD.mid); INSERT INTO video_fts (rowid, title, description, tags, uname) SELECT v.aid, r.title, r."desc", coalesce((SELECT group_concat(CASE WHEN type = 'object' THEN json_extract(value, '$.tag_name') ELSE value END, ' ') FROM json_each(r.tags_json)), ''), coalesce(u.uname, '') FROM video v JOIN video_revision r ON r.aid = v.aid LEFT JOIN bili_user u ON u.mid = v.owner_mid WHERE r.id = (SELECT max(id) FROM video_revision WHERE aid = v.aid) AND v.owner_mid = OLD.mid; END;

CREATE VIRTUAL TABLE danmaku_fts USING fts5(content, content='danmaku', content_rowid='dmid', tokenize='trigram');

CREATE TRIGGER danmaku_fts_insert AFTER INSERT ON danmaku BEGIN INSERT INTO danmaku_fts (rowid, content) VALUES (NEW.dmid, NEW.content); END;

CREATE TRIGGER danmaku_fts_update AFTER UPDATE OF content ON danmaku BEGIN INSERT INTO danmaku_fts (danmaku_fts, rowid, content) VALUES ('delete', OLD.dmid, OLD.content); INSERT INTO danmaku_fts (rowid, content) VALUES (NEW.dmid, NEW.content); END;

CREATE TRIGGER danmaku_fts_delete AFTER DELETE ON danmaku BEGIN INSERT INTO danmaku_fts (danmaku_fts, rowid, content) VALUES ('delete', OLD.dmid, OLD.content); END;

CREATE VIRTUAL TABLE comment_fts USING fts5(content, content='comment', content_rowid='rpid', tokenize='trigram');

CREATE TRIGGER comment_fts_insert AFTER INSERT ON comment BEGIN INSERT INTO comment_fts (rowid, content) VALUES (NEW.rpid, NEW.content); END;

CREATE TRIGGER comment_fts_update AFTER UPDATE OF content ON comment BEGIN INSERT INTO comment_fts (comment_fts, rowid, content) VALUES ('delete', OLD.rpid, OLD.content); INSERT INTO comment_fts (rowid, content) VALUES (NEW.rpid, NEW.content); END;

CREATE TRIGGER comment_fts_delete AFTER DELETE ON comment BEGIN INSERT INTO comment_fts (comment_fts, rowid, content) VALUES ('delete', OLD.rpid, OLD.content); END;

CREATE TABLE ops_metric_snapshot (
	captured_at DATETIME NOT NULL,
	payload_json JSON NOT NULL,
	CONSTRAINT pk_ops_metric_snapshot PRIMARY KEY (captured_at)
);

CREATE TABLE sync_exclusion (
	aid BIGINT NOT NULL,
	bvid VARCHAR(16) NOT NULL,
	title TEXT,
	reason VARCHAR(16) DEFAULT 'manual' NOT NULL,
	created_at DATETIME NOT NULL,
	CONSTRAINT pk_sync_exclusion PRIMARY KEY (aid)
);
