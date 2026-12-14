import { expect, it } from 'vitest';
import { entryLinks, filterLogs, logQuery, newCount } from './logs';

const row = {
  ts: '2026-12-14T12:30:59',
  logger: 'worker',
  level: 'WARN',
  message: 'job 37 failed',
  extra: { bvid: 'BV17x411w7KC' },
};
it('matches additional fields and treats the last minute as inclusive', () => {
  const filter = logQuery(
    new URLSearchParams({ q: 'bv17', source: 'worker', range: 'custom', to: '2026-12-14T12:30', exact: 'WARNING' }),
  );
  const result = filterLogs([row, { ...row, ts: '2026-12-14T12:31:00' }, { ...row, level: 'FATAL' }], filter);
  expect(result.rows).toEqual([row]);
  expect(result.counts.get('CRITICAL')).toBe(1);
});
it('distinguishes repeated log records from a rotated snapshot', () => {
  expect(newCount([row, row], [row, row, row])).toBe(1);
  expect(newCount([row, row], [row])).toBe(0);
});
it('links valid task and video identifiers only', () => {
  expect(entryLinks(row)).toEqual({ job: '37', bv: 'BV17x411w7KC' });
  expect(entryLinks({ ...row, extra: { job_id: 'bad', bvid: 'BV123' } })).toEqual({ job: null, bv: null });
});
