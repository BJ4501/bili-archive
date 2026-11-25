import type { AssExportRequest, MediaTrack, PageInfo } from '@/api/types';
import type { DanmakuSettings } from './settings';

const FALLBACK = { width: 1920, height: 1080 };

const sized = (track: MediaTrack): track is MediaTrack & { width: number; height: number } =>
  track.kind === 'video' && !!track.width && !!track.height;

/** 优先主视频轨，其次最高分辨率轨；均缺尺寸时按 1080p 生成。 */
export function assResolution(tracks: MediaTrack[]): { width: number; height: number } {
  const videos = tracks.filter(sized);
  const chosen =
    videos.find((track) => track.is_primary) ?? videos.toSorted((a, b) => b.width * b.height - a.width * a.height)[0];

  return chosen ? { width: chosen.width, height: chosen.height } : FALLBACK;
}

/** 将网页弹幕偏好转为导出参数，使 ASS 与播放器保留相同的弹幕。 */
export function assRequest(settings: DanmakuSettings, page: PageInfo): AssExportRequest {
  return {
    ...assResolution(page.media_tracks),
    opacity: settings.opacity,
    area: settings.area,
    font_scale: settings.fontScale,
    density: settings.density,
    scroll: settings.showScroll,
    top: settings.showTop,
    bottom: settings.showBottom,
    blocked: settings.blocked,
  };
}

// 替换 Windows 与类 Unix 文件系统共同禁止或易出错的字符。
const UNSAFE = /[\\/:*?"<>|\p{Cc}]+/gu;

/** 文件名使用「标题_P分P号」，非法字符替换为下划线并限制长度。 */
export function assFilename(title: string, page: Pick<PageInfo, 'page_no' | 'cid'>): string {
  const base = [...title.replace(UNSAFE, '_').trim().replace(/^\.+/, '')].slice(0, 80).join('') || page.cid;
  return `${base}_P${page.page_no}.ass`;
}
