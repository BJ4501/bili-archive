import { describe, expect, it } from 'vitest';
import { FullCursor } from '../../src/modules/comments/service.js';
import { rawReply } from '../../src/modules/comments/records.js';
import { array, object, parseJson, stringifyJson, type JsonObject } from '../../src/shared/json.js';
import { addSeconds, dbTime, systemClock } from '../../src/shared/time.js';
import { testApplication } from '../support/application.js';

const aid = 9007199254740993n,
  bvid = 'BV1ASnE65EWM',
  root = 9007199254741111n,
  now = '2026-10-21T01:02:03.456789+00:00';
const main = /^\/x\/v2\/reply\/wbi\/main\?/;
function reply(rpid: bigint, parent = 0n, message = `评论 ${rpid}`): JsonObject {
  return {
    rpid,
    oid: aid,
    type: 1,
    mid: 42n,
    root: parent,
    parent,
    content: { message },
    ctime: 1700000000,
    like: 20,
    rcount: parent ? 0 : 2,
    member: { mid: '42', uname: '评论用户', avatar: 'https://cdn.example/avatar.jpg' },
  };
}
function page(replies: JsonObject[], following: string | null = null): JsonObject {
  return {
    replies,
    cursor: { is_end: following === null, all_count: 500, pagination_reply: { next_offset: following ?? '' } },
  };
}
describe('comment snapshots and full cursors', () => {
  it('merges pinned flags, preserves first content, and archives raw edits without duplicating previews', async () => {
    let at = now;
    const { app, api, json } = await testApplication(true, { ...systemClock, now: () => at });
    const original = { ...reply(root), up_action: { like: true }, replies: [reply(200n, root)] };
    api
      .intercept({ path: main })
      .reply(200, stringifyJson({ code: 0, data: { ...page([original]), top_replies: [original] } }), json);
    expect(await app.comments.fetch(aid)).toMatchObject({ pages: 1, seen: 1, new: 1, partial: false, total: 500n });
    const stored = app.db.get('SELECT * FROM comment WHERE rpid=?', [root])!;
    expect(stored.flags).toBe(3n);
    expect(await rawReply(stored)).not.toHaveProperty('replies');
    expect(app.db.get('SELECT * FROM comment WHERE rpid=200')).toBeUndefined();
    expect(object(array((await app.comments.list(bvid)).items)[0])).toMatchObject({
      rpid: String(root),
      top: true,
      up_like: true,
    });
    const archive = object(
      parseJson((await app.storage.readZstd(app.storage.commentsPath(bvid, at))).toString('utf8')),
    );
    expect(archive.oid).toBe(aid);
    expect(object(array(object(array(archive.pages)[0]).replies)[0]).replies).toHaveLength(1);
    app.db.run("UPDATE bili_user SET face_path='avatars/42.jpg' WHERE mid=42");
    at = addSeconds(at, 1);
    const edited = { ...reply(root, 0n, '编辑后的内容'), member: { mid: '42', avatar: 'https://cdn.example/new.jpg' } };
    api.intercept({ path: main }).reply(200, stringifyJson({ code: 0, data: page([edited]) }), json);
    expect(await app.comments.fetch(aid)).toMatchObject({ seen: 1, new: 0 });
    const updated = app.db.get('SELECT * FROM comment WHERE rpid=?', [root])!;
    expect(updated.content).toBe(stored.content);
    expect(updated.first_seen_at).toBe(stored.first_seen_at);
    expect(updated.last_seen_at).toBe(dbTime(at));
    expect(updated.flags).toBe(0n);
    expect(object((await rawReply(updated)).content).message).toBe('编辑后的内容');
    expect(app.db.get('SELECT face_path,uname FROM bili_user WHERE mid=42')).toEqual({
      face_path: null,
      uname: '评论用户',
    });
  });
  it('persists TIME progress, freezes large nested root IDs, and resumes nested pages separately', async () => {
    let at = now;
    const { app, api, json } = await testApplication(true, { ...systemClock, now: () => at });
    api.intercept({ path: main }).reply(200, stringifyJson({ code: 0, data: page([reply(root)], 'next') }), json);
    const first = await app.comments.fetchFull(aid, undefined, { budget: { requests: 1, duration: 300 } });
    expect(first).toMatchObject({ pages: 1, pages_done: 1, new: 1, finished: false });
    expect(first!.next!.payload()).toMatchObject({ phase: 'main', offset: 'next', pages: 1, part: 2 });
    at = addSeconds(at, 1);
    api
      .intercept({ path: main })
      .reply(200, stringifyJson({ code: 0, data: page([{ ...reply(root + 1n), rcount: 0 }]) }), json);
    const second = await app.comments.fetchFull(aid, FullCursor.fromPayload(first!.next!.payload()), {
      budget: { requests: 1, duration: 300 },
    });
    expect(second).toMatchObject({ pages_done: 2, nested_done: 0, finished: false });
    const cursor = FullCursor.fromPayload(object(parseJson(stringifyJson(second!.next!.payload()))));
    expect(cursor.nested_roots).toEqual([root]);
    expect(cursor.part).toBe(3);
    at = addSeconds(at, 1);
    api
      .intercept({ path: /^\/x\/v2\/reply\/reply\?/ })
      .reply(200, stringifyJson({ code: 0, data: { replies: [reply(200n, root)] } }), json);
    expect(await app.comments.fetchFull(aid, cursor)).toMatchObject({
      pages: 0,
      nested_pages: 1,
      new: 1,
      nested_done: 1,
      finished: true,
      next: null,
    });
    expect(app.db.get('SELECT root FROM comment WHERE rpid=200')!.root).toBe(root);
    expect(app.db.get('SELECT comment_full_fetched_at,comment_full_capped FROM video WHERE aid=?', [aid])).toEqual({
      comment_full_fetched_at: dbTime(at),
      comment_full_capped: 0n,
    });
  });
  it('captures only a partial first page without login and rejects full mode', async () => {
    const { app, api, json } = await testApplication(true);
    app.client.credential = null;
    api.intercept({ path: main }).reply(200, stringifyJson({ code: 0, data: page([reply(root)], 'next') }), json);
    expect(await app.comments.fetch(aid)).toMatchObject({ pages: 1, partial: true });
    await expect(app.comments.fetchFull(aid)).rejects.toThrow('needs a login');
  });
  it('retains pages already captured if the account expires midway through a hot snapshot', async () => {
    const { app, api, json } = await testApplication(true);
    api.intercept({ path: main }).reply(200, stringifyJson({ code: 0, data: page([reply(root)], 'next') }), json);
    api.intercept({ path: main }).reply(200, { code: -101, message: 'logged out' }, json);
    api.intercept({ path: '/x/web-interface/nav' }).reply(200, { code: 0, data: { isLogin: false } }, json);
    expect(await app.comments.fetch(aid)).toMatchObject({ pages: 1, partial: true, new: 1 });
    expect(app.accounts.loggedIn).toBe(false);
  });
});
