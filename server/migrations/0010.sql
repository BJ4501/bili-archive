CREATE TABLE ops_metric_snapshot (
    captured_at DATETIME NOT NULL,
    payload_json JSON NOT NULL,
    CONSTRAINT pk_ops_metric_snapshot PRIMARY KEY (captured_at)
);
