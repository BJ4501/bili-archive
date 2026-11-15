import type { Logger } from 'pino';
import type { Settings } from '../config/settings.js';
import { Database } from '../infrastructure/database/database.js';
import { migrate } from '../infrastructure/database/migrations.js';
import { Storage } from '../infrastructure/storage/storage.js';
import { CommentIndex } from '../modules/comments/index-service.js';
import { CommentsRepository } from '../modules/comments/repository.js';
import { DanmakuIndex } from '../modules/danmaku/index-service.js';
import { DanmakuRepository } from '../modules/danmaku/repository.js';
import { RebuildRepository } from '../modules/rebuild/repository.js';
import { IndexRebuilder } from '../modules/rebuild/service.js';
import { systemClock, type Clock } from '../shared/time.js';

/** 只组装离线索引服务，连接由调用方提供并负责关闭。 */
export function createRebuilder(
  db: Database,
  storage: Storage,
  logger: Logger,
  clock: Clock = systemClock,
): IndexRebuilder {
  return new IndexRebuilder(
    new RebuildRepository(db),
    storage,
    new DanmakuIndex(new DanmakuRepository(db)),
    new CommentIndex(new CommentsRepository(db)),
    clock,
    logger,
  );
}

/** 重建不启动 HTTP、后台循环或 B 站客户端，也不依赖管理员密码。 */
export async function rebuildIndex(settings: Settings, only: readonly string[], logger: Logger) {
  const db = new Database(settings.db_path);

  try {
    await migrate(db, settings.backup_dir);
    return createRebuilder(db, new Storage(settings.data_dir), logger).run(only);
  } finally {
    db.close();
  }
}
