import { fieldClass, Select } from './primitives';

export interface Option {
  value: string;
  label: string;
}

interface Props {
  label: string;
  value: string;
  options: readonly Option[];
  onChange: (value: string) => void;
}

/** 保留选项表之外的当前值，避免自定义 URL 条件被下拉框显示成另一项。 */
export default function FilterSelect({ label, value, options, onChange }: Props) {
  const choices = options.some((option) => option.value === value) ? options : [...options, { value, label: value }];

  return (
    <label className={fieldClass}>
      <span>{label}</span>
      <Select value={value} onChange={(event) => onChange(event.currentTarget.value)}>
        {choices.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    </label>
  );
}
