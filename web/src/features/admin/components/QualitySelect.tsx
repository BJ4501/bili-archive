import { Select } from '@/shared/ui/primitives';
import { QUALITY_CAPS, qualityPolicyLabel } from '../model/settings';

interface Props {
  value: string;
  label: string;
  inheritLabel?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}

/** 支持全局与收藏夹策略；保留不在预设中的数字 qn 等自定义值。 */
export default function QualitySelect({ value, label, inheritLabel, disabled, onChange }: Props) {
  const values = ['best', ...[...QUALITY_CAPS].reverse().map((cap) => `max:${cap}`)];
  if (value && !values.includes(value)) values.push(value);

  return (
    <Select
      value={value}
      aria-label={label}
      disabled={disabled}
      onChange={(event) => onChange(event.currentTarget.value)}
    >
      {inheritLabel !== undefined && <option value="">{inheritLabel}</option>}
      {values.map((value) => (
        <option key={value} value={value}>
          {qualityPolicyLabel(value)}（{value}）
        </option>
      ))}
    </Select>
  );
}
