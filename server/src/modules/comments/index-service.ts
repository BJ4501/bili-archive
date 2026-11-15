import { prepareCommentsSync, type ReplyItem } from './records.js';
import type { CommentsRepository } from './repository.js';

/** 离线评论导入复用正常抓取的去重、用户更新和首次内容保留规则。 */
export class CommentIndex {
  constructor(private readonly repository: CommentsRepository) {}

  restore(items: ReplyItem[], at: string): number {
    return this.repository.store(prepareCommentsSync(items, at), at).new;
  }
}
