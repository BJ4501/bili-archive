import type { ComponentProps } from 'react';
import ArrowSelect from '@/shared/ui/ArrowSelect';
import { QUALITY_CAPS, qualityPolicyLabel } from '../model/settings';

export default function PolicySelect({
  value,
  inheritLabel,
  ...props
}: ComponentProps<'select'> & { value: string; inheritLabel?: string }) {
  const policies = ['best', ...[...QUALITY_CAPS].reverse().map((cap) => 'max:' + cap)];
  if (value && !policies.includes(value)) policies.push(value);
  return (
    <ArrowSelect {...props} value={value}>
      {inheritLabel && <option value="">{inheritLabel}</option>}
      {policies.map((policy) => (
        <option key={policy} value={policy}>
          {policy === 'max:dolby' ? '最高 杜比视界' : qualityPolicyLabel(policy)}
        </option>
      ))}
    </ArrowSelect>
  );
}
