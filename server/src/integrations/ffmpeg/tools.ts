import { execFile } from 'node:child_process';
import { open, rm, stat, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { promisify } from 'node:util';
import { array, number, object, optionalObject, parseJson, text, type JsonObject } from '../../shared/json.js';
import type { TrackKind } from '../bilibili/streams.js';
import { BoxError, codecString, deriveSegmentBase } from './boxes.js';

const execute = promisify(execFile);
export class MediaToolError extends Error {}

/** 本地轨道探测结果；bandwidth 为文件大小估算的平均 bit/s，不是远端宣称的峰值码率。 */
export interface TrackInfo {
  kind: TrackKind;
  codec_name: string;
  codecid: number;
  codecs: string;
  bandwidth: number;
  duration: number;
  width: number | null;
  height: number | null;
  frame_rate: string | null;
  init_range: string;
  index_range: string;
}

/** ffprobe 的 0/0 和 0 表示未知，其余有理帧率统一为三位小数。 */
export function frameRate(rate: string | null): string | null {
  if (!rate || ['0/0', '0'].includes(rate)) return null;

  const [num, den] = rate.split('/');
  return (Number(num) / Number(den || 1)).toFixed(3);
}

/** 仅调用外部二进制，支持 AbortSignal 取消；参数按数组传递，不经过 Shell。 */
export class MediaTools {
  constructor(
    readonly ffmpeg = 'ffmpeg',
    readonly ffprobe = 'ffprobe',
  ) {}

  private async run(command: string, args: string[], signal?: AbortSignal): Promise<Buffer> {
    try {
      return (await execute(command, args, { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, signal })).stdout;
    } catch (error) {
      if (signal?.aborted) throw error;

      // 保留 stderr 尾部诊断，避免完整工具输出淹没任务错误和日志。
      const result = error as Error & { stderr?: Buffer; code?: string | number };
      throw new MediaToolError(
        `${basename(command)} exited ${result.code}: ${result.stderr?.toString('utf8').slice(-2000) ?? result.message}`,
      );
    }
  }

  async probe(path: string, signal?: AbortSignal): Promise<JsonObject> {
    return object(
      parseJson(
        (
          await this.run(this.ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path], signal)
        ).toString('utf8'),
      ),
    );
  }

  /** 优先容器时长，缺失时取各流的最长时长，空探测结果返回零供上层校验。 */
  async duration(path: string, signal?: AbortSignal): Promise<number> {
    const info = await this.probe(path, signal),
      value = optionalObject(info.format).duration;
    return value === undefined || value === null
      ? Math.max(0, ...array(info.streams).map((stream) => number(object(stream).duration)))
      : number(value);
  }

  async concat(parts: string[], out: string, signal?: AbortSignal): Promise<void> {
    const listing = out.replace(/\.[^./]+$/, '') + '.concat.txt';
    // 清单使用 concat 解复用器语法，单引号在清单内转义，不经 Shell 解释。
    await writeFile(listing, parts.map((path) => `file '${resolve(path).replaceAll("'", "'\\''")}'`).join('\n') + '\n');

    try {
      await this.run(
        this.ffmpeg,
        ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', listing, '-c', 'copy', '-f', 'mp4', out],
        signal,
      );
    } finally {
      await rm(listing, { force: true });
    }
  }

  /** 只拆分封装不转码，输出全局 sidx 供 DASH 使用；音频按两秒切片，视频按关键帧切片。 */
  async split(source: string, video: string, audio: string | null, signal?: AbortSignal): Promise<void> {
    const outputs: [string, string[], string[]][] = [[video, ['-map', '0:v:0', '-an'], []]];
    if (audio) outputs.push([audio, ['-map', '0:a:0', '-vn'], ['-frag_duration', '2000000']]);

    for (const [path, selection, extra] of outputs)
      await this.run(
        this.ffmpeg,
        [
          '-v',
          'error',
          '-y',
          '-i',
          source,
          ...selection,
          '-c',
          'copy',
          '-f',
          'mp4',
          '-movflags',
          '+frag_keyframe+empty_moov+default_base_moof+global_sidx',
          ...extra,
          path,
        ],
        signal,
      );
  }

  async hasAudio(path: string, signal?: AbortSignal): Promise<boolean> {
    return array((await this.probe(path, signal)).streams).some((stream) => object(stream).codec_type === 'audio');
  }

  /** 从探测结果和初始化段补齐轨道描述，索引结构缺失仍报错，不伪造 SegmentBase。 */
  async describe(path: string, kind: TrackKind, signal?: AbortSignal): Promise<TrackInfo> {
    const info = await this.probe(path, signal),
      stream = optionalObject(array(info.streams)[0]);
    const duration = number(optionalObject(info.format).duration),
      base = await deriveSegmentBase(path);

    const init = Buffer.alloc(Number(base.initialization.split('-')[1]) + 1),
      handle = await open(path, 'r');
    try {
      await handle.read(init, 0, init.length, 0);
    } finally {
      await handle.close();
    }

    const codec = text(stream.codec_name);
    let codecs: string;
    try {
      codecs = codecString(init, codec, text(stream.profile));
    } catch (error) {
      if (!(error instanceof BoxError)) throw error;
      // 无法拼出规范 codec 字符串时保留 ffprobe 名称，不因此丢掉已取得的媒体。
      codecs = codec;
    }

    return {
      kind,
      codec_name: codec,
      codecid: kind === 'video' ? (({ h264: 7, hevc: 12, av1: 13 } as Record<string, number>)[codec] ?? 0) : 0,
      codecs,
      bandwidth: duration ? Math.trunc(((await stat(path)).size * 8) / duration) : 0,
      duration,
      width: stream.width == null ? null : number(stream.width),
      height: stream.height == null ? null : number(stream.height),
      frame_rate: kind === 'video' ? frameRate(text(stream.avg_frame_rate)) : null,
      init_range: base.initialization,
      index_range: base.index_range,
    };
  }

  /** 导出只重封装不转码，faststart 将索引移到前部，便于浏览器渐进读取。 */
  async mux(video: string, audio: string | null, out: string, signal?: AbortSignal): Promise<void> {
    await this.run(
      this.ffmpeg,
      [
        '-v',
        'error',
        '-y',
        '-i',
        video,
        ...(audio ? ['-i', audio] : []),
        '-map',
        '0:v:0',
        ...(audio ? ['-map', '1:a:0'] : []),
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        '-f',
        'mp4',
        out,
      ],
      signal,
    );
  }

  /** 高度按宽高比计算并取偶数，封面导出单帧 JPEG。 */
  async scaleJpeg(source: string, width: number, out: string, signal?: AbortSignal): Promise<void> {
    await this.run(
      this.ffmpeg,
      [
        '-v',
        'error',
        '-y',
        '-i',
        source,
        '-vf',
        `scale=${width}:-2`,
        '-frames:v',
        '1',
        '-f',
        'image2',
        '-c:v',
        'mjpeg',
        '-q:v',
        '3',
        out,
      ],
      signal,
    );
  }
}
