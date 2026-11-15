import type { Folder } from '@/api/types';
import {
  ARCHIVE_STATUS_LABELS,
  CODEC_LABELS,
  INVALID_STATUSES,
  QUALITY_LABELS,
  REMOTE_STATUS_LABELS,
} from '@/shared/model/video';
import FilterSelect, { type Option } from '@/shared/ui/FilterSelect';
import { Button, Input, fieldClass } from '@/shared/ui/primitives';
import type { LibraryFilter, SortField, SortOrder } from '../model/query';

const ALL: Option = { value: '', label: '全部' };
const DURATIONS = [
  ALL,
  { value: '-300', label: '5 分钟以内' },
  { value: '300-1200', label: '5–20 分钟' },
  { value: '1200-3600', label: '20–60 分钟' },
  { value: '3600-', label: '1 小时以上' },
];
const SORTS = [
  { value: 'fav_time', label: '收藏时间' },
  { value: 'pubdate', label: '发布时间' },
  { value: 'view', label: '播放量' },
  { value: 'duration', label: '时长' },
];
const ORDERS = [
  { value: 'desc', label: '降序' },
  { value: 'asc', label: '升序' },
];
const entries = (labels: Record<string, string>): Option[] =>
  Object.entries(labels).map(([value, label]) => ({ value, label }));
const remoteOptions = [
  ALL,
  { value: 'normal', label: REMOTE_STATUS_LABELS.normal },
  { value: INVALID_STATUSES.join(','), label: '失效（全部）' },
  ...entries(REMOTE_STATUS_LABELS).filter((option) => option.value !== 'normal'),
];
const archiveOptions = [ALL, ...entries(ARCHIVE_STATUS_LABELS)];
const qualityOptions = [ALL, ...entries(QUALITY_LABELS)];
const codecOptions = [ALL, ...entries(CODEC_LABELS)];
const optionalInt = (value: string): number | null => (value ? Number(value) : null);
const splitList = (value: string): string[] => (value ? value.split(',') : []);

interface Props {
  filter: LibraryFilter;
  folders: Folder[];
  onChange: (patch: Partial<LibraryFilter>) => void;
  onReset: () => void;
}

/** 将控件值转换为局部筛选更新；URL 和页码由父页面管理。 */
export default function LibraryFilters({ filter, folders, onChange, onReset }: Props) {
  const folderOptions = [
    ALL,
    ...folders.map((folder) => ({ value: String(folder.media_id), label: folder.title || String(folder.media_id) })),
  ];
  const duration =
    filter.dur_min === null && filter.dur_max === null ? '' : `${filter.dur_min ?? ''}-${filter.dur_max ?? ''}`;

  function setDuration(value: string): void {
    // 范围的一端留空表示不限，不能把空字符串转成零秒。
    const [min = '', max = ''] = value.split('-');
    onChange({ dur_min: optionalInt(min), dur_max: optionalInt(max) });
  }

  return (
    <form
      className="filters mb-4 flex flex-wrap items-end gap-3 rounded-panel border border-border bg-surface px-4 pt-3 pb-4 [&_select]:h-8 [&_select]:rounded-button [&_select]:px-[10px] [&_select]:py-0 [&_input]:h-8 [&_input]:rounded-button [&_input]:px-[10px] [&_input]:py-0"
      onSubmit={(event) => event.preventDefault()}
    >
      <FilterSelect
        label="收藏夹"
        value={filter.folder === null ? '' : String(filter.folder)}
        options={folderOptions}
        onChange={(value) => onChange({ folder: optionalInt(value) })}
      />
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
      <FilterSelect label="时长" value={duration} options={DURATIONS} onChange={setDuration} />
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
      <FilterSelect
        label="排序"
        value={filter.sort}
        options={SORTS}
        onChange={(value) => onChange({ sort: value as SortField })}
      />
      <FilterSelect
        label="顺序"
        value={filter.order}
        options={ORDERS}
        onChange={(value) => onChange({ order: value as SortOrder })}
      />
      <Button variant="link" className="reset h-8 px-2! py-0!" onClick={onReset}>
        清除筛选
      </Button>
    </form>
  );
}
