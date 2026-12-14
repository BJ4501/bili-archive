import {
  Fragment,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import { MediaPlayer, type MediaInfo, type MediaPlayerClass, type QualityChangeRenderedEvent } from 'dashjs';
import { exportAss, exportUrl, listSubtitles, manifestUrl } from '@/api/player';
import type { PageInfo, Subtitle } from '@/api/types';
import { useAction } from '@/shared/hooks/useAction';
import { formatDuration } from '@/shared/lib/format';
import type { PageGroup } from '../model/pages';
import { SEEK_STEP, VOLUME_STEP, clampVolume, keyAction, type PlayerAction } from './model/keys';
import { defaultQuality, pageVersions, qualityOptions, versionLabel } from './model/tracks';
import { useDanmakuSettings } from './hooks/useDanmakuSettings';
import { assFilename, assRequest } from './model/danmaku/export';
import DanmakuLayer from './DanmakuLayer';
import DanmakuSettingsPanel from './DanmakuSettingsPanel';
import Icon from '@/shared/ui/Icon';
import './player.css';

/** 供父页面在媒体元数据就绪后消费 URL 中的跳转时间。 */
export interface VideoPlayerHandle {
  seekTo: (seconds: number) => boolean;
}

interface Props {
  page: PageInfo;
  /** 视频标题，用于导出文件命名。 */
  title: string;
  group: PageGroup;
  onVersion: (cid: string) => void;
  onLoaded: () => void;
  mini?: boolean;
  continuous: boolean;
  autoStart: boolean;
  onNext?: () => void;
  onMini: () => void;
  ref?: Ref<VideoPlayerHandle>;
}

const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2];
const supports = (mime: string): boolean => typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(mime);

/**
 * 播放单个 cid 的本地 DASH 轨道，父页面通过 key 在切换版本时重建组件。
 * 媒体实例和全局监听随 effect 清理；不支持的编码保留 MP4 下载入口。
 */
