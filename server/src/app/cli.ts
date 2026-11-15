import { parseArgs } from 'node:util';
import { loadSettings } from '../config/settings.js';
import { createLogger, redact } from '../infrastructure/logging/logger.js';
import { stringifyJson } from '../shared/json.js';
import { createApp } from './create-app.js';
import { rebuildIndex } from './rebuild.js';

const HELP = `Usage: bili-archive [serve | rebuild-index [BV...]]

serve          Run the API, scheduler and worker (default).
rebuild-index  Restore the index from DATA_DIR. Stop the server first.
`;

/**
 * 生产入口显式开启后台任务；SIGINT/SIGTERM 等待任务和文件日志关闭后退出。
 * 成功返回 0，执行失败返回 1，参数或启动配置错误返回 2。
 */
export async function runCli(argv: string[]): Promise<number> {
  let command: string, bvids: string[];
  try {
    const parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { help: { type: 'boolean', short: 'h' } },
    });
    if (parsed.values.help) {
      process.stdout.write(HELP);
      return 0;
    }
    [command = 'serve', ...bvids] = parsed.positionals;
    if (!['serve', 'rebuild-index'].includes(command) || (command === 'serve' && bvids.length))
      throw new Error('invalid command');
  } catch (error) {
    process.stderr.write(`${redact(error instanceof Error ? error.message : String(error))}\n${HELP}`);
    return 2;
  }

  let settings;
  try {
    settings = loadSettings();
  } catch (error) {
    process.stderr.write(
      `invalid configuration, refusing to start: ${redact(error instanceof Error ? error.message : String(error))}\n`,
    );
    return 2;
  }

  const output = await createLogger(settings.log_dir, { stdout: command === 'serve' });
  try {
    if (command === 'rebuild-index') {
      const report = await rebuildIndex(settings, bvids, output.logger);
      process.stdout.write(`${stringifyJson(report, 1)}\n`);
      return report.errors.length ? 1 : 0;
    }

    const app = await createApp({ settings, logger: output.logger, background: true });
    let shutdown: (() => void) | undefined,
      stopping = false;

    try {
      await new Promise<void>((resolve, reject) => {
        shutdown = () => {
          if (!stopping) {
            stopping = true;
            app.close().then(resolve, reject);
          }
        };

        process.once('SIGTERM', shutdown);
        process.once('SIGINT', shutdown);
        void app.http.listen({ host: settings.host, port: settings.port }).catch(reject);
      });
    } finally {
      if (shutdown) {
        process.off('SIGTERM', shutdown);
        process.off('SIGINT', shutdown);
      }
      await app.close();
    }

    return 0;
  } catch (error) {
    output.logger.error({ err: error }, 'command failed');
    return 1;
  } finally {
    await output.close();
  }
}
