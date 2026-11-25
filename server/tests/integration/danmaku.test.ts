import { readFile, readdir } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { Storage } from '../../src/infrastructure/storage/storage.js';
import { DecodeError, decodeSegment, encodeSegment } from '../../src/integrations/bilibili/danmaku.js';
import { RiskControlError } from '../../src/integrations/bilibili/errors.js';
import { archiveHistoryDay, mergeSegments } from '../../src/modules/danmaku/history-archive.js';
import { fromSegment, fromXml } from '../../src/modules/danmaku/records.js';
import { array, object, parseJson } from '../../src/shared/json.js';
import { addSeconds, systemClock } from '../../src/shared/time.js';
import { testApplication } from '../support/application.js';
import { fixtureJson, temporaryDirectory } from '../support/fixtures.js';

const golden = await fixtureJson<{ segment: string; segmentUpdate: string; merged: string }>('archives.json');
const original = Buffer.from(golden.segment, 'base64'),
  updated = Buffer.from(golden.segmentUpdate, 'base64');
const aid = 9007199254740993n,
  cid = 9007199254740994n,
  dmid = 9007199254740996n,
  bvid = 'BV1ASnE65EWM';
const now = '2026-10-21T01:02:03.456789+00:00',
  binary = { headers: { 'content-type': 'application/octet-stream' } };

describe('danmaku protocol and legacy archives', () => {
  it('preserves large IDs, exact content, and unknown fields when combining legacy history', () => {
    expect(fromSegment(original)).toMatchObject([{ dmid, progress_ms: 1000, content: '旧弹幕😀' }]);
    expect(mergeSegments([original, updated])).toEqual(Buffer.from(golden.merged, 'base64'));
    expect(mergeSegments([Buffer.from(''), Buffer.from('{"code":-101}')])).toBeNull();
    const encoded = encodeSegment({ elems: [{ id: String(dmid), content: '中文 & < >', idStr: String(dmid) }] });
    expect(fromSegment(encoded)).toMatchObject([{ dmid, content: '中文 & < >' }]);
  });
  it('rejects malformed protobuf and invalid UTF-8 instead of corrupting content', () => {
    expect(() => decodeSegment(Buffer.from([0xff]))).toThrow(DecodeError);
    expect(() => decodeSegment(Buffer.from([0x0a, 0x03, 0x3a, 0x01, 0xff]))).toThrow(DecodeError);
  });
  it('parses XML without trimming content or rounding IDs through Number', () => {
    expect(
      fromXml(Buffer.from(`<i><d p="1.25,7,25,16777215,1000,0,hash,${dmid},2"> 原文 &amp; &lt;b&gt;\n</d></i>`)),
    ).toMatchObject([{ dmid, progress_ms: 1250, mode: 7, content: ' 原文 & <b>\n', weight: 2 }]);
  });
  it('folds daily archives atomically and leaves unreadable input untouched', async () => {
    const storage = new Storage(await temporaryDirectory()),
      daily = storage.danmakuHistoryPath(bvid, cid, now, '2026-10-20');
    const invalid = storage.danmakuHistoryPath(bvid, cid, addSeconds(now, 1), '2026-10-19');
    await storage.appendZstd(daily, original);
    await storage.writeBytes(invalid, Buffer.from('corrupt'));
    const path = await archiveHistoryDay(storage, bvid, cid, addSeconds(now, 2), '2026-10-21', updated);
    expect(await storage.readZstd(path!)).toEqual(Buffer.from(golden.merged, 'base64'));
    expect(await readFile(invalid, 'utf8')).toBe('corrupt');
    expect(await readdir(storage.danmakuDir(bvid, cid))).toHaveLength(2);
  });
  it('does not overwrite an unreadable monthly archive', async () => {
    const storage = new Storage(await temporaryDirectory()),
      path = storage.danmakuHistoryMonthPath(bvid, cid, now, '2026-10');
    await storage.writeBytes(path, 'corrupt');
    await expect(archiveHistoryDay(storage, bvid, cid, addSeconds(now, 2), '2026-10-21', updated)).rejects.toThrow(
      'unreadable history archive',
    );
    expect(await readFile(path, 'utf8')).toBe('corrupt');
  });
});

