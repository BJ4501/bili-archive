import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Database } from '../../src/infrastructure/database/database.js';
import { migrate } from '../../src/infrastructure/database/migrations.js';
import { JobQueue } from '../../src/jobs/queue.js';
import { JobRepository } from '../../src/jobs/repository.js';
import { RETRY_DELAYS } from '../../src/jobs/policy.js';
import { JobConflictError } from '../../src/jobs/types.js';
import { addSeconds, systemClock } from '../../src/shared/time.js';
import { temporaryDirectory } from '../support/fixtures.js';

const databases: Database[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
async function setup() {
  const root = await temporaryDirectory(),
    path = join(root, 'app.db');
  const db = new Database(path);
  databases.push(db);
  await migrate(db, join(root, 'backups'));
  let now = '2026-10-21T01:02:03.456789+00:00';
  const clock = { ...systemClock, now: () => now };
  const queue = new JobQueue(new JobRepository(db), clock);
  return {
    queue,
    db,
    path,
    clock,
    advance: (seconds: number) => {
      now = addSeconds(now, seconds);
    },
  };
}

describe('persistent queue contracts', () => {
  it('deduplicates queued work, promotes it and leaves running payloads untouched', async () => {
    const { queue, clock } = await setup();
    const [first, created] = queue.enqueue({
      type: 'rescue',
      target: '1',
      priority: 3,
      payload: { aid: 9007199254740993n, cursor: 12 },
      run_at: addSeconds(clock.now(), 60),
      sort_key: 50,
    });
    expect(created).toBe(true);
    const [merged, fresh] = queue.enqueue({
      type: 'rescue',
      target: '1',
      priority: 0,
      sort_key: -30,
      payload: { bvid: 'BV17x411w7KC' },
    });
    expect(fresh).toBe(false);
    expect(merged).toMatchObject({
      id: first.id,
      priority: 0,
      sort_key: -30n,
      payload: { aid: 9007199254740993n, cursor: 12, bvid: 'BV17x411w7KC' },
    });
    queue.claim('worker', 60);
    const [running] = queue.enqueue({ type: 'rescue', target: '1', priority: 0, payload: { cursor: 99 } });
    expect(running.payload.cursor).toBe(12);
  });
  it('orders by priority and sort key while honoring due times and lane filters', async () => {
    const { queue, clock } = await setup();
    const [future] = queue.enqueue({ type: 'later', target: '0', priority: 0, run_at: addSeconds(clock.now(), 60) });
    queue.enqueue({ type: 'meta_refresh', target: '1', priority: 3 });
    queue.enqueue({ type: 'download', target: '2', priority: 1 });
    queue.enqueue({ type: 'rescue', target: '3', priority: 0, sort_key: -10 });
    queue.enqueue({ type: 'rescue', target: '4', priority: 0, sort_key: -20 });
    expect(queue.claim('worker', 60, { limit: 5, exclude_priorities: [1] }).map((job) => job.target)).toEqual([
      '4',
      '3',
      '1',
    ]);
    expect(queue.get(future.id)?.status).toBe('queued');
    expect(queue.claim('download', 60, { priorities: [1] })).toHaveLength(1);
    expect(queue.claim('none', 60, { priorities: [] })).toEqual([]);
  });
  it('does not let a second connection lease the same row', async () => {
    const { queue, path, clock } = await setup();
    const otherDb = new Database(path);
    databases.push(otherDb);
    const other = new JobQueue(new JobRepository(otherDb), clock);
    queue.enqueue({ type: 'rescue', target: '1', priority: 0 });
    expect(queue.claim('first', 60)).toHaveLength(1);
    expect(other.claim('second', 60)).toEqual([]);
  });
  it('settles and enqueues follow-ups in one rollback-safe transaction', async () => {
    const { queue } = await setup();
    const [job] = queue.enqueue({ type: 'rescue', target: '1', priority: 0 });
    queue.claim('worker', 60);
    expect(() => queue.complete(job.id, 'worker', [{ type: 'invalid', target: '1', priority: 99 }])).toThrow();
    expect(queue.get(job.id)?.status).toBe('running');
    expect(queue.complete(job.id, 'other')).toBe(false);
    expect(queue.complete(job.id, 'worker', [{ type: 'download', target: '1', priority: 1 }])).toBe(true);
    expect(queue.list({ statuses: ['queued'] })[0]?.type).toBe('download');
  });
  it('uses the full legacy retry schedule then fails and resets the manual retry budget', async () => {
    const { queue, clock, advance } = await setup();
    const [job] = queue.enqueue({ type: 'download', target: '1', priority: 1 });
    for (const delay of RETRY_DELAYS) {
      expect(queue.claim('worker', 60)).toHaveLength(1);
      const failed = queue.fail(job.id, 'worker', 'temporary');
      expect(failed?.status).toBe('queued');
      expect(failed?.next_run_at).toBe(addSeconds(clock.now(), delay));
      advance(delay);
    }
    queue.claim('worker', 60);
    expect(queue.fail(job.id, 'worker', 'last')?.status).toBe('failed');
    expect(queue.retry(job.id)).toMatchObject({ status: 'queued', attempts: 0, error: null });
  });
  it('defers without charging retries and rejects stale lease owners after recovery', async () => {
    const { queue, clock, advance } = await setup();
    const [job] = queue.enqueue({ type: 'rescue', target: '1', priority: 0 });
    queue.claim('worker', 60);
    expect(queue.defer(job.id, 'worker', clock.now(), 'paused')).toBe(true);
    expect(queue.get(job.id)?.attempts).toBe(0);
    queue.claim('worker', 60);
    advance(61);
    expect(queue.reclaimExpired()[0]).toMatchObject({
      id: job.id,
      status: 'queued',
      attempts: 1,
      error: 'lease expired',
    });
    expect(queue.heartbeat(job.id, 'worker', 60)).toBe(false);
    expect(queue.complete(job.id, 'worker')).toBe(false);
  });
  it('does not retry an old row when a replacement owns the active dedup key', async () => {
    const { queue } = await setup();
    const request = { type: 'rescue', target: '1', priority: 0 };
    const [old] = queue.enqueue(request);
    expect(queue.cancel(old.id)).toBe(true);
    const [replacement] = queue.enqueue(request);
    expect(replacement.id).not.toBe(old.id);
    expect(() => queue.retry(old.id)).toThrow(JobConflictError);
    expect(queue.get(old.id)?.status).toBe('cancelled');
  });
});
