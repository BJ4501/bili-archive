import type { ComponentProps } from 'react';

const buttons = {
  default: 'border-border bg-surface px-[14px] py-[6px] enabled:hover:border-accent enabled:hover:text-accent',
  primary:
    'primary border-accent bg-accent px-4 py-[7px] font-medium text-accent-text enabled:hover:border-accent-hover enabled:hover:bg-accent-hover enabled:active:border-accent-active enabled:active:bg-accent-active',
  danger: 'danger border-danger bg-surface px-[14px] py-[6px] text-danger enabled:hover:bg-danger-soft',
  link: 'link-button border-transparent bg-transparent px-[7px] py-[3.5px] text-muted enabled:hover:text-accent',
  choice:
    'border-transparent bg-transparent px-3 py-[2px] text-muted aria-pressed:bg-accent-soft aria-pressed:font-medium aria-pressed:text-accent enabled:hover:border-accent enabled:hover:text-accent',
};

/** 默认不提交表单，提交按钮需显式传入 type="submit"，避免辅助操作误触发保存。 */
export function Button({
  variant = 'default',
  className = '',
  type = 'button',
  ...props
}: ComponentProps<'button'> & { variant?: keyof typeof buttons }) {
  return (
    <button
      type={type}
      className={`button inline-flex min-h-9 items-center justify-center gap-2 rounded-button whitespace-nowrap text-sm ${variant === 'link' ? 'border-0' : 'border'} transition-colors ${buttons[variant]} ${className}`}
      {...props}
    />
  );
}

export const controlClass =
  'min-w-0 max-w-full rounded-button border border-border-strong bg-surface px-3 py-2 text-base text-content transition-[border-color,box-shadow] placeholder:text-weak hover:border-accent focus:border-accent focus:outline-none focus:shadow-focus aria-invalid:border-danger';
export const fieldClass = 'field flex min-w-0 flex-col gap-2 text-sm text-muted';
export const panelClass = 'panel min-w-0 rounded-panel border border-border bg-surface p-5 shadow-panel narrow:p-4';
export const cardClass = 'card min-w-0 rounded-panel border border-border bg-surface p-5 shadow-panel';
export const emptyClass =
  'notice my-6 rounded-panel border border-dashed border-border bg-surface px-4 py-8 text-center text-weak';
export const checkClass = 'check flex items-center gap-2';

export function Input({ className = '', ...props }: ComponentProps<'input'>) {
  return <input className={`${controlClass} ${className}`} {...props} />;
}

export function Select({ className = '', ...props }: ComponentProps<'select'>) {
  return <select className={`${controlClass} ${className}`} {...props} />;
}

export function Textarea({ className = '', ...props }: ComponentProps<'textarea'>) {
  return <textarea className={`${controlClass} resize-y py-2! font-mono ${className}`} {...props} />;
}

export function Panel({ className = '', ...props }: ComponentProps<'section'>) {
  return <section className={`${panelClass} ${className}`} {...props} />;
}

export function DataTable({ className = '', ...props }: ComponentProps<'table'>) {
  return (
    <div className="table-scroll" role="region" aria-label={`${props['aria-label'] ?? '表格'}滚动区域`} tabIndex={0}>
      <table
        className={`data-table w-full border-separate border-spacing-0 overflow-hidden rounded-panel border border-border bg-surface text-[13px] shadow-panel [&_th]:border-b [&_th]:border-border [&_th]:px-4 [&_th]:py-3 [&_th]:text-left [&_th]:align-middle [&_td]:border-b [&_td]:border-border [&_td]:px-4 [&_td]:py-3 [&_td]:text-left [&_td]:align-middle [&_tbody_tr:last-child>*]:border-b-0 [&_tbody_tr:hover]:bg-surface-hover [&_thead_th]:bg-surface-hover [&_thead_th]:py-2 [&_thead_th]:text-sm [&_thead_th]:font-normal [&_thead_th]:whitespace-nowrap [&_thead_th]:text-muted [&_tbody_th]:font-normal [&_button:not(.primary,.link-button)]:px-3 [&_button:not(.primary,.link-button)]:py-[3px] [&_button:not(.primary,.link-button)]:text-sm [&_button+button]:ml-2 ${className}`}
        {...props}
      />
    </div>
  );
}

/* 粉色仅用于强调或点赞类小标签，不作为大面积背景。 */
const badges = {
  default: 'border-border text-muted',
  ok: 'ok border-transparent bg-ok-soft text-ok',
  warn: 'warn border-transparent bg-warn-soft text-warn',
  danger: 'danger border-transparent bg-danger-soft text-danger',
  pink: 'pink border-transparent bg-pink-soft text-pink',
};

export function Badge({
  tone = 'default',
  className = '',
  ...props
}: ComponentProps<'span'> & { tone?: keyof typeof badges }) {
  return (
    <span
      className={`badge inline-flex items-center gap-1 rounded-[5px] border px-2 py-0.5 text-sm leading-5 ${badges[tone]} ${className}`}
      {...props}
    />
  );
}
