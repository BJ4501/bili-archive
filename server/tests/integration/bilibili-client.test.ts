import { gzipSync } from 'node:zlib';
import { MockAgent } from 'undici';
import { afterEach, describe, expect, it } from 'vitest';
import { API, BiliClient, DEFAULT_UA } from '../../src/integrations/bilibili/client.js';
import { Credential, Fingerprint } from '../../src/integrations/bilibili/credentials.js';
import {
  BiliApiError,
  CircuitOpenError,
  NotLoggedInError,
  RiskControlError,
  TransportError,
} from '../../src/integrations/bilibili/errors.js';

const clients: BiliClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});
const json = { headers: { 'content-type': 'application/json' } };
function setup(activated = true) {
  const agent = new MockAgent();
  agent.disableNetConnect();
  const client = new BiliClient({ dispatcher: agent, rate: 1000000 });
  clients.push(client);
  if (activated)
    client.use(
      DEFAULT_UA,
      new Fingerprint({ buvid3: 'b3', buvid4: 'b4', bili_ticket: 'ticket', ticket_expires: 2 ** 40 }),
      null,
    );
  return { client, agent, pool: agent.get(API) };
}

describe('Bilibili transport and client behavior', () => {
  it('activates the fingerprint before API requests and persists ticket changes', async () => {
    const { client, pool } = setup(false);
    const saved: Fingerprint[] = [];
    client.onFingerprintChange = (fp) => {
      saved.push(fp);
    };
    pool.intercept({ path: '/x/frontend/finger/spi' }).reply(
      200,
      { code: 0, data: { b_3: 'device3', b_4: 'device4' } },
      {
        headers: { ...json.headers, 'set-cookie': 'b_nut=1792554570; Path=/' },
      },
    );
    pool.intercept({ path: /^\/bapis\/bilibili.api.ticket.v1.Ticket\/GenWebTicket\?/, method: 'POST' }).reply(
      200,
      {
        code: 0,
        data: { ticket: 'new-ticket', created_at: Math.floor(Date.now() / 1000), ttl: 259200 },
      },
      json,
    );
    pool
      .intercept({ path: '/x/view', headers: (headers) => (headers.cookie ?? '').includes('bili_ticket=new-ticket') })
      .reply(200, { code: 0, data: { aid: 1 } }, json);
    expect(await client.get(`${API}/x/view`)).toEqual({ aid: 1 });
    expect(client.fingerprint.b_nut).toBe('1792554570');
    expect(saved).toHaveLength(2);
  });
  it('does not retry an optional failed ticket on every API call', async () => {
    const { client, pool } = setup();
    client.fingerprint.bili_ticket = '';
    pool.intercept({ path: /^\/bapis\//, method: 'POST' }).reply(200, { code: -400, data: null }, json);
    pool.intercept({ path: '/x/view' }).reply(200, { code: 0, data: {} }, json).times(2);
    await client.get(`${API}/x/view`);
    await client.get(`${API}/x/view`);
    expect(client.fingerprint.activated).toBe(true);
  });
  it('sends fixed account headers but never adopts arbitrary response cookies', async () => {
    const { client, pool } = setup();
    client.ua = 'Fixed-UA/9';
    client.credential = new Credential({ SESSDATA: 'fixture-session', bili_jct: 'fixture-csrf' });
    pool
      .intercept({
        path: '/x/view',
        headers: (headers) =>
          headers['user-agent'] === 'Fixed-UA/9' &&
          headers.referer === 'https://www.bilibili.com/' &&
          (headers.cookie ?? '').includes('SESSDATA=fixture-session') &&
          !(headers.cookie ?? '').includes('leaked'),
      })
      .reply(200, { code: 0, data: {} }, { headers: { ...json.headers, 'set-cookie': 'sid=leaked; Path=/' } })
      .times(2);
    await client.get(`${API}/x/view`);
    await client.get(`${API}/x/view`);
  });
  it('keeps 64-bit JSON integers and transparently decompresses HTTP bodies', async () => {
    const { client, pool } = setup();
    const body = '{"code":0,"data":{"rpid":9007199254740993}}';
    pool.intercept({ path: '/x/reply' }).reply(200, gzipSync(Buffer.from(body)), {
      headers: { ...json.headers, 'content-encoding': 'gzip' },
    });
    expect(await client.get(`${API}/x/reply`)).toEqual({ rpid: 9007199254740993n });
  });
  it.each([
    [412, null, 'http 412'],
    [200, { code: -412, data: null }, 'code -412'],
    [200, { code: -352, data: null }, 'code -352'],
    [200, { code: -1, data: { v_voucher: 'captcha' } }, 'captcha'],
  ] as const)('trips and persists risk %s %s', async (status, payload, reason) => {
    const { client, pool } = setup();
    const snapshots: unknown[] = [];
    client.onCircuitChange = (value) => {
      snapshots.push(value);
    };
    pool.intercept({ path: '/x/view' }).reply(status, payload ?? 'blocked', json);
    const request = client.get(`${API}/x/view`);
    await expect(request).rejects.toBeInstanceOf(RiskControlError);
    await expect(request).rejects.toMatchObject({ reason });
    await expect(client.get(`${API}/x/view`)).rejects.toBeInstanceOf(CircuitOpenError);
    expect(snapshots).toHaveLength(1);
    expect(client.stats.snapshot()['api.bilibili.com/x/view']).toMatchObject({ risk: 1, success_rate: 0 });
  });
  it('keeps HTTP, API, login and risk failures distinct', async () => {
    const { client, pool } = setup();
    pool.intercept({ path: '/x/one' }).reply(500, 'broken');
    pool.intercept({ path: '/x/two' }).reply(200, { code: -404, message: 'missing' }, json);
    pool.intercept({ path: '/x/three' }).reply(200, { code: -101 }, json);
    await expect(client.get(`${API}/x/one`)).rejects.toBeInstanceOf(TransportError);
    await expect(client.get(`${API}/x/two`)).rejects.toBeInstanceOf(BiliApiError);
    await expect(client.get(`${API}/x/three`)).rejects.toBeInstanceOf(NotLoggedInError);
    expect(client.stats.snapshot()['api.bilibili.com/x/two']).toMatchObject({ api_error: 1, success_rate: 1 });
  });
  it('keeps CDN requests outside the circuit and API statistics', async () => {
    const { client, agent } = setup();
    client.breaker.trip('captcha');
    agent.get('https://cdn.invalid').intercept({ path: '/video' }).reply(200, 'media');
    const response = await client.cdn('https://cdn.invalid/video');
    expect(await response.text()).toBe('media');
    expect(client.stats.snapshot()).toEqual({});
    await expect(client.send('GET', `${API}/x/view`)).rejects.toBeInstanceOf(CircuitOpenError);
  });
});
