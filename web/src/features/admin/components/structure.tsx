import type { ComponentProps } from 'react';

export const adminGridClass = 'admin-grid grid grid-cols-[repeat(auto-fit,minmax(min(100%,280px),1fr))] gap-5';
export const formClass = 'form-grid flex flex-col gap-3 [&>h2]:mb-0';
export const inlineFormClass = 'inline-form flex flex-wrap items-end gap-x-4 gap-y-3 [&_.check]:pb-2';
export const kvClass =
  'kv grid grid-cols-[minmax(0,max-content)_minmax(0,1fr)] gap-x-5 gap-y-3 text-base [&_dt]:text-muted [&_dd]:wrap-anywhere [&_dd]:tabular-nums';
export const invalidBannerClass =
  'invalid-banner rounded-button border border-transparent border-l-[3px] border-l-danger bg-danger-soft px-3 py-2';
export const nowrapClass = 'nowrap whitespace-nowrap tabular-nums';
export const cellTitleClass = 'cell-title min-w-[9em] wrap-anywhere';
export const cellErrorClass = 'cell-error max-w-[448px] wrap-anywhere';

export function AdminPage({ className = '', ...props }: ComponentProps<'section'>) {
  return (
    <section
      className={`admin-page flex min-w-0 flex-col gap-5 [&>h1]:m-0 [&_.notice]:m-0 [&>h2]:mt-2 [&>h2]:mb-0 ${className}`}
      {...props}
    />
  );
}

export function AdminHeader(props: ComponentProps<'div'>) {
  return <div className="admin-head flex flex-wrap items-center gap-4 [&_h1]:m-0 [&_h1]:mr-auto" {...props} />;
}

export function AdminFilters(props: ComponentProps<'div'>) {
  return (
    <div
      className="filters flex flex-wrap items-end gap-3 rounded-panel border border-border bg-surface px-4 pt-3 pb-4 [&_select]:h-8 [&_select]:rounded-button [&_select]:px-[10px] [&_select]:py-0 [&_input]:h-8 [&_input]:rounded-button [&_input]:px-[10px] [&_input]:py-0"
      {...props}
    />
  );
}
