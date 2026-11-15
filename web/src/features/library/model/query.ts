import type { Query, QueryValue } from '@/shared/lib/query';
import { ARCHIVE_STATUSES, CODEC_LABELS, REMOTE_STATUSES } from '@/shared/model/video';

export const SORT_FIELDS = ['fav_time', 'pubdate', 'view', 'duration'] as const;
export type SortField = (typeof SORT_FIELDS)[number];
export type SortOrder = 'asc' | 'desc';

export const PAGE_SIZE = 30;

export interface LibraryFilter {
  q: string;
  folder: number | null;
  up: number | null;
  remote_status: string[];
  archive_status: string[];
  qn: number | null;
  codec: string;
  dur_min: number | null;
  dur_max: number | null;
  fav_from: string;
  fav_to: string;
  sort: SortField;
  order: SortOrder;
  page: number;
}

export const DEFAULT_FILTER: Readonly<LibraryFilter> = Object.freeze({
  q: '',
  folder: null,
  up: null,
  remote_status: [],
  archive_status: [],
  qn: null,
  codec: '',
  dur_min: null,
  dur_max: null,
  fav_from: '',
  fav_to: '',
  sort: 'fav_time',
  order: 'desc',
  page: 1,
});

type RawValue = QueryValue | QueryValue[] | undefined;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function first(value: RawValue): string {
  const v = Array.isArray(value) ? value[0] : value;
  return typeof v === 'string' ? v.trim() : '';
}

function int(value: RawValue, min: number): number | null {
  const text = first(value);
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return Number.isSafeInteger(n) && n >= min ? n : null;
}

function oneOf<T extends string>(value: RawValue, allowed: readonly T[], fallback: T): T {
  const text = first(value) as T;
  return allowed.includes(text) ? text : fallback;
}

function list(value: RawValue, allowed: readonly string[]): string[] {
  const items = first(value)
    .split(',')
    .map((s) => s.trim());
  return allowed.filter((s) => items.includes(s));
}

function date(value: RawValue): string {
  const text = first(value);
  if (!DATE_RE.test(text)) return '';
  const [y, m, d] = text.split('-').map(Number) as [number, number, number];
  const parsed = new Date(y, m - 1, d);
  return parsed.getFullYear() === y && parsed.getMonth() === m - 1 && parsed.getDate() === d ? text : '';
}

export function parseLibraryQuery(query: Query): LibraryFilter {
  return {
    q: first(query.q),
    folder: int(query.folder, 1),
    up: int(query.up, 1),
    remote_status: list(query.remote_status, REMOTE_STATUSES),
    archive_status: list(query.archive_status, ARCHIVE_STATUSES),
    qn: int(query.qn, 1),
    codec: oneOf(query.codec, Object.keys(CODEC_LABELS), ''),
    dur_min: int(query.dur_min, 0),
    dur_max: int(query.dur_max, 0),
    fav_from: date(query.fav_from),
    fav_to: date(query.fav_to),
    sort: oneOf(query.sort, SORT_FIELDS, DEFAULT_FILTER.sort),
    order: oneOf(query.order, ['asc', 'desc'] as const, DEFAULT_FILTER.order),
    page: int(query.page, 1) ?? 1,
  };
}

export function toLibraryQuery(filter: LibraryFilter): Record<string, string> {
  const query: Record<string, string> = {};
  for (const key of Object.keys(DEFAULT_FILTER) as (keyof LibraryFilter)[]) {
    const value = filter[key];
    const fallback = DEFAULT_FILTER[key];
    if (value === null || value === '' || value === fallback) continue;
    if (Array.isArray(value)) {
      if (value.length) query[key] = value.join(',');
    } else {
      query[key] = String(value);
    }
  }
  return query;
}

export function withFilter(filter: LibraryFilter, patch: Partial<LibraryFilter>): LibraryFilter {
  return { ...filter, page: 1, ...patch };
}

export function dayStart(day: string): string {
  return new Date(`${day}T00:00:00`).toISOString();
}

export function dayEnd(day: string): string {
  return new Date(`${day}T23:59:59.999`).toISOString();
}

export function toApiQuery(filter: LibraryFilter): Record<string, string | number | null> {
  return {
    q: filter.q || null,
    folder: filter.folder,
    up: filter.up,
    remote_status: filter.remote_status.join(',') || null,
    archive_status: filter.archive_status.join(',') || null,
    qn: filter.qn,
    codec: filter.codec || null,
    dur_min: filter.dur_min,
    dur_max: filter.dur_max,
    fav_from: filter.fav_from ? dayStart(filter.fav_from) : null,
    fav_to: filter.fav_to ? dayEnd(filter.fav_to) : null,
    sort: filter.sort,
    order: filter.order,
    page: filter.page,
    page_size: PAGE_SIZE,
  };
}

export function isFiltered(filter: LibraryFilter): boolean {
  return Object.keys(toLibraryQuery(filter)).some((key) => !['sort', 'order', 'page'].includes(key));
}
