import { mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import type { BiliClient } from '../../integrations/bilibili/client.js';
import { TransportError } from '../../integrations/bilibili/errors.js';
import type { RemoteFile } from '../../integrations/bilibili/streams.js';
import type { HttpResponse } from '../../infrastructure/http/transport.js';
import { exists } from '../../infrastructure/storage/storage.js';
import { number, object, parseJson, stringifyJson } from '../../shared/json.js';
import { systemClock, type Clock } from '../../shared/time.js';

/** force 要求重新获取临时地址，返回的文件仍须对应调用方选定的轨道或分段。 */
export type Locator = (force: boolean) => Promise<RemoteFile>;
export class StreamGoneError extends TransportError {}
class SourceChanged extends Error {}
class UrlsExpired extends Error {}
class PartialError extends Error {
  constructor(
    readonly state: PartState | null,
    readonly written: number,
    message: string,
  ) {
    super(message);
  }
}
interface PartState {
  total: number;
  segment_base: [string | null, string | null] | null;
}

/** 所有下载共用预约时间，允许半秒突发；预留带宽不持有异步锁。 */
export class ByteRateLimiter {
  private next = 0;

  constructor(
    public rate = 0,
    private readonly clock: Clock = systemClock,
  ) {}

  /** 同步预约带宽并返回应等待的秒数；非正速率表示不限速。 */
  reserve(size: number): number {
    if (this.rate <= 0) return 0;

    const now = this.clock.monotonic();
    this.next = Math.max(this.next, now) + size / this.rate;
    return Math.max(0, this.next - now - 0.5);
  }

  async consume(size: number, signal?: AbortSignal): Promise<void> {
    const delay = this.reserve(size);
    if (delay) await this.clock.sleep(delay, signal);
  }
}

/** 分段内容与配套状态一起丢弃，不能留下可被误用的断点记录。 */
export async function discard(part: string): Promise<void> {
  await rm(part, { force: true });
  await rm(`${part}.json`, { force: true });
}

async function load(part: string): Promise<PartState | null> {
  if (!(await exists(part)) || !(await exists(`${part}.json`))) return null;

  try {
    const data = object(parseJson(await readFile(`${part}.json`, 'utf8')));
    if (data.total === undefined) return null;
    return { total: number(data.total), segment_base: (data.segment_base ?? null) as PartState['segment_base'] };
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError || error instanceof RangeError) return null;
    throw error;
  }
}

/** 读取闭区间字节范围；总长为 * 时保留 null，由续传逻辑决定是否可接受。 */
export function parseContentRange(value: string | null): [number, number, number | null] | null {
  const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(value?.trim() ?? '');
  return match ? [Number(match[1]), Number(match[2]), match[3] === '*' ? null : Number(match[3])] : null;
}

/** 断点续传同时校验总长与 segment_base，换源后不把不同版本字节拼接成媒体文件。 */
export class RangeFetcher {
  constructor(
    private readonly client: BiliClient,
    readonly limiter = new ByteRateLimiter(),
    private readonly chunkSize = 4 * 1024 * 1024,
  ) {}

  /** 取消时保留已有断点；源变化则清空重来，连续无进展或反复换源超过预算后报错。 */
  async fetch(part: string, locate: Locator, signal?: AbortSignal): Promise<number> {
    await mkdir(dirname(part), { recursive: true });
    let state = await load(part),
      stalls = 0,
      restarts = 0,
      force = false;
    // 缺少或无法解析状态文件时从头下载，不能只凭残留文件大小盲目续传。
    if (!state) await discard(part);

    while (true) {
      signal?.throwIfAborted();
      if (restarts > 2) throw new TransportError(`${basename(part)}: stream keeps changing`);
      const remote = await locate(force);
      force = false;
      if (
        state &&
        ((remote.segment_base !== null && stringifyJson(remote.segment_base) !== stringifyJson(state.segment_base)) ||
          (remote.size !== null && remote.size !== state.total))
      ) {
        await discard(part);
        state = null;
        restarts++;
      }

      const offset = state ? (await stat(part)).size : 0;
      if (state && offset >= state.total) {
        if (offset === state.total) return state.total;
        await discard(part);
        state = null;
        restarts++;
        continue;
      }

      try {
        const result = await this.chunk(part, remote, offset, state, signal);
        state = result.state;
        stalls = result.progressed ? 0 : stalls + 1;
        if (stalls > 3) throw new TransportError(`${basename(part)}: no download progress`);
      } catch (error) {
        if (signal?.aborted) throw error;
        if (error instanceof SourceChanged) {
          await discard(part);
          state = null;
          restarts++;
          continue;
        }
        if (error instanceof UrlsExpired) {
          if (++stalls > 3) throw new TransportError(`${basename(part)}: ${error.message}`);
          force = true;
          continue;
        }

        if (error instanceof TransportError && ++stalls <= 3) continue;
        throw error;
      }
    }
  }

