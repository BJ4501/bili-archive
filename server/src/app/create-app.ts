import { mkdir, readFile } from 'node:fs/promises';
import pino, { type Logger } from 'pino';
import type { Dispatcher } from 'undici';
import fastifyStatic from '@fastify/static';
import { loadSettings, type Settings } from '../config/settings.js';
import { CredentialCipher } from '../infrastructure/crypto/credentials.js';
import { Database } from '../infrastructure/database/database.js';
import { migrate } from '../infrastructure/database/migrations.js';
import { dailyBackup } from '../infrastructure/database/backup.js';
import { HttpTransport } from '../infrastructure/http/transport.js';
import type { DiskUsage } from '../infrastructure/storage/disk.js';
import type { HttpApp } from '../infrastructure/http/schema.js';
import { Storage } from '../infrastructure/storage/storage.js';
import { BiliClient } from '../integrations/bilibili/client.js';
import { FavoritesApi } from '../integrations/bilibili/favorites.js';
import { MediaTools } from '../integrations/ffmpeg/tools.js';
import { DanmakuApi } from '../integrations/bilibili/danmaku.js';
import { RepliesApi } from '../integrations/bilibili/replies.js';
import { Alerter } from '../integrations/webhook/alerter.js';
import { DiskGuard, Gates } from '../jobs/gates.js';
import { JobOutcomes } from '../jobs/outcomes.js';
import { ScheduleRepository } from '../jobs/schedule-repository.js';
import { JobRepository } from '../jobs/repository.js';
import { JobQueue } from '../jobs/queue.js';
import { AccountsRepository } from '../modules/accounts/repository.js';
import { registerAccountRoutes } from '../modules/accounts/routes.js';
import { AccountsService } from '../modules/accounts/service.js';
import { AuthRepository } from '../modules/auth/repository.js';
import { registerAuthRoutes } from '../modules/auth/routes.js';
import { AuthService } from '../modules/auth/service.js';
import { HealthService } from '../modules/operations/health.js';
import { JobsService } from '../modules/operations/jobs-service.js';
import { registerJobRoutes, registerOperationsRoutes } from '../modules/operations/routes.js';
import { OperationsService } from '../modules/operations/service.js';
import { CatalogRepository } from '../modules/library/catalog-repository.js';
import { LibraryRepository } from '../modules/library/repository.js';
import { LibraryService } from '../modules/library/service.js';
import { FoldersRepository } from '../modules/library/folders-repository.js';
import { FoldersService } from '../modules/library/folders-service.js';
import { SubscriptionsRepository } from '../modules/library/subscriptions-repository.js';
import { SubscriptionsService } from '../modules/library/subscriptions-service.js';
import { SpaceApi } from '../integrations/bilibili/space.js';
import { MetadataService } from '../modules/library/metadata.js';
import { DownloadRepository } from '../modules/download/repository.js';
import { DownloadService } from '../modules/download/service.js';
import { ByteRateLimiter, RangeFetcher } from '../modules/download/fetcher.js';
import { MediaService } from '../modules/download/media.js';
import { registerMediaRoutes } from '../modules/download/routes.js';
import { DanmakuRepository } from '../modules/danmaku/repository.js';
import { DanmakuService } from '../modules/danmaku/service.js';
import { registerDanmakuRoutes } from '../modules/danmaku/routes.js';
import { CommentsRepository } from '../modules/comments/repository.js';
import { CommentsService } from '../modules/comments/service.js';
import { registerCommentRoutes } from '../modules/comments/routes.js';
import { SearchRepository } from '../modules/search/repository.js';
import { SearchService } from '../modules/search/service.js';
import { registerSearchRoutes } from '../modules/search/routes.js';
import { CompatRepository } from '../modules/compat/repository.js';
import { CompatService } from '../modules/compat/service.js';
import { registerCompatRoutes } from '../modules/compat/routes.js';
import { registerLibraryRoutes } from '../modules/library/routes.js';
import { OperationsRepository } from '../modules/operations/repository.js';
import { SettingsRepository } from '../modules/settings/repository.js';
import { registerSettingsRoutes } from '../modules/settings/routes.js';
import { SettingsService } from '../modules/settings/service.js';
import { object, parseJson, text } from '../shared/json.js';
import { epoch, parseTime, systemClock, type Clock } from '../shared/time.js';
import { Mutex } from '../shared/async.js';
import { defaultRegistry } from '../runtime/handlers.js';
import { JobScheduler } from '../runtime/scheduler.js';
import { JobSystem } from '../runtime/system.js';
import { Watchdog } from '../runtime/watchdog.js';
import { Worker } from '../runtime/worker.js';
import { createHttp } from './http.js';

