import type { AdminFolder } from '@/api/admin';
import { formatDateTime, localToIso, toLocalInput } from '@/shared/lib/format';

/** 显式覆盖为不限制时存 epoch 0，以区分 NULL（跟随全局）。 */
export const UNBOUNDED_SINCE = '1970-01-01T00:00:00Z';

export type SinceMode = 'inherit' | 'custom' | 'unbounded';

export interface SinceDraft {
  mode: SinceMode;
  custom: string;
}

export function isUnboundedSince(value: string | null | undefined): boolean {
  if (!value) return true;
  const ms = Date.parse(value);
  return Number.isNaN(ms) || ms <= 0;
}

/** 预填一个月前的本地时间字符串，供开启同步弹窗使用。 */
export function oneMonthAgoLocal(now: Date = new Date()): string {
  const target = new Date(now.getTime());
  target.setMonth(target.getMonth() - 1);
  return toLocalInput(target);
}

/** 根据用途与当前配置生成弹窗初始选项；开启同步时若全局未设限则默认选中自定义（一个月前）。 */
export function initialSinceDraft(
  folder: Pick<AdminFolder, 'since'> | null,
  globalSince: string | null,
  purpose: 'enable' | 'edit',
  now: Date = new Date(),
): SinceDraft {
  const fallback = oneMonthAgoLocal(now);
  if (folder && folder.since !== null) {
    return isUnboundedSince(folder.since)
      ? { mode: 'unbounded', custom: fallback }
      : { mode: 'custom', custom: toLocalInput(folder.since) || fallback };
  }
  if (purpose === 'edit') return { mode: 'inherit', custom: fallback };
  return {
    mode: isUnboundedSince(globalSince) ? 'custom' : 'inherit',
    custom: fallback,
  };
}

/** 转为接口提交值：null 表示跟随全局，UNBOUNDED_SINCE 表示本收藏夹不限制。 */
export function resolveSince(draft: SinceDraft): { ok: true; value: string | null } | { ok: false; error: string } {
  if (draft.mode === 'inherit') return { ok: true, value: null };
  if (draft.mode === 'unbounded') return { ok: true, value: UNBOUNDED_SINCE };

  const iso = localToIso(draft.custom);
  return iso ? { ok: true, value: iso } : { ok: false, error: '请选择起始时间' };
}

/** 计算草稿对应的生效起点，用于预览范围变化提示；null 表示不限制。 */
export function effectiveSinceForDraft(draft: SinceDraft, globalSince: string | null): string | null {
  if (draft.mode === 'unbounded') return null;
  if (draft.mode === 'inherit') return isUnboundedSince(globalSince) ? null : globalSince;
  const iso = localToIso(draft.custom);
  return iso && !isUnboundedSince(iso) ? iso : null;
}

/** 调整范围时的提示：前移提示将补录的区间，后移提示不删除已有内容。 */
export function describeScopeChange(currentEffective: string | null, nextEffective: string | null): string | null {
  const currentMs = isUnboundedSince(currentEffective) ? 0 : Date.parse(currentEffective!);
  const nextMs = isUnboundedSince(nextEffective) ? 0 : Date.parse(nextEffective!);
  if (nextMs < currentMs) {
    return nextEffective === null
      ? `将补充归档 ${formatDateTime(currentEffective)} 之前收藏的视频。`
      : `将补充归档 ${formatDateTime(nextEffective)} 至 ${formatDateTime(currentEffective)} 之间收藏的视频。`;
  }
  if (nextMs > currentMs) return '缩小范围后，已归档和已排队的视频不会删除或取消。';
  return null;
}

export function formatGlobalSince(globalSince: string | null): string {
  return isUnboundedSince(globalSince) ? '不限制' : `${formatDateTime(globalSince)} 之后`;
}

export function formatFolderScope(folder: Pick<AdminFolder, 'since' | 'effective_since'>): string {
  const suffix = folder.since === null ? '（跟随全局）' : '';
  if (isUnboundedSince(folder.effective_since)) return `不限制${suffix}`;
  return `${formatDateTime(folder.effective_since)} 之后收藏${suffix}`;
}

export const folderName = (folder: AdminFolder) => folder.title || String(folder.media_id);

/** 只从 B 站收藏夹链接解析列表编号，不把空间 UID 当作收藏夹 ID。 */
export function parseFolderId(input: string): number | null {
  let value = input.trim();
  if (!/^\d+$/.test(value)) {
    try {
      const url = new URL(value);
      if (!['https:', 'http:'].includes(url.protocol) || !/(^|\.)bilibili\.com$/.test(url.hostname)) return null;
      const pathId = url.pathname.match(/^\/(?:medialist\/detail\/ml|list\/ml|favlist\/)(\d+)\/?$/)?.[1];
      value = pathId ?? url.searchParams.get('fid') ?? url.searchParams.get('media_id') ?? '';
    } catch {
      return null;
    }
  }
  return /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : null;
}

export function scopeChanged(current: SinceDraft, next: SinceDraft) {
  return current.mode !== next.mode || (next.mode === 'custom' && current.custom !== next.custom);
}
