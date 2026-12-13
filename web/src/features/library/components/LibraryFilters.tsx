import { durationValue, durations } from '../model/conditions';
import { toLocalInput } from '@/shared/lib/format';
import type { Folder, VideoSubscription } from '@/api/types';
import {
  ARCHIVE_STATUS_LABELS,
  CODEC_LABELS,
  INVALID_STATUSES,
  QUALITY_LABELS,
  REMOTE_STATUS_LABELS,
} from '@/shared/model/video';
import FilterSelect, { type Option } from '@/shared/ui/FilterSelect';
import { Button, Input, fieldClass } from '@/shared/ui/primitives';
import type { LibraryFilter } from '../model/query';

const ALL: Option = { value: '', label: '全部' };
const entries = (labels: Record<string, string>): Option[] =>
  Object.entries(labels).map(([value, label]) => ({ value, label }));
const remoteOptions = [
  ALL,
  { value: 'normal', label: REMOTE_STATUS_LABELS.normal },
  { value: INVALID_STATUSES.join(','), label: '失效（全部）' },
  ...entries(REMOTE_STATUS_LABELS).filter((option) => option.value !== 'normal'),
];
const archiveOptions = [ALL, { value: 'pending,partial', label: '待归档' }, ...entries(ARCHIVE_STATUS_LABELS)];
const qualityOptions = [ALL, ...entries(QUALITY_LABELS)];
const codecOptions = [ALL, ...entries(CODEC_LABELS)];
const optionalInt = (value: string): number | null => (value ? Number(value) : null);
const splitList = (value: string): string[] => (value ? value.split(',') : []);

interface Props {
  filter: LibraryFilter;
  folders: Folder[];
  subscriptions: VideoSubscription[];
  onChange: (patch: Partial<LibraryFilter>) => void;
  onReset: () => void;
}

/** 将控件值转换为局部筛选更新；URL 和页码由父页面管理。 */
export default function LibraryFilters({ filter, folders, subscriptions, onChange, onReset }: Props) {
  const folderOptions = [
    ALL,
    ...folders.map((folder) => ({ value: String(folder.media_id), label: folder.title || String(folder.media_id) })),
  ];
  const subscriptionOptions = [ALL, ...subscriptions.map((item) => ({ value: String(item.id), label: item.title }))];
  const duration = durationValue(filter);
  function preset(days: number) {
    const today = new Date();
    const start = new Date(today);
    start.setDate(start.getDate() - days + 1);
    onChange({
      fav_from: toLocalInput(start.toISOString()).slice(0, 10),
      fav_to: toLocalInput(today.toISOString()).slice(0, 10),
    });
  }
  function setDuration(value: string): void {
    // 范围的一端留空表示不限，不能把空字符串转成零秒。
    const [min = '', max = ''] = value.split('-');
    onChange({ dur_min: optionalInt(min), dur_max: optionalInt(max) });
  }

  return (
    <form className="lib-form" onSubmit={(event) => event.preventDefault()}>
      <fieldset>
        <legend>来源与状态</legend>
        <FilterSelect
          label="收藏夹"
          value={filter.folder === null ? '' : String(filter.folder)}
          options={folderOptions}
          onChange={(value) => onChange({ folder: optionalInt(value) })}
        />
        {(subscriptions.length > 0 || filter.subscription !== null) && (
          <FilterSelect
            label="订阅"
            value={filter.subscription === null ? '' : String(filter.subscription)}
            options={subscriptionOptions}
            onChange={(value) => onChange({ subscription: optionalInt(value) })}
          />
        )}
        <FilterSelect
          label="B 站状态"
          value={filter.remote_status.join(',')}
          options={remoteOptions}
          onChange={(value) => onChange({ remote_status: splitList(value) })}
        />
        <FilterSelect
          label="归档状态"
          value={filter.archive_status.join(',')}
          options={archiveOptions}
          onChange={(value) => onChange({ archive_status: splitList(value) })}
        />
      </fieldset>
      <fieldset>
        <legend>媒体规格</legend>
        <FilterSelect
          label="清晰度"
          value={filter.qn === null ? '' : String(filter.qn)}
          options={qualityOptions}
          onChange={(value) => onChange({ qn: optionalInt(value) })}
        />
        <FilterSelect
          label="编码"
          value={filter.codec}
          options={codecOptions}
          onChange={(codec) => onChange({ codec })}
        />
        <FilterSelect label="时长" value={duration} options={[ALL, ...durations]} onChange={setDuration} />
      </fieldset>
      <fieldset>
        <legend>收藏时间</legend>
        <div className="lib-presets">
          {[1, 7, 30].map((n) => (
            <button key={n} type="button" onClick={() => preset(n)}>
              {n === 1 ? '今天' : '近 ' + n + ' 天'}
            </button>
          ))}
        </div>
        <label className={fieldClass}>
          <span>收藏起</span>
          <Input
            type="date"
            value={filter.fav_from}
            max={filter.fav_to || undefined}
            onChange={(event) => onChange({ fav_from: event.currentTarget.value })}
          />
        </label>
        <label className={fieldClass}>
          <span>收藏止</span>
          <Input
            type="date"
            value={filter.fav_to}
            min={filter.fav_from || undefined}
            onChange={(event) => onChange({ fav_to: event.currentTarget.value })}
          />
        </label>
      </fieldset>
      {filter.fav_to && filter.fav_from > filter.fav_to && (
        <p role="alert" className="text-danger">
          收藏起始日期不能晚于结束日期
        </p>
      )}
      <Button variant="link" className="reset h-8 px-2! py-0!" onClick={onReset}>
        清除筛选
      </Button>
    </form>
  );
}
