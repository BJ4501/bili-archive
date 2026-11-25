CREATE TABLE subscription (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind VARCHAR(16) NOT NULL,
    mid BIGINT NOT NULL,
    remote_id BIGINT NOT NULL DEFAULT 0,
    title VARCHAR(256) NOT NULL,
    monitored BOOLEAN NOT NULL,
    since DATETIME NOT NULL,
    quality_policy VARCHAR(32),
    full_comment_mode BOOLEAN NOT NULL,
    item_count INTEGER,
    last_synced_at DATETIME,
    last_full_synced_at DATETIME,
    created_at DATETIME NOT NULL,
    CONSTRAINT uq_subscription_target UNIQUE (kind, mid, remote_id)
);

CREATE TABLE subscription_item (
    subscription_id INTEGER NOT NULL,
    aid BIGINT NOT NULL,
    pubdate DATETIME,
    first_seen_at DATETIME NOT NULL,
    CONSTRAINT pk_subscription_item PRIMARY KEY (subscription_id, aid),
    CONSTRAINT fk_subscription_item_subscription_id_subscription FOREIGN KEY(subscription_id) REFERENCES subscription (id) ON DELETE CASCADE
);

CREATE INDEX ix_subscription_item_aid ON subscription_item (aid);
