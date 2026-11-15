import { archiveLabel, remoteLabel } from '@/shared/model/video';
import { Badge } from './primitives';

export default function StatusBadges({ remote, archive }: { remote: string; archive: string }) {
  return (
    <span className="badges inline-flex flex-wrap gap-[4.2px]">
      <Badge tone={remote === 'normal' ? 'ok' : 'danger'} data-remote={remote}>
        {remoteLabel(remote)}
      </Badge>
      <Badge tone={archive === 'complete' ? 'ok' : 'warn'} data-archive={archive}>
        {archiveLabel(archive)}
      </Badge>
    </span>
  );
}
