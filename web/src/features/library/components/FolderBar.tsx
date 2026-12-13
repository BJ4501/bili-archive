import { useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { Folder } from '@/api/types';
import Icon from '@/shared/ui/Icon';
import Dialog from '@/shared/ui/Dialog';

export default function FolderBar({
  folders,
  current,
  select,
}: {
  folders: Folder[];
  current: number | null;
  select: (value: number | null) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const el = row.current!;
    const update = () => {
      setOverflow(el.scrollWidth > el.clientWidth + 1);
      const active = el.querySelector<HTMLElement>('[aria-pressed=true]');
      if (active) el.scrollLeft = active.offsetLeft - (el.clientWidth - active.offsetWidth) / 2;
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [folders, current]);
  const options = [{ media_id: null, title: '全部', items: null }, ...folders];
  return (
    <div className="lib-folders">
      <div role="group" aria-label="收藏夹切换" ref={row} className="lib-strip">
        {options.map((f) => (
          <button
            key={f.media_id ?? 'all'}
            title={f.title || String(f.media_id)}
            aria-pressed={f.media_id === current}
            onClick={() => select(f.media_id)}
          >
            <Icon name={f.media_id === null ? 'grid' : 'folder'} />
            <span>{f.title || f.media_id}</span>
            {f.items !== null && <small>{f.items}</small>}
          </button>
        ))}
      </div>
      {overflow && (
        <button className="lib-expand" aria-label="更多收藏夹" onClick={() => setOpen(true)}>
          <Icon name="down" />
        </button>
      )}
      <Link to="/admin/folders">
        管理
        <Icon name="right" />
      </Link>
      {open && (
        <Dialog open title="选择收藏夹" onClose={() => setOpen(false)}>
          <div className="lib-folder-options">
            {options.map((f) => (
              <button
                key={f.media_id ?? 'all'}
                aria-pressed={f.media_id === current}
                onClick={() => {
                  select(f.media_id);
                  setOpen(false);
                }}
              >
                {f.title || f.media_id}
                <small>{f.items}</small>
              </button>
            ))}
          </div>
        </Dialog>
      )}
    </div>
  );
}
