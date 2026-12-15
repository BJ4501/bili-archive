import type { ReactNode } from 'react';
import Icon, { type IconName } from './Icon';

export default function EmptyState({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <div className="ui-empty">
      <Icon name={icon} />
      {children}
    </div>
  );
}
