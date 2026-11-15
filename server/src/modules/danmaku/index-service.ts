import { fromSegment, fromXml, type DanmakuSource } from './records.js';
import type { DanmakuRepository } from './repository.js';

/** 离线弹幕导入复用全局 dmid 去重；未知 cid 由重建报告列出，不创建虚构分 P。 */
export class DanmakuIndex {
  constructor(private readonly repository: DanmakuRepository) {}

  hasPage(cid: bigint): boolean {
    return this.repository.pageAid(cid) !== null;
  }

  restore(cid: bigint, content: Buffer, source: DanmakuSource, at: string): number {
    return this.repository.merge(cid, source === 'xml' ? fromXml(content) : fromSegment(content), source, at);
  }
}
