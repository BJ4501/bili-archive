# sqlite spikes
- `python3 fts5_trigram.py` — FTS5 trigram tokenizer with Chinese danmaku-like text (needs SQLite >= 3.34).
- `python3 wal_concurrency.py` — WAL mode, 2 writer processes (`BEGIN IMMEDIATE` + `busy_timeout`, lock held ~2ms per txn) + 4 reader processes.
No network access.
