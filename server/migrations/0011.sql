CREATE TABLE sync_exclusion (
    aid BIGINT NOT NULL,
    bvid VARCHAR(16) NOT NULL,
    title TEXT,
    reason VARCHAR(16) DEFAULT 'manual' NOT NULL,
    created_at DATETIME NOT NULL,
    CONSTRAINT pk_sync_exclusion PRIMARY KEY (aid)
);
