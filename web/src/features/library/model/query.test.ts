import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FILTER,
  PAGE_SIZE,
  isFiltered,
  parseLibraryQuery,
  toApiQuery,
  toLibraryQuery,
  withFilter,
  type LibraryFilter,
} from './query';

const filter = (patch: Partial<LibraryFilter> = {}): LibraryFilter => ({ ...DEFAULT_FILTER, ...patch });

describe('parseLibraryQuery', () => {
  it('returns defaults for an empty query', () => {
    expect(parseLibraryQuery({})).toEqual(DEFAULT_FILTER);
  });

  it('reads every field', () => {
    expect(
      parseLibraryQuery({
        q: ' 演示 ',
        folder: '1001',
        subscription: '5',
        up: '9001',
        remote_status: 'deleted,invisible',
        archive_status: 'complete',
        qn: '64',
        codec: 'hevc',
        dur_min: '300',
        dur_max: '1200',
        fav_from: '2026-10-01',
        fav_to: '2026-10-21',
        sort: 'view',
        order: 'asc',
        page: '3',
      }),
    ).toEqual({
      q: '演示',
      folder: 1001,
      subscription: 5,
      up: 9001,
      remote_status: ['invisible', 'deleted'],
      archive_status: ['complete'],
      qn: 64,
      codec: 'hevc',
      dur_min: 300,
      dur_max: 1200,
      fav_from: '2026-10-01',
      fav_to: '2026-10-21',
      sort: 'view',
      order: 'asc',
      page: 3,
    });
  });

  it('drops invalid values', () => {
    expect(
      parseLibraryQuery({
        folder: 'abc',
        up: '-1',
        remote_status: 'deleted,bogus',
        archive_status: 'nope',
        qn: '0',
        codec: 'vp9',
        dur_min: '1.5',
        fav_from: '2026-02-31',
        fav_to: '21/10/2026',
        sort: 'random',
        order: 'up',
        page: '0',
      }),
    ).toEqual(filter({ remote_status: ['deleted'] }));
  });

  it('takes the first of repeated keys and ignores nulls', () => {
    expect(parseLibraryQuery({ q: ['a', 'b'], up: [null, '1'], folder: null })).toEqual(filter({ q: 'a' }));
  });
});

describe('toLibraryQuery', () => {
  it('omits defaults', () => {
    expect(toLibraryQuery(DEFAULT_FILTER)).toEqual({});
  });

  it('round-trips through parseLibraryQuery', () => {
    const value = filter({
      q: 'abc',
      folder: 1002,
      up: 9001,
      remote_status: ['invisible', 'deleted'],
      archive_status: ['partial', 'complete'],
      qn: 32,
      codec: 'avc',
      dur_min: 0,
      dur_max: 300,
      fav_from: '2026-01-31',
      fav_to: '2026-12-01',
      sort: 'duration',
      order: 'asc',
      page: 2,
    });
    const query = toLibraryQuery(value);
    expect(query).toMatchObject({ remote_status: 'invisible,deleted', dur_min: '0', page: '2' });
    expect(parseLibraryQuery(query)).toEqual(value);
  });
});

describe('withFilter', () => {
  it('resets the page unless it is patched', () => {
    expect(withFilter(filter({ page: 4 }), { codec: 'av1' })).toEqual(filter({ codec: 'av1' }));
    expect(withFilter(filter({ page: 4 }), { page: 5 }).page).toBe(5);
  });
});

describe('toApiQuery', () => {
  it('maps the filter to API parameters with local day bounds', () => {
    const api = toApiQuery(
      filter({ remote_status: ['deleted', 'invisible'], fav_from: '2026-10-01', fav_to: '2026-10-21', page: 2 }),
    );
    expect(api).toMatchObject({
      q: null,
      remote_status: 'deleted,invisible',
      archive_status: null,
      codec: null,
      fav_from: new Date(2026, 9, 1).toISOString(),
      fav_to: new Date(2026, 9, 21, 23, 59, 59, 999).toISOString(),
      sort: 'fav_time',
      order: 'desc',
      page: 2,
      page_size: PAGE_SIZE,
    });
  });
});

describe('isFiltered', () => {
  it('ignores sort, order and page', () => {
    expect(isFiltered(filter({ sort: 'view', order: 'asc', page: 3 }))).toBe(false);
    expect(isFiltered(filter({ up: 1 }))).toBe(true);
    expect(isFiltered(filter({ q: 'x' }))).toBe(true);
  });
});