/** 组装明确的模块依赖；启动失败和正常退出共用资源清理，不启动隐式后台任务。 */
export async function createApp(
  options: {
    settings?: Settings;
    dispatcher?: Dispatcher;
    logger?: Logger;
    clock?: Clock;
    background?: boolean;
    diskUsage?: (path: string) => DiskUsage;
  } = {},
) {
  const settings = options.settings ?? loadSettings(),
    clock = options.clock ?? systemClock;
  const logger = options.logger ?? pino({ enabled: false });

  await Promise.all(
    [settings.config_dir, settings.backup_dir, settings.log_dir].map((path) => mkdir(path, { recursive: true })),
  );
  const db = new Database(settings.db_path);
  let client: BiliClient | undefined,
    http: HttpApp | undefined,
    runtime: JobSystem | undefined,
    webhookTransport: HttpTransport | undefined,
    closed = false;
  const cleanup = async () => {
    if (closed) return;

    // 启动失败和 HTTP 关闭可能重复进入；先等后台停止，再关闭网络和数据库。
    closed = true;
    try {
      await runtime?.stop();
    } finally {
      try {
        await Promise.all([client?.close(), webhookTransport?.close()]);
      } finally {
        db.close();
      }
    }
  };

  try {
    await migrate(db, settings.backup_dir);
    // 客户端初始化即使用数据库覆盖后的配置，不能只读取环境默认值。
    const values = new SettingsService(new SettingsRepository(db), settings);
    client = new BiliClient({
      dispatcher: options.dispatcher,
      rate: values.runtime().rate_limit_rps,
      tz: settings.tz,
      logger,
      clock,
    });

    const accounts = new AccountsService(
      new AccountsRepository(db),
      new CredentialCipher(settings.app_secret_key),
      client,
      values,
    );
    accounts.start();

    const auth = new AuthService(new AuthRepository(db), settings, values, clock);
    await auth.initialize();

    const version = text(
      object(parseJson(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))).version,
    );
    const operationsRepository = new OperationsRepository(db);
    const health = new HealthService(operationsRepository, version);

    const storage = new Storage(settings.data_dir),
      queue = new JobQueue(new JobRepository(db), clock),
      mutation = new Mutex();
    const libraryRepository = new LibraryRepository(db);
    const library = new LibraryService(
      libraryRepository,
      new CatalogRepository(db),
      queue,
      values,
      storage,
      clock,
      mutation,
      logger,
    );
    const metadata = new MetadataService(libraryRepository, client, storage, values, clock, mutation);

    const folders = new FoldersService(
      new FoldersRepository(db),
      library,
      accounts,
      new FavoritesApi(client),
      queue,
      values,
      clock,
      logger,
    );
    const subscriptions = new SubscriptionsService(
      new SubscriptionsRepository(db),
      library,
      accounts,
      new SpaceApi(client),
      queue,
      clock,
      logger,
    );
    const jobs = new JobsService(queue);

    const tools = new MediaTools(),
      downloadRepository = new DownloadRepository(db);
    const fetcher = new RangeFetcher(client, new ByteRateLimiter(values.runtime().bandwidth_limit, clock));
    const downloads = new DownloadService(downloadRepository, client, storage, clock, values, accounts, fetcher, tools);
    const media = new MediaService(downloadRepository, storage, tools, values);

    const danmaku = new DanmakuService(
      new DanmakuRepository(db),
      new DanmakuApi(client),
      storage,
      clock,
      logger,
      settings.tz,
    );
    const comments = new CommentsService(
      new CommentsRepository(db),
      new RepliesApi(client),
      storage,
      clock,
      logger,
      () => accounts.loggedIn,
      (signal) => accounts.checkLogin(signal),
    );

    const search = new SearchService(new SearchRepository(db));
    const compat = new CompatService(new CompatRepository(db), storage, settings, values, library, auth, clock);

    const schedules = new ScheduleRepository(db),
      outcomes = new JobOutcomes();
    const disk = new DiskGuard(settings.data_dir, () => values.runtime(), options.diskUsage);
    webhookTransport = new HttpTransport(options.dispatcher);
    const alerter = new Alerter(webhookTransport, () => values.runtime().webhook_url, clock, logger);
    const watchdog = new Watchdog(alerter, accounts, client.breaker, () => client!.stats.snapshot(), outcomes, disk);

    const worker = new Worker(
      queue,
      defaultRegistry({
        library,
        metadata,
        folders,
        subscriptions,
        downloads,
        danmaku,
        comments,
        accounts,
        values,
        schedules,
        timezone: settings.tz,
      }),
      { clock, values, gates: new Gates(client.breaker, () => accounts.loggedIn, disk, settings.tz), outcomes, logger },
    );

    const operations = new OperationsService(
      operationsRepository,
      queue,
      client,
      outcomes,
      disk,
      clock,
      settings.log_dir,
      version,
      () => (runtime?.started ? runtime.worker.status() : null),
      () => alerter.snapshot(),
    );

    const scheduler = new JobScheduler(
      queue,
      schedules,
      folders,
      subscriptions,
      values,
      clock,
      logger,
      [
        { name: 'fingerprint', interval: 3600, action: (signal) => client!.ensureReady(0, signal) },
        { name: 'wbi_keys', interval: 3600, action: (signal) => client!.refreshWbiKeys(0, true, signal) },
        {
          name: 'login_check',
          interval: 21600,
          action: async (signal) => accounts.loggedIn && accounts.checkLogin(signal),
        },
        {
          name: 'cookie_refresh',
          interval: 43200,
          action: async (signal) => accounts.loggedIn && accounts.refreshIfNeeded(false, signal),
        },
        // 本地维护不依赖 B 站，熔断期间仍需清理文件、备份和采样。
        {
          name: 'export_cleanup',
          interval: 3600,
          uses_api: false,
          action: () => media.cleanupExports(epoch(clock.now())),
        },
        {
          name: 'db_backup',
          interval: 3600,
          uses_api: false,
          jitter: 0,
          action: () => dailyBackup(db, settings.backup_dir, epoch(clock.now())),
        },
        { name: 'watchdog', interval: 60, uses_api: false, action: (signal) => watchdog.check(signal) },
        {
          name: 'ops_snapshot',
          interval: settings.ops_snapshot_interval,
          uses_api: false,
          jitter: 0,
          action: async () => operations.record(),
        },
      ],
      () => client!.breaker.pausedFor() > 0,
    );
    runtime = new JobSystem(worker, scheduler, queue, library, values, schedules, logger);

    let historyEnabled = values.runtime().history_danmaku_enabled;
    let favoriteSince = values.runtime().favorite_since;
    values.onChange = (updated) => {
      client!.limiter.setRate(updated.rate_limit_rps);
      fetcher.limiter.rate = updated.bandwidth_limit;
      // 只在历史弹幕功能从关闭变为开启时补扫，普通配置更新不重复遍历视频库。
      if (runtime!.started && updated.history_danmaku_enabled && !historyEnabled) runtime!.sweepHistory();
      historyEnabled = updated.history_danmaku_enabled;
      // 全局收藏起点前移（含改为不限制）时，立即为继承全局的监控收藏夹排入同步任务。
      const prevEpoch = favoriteSince ? epoch(parseTime(favoriteSince)) : 0;
      const nextEpoch = updated.favorite_since ? epoch(parseTime(updated.favorite_since)) : 0;
      if (nextEpoch < prevEpoch) folders.resyncInheriting();
      favoriteSince = updated.favorite_since;
      worker.wake();
    };

    http = await createHttp(settings, logger, version);
    await http.register(fastifyStatic, { root: storage.root, serve: false });
    http.addHook('onClose', cleanup);
    registerAuthRoutes(http, auth);
    registerAccountRoutes(http, accounts, auth);
    registerSettingsRoutes(http, values, auth);
    registerLibraryRoutes(http, library, folders, subscriptions, auth);
    registerJobRoutes(http, jobs, auth);
    registerOperationsRoutes(http, operations, auth);
    registerMediaRoutes(http, media, auth, storage.root);
    registerDanmakuRoutes(http, danmaku, auth);
    registerCommentRoutes(http, comments, auth);
    registerSearchRoutes(http, search, auth);
    await registerCompatRoutes(http, compat, auth);
    http.get('/api/health', (_request, reply) => {
      const status = health.status();
      if (status.status !== 'ok') reply.code(503);
      return status;
    });

    // 路由和插件全部就绪后才能启动后台，测试及离线调用默认不启动循环。
    await http.ready();
    if (options.background) runtime.start();

    return {
      http,
      db,
      settings,
      values,
      accounts,
      auth,
      client,
      storage,
      queue,
      library,
      metadata,
      folders,
      subscriptions,
      jobs,
      downloads,
      media,
      danmaku,
      comments,
      search,
      compat,
      runtime,
      operations,
      alerter,
      outcomes,
      close: () => http!.close(),
    };
  } catch (error) {
    try {
      await http?.close();
    } finally {
      await cleanup();
    }
    throw error;
  }
}

export type Application = Awaited<ReturnType<typeof createApp>>;