export default function VideoPlayer({
  page,
  title,
  group,
  onVersion,
  onLoaded,
  onNext,
  onMini,
  continuous,
  autoStart,
  mini = false,
  ref,
}: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const player = useRef<MediaPlayerClass | null>(null);
  const selected = useRef<string | null>(null);

  // 请求切换的轨道与实际渲染轨道可能暂时不同，编码信息以渲染事件为准。
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [renderedId, setRenderedId] = useState<string | null>(null);
  const [subtitles, setSubtitles] = useState<Subtitle[]>([]);
  const [subtitleLang, setSubtitleLang] = useState('');
  const [state, setState] = useState({
    paused: true,
    currentTime: 0,
    duration: page.duration ?? 0,
    volume: 1,
    muted: false,
    rate: 1,
  });
  const [fullscreen, setFullscreen] = useState(false);
  const [panel, setPanel] = useState<'dm' | 'options' | null>(null);
  const [wide, setWide] = useState(false);
  const [idle, setIdle] = useState(false);
  const [preview, setPreview] = useState<number | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const startOnce = useRef(autoStart);
  const wake = useCallback(() => {
    setIdle(false);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setIdle(true), 2600);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!panel && !wide) return;
    const dismiss = (e: PointerEvent) => {
      if (e.target instanceof Element && !e.target.closest('.player-popover,[data-popup],video')) setPanel(null);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (panel) setPanel(null);
      else setWide(false);
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', escape);
    };
  }, [wide, panel]);
  const [error, setError] = useState<string | null>(null);
  const [danmaku, setDanmaku] = useDanmakuSettings();
  const assExport = useAction();

  // 接口需要请求体，无法直接用 <a download>；取回 Blob 后再交给浏览器保存。
  const downloadAss = () =>
    assExport.run(async () => {
      const url = URL.createObjectURL(await exportAss(page.cid, assRequest(danmaku, page)));
      const link = document.createElement('a');
      link.href = url;
      link.download = assFilename(title, page);
      link.click();
      // 部分浏览器在 click 返回后才开始读取地址，延迟释放。
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });

  const options = useMemo(() => qualityOptions(page.media_tracks, supports), [page.media_tracks]);
  const initial = defaultQuality(options)?.id ?? null;
  const playable = initial !== null;
  const unsupported = options.filter((option) => !option.supported);
  const versions = pageVersions(group);
  const rendered = options.find((option) => option.id === renderedId);
  const track = page.media_tracks.find((item) => String(item.id) === renderedId);
  const size = track?.width && track.height ? ` · ${track.width}×${track.height}` : '';
  const renderedInfo = rendered ? `${rendered.label}${rendered.codecs ? ` · ${rendered.codecs}` : ''}${size}` : '';
  const pipSupported = typeof document !== 'undefined' && document.pictureInPictureEnabled;

  const initializePlayer = useEffectEvent(() => {
    if (!video || !initial) return;

    const instance = MediaPlayer().create();
    player.current = instance;
    selected.current = initial;
    setSelectedId(initial);
    setError(null);

    // 由用户选择归档轨道，禁用自动码率切换，避免 dash.js 覆盖手动选择。
    instance.updateSettings({
      debug: { logLevel: 2 },
      streaming: { abr: { autoSwitchBitrate: { video: false, audio: false } } },
    });

    instance.on(MediaPlayer.events.STREAM_INITIALIZED, () => {
      if (player.current === instance && selected.current)
        instance.setRepresentationForTypeById('video', selected.current, true);
    });
    instance.on(MediaPlayer.events.QUALITY_CHANGE_RENDERED, (event: QualityChangeRenderedEvent) => {
      if (player.current === instance && event.mediaType === 'video') setRenderedId(event.newRepresentation.id);
    });
    instance.on(MediaPlayer.events.ERROR, () => {
      if (player.current === instance) setError('播放出错，可尝试切换清晰度或下载 MP4');
    });

    // 先按 representation ID 定位媒体轨道，避免初始化时落到其他编码。
    instance.setCustomInitialTrackSelectionFunction((tracks: MediaInfo[]) => {
      const wanted = tracks.find((item) => item.bitrateList.some((bitrate) => bitrate.id === selected.current));
      return wanted ? [wanted] : tracks;
    });
    instance.initialize(video, manifestUrl(page.cid), startOnce.current, 0);
    startOnce.current = false;

    return () => {
      player.current = null;
      video.pause();
      if (document.pictureInPictureElement === video) void document.exitPictureInPicture().catch(() => {});
      instance.destroy();
    };
  });

  useEffect(() => {
    if (video && playable) return initializePlayer();
  }, [video, page.cid, playable]);

  useEffect(() => {
    const controller = new AbortController();
    void listSubtitles(page.cid, controller.signal)
      .then((items) => {
        if (controller.signal.aborted) return;
        setSubtitles(items);
        setSubtitleLang(items[0]?.lang ?? '');
      })
      .catch(() => {
        // 字幕加载失败不阻断视频播放，只移除不可用的字幕选项。
        if (!controller.signal.aborted) setSubtitles([]);
      });

    return () => controller.abort();
  }, [page.cid]);

  const togglePlay = useCallback(() => {
    if (!video) return;

    if (video.paused) void video.play().catch(() => {});
    else video.pause();
  }, [video]);

  const seekTo = useCallback(
    (seconds: number) => {
      if (!video || video.readyState === 0) return false;
      // 时长尚未就绪时保留请求位置，不能将所有跳转都限制为零。
      video.currentTime = Math.min(Math.max(0, seconds), state.duration || seconds);
      return true;
    },
    [video, state.duration],
  );
  useImperativeHandle(ref, () => ({ seekTo }), [seekTo]);

  const setVolume = useCallback(
    (value: number) => {
      if (!video) return;

      video.volume = clampVolume(value);
      video.muted = false;
    },
    [video],
  );

  const toggleFullscreen = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void container.current?.requestFullscreen().catch(() => {});
  }, []);

  useEffect(() => {
    function onFullscreenChange(): void {
      setFullscreen(document.fullscreenElement === container.current);
    }

    document.addEventListener('fullscreenchange', onFullscreenChange);

    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!video || mini) return;

    const actions: Record<PlayerAction, () => void> = {
      'toggle-play': togglePlay,
      'seek-back': () => seekTo(video.currentTime - SEEK_STEP),
      'seek-forward': () => seekTo(video.currentTime + SEEK_STEP),
      'volume-up': () => setVolume(video.volume + VOLUME_STEP),
      'volume-down': () => setVolume(video.volume - VOLUME_STEP),
      fullscreen: toggleFullscreen,
      'toggle-danmaku': () => setDanmaku((current) => ({ ...current, enabled: !current.enabled })),
    };

    function onKey(event: KeyboardEvent): void {
      if (event.defaultPrevented || document.querySelector('dialog[open]')) return;

      const action = keyAction(event, event.target instanceof HTMLElement ? event.target : null);
      if (!action) return;

      event.preventDefault();
      actions[action]();
    }

    window.addEventListener('keydown', onKey);

    return () => window.removeEventListener('keydown', onKey);
  }, [video, mini, togglePlay, seekTo, setVolume, toggleFullscreen, setDanmaku]);

  useEffect(() => {
    if (mini) {
      setWide(false);
      setPanel(null);
    }
    if (mini && fullscreen) void document.exitFullscreen().catch(() => {});
  }, [mini, fullscreen]);

  // 原生字幕状态不由 React 控制，轨道加载后也需重新应用当前语言选择。
  const applySubtitle = useCallback(() => {
    if (!video) return;

    for (const track of Array.from(video.textTracks)) {
      track.mode = track.kind === 'subtitles' && track.language === subtitleLang ? 'showing' : 'disabled';
    }
  }, [video, subtitleLang]);
  useEffect(applySubtitle, [applySubtitle, subtitles]);

  function syncState(): void {
    if (!video) return;

    setState((previous) => ({
      paused: video.paused,
      currentTime: video.currentTime,
      duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : previous.duration,
      volume: video.volume,
      muted: video.muted,
      rate: video.playbackRate,
    }));
  }

  function refreshRendered(): void {
    const representation = player.current?.getCurrentRepresentationForType('video');
    if (representation) setRenderedId(representation.id);
  }

  function selectQuality(id: string): void {
    const option = options.find((item) => item.id === id);
    const instance = player.current;
    if (!option?.supported || !video || !instance) return;

    const current = options.find((item) => item.id === selected.current);
    selected.current = id;
    setSelectedId(id);

    // 即时切轨仅用于同编码的播放中状态；其余重挂清单并恢复进度和播放状态。
    if (current?.family === option.family && !video.paused) instance.setRepresentationForTypeById('video', id, true);
    else {
      setError(null);
      instance.setAutoPlay(!video.paused);
      instance.attachSource(manifestUrl(page.cid), video.currentTime);
    }
  }

  async function togglePip(): Promise<void> {
    if (!video) return;

    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await video.requestPictureInPicture();
    } catch {
      setError('无法进入画中画');
    }
  }

  return (
    <section className="player-wrap flex flex-col gap-2" aria-label="播放器">
      {playable ? (
        <div
          ref={container}
          className={`player relative bg-black shadow-panel ${fullscreen ? 'fullscreen rounded-none' : 'rounded-panel'}`}
          data-wide={wide && !mini}
          data-idle={!mini && !state.paused && idle && !panel}
          onPointerMove={wake}
          onPointerDown={wake}
          onKeyDown={wake}
          data-rendered={renderedId ?? ''}
        >
          <video
            ref={setVideo}
            className={`player-video block w-full bg-black ${fullscreen ? 'h-[calc(100vh-2.75rem)] max-h-none' : 'aspect-video max-h-[70vh]'}`}
            playsInline
            preload="auto"
            onClick={() => {
              if (panel) setPanel(null);
              else togglePlay();
            }}
            onPlay={() => {
              syncState();
              wake();
            }}
            onEnded={() => {
              if (continuous) onNext?.();
            }}
            onPause={syncState}
            onTimeUpdate={syncState}
            onDurationChange={syncState}
            onVolumeChange={syncState}
            onRateChange={syncState}
            onLoadedMetadata={() => {
              applySubtitle();
              onLoaded();
            }}
            onLoadedData={refreshRendered}
            onResize={refreshRendered}
          >
            {subtitles.map((subtitle) => (
              <track
                key={subtitle.lang}
                kind="subtitles"
                srcLang={subtitle.lang}
                label={subtitle.lang}
                src={subtitle.url}
                onLoad={applySubtitle}
              />
            ))}
          </video>
          <DanmakuLayer cid={page.cid} duration={page.duration ?? state.duration} video={video} settings={danmaku} />
          <div className="player-toolbar">
            <div className="time-rail">
              <input
                className="player-seek"
                style={{
                  backgroundSize: (state.duration ? (state.currentTime / state.duration) * 100 : 0) + '% 4px,100% 4px',
                }}
                onPointerMove={(e) => {
                  const box = e.currentTarget.getBoundingClientRect();
                  setPreview(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)));
                }}
                onPointerLeave={() => setPreview(null)}
                type="range"
                aria-label="进度"
                min={0}
                max={state.duration || 0}
                step={0.1}
                value={state.currentTime}
                onChange={(event) => seekTo(event.currentTarget.valueAsNumber)}
              />
              {preview !== null && (
                <output style={{ left: 'clamp(26px,' + preview * 100 + '%,100% - 26px)' }}>
                  {formatDuration(preview * state.duration)}
                </output>
              )}
            </div>
            <div className="player-controls flex items-center text-[13px]">
              <button type="button" aria-label={state.paused ? '播放' : '暂停'} onClick={togglePlay}>
                <Icon name={state.paused ? 'play' : 'pause'} />
              </button>
              {onNext && (
                <button type="button" className="next-part" title="下一集" aria-label="下一集" onClick={onNext}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M5 5v14l11-7zM17 5h2v14h-2z" />
                  </svg>
                </button>
              )}
              <span className="player-time text-sm text-white/75 tabular-nums">
                {formatDuration(state.currentTime)} / {formatDuration(state.duration)}
              </span>
              <button
                type="button"
                className="sound"
                aria-label={state.muted ? '取消静音' : '静音'}
                onClick={() => {
                  if (video) video.muted = !video.muted;
                }}
              >
                <Icon name={state.muted ? 'muted' : 'volume'} />
              </button>
              <div className="player-options contents">
                <input
                  className="player-volume w-20"
                  type="range"
                  aria-label="音量"
                  min={0}
                  max={1}
                  step={0.05}
                  value={state.muted ? 0 : state.volume}
                  onChange={(event) => setVolume(event.currentTarget.valueAsNumber)}
                />
                <span className="player-space" />
                <select
                  className="rates"
                  aria-label="倍速"
                  value={state.rate}
                  onChange={(event) => {
                    if (!video) return;
                    video.defaultPlaybackRate = Number(event.currentTarget.value);
                    video.playbackRate = Number(event.currentTarget.value);
                    syncState();
                  }}
                >
                  {RATES.map((rate) => (
                    <option key={rate} value={rate}>
                      {rate}×
                    </option>
                  ))}
                </select>
                <select
                  className="qualities"
                  aria-label="清晰度"
                  value={selectedId ?? ''}
                  onChange={(event) => selectQuality(event.currentTarget.value)}
                >
                  {options.map((option) => (
                    <option key={option.id} value={option.id} disabled={!option.supported}>
                      {option.label}
                      {option.supported ? '' : '（不支持）'}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  aria-pressed={danmaku.enabled}
                  onClick={() => setDanmaku((current) => ({ ...current, enabled: !current.enabled }))}
                >
                  弹幕
                </button>
                <button
                  className="dm-options"
                  data-popup
                  aria-expanded={panel === 'dm'}
                  aria-label="弹幕设置"
                  title="弹幕设置"
                  onClick={() => setPanel(panel === 'dm' ? null : 'dm')}
                >
                  <Icon name="settings" />
                </button>
                <button
                  data-popup
                  aria-label="播放器设置"
                  title="播放器设置"
                  aria-expanded={panel === 'options'}
                  onClick={() => setPanel(panel === 'options' ? null : 'options')}
                >
                  <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="1.7">
                    <path d="M9 5 10 2h4l1 3 2 1 3-.5 2 4-2 2v2l2 2-2 4-3-.5-2 1-1 2h-4l-1-2-2-1-3 .5-2-4 2-2v-2l-2-2 2-4L7 6Z" />
                    <circle cx="12" cy="12" r="3.5" />
                  </svg>
                </button>
                {!fullscreen && (
                  <button
                    className="wide-button"
                    title={wide ? '退出网页全屏' : '网页全屏'}
                    aria-label={wide ? '退出网页全屏' : '网页全屏'}
                    onClick={() => setWide(!wide)}
                  >
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <rect x="2" y="4" width="20" height="16" rx="2" />
                      <path d="M2 9h20" />
                    </svg>
                  </button>
                )}
                <button
                  type="button"
                  aria-label={fullscreen ? '退出全屏' : '全屏'}
                  title={fullscreen ? '退出全屏' : '全屏'}
                  onClick={toggleFullscreen}
                >
                  <Icon name={fullscreen ? 'restore' : 'fullscreen'} />
                </button>
              </div>
            </div>
            {panel && !mini && (
              <button data-popup aria-label="收起面板" className="player-shade" onClick={() => setPanel(null)} />
            )}
            {!mini && (
              <div hidden={!panel} className="player-popover">
                <header>
                  {panel === 'dm' ? '弹幕设置' : '播放设置'}
                  <button title="关闭" aria-label="关闭设置" onClick={() => setPanel(null)}>
                    <Icon name="close" />
                  </button>
                </header>
                {panel === 'dm' ? (
                  <DanmakuSettingsPanel
                    settings={danmaku}
                    onChange={(patch) => setDanmaku((current) => ({ ...current, ...patch }))}
                    onExport={() => void downloadAss()}
                    exporting={assExport.busy}
                    exportError={assExport.failure}
                  />
                ) : (
                  <div className="play-options">
                    <label className="compact-volume">
                      音量
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={state.muted ? 0 : state.volume}
                        onChange={(event) => setVolume(event.currentTarget.valueAsNumber)}
                      />
                    </label>
                    {subtitles.length > 0 && (
                      <label>
                        字幕
                        <select
                          aria-label="字幕"
                          value={subtitleLang}
                          onChange={(event) => setSubtitleLang(event.currentTarget.value)}
                        >
                          <option value="">字幕关闭</option>
                          {subtitles.map((subtitle) => (
                            <option key={subtitle.lang} value={subtitle.lang}>
                              {subtitle.lang === 'zh-CN' ? '简体中文' : subtitle.lang}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {versions.length > 1 && (
                      <label>
                        视频版本
                        <select
                          aria-label="版本"
                          value={page.cid}
                          onChange={(event) => onVersion(event.currentTarget.value)}
                        >
                          {versions.map((version) => (
                            <option key={version.cid} value={version.cid}>
                              {versionLabel(version, group)}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    <button className="compact-dm" onClick={() => setPanel('dm')}>
                      弹幕设置
                    </button>
                    {pipSupported && <button onClick={togglePip}>画中画</button>}
                    <button onClick={onMini}>小窗播放</button>
                    {playable && (
                      <p className="player-info text-sm text-weak">
                        <span>当前编码：{renderedInfo || '加载中…'}</span>
                        {unsupported.map((option) => (
                          <Fragment key={option.id}>
                            {' '}
                            · {option.label} 浏览器不支持，
                            <a href={exportUrl(page.cid, option.qn)} download>
                              下载 MP4
                            </a>
                          </Fragment>
                        ))}
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        <p className="watch-empty" role="alert">
          {options.length ? (
            <>
              浏览器不支持该分 P 的视频编码（{options.map((option) => option.codecs).join('、')}），可{' '}
              <a href={exportUrl(page.cid)} download>
                下载 MP4
              </a>
            </>
          ) : (
            '该分 P 尚未下载'
          )}
        </p>
      )}

      {error && (
        <p className="notice error my-[7px] text-danger" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
