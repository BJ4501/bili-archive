import { useRef, useState, type ComponentProps } from 'react';
import { getThemePreference, setThemePreference } from '@/app/theme';
import { getStats } from '@/api/admin';
import { useResource } from '@/shared/hooks/useResource';
import { formatBytes } from '@/shared/lib/format';
import Icon from '@/shared/ui/Icon';
import { Button, Input, Select } from '@/shared/ui/primitives';
import {
  CODECS,
  QUALITY_CAPS,
  qualityPolicyLabel,
  durationSeconds,
  type SettingField,
  type FormValue,
} from '../model/settings';

export function SettingsSelect({ className = '', ...props }: ComponentProps<'select'>) {
  return (
    <span className={'st-select ' + className}>
      <Select {...props} />
      <Icon name="down" />
    </span>
  );
}

const themes = [
  ['system', '跟随系统'],
  ['light', '浅色'],
  ['dark', '深色'],
] as const;

export function Appearance() {
  const [theme, setTheme] = useState(getThemePreference);
  const [failed, setFailed] = useState(false);
  return (
    <fieldset className="st-appearance">
      <legend>显示模式</legend>
      <p>切换后立即生效，仅保存在当前浏览器。</p>
      <div>
        {themes.map(([id, name]) => (
          <label key={id}>
            <span className={'st-preview ' + id} aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            <span>
              <input
                type="radio"
                name="appearance"
                value={id}
                checked={theme === id}
                onChange={() => {
                  setTheme(id);
                  setFailed(!setThemePreference(id));
                }}
              />
              {name}
            </span>
          </label>
        ))}
      </div>
      {failed && <p role="alert">已切换主题，但无法保存到当前浏览器。</p>}
    </fieldset>
  );
}

export function DiskUsage() {
  const { data, loading } = useResource(getStats);
  const disk = data?.storage.disk;
  if (!disk?.total || disk.free == null) return <p>{loading ? '正在读取磁盘用量…' : '暂时无法获取磁盘用量'}</p>;
  const used = disk.total - disk.free;
  return (
    <div className="st-disk">
      <div>
        <strong>可用 {formatBytes(disk.free)}</strong>
        <span>
          已用 {Math.round((used / disk.total) * 100)}% · 共 {formatBytes(disk.total)}
        </span>
      </div>
      <progress aria-label="磁盘已用空间" max={disk.total} value={used} />
      <p>
        {disk.low && <strong className="text-danger">当前磁盘空间不足。 </strong>}
        剩余空间低于任一阈值时，暂停常规下载（P1）并告警。
      </p>
    </div>
  );
}