describe('danmaku capture and APIs', () => {
  it('captures every segment until 304, merges without replacing existing text, and exports player resources', async () => {
    const { app, api, headers } = await testApplication(true);
    app.db.run('UPDATE page SET duration=721 WHERE cid=?', [cid]);
    const before = app.db.get('SELECT content FROM danmaku WHERE dmid=?', [dmid])!.content;
    api.intercept({ path: /^\/x\/v2\/dm\/wbi\/web\/seg\.so\?/ }).reply(200, original, binary);
    api.intercept({ path: /^\/x\/v2\/dm\/wbi\/web\/seg\.so\?/ }).reply(200, updated, binary);
    api.intercept({ path: /^\/x\/v2\/dm\/wbi\/web\/seg\.so\?/ }).reply(304, '', binary);
    expect(await app.danmaku.fetch(aid)).toMatchObject({
      aid,
      new: 1,
      pages: [{ cid, source: 'seg', segments: 2, seen: 2, new: 1 }],
    });
    expect(app.db.get('SELECT content FROM danmaku WHERE dmid=?', [dmid])!.content).toBe(before);
    const response = await app.http.inject({ url: `/api/pages/${cid}/danmaku`, headers });
    expect(response.statusCode, response.body).toBe(200);
    expect(object(parseJson(response.body))).toMatchObject({ cid: String(cid), aid: String(aid), count: 2 });
    const xml = await app.http.inject({ url: `/api/pages/${cid}/danmaku?format=xml`, headers });
    expect(xml.statusCode).toBe(200);
    expect(fromXml(xml.rawPayload)).toHaveLength(2);
    const ass = await app.http.inject({ url: `/api/pages/${cid}/danmaku?format=ass`, headers });
    expect(ass.statusCode).toBe(200);
    expect(ass.body).toContain('[Script Info]');
    expect(ass.headers['content-disposition']).toContain(`${cid}.ass`);
    const settings = {
      width: 1280,
      height: 720,
      opacity: 0.9,
      area: 0.5,
      font_scale: 1,
      density: 1,
      scroll: true,
      top: true,
      bottom: true,
      blocked: [],
    };
    const exportAss = (payload: object, auth: Record<string, string> = headers) =>
      app.http.inject({ method: 'POST', url: `/api/pages/${cid}/danmaku/ass`, headers: auth, payload });
    const styled = await exportAss(settings);
    expect(styled.statusCode, styled.body).toBe(200);
    expect(styled.body).toContain('PlayResX: 1280');
    expect(styled.body.match(/^Dialogue:/gm)).toHaveLength(2);
    expect((await exportAss({ ...settings, scroll: false, top: false, bottom: false })).body).not.toContain(
      'Dialogue:',
    );
    expect((await exportAss({ ...settings, area: 0.3 })).statusCode).toBe(422);
    expect((await exportAss(settings, {})).statusCode).toBe(401);
    expect((await app.http.inject({ url: `/api/pages/${cid}/danmaku?from=-1`, headers })).statusCode).toBe(422);
  });
  it('uses XML only for eligible failures and preserves risk-control errors', async () => {
    const { app, api } = await testApplication(true);
    const xml = Buffer.from(`<i><d p="1,1,25,1,1000,0,,123">XML fallback</d></i>`);
    api.intercept({ path: /^\/x\/v2\/dm\/wbi\/web\/seg\.so\?/ }).reply(200, Buffer.from([0xff]), binary);
    api.intercept({ path: /^\/x\/v1\/dm\/list\.so\?/ }).reply(200, xml);
    expect(await app.danmaku.fetch(aid)).toMatchObject({ pages: [{ source: 'xml', new: 1 }] });
    api.intercept({ path: /^\/x\/v2\/dm\/wbi\/web\/seg\.so\?/ }).reply(412);
    api.intercept({ path: /^\/x\/v1\/dm\/list\.so\?/ }).reply(200, xml);
    await expect(app.danmaku.fetch(aid)).rejects.toBeInstanceOf(RiskControlError);
  });
  it('commits each history day, resumes after the budget, and keeps one monthly archive', async () => {
    let at = now;
    const { app, api, json } = await testApplication(true, { ...systemClock, now: () => at });
    app.db.run('UPDATE page SET history_done_at=NULL,history_backfill_to=NULL WHERE cid=?', [cid]);
    const dates = ['2026-10-20', '2026-10-21'];
    api
      .intercept({ path: /^\/x\/v2\/dm\/history\/index\?/ })
      .reply(200, { code: 0, data: dates }, json)
      .times(2);
    api.intercept({ path: /^\/x\/v2\/dm\/web\/history\/seg\.so\?.*date=2026-10-20/ }).reply(200, original, binary);
    api.intercept({ path: /^\/x\/v2\/dm\/web\/history\/seg\.so\?.*date=2026-10-21/ }).reply(200, updated, binary);
    expect(await app.danmaku.backfill(aid, '2026-10-21', { budget: { requests: 2, duration: 300 } })).toMatchObject({
      requests: 2,
      days: 1,
      finished: false,
    });
    expect(app.db.get('SELECT history_backfill_to,history_done_at FROM page WHERE cid=?', [cid])).toEqual({
      history_backfill_to: '2026-10-20',
      history_done_at: null,
    });
    at = addSeconds(at, 1);
    expect(await app.danmaku.backfill(aid, '2026-10-21')).toMatchObject({
      requests: 2,
      days: 1,
      new: 1,
      finished: true,
    });
    expect(app.db.get('SELECT history_done_at FROM page WHERE cid=?', [cid])!.history_done_at).not.toBeNull();
    const files = (await readdir(app.storage.danmakuDir(bvid, cid))).filter((name) => name.includes('.history.'));
    expect(files).toHaveLength(1);
    const merged = await app.storage.readZstd(app.storage.danmakuHistoryMonthPath(bvid, cid, now, '2026-10'));
    expect(merged).toEqual(Buffer.from(golden.merged, 'base64'));
    expect(array(decodeSegment(merged).elems)).toHaveLength(2);
  });
});
