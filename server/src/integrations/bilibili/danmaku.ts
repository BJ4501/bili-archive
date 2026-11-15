import { readFile } from 'node:fs/promises';
import protobuf from 'protobufjs';
import { array, object, parseJson, text, type JsonObject } from '../../shared/json.js';
import { API, BiliResponse, endpointOf, raiseForCode, type BiliClient } from './client.js';

const root = protobuf.parse(await readFile(new URL('./protocol/dm.proto', import.meta.url), 'utf8'), {
  keepCase: true,
}).root;
const segmentType = root.lookupType('bilibili.community.service.dm.v1.DmSegMobileReply');
export class DecodeError extends Error {}
/** Reader 按消息保留未知字段，int64 转为十进制字符串，不经 Number 舍入。 */
export function decodeSegment(content: Uint8Array): JsonObject {
  try {
    const reader = protobuf.Reader.create(content);
    reader.discardUnknown = false;
    return object(segmentType.toObject(segmentType.decode(reader), { longs: String, bytes: String, defaults: true }));
  } catch (error) {
    throw new DecodeError(error instanceof Error ? error.message : 'invalid protobuf');
  }
}
export function encodeSegment(value: JsonObject): Buffer {
  return Buffer.from(segmentType.encode(segmentType.fromObject(value)).finish());
}
export function segmentFields(content: Buffer): [number, Buffer][] {
  const reader = protobuf.Reader.create(content),
    fields: [number, Buffer][] = [];
  try {
    while (reader.pos < reader.len) {
      const start = reader.pos,
        tag = reader.uint32(),
        field = tag >>> 3,
        wire = tag & 7;
      if (!field || ![0, 1, 2, 5].includes(wire)) throw new DecodeError('unsupported protobuf field');
      reader.skipType(wire);
      if (reader.pos > reader.len) throw new DecodeError('truncated field');
      fields.push([field, content.subarray(start, reader.pos)]);
    }
  } catch (error) {
    if (error instanceof DecodeError) throw error;
    throw new DecodeError(error instanceof Error ? error.message : 'invalid protobuf');
  }
  return fields;
}
export const segmentCount = (duration: number | null): number =>
  Math.max(1, Math.ceil(Math.max(0, Math.trunc(duration || 0)) / 360));

export class DanmakuApi {
  constructor(private readonly client: BiliClient) {}
  async segment(aid: bigint, cid: bigint, index: number, priority: number, signal?: AbortSignal) {
    const response = await this.client.call('GET', `${API}/x/v2/dm/wbi/web/seg.so`, {
      params: { type: 1, oid: cid, pid: aid, segment_index: index },
      priority,
      signed: true,
      signal,
    });
    return { content: response.content, ended: response.http.status === 304 };
  }
  async xml(cid: bigint, priority: number, signal?: AbortSignal): Promise<Buffer> {
    return (await this.client.call('GET', `${API}/x/v1/dm/list.so`, { params: { oid: cid }, priority, signal }))
      .content;
  }
  async historyIndex(cid: bigint, month: string, priority: number, signal?: AbortSignal): Promise<string[]> {
    return array(
      await this.client.get(`${API}/x/v2/dm/history/index`, { params: { type: 1, oid: cid, month }, priority, signal }),
    ).map((value) => text(value));
  }
  async history(cid: bigint, day: string, priority: number, signal?: AbortSignal): Promise<Buffer> {
    const url = `${API}/x/v2/dm/web/history/seg.so`;
    const response = await this.client.call('GET', url, { params: { type: 1, oid: cid, date: day }, priority, signal });
    // 历史 seg.so 的错误 JSON 可能仍声明二进制类型；字段 15 未使用，因此合法消息不以 { 开头。
    if (!response.payload && response.content[0] === 123) {
      let value;
      try {
        value = parseJson(response.content.toString('utf8'));
      } catch (error) {
        if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
      }
      if (value && typeof value === 'object' && !Array.isArray(value))
        raiseForCode(endpointOf(url), new BiliResponse(response.http, response.content, value));
    }
    return response.content;
  }
}
