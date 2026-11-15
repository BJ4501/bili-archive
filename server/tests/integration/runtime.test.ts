import pino from 'pino';
import { afterEach, describe, expect, it } from 'vitest';
import { DiskGuard, Gates } from '../../src/jobs/gates.js';
import { JobOutcomes } from '../../src/jobs/outcomes.js';
import { JobRegistry, type JobSpec } from '../../src/jobs/registry.js';
import { PermanentJobError } from '../../src/jobs/types.js';
import { NotLoggedInError } from '../../src/integrations/bilibili/errors.js';
import { Worker } from '../../src/runtime/worker.js';
import { addSeconds, systemClock } from '../../src/shared/time.js';
import { testApplication } from '../support/application.js';

const now = '2026-10-21T01:02:03.456789+00:00',
  clock = { ...systemClock, now: () => now };
describe('worker leases and lanes', () => {
  const workers: Worker[] = [];
  afterEach(async () => {
    for (const worker of workers.splice(0)) await worker.shutdown();
  });
  async function setup(specs: JobSpec[]) {
    const { app } = await testApplication(false, clock);
    app.values.update({
      download_interval: 0,
      download_concurrency: 1,
      quiet_hours: [],
      disk_min_free_bytes: 0,
      disk_min_free_ratio: 0,
    });
    const outcomes = new JobOutcomes(),
      gates = new Gates(
        { pausedFor: () => 0 },
        () => true,
        new DiskGuard(
          app.settings.data_dir,
          () => app.values.runtime(),
          () => ({ total: 1000n, free: 1000n }),
        ),
      );
    const worker = new Worker(app.queue, new JobRegistry(specs), {
      clock,
      values: app.values,
      gates,
      outcomes,
      logger: pino({ enabled: false }),
      owner: 'fixture-worker',
    });
    workers.push(worker);
    worker.start();
    return { app, worker, outcomes, gates };
  }
  it('runs P1 separately, respects its capacity, and does not revive manually cancelled work', async () => {
    const { app, worker, outcomes } = await setup([
      { type: 'hold', priority: 0, handler: async ({ signal }) => clock.sleep(3600, signal) },
    ]);
    const jobs = [0, 2, 1, 1].map(
      (priority, index) => app.queue.enqueue({ type: 'hold', target: String(index), priority })[0],
    );
    expect(worker.tick().map((job) => job.priority)).toEqual([0, 2, 1]);
    expect(worker.running).toHaveLength(3);
    app.queue.cancel(jobs[2]!.id);
    await worker.shutdown();
    expect(app.queue.get(jobs[2]!.id)!.status).toBe('cancelled');
    expect(app.queue.get(jobs[0]!.id)).toMatchObject({ status: 'queued', attempts: 0, error: 'interrupted' });
    expect(app.queue.get(jobs[3]!.id)).toMatchObject({ status: 'queued', attempts: 0 });
    expect(outcomes.snapshot()).toMatchObject({ failure_streak: 0, by_type: { hold: { deferred: 3 } } });
  });
  it('distinguishes login deferral, retryable failure, permanent failure, and unknown handlers', async () => {
    const { app, worker, outcomes } = await setup([
      {
        type: 'login',
        priority: 0,
        handler: async () => {
          throw new NotLoggedInError('fixture', -101, 'login needed');
        },
      },
      {
        type: 'retry',
        priority: 0,
        handler: async () => {
          throw new Error('temporary');
        },
      },
      {
        type: 'permanent',
        priority: 0,
        handler: async () => {
          throw new PermanentJobError('gone');
        },
      },
    ]);
    const jobs = ['login', 'retry', 'permanent', 'unknown'].map(
      (type) => app.queue.enqueue({ type, target: type, priority: 0 })[0],
    );
    worker.tick();
    await worker.waitIdle();
    worker.tick();
    await worker.waitIdle();
    expect(app.queue.get(jobs[0]!.id)).toMatchObject({
      status: 'queued',
      attempts: 0,
      next_run_at: addSeconds(now, 1800),
    });
    expect(app.queue.get(jobs[1]!.id)).toMatchObject({
      status: 'queued',
      attempts: 1,
      next_run_at: addSeconds(now, 60),
    });
    expect(app.queue.get(jobs[2]!.id)).toMatchObject({ status: 'failed', error: 'gone' });
    expect(app.queue.get(jobs[3]!.id)).toMatchObject({ status: 'failed', error: 'unknown job type unknown' });
    expect(outcomes.streak).toBe(2);
  });
  it('stops the handler when ownership is lost without settling another owner’s lease', async () => {
    const { app, worker } = await setup([
      { type: 'hold', priority: 0, lease: 0.03, handler: async ({ signal }) => clock.sleep(3600, signal) },
    ]);
    const [job] = app.queue.enqueue({ type: 'hold', priority: 0, target: '1' });
    worker.tick();
    app.db.run("UPDATE job SET lease_owner='other-worker' WHERE id=?", [job.id]);
    await worker.waitIdle();
    expect(app.queue.get(job.id)).toMatchObject({ status: 'running', lease_owner: 'other-worker' });
  });
  it('settles parent and follow-up atomically and restores the persisted download interval', async () => {
    const { app, worker } = await setup([
      { type: 'parent', priority: 1, handler: async () => [{ type: 'child', priority: 0, target: 'next' }] },
    ]);
    app.values.update({ download_interval: '1h' });
    const [first] = app.queue.enqueue({ type: 'parent', priority: 1, target: 'first' });
    app.queue.enqueue({ type: 'parent', priority: 1, target: 'second' });
    expect(worker.tick()).toHaveLength(1);
    await worker.waitIdle();
    expect(app.queue.get(first.id)!.status).toBe('succeeded');
    expect(app.queue.list({ job_type: 'child' })).toHaveLength(1);
    expect(app.values.value('jobs.last_download_started_at')).toBe(now);
    worker.start();
    expect(worker.tick().every((job) => job.priority !== 1)).toBe(true);
    await worker.waitIdle();
  });
  it('evaluates local quiet windows in seconds, including midnight crossing and the open end', async () => {
    const { app, gates } = await setup([]);
    app.values.update({ quiet_hours: '09:00-10:00' });
    expect(gates.quiet('2026-10-21T01:30:00Z', app.values.runtime().quiet_hours)).toBe(true);
    expect(gates.quiet('2026-10-21T02:00:00Z', app.values.runtime().quiet_hours)).toBe(false);
    app.values.update({ quiet_hours: '23:00-07:00' });
    expect(gates.quiet('2026-10-21T18:00:00Z', app.values.runtime().quiet_hours)).toBe(true);
    expect(gates.quiet('2026-10-21T00:00:00Z', app.values.runtime().quiet_hours)).toBe(false);
  });
});
