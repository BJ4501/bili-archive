-- since 为空表示跟随全局默认值；synced_since 记录上次成功同步时的生效起点，用于判断是否需要回填。
ALTER TABLE favorite_folder ADD COLUMN since DATETIME;
ALTER TABLE favorite_folder ADD COLUMN synced_since DATETIME;
UPDATE favorite_folder SET synced_since='1970-01-01 00:00:00.000000' WHERE last_synced_at IS NOT NULL;
