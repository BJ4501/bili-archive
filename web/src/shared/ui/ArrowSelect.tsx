import type { ComponentProps } from 'react';
import Icon from './Icon';
import { Select } from './primitives';
import './arrow-select.css';

export default function ArrowSelect({ className = '', ...props }: ComponentProps<'select'>) {
  return (
    <span className={'ui-arrow-select ' + className}>
      <Select {...props} />
      <Icon name="down" />
    </span>
  );
}
