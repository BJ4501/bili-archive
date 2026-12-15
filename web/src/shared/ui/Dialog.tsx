import { useLayoutEffect, useId, useRef, type ReactNode } from 'react';
import Icon from './Icon';
import ActionResult from './ActionResult';
import { Button } from './primitives';

interface Props {
  open: boolean;
  title: string;
  onClose: () => void;
  busy?: boolean;
  children: ReactNode;
  drawer?: boolean;
}

export default function Dialog({ open, title, onClose, busy = false, children, drawer }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useLayoutEffect(() => {
    if (!open) return;
    const dialog = ref.current!;
    const trigger = document.activeElement;
    dialog.showModal();
    const initial =
      dialog.querySelector<HTMLElement>('[data-initial-focus]') ??
      dialog.querySelector<HTMLElement>(
        'input:not([type=hidden],[type=checkbox],[type=radio],:disabled),textarea:not(:disabled)',
      );
    initial?.focus({ preventScroll: true });
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected && !trigger.matches(':disabled'))
        trigger.focus({ preventScroll: true });
    };
  }, [open]);
  function dismiss() {
    if (!busy) onClose();
  }
  return (
    <dialog
      ref={ref}
      className={drawer ? 'ui-dialog ui-drawer' : 'ui-dialog'}
      aria-labelledby={titleId}
      aria-busy={busy}
      onCancel={(event) => {
        event.stopPropagation();
        event.preventDefault();
        dismiss();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          dismiss();
      }}
    >
      <div className="dialog-heading">
        <h2 id={titleId}>{title}</h2>
        <button className="icon-button" type="button" aria-label="关闭弹窗" disabled={busy} onClick={dismiss}>
          <Icon name="close" />
        </button>
      </div>
      {children}
    </dialog>
  );
}

export function Drawer({ children, footer, ...props }: Omit<Props, 'drawer' | 'open'> & { footer?: ReactNode }) {
  return (
    <Dialog {...props} open drawer>
      <div className="ui-drawer-body">{children}</div>
      {footer && <footer className="ui-drawer-foot">{footer}</footer>}
    </Dialog>
  );
}

export function ConfirmDialog({
  onConfirm,
  confirmLabel = '确认',
  cancelLabel = '取消',
  danger = false,
  error,
  children,
  ...props
}: Props & {
  onConfirm: () => void;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  error?: string | null;
}) {
  return (
    <Dialog {...props}>
      <div className="dialog-copy">{children}</div>
      <ActionResult failure={error} />
      <div className="dialog-actions">
        <Button data-initial-focus disabled={props.busy} onClick={props.onClose}>
          {cancelLabel}
        </Button>
        <Button variant={danger ? 'danger' : 'primary'} disabled={props.busy} onClick={onConfirm}>
          {props.busy ? '处理中…' : confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