  private async chunk(part: string, remote: RemoteFile, offset: number, state: PartState | null, signal?: AbortSignal) {
    if (!remote.urls.length) throw new UrlsExpired('no usable URL');
    const end = Math.min(offset + this.chunkSize - 1, state ? state.total - 1 : Infinity);
    const errors: string[] = [];
    let expired = 0;

    for (const url of remote.urls) {
      try {
        return await this.request(part, url, offset, end, remote, state, signal);
      } catch (error) {
        if (signal?.aborted || error instanceof SourceChanged) throw error;
        if (error instanceof UrlsExpired) expired++;
        // 已落盘的部分响应算作进展，下一轮从真实文件长度续传，不能在旧偏移重复追加。
        else if (error instanceof PartialError && error.state && error.written)
          return { state: error.state, progressed: true };
        if (error instanceof PartialError || error instanceof UrlsExpired) errors.push(error.message);
        else if (
          error instanceof TransportError ||
          error instanceof TypeError ||
          (error as NodeJS.ErrnoException).code?.startsWith('UND_ERR')
        )
          errors.push(error instanceof Error ? error.name : 'request failed');
        else throw error;
      }
    }

    // 只有所有候选地址都过期才刷新 playurl，单个 CDN 失败先尝试备用地址。
    if (expired === remote.urls.length) throw new UrlsExpired(errors.join('; '));
    throw new TransportError(`${basename(part)}: ${errors.join('; ')}`);
  }

  private total(response: HttpResponse, offset: number, remote: RemoteFile): number {
    if (response.status === 206) {
      const range = parseContentRange(response.headers.get('content-range'));
      if (!range || range[0] !== offset || range[2] === null) throw new PartialError(null, 0, 'bad Content-Range');
      return range[2];
    }
    // 仅零偏移接受忽略 Range 的完整响应，续传时收到 200 不能直接追加整文件。
    if (response.status === 200 && offset === 0) {
      const length = response.headers.get('content-length');
      if (length === null && remote.size === null) throw new PartialError(null, 0, 'unknown length');
      return length === null ? remote.size! : number(length);
    }
    throw new PartialError(null, 0, `HTTP ${response.status}`);
  }

  private async request(
    part: string,
    url: string,
    offset: number,
    end: number,
    remote: RemoteFile,
    state: PartState | null,
    signal?: AbortSignal,
  ) {
    let response: HttpResponse;
    try {
      response = await this.client.cdn(url, { headers: { Range: `bytes=${offset}-${end}` }, signal });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new TransportError(error instanceof Error ? error.name : 'request failed');
    }

    try {
      if ([403, 404, 410].includes(response.status)) throw new UrlsExpired(`HTTP ${response.status}`);
      if (response.status === 416) throw new SourceChanged('range not satisfiable');
      const total = this.total(response, offset, remote);
      if (state && total !== state.total) throw new SourceChanged(`size ${total} != recorded ${state.total}`);
      if (!state) {
        state = { total, segment_base: remote.segment_base };
        await writeFile(part, '');
        await writeFile(`${part}.json`, stringifyJson(state));
      }

      let written = 0;
      const handle = await open(part, 'a');
      try {
        try {
          for await (const value of response.body) {
            const piece = Buffer.from(value as Uint8Array);
            await this.limiter.consume(piece.length, signal);
            // 文件写入允许短写，按实际 bytesWritten 推进，而非假定一次写完整个块。
            for (let offset = 0; offset < piece.length;) {
              const result = await handle.write(piece, offset);
              offset += result.bytesWritten;
              written += result.bytesWritten;
            }
          }
        } catch (error) {
          if (signal?.aborted) throw error;
          const code = (error as NodeJS.ErrnoException).code ?? '';
          if (
            code.startsWith('UND_ERR') ||
            ['ECONNRESET', 'EPIPE', 'ETIMEDOUT'].includes(code) ||
            error instanceof TypeError
          )
            throw new PartialError(state, written, error instanceof Error ? error.name : 'request interrupted');
          throw error;
        }
      } finally {
        await handle.close();
      }
      return { state, progressed: written > 0 };
    } finally {
      // 校验响应头后提前退出也要释放响应流，避免占住连接池中的连接。
      if (!response.body.destroyed) response.body.destroy();
    }
  }
}
