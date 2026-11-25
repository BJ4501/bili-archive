import { join } from 'node:path';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../src/infrastructure/logging/logger.js';
import { ScheduleRepository } from '../../src/jobs/schedule-repository.js';
import { JobScheduler } from '../../src/runtime/scheduler.js';
import { DropDetector } from '../../src/runtime/watchdog.js';
import { addSeconds, dbTime, systemClock } from '../../src/shared/time.js';
import { testApplication } from '../support/application.js';

const now = '2026-10-21T01:02:03.456789+00:00',
  aid = 9007199254740993n;
describe('operational runtime', () => {
  it('records metric curves, retains null gaps, and removes only expired samples', async () => {
    const { app, headers } = await testApplication(true, { ...systemClock, now: () => now });
    app.db.run('INSERT INTO ops_metric_snapshot(captured_at,payload_json) VALUES(?,?)', [
      dbTime(addSeconds(now, -181 * 86400)),
      '{}',
    ]);
    app.operations.record();
    expect(app.db.get('SELECT count(*) AS count FROM ops_metric_snapshot')!.count).toBe(1n);
    const response = await app.http.inject({
      url: '/api/stats/series?metrics=videos,queue_by_priority.4,endpoint_success.absent',
      headers,
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json().items[0].values).toEqual({
      videos: 1,
      'queue_by_priority.4': 1,
      'endpoint_success.absent': null,
    });
    expect((await app.http.inject({ url: '/api/stats/series?metrics=unknown', headers })).statusCode).toBe(422);
    expect((await app.http.inject('/api/stats')).statusCode).toBe(401);
  });
  it('redacts structured credentials and messages while reading old and new log files', async () => {
    const { app, headers } = await testApplication();
    await app.storage.writeBytes(
      join(app.settings.log_dir, 'app.log.2026-10-20'),
      '{"ts":"2026-10-20T00:00:00+00:00","level":"ERROR","logger":"legacy","message":"old"}\ninvalid\n',
    );
    const output = await createLogger(app.settings.log_dir, {
      stdout: false,
      clock: { ...systemClock, now: () => now },
    });
    output.logger.info(
      { SESSDATA: 'synthetic-hidden', nested: { token: 'synthetic-token' }, aid },
      'query sig=synthetic-signature',
    );
    output.logger.error({ err: new Error('password=synthetic-password') }, 'failure');
    await output.close();
    const response = await app.http.inject({ url: '/api/logs?level=INFO&limit=3', headers });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).not.toContain('synthetic-');
    expect(response.json().items).toHaveLength(3);
    expect(response.json().items[1]).toMatchObject({
      extra: { SESSDATA: '***', nested: { token: '***' } },
      message: 'query sig=***',
    });
    expect(response.json().items[2].logger).toBe('legacy');
  });
  it('retains the daily full-sync flag when a running incremental task cannot absorb it', async () => {
    let at = now;
    const clock = { ...systemClock, now: () => at },
      { app } = await testApplication(true, clock);
    const id = 9007199254741015n;
    app.db.run('UPDATE favorite_folder SET last_synced_at=NULL WHERE media_id=?', [id]);
    const [running] = app.queue.enqueue({
      type: 'folder_sync',
      target: String(id),
      priority: 0,
      payload: { media_id: id },
    });
    app.queue.claim('other', 600, { priorities: [0] });
    const calls: string[] = [];
    const scheduler = new JobScheduler(
      app.queue,
      new ScheduleRepository(app.db),
      app.folders,
      app.subscriptions,
      app.values,
      clock,
      pino({ enabled: false }),
      [
        { name: 'online', interval: 60, action: async () => calls.push('online') },
        { name: 'offline', interval: 60, uses_api: false, action: async () => calls.push('offline') },
      ],
      () => true,
      () => 0.5,
    );
    expect(scheduler.pollFolders(at)).toEqual([]);
    expect(app.values.value('scheduler.folder_full_sync')).toEqual({});
    app.queue.complete(running.id, 'other');
    at = addSeconds(at, app.values.runtime().poll_interval + 1);
    expect(scheduler.pollFolders(at)[0]!.payload.full).toBe(true);
    expect(app.values.value('scheduler.folder_full_sync')).toEqual({ [String(id)]: at });
    app.db.run(
      'INSERT INTO refresh_schedule(target_type,target_id,next_run_at,interval_policy,last_ok_at) VALUES(?,?,?, ?,?)',
      ['comment', String(aid), dbTime(at), 'default', dbTime(at)],
    );
    await scheduler.tick();
    await scheduler.tick();
    expect(calls).toEqual(['offline']);
    expect(app.queue.list({ job_type: 'comment' })[0]!.priority).toBe(3);
  });
  it('keeps webhook cooldowns and detects endpoint drops without counting API errors as outages', async () => {
    const { app, dispatcher, json } = await testApplication();
    app.values.update({ webhook_url: 'https://hooks.example/notify' });
    dispatcher
      .get('https://hooks.example')
      .intercept({ method: 'POST', path: '/notify' })
      .reply(200, {}, json)
      .times(2);
    expect(await app.alerter.fire('disk_low', '磁盘告警')).toMatchObject({ delivered: true });
    expect(await app.alerter.fire('disk_low', '磁盘告警')).toBeNull();
    app.alerter.clear('disk_low');
    expect(await app.alerter.fire('disk_low', '磁盘告警')).not.toBeNull();
    const detector = new DropDetector();
    expect(detector.update({ endpoint: { total: 10, ok: 5, api_error: 5 } })).toEqual([]);
    expect(detector.update({ endpoint: { total: 20, ok: 6, api_error: 5 } })).toEqual([
      { endpoint: 'endpoint', rate: 0.1, before: 1, n: 10 },
    ]);
  });
  it('persists an issued replacement credential even when confirmation is interrupted', async () => {
    const { app, dispatcher, json } = await testApplication(true),
      controller = new AbortController();
    const passport = dispatcher.get('https://passport.bilibili.com');
    passport
      .intercept({ path: /^\/x\/passport-login\/web\/cookie\/info\?/ })
      .reply(200, { code: 0, data: { refresh: true, timestamp: 1700000000000 } }, json)
      .times(2);
    dispatcher
      .get('https://www.bilibili.com')
      .intercept({ path: /^\/correspond\/1\// })
      .reply(200, '<div id="1-name">new-csrf</div>');
    passport.intercept({ method: 'POST', path: '/x/passport-login/web/cookie/refresh' }).reply(
      200,
      { code: 0, data: { refresh_token: 'synthetic-new-refresh' } },
      {
        headers: {
          'content-type': 'application/json',
          'set-cookie': ['SESSDATA=synthetic-new-cookie; Path=/', 'bili_jct=synthetic-new-csrf; Path=/'],
        },
      },
    );
    passport.intercept({ method: 'POST', path: '/x/passport-login/web/confirm/refresh' }).reply(() => {
      controller.abort();
      return { statusCode: 200, data: '{"code":0}', responseOptions: json };
    });
    expect(await app.accounts.refreshIfNeeded(true, controller.signal)).toBe(true);
    await app.accounts.switchMode('main');
    await app.accounts.switchMode('alt');
    expect(app.client.credential?.cookies.SESSDATA).toBe('synthetic-new-cookie');
    expect(app.client.credential?.refreshToken).toBe('synthetic-new-refresh');
  });
});