export function RefreshSchedule() {
  return (
    <div className="st-schedule">
      <table>
        <caption>自动刷新周期</caption>
        <thead>
          <tr>
            <th>距今时间</th>
            <th>弹幕</th>
            <th>评论</th>
          </tr>
        </thead>
        <tbody>
          {[
            ['不足 7 天', '每天', '每天'],
            ['7–29 天', '每 3 天', '每周'],
            ['30–364 天', '每 14 天', '每 30 天'],
            ['365 天起', '每 60 天', '每 90 天'],
          ].map(([age, dm, comment]) => (
            <tr key={age}>
              <td>{age}</td>
              <td>{dm}</td>
              <td>{comment}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>从发布和最近收藏中较晚的时间算起。视频删除或不可见后停止刷新。</p>
    </div>
  );
}

type TextProps = { value: string; change: (value: string) => void };
function CodecOrder({ value, change }: TextProps) {
  const items = value.split(',').filter(Boolean);
  const dragged = useRef<number | null>(null);
  function move(from: number, to: number) {
    const next = items.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    change(next.join(','));
  }
  return (
    <div className="st-codecs">
      {items.map((item, index) => {
        const name = item.toUpperCase();
        return (
          <div
            key={item + index}
            draggable
            onDragStart={(event) => {
              dragged.current = index;
              event.dataTransfer.setData('text/plain', name);
            }}
            onDragEnd={() => {
              dragged.current = null;
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (dragged.current !== null) move(dragged.current, index);
            }}
          >
            <Icon name="menu" />
            <strong>
              {index + 1}. {name}
            </strong>
            <Button variant="link" aria-label={'上移 ' + name} disabled={!index} onClick={() => move(index, index - 1)}>
              <Icon className="rotate-180" name="down" />
            </Button>
            <Button
              variant="link"
              aria-label={'下移 ' + name}
              disabled={index === items.length - 1}
              onClick={() => move(index, index + 1)}
            >
              <Icon name="down" />
            </Button>
            <Button
              variant="link"
              aria-label={'移除 ' + name}
              disabled={items.length === 1}
              onClick={() => change(items.filter((_, i) => i !== index).join(','))}
            >
              <Icon name="close" />
            </Button>
          </div>
        );
      })}
      {CODECS.filter((item) => !items.includes(item)).map((item) => (
        <Button key={item} onClick={() => change([...items, item].join(','))}>
          <Icon name="plus" />
          {item.toUpperCase()}
        </Button>
      ))}
    </div>
  );
}

function QuietHours({ value, change }: TextProps) {
  const windows = value ? value.split(',') : [];
  return (
    <div className="st-quiet">
      {windows.map((window, index) => {
        const times = window.split('-');
        return (
          <div key={index}>
            <div className="st-inline">
              {times.map((time, i) => (
                <Input
                  key={i}
                  type="time"
                  value={time}
                  aria-label={'时段 ' + (index + 1) + (i ? ' 结束' : ' 开始')}
                  onChange={(e) => {
                    times[i] = e.target.value;
                    windows[index] = times.join('-');
                    change(windows.join(','));
                  }}
                />
              ))}
              <Button
                variant="link"
                aria-label={'移除时段 ' + (index + 1)}
                onClick={() => change(windows.filter((_, i) => i !== index).join(','))}
              >
                <Icon name="close" />
              </Button>
            </div>
            {times[0] && times[1] && times[0] >= times[1] && (
              <small>{times[0] === times[1] ? '起止相同，将全天静默' : '次日结束'}</small>
            )}
          </div>
        );
      })}
      <Button onClick={() => change([...windows, '01:00-07:00'].join(','))}>
        <Icon name="plus" />
        添加时段
      </Button>
    </div>
  );
}

const durations: Record<string, string> = { s: '秒', m: '分钟', h: '小时', d: '天' };
const sizes: Record<string, string> = { B: 'B', KB: 'KB', MB: 'MB', GB: 'GB', TB: 'TB' };

export function SettingControl({
  field,
  value,
  error,
  change,
}: {
  field: SettingField;
  value: FormValue;
  error?: string;
  change: (value: FormValue) => void;
}) {
  const [visible, setVisible] = useState(false);
  const { key, label, kind } = field;
  const props = {
    id: key,
    'aria-label': label,
    'aria-invalid': !!error,
    'aria-describedby': key + '-hint' + (error ? ' ' + key + '-error' : ''),
  };
  const text = String(value);
  if (kind === 'bool')
    return (
      <input
        {...props}
        className="switch"
        type="checkbox"
        checked={!!value}
        onChange={(e) => change(e.target.checked)}
      />
    );
  if (kind === 'quality') {
    const policies = ['best', ...[...QUALITY_CAPS].reverse().map((cap) => 'max:' + cap)];
    if (!policies.includes(text)) policies.push(text);
    return (
      <SettingsSelect {...props} value={text} onChange={(e) => change(e.target.value)}>
        {policies.map((policy) => (
          <option key={policy} value={policy}>
            {qualityPolicyLabel(policy)}
          </option>
        ))}
      </SettingsSelect>
    );
  }
  if (kind === 'codecs') return <CodecOrder value={text} change={change} />;
  if (kind === 'quiet') return <QuietHours value={text} change={change} />;
  if (kind === 'datetime')
    return (
      <div className="st-inline">
        <Input {...props} type="datetime-local" value={text} onChange={(e) => change(e.target.value)} />
        {text && (
          <Button variant="link" onClick={() => change('')}>
            清空
          </Button>
        )}
      </div>
    );
  if (kind === 'url') {
    const secret = key === 'webhook_url';
    return (
      <div className="st-inline">
        <Input
          {...props}
          type={secret && !visible ? 'password' : 'url'}
          autoComplete={secret ? 'new-password' : 'off'}
          placeholder="https://…"
          value={text}
          onChange={(e) => change(e.target.value)}
        />
        {secret && <Button onClick={() => setVisible(!visible)}>{visible ? '隐藏' : '显示'}</Button>}
      </div>
    );
  }
  // 组合时长以整秒展开，避免切换分组时损失精度。
  const units = kind === 'duration' ? durations : kind === 'size' ? sizes : null;
  let unit = kind === 'ratio' ? '%' : '';
  let number = text;
  if (units) {
    const match = /^([^a-zA-Z]*)([a-zA-Z]+)$/.exec(text);
    if (match && units[match[2]!]) {
      number = match[1]!;
      unit = match[2]!;
    } else if (kind === 'duration') {
      number = String(durationSeconds(text));
      unit = 's';
    } else unit = text === '0' ? (key === 'bandwidth_limit' ? 'MB' : 'GB') : 'B';
  } else if (unit) number = text.replace('%', '');
  const suffix = key === 'bandwidth_limit' ? '/s' : '';
  return (
    <div className="st-inline st-number">
      <Input
        {...props}
        type="number"
        step={kind === 'integer' ? 1 : 'any'}
        min={kind === 'integer' ? 1 : 0}
        value={number}
        onChange={(e) => change(e.target.value + unit)}
      />
      {units ? (
        <SettingsSelect aria-label={label + '单位'} value={unit} onChange={(e) => change(number + e.target.value)}>
          {Object.entries(units).map(([id, title]) => (
            <option key={id} value={id}>
              {title + suffix}
            </option>
          ))}
        </SettingsSelect>
      ) : (
        <span>{unit || (kind === 'integer' ? '个' : '次/秒')}</span>
      )}
    </div>
  );
}
