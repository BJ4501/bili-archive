import { useEffect, useId, useRef, type ReactNode } from 'react';
import Icon from './Icon';
import ActionResult from './ActionResult';
import { Button } from './primitives';

interface Props {
  open: boolean;
  title: string;
  onClose: () => void;
  busy?: boolean;
  children: ReactNode;
}

export default function Dialog({ open, title, onClose, busy = false, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current!;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className="ui-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget || busy) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          onClose();
      }}
    >
      <div className="dialog-heading">
        <h2 id={titleId}>{title}</h2>
        <button className="icon-button" type="button" aria-label="关闭弹窗" disabled={busy} onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function ConfirmDialog({
  onConfirm,
  confirmLabel = '确认',
  danger = false,
  error,
  children,
  ...props
}: Props & { onConfirm: () => void; confirmLabel?: string; danger?: boolean; error?: string | null }) {
  return (
    <Dialog {...props}>
      <div className="dialog-copy">{children}</div>
      <ActionResult failure={error} />
      <div className="dialog-actions">
        <Button autoFocus disabled={props.busy} onClick={props.onClose}>
          取消
        </Button>
        <Button variant={danger ? 'danger' : 'primary'} disabled={props.busy} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
