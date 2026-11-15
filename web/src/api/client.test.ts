import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { login } from './auth';
import { pollQrcode } from './admin';
import { ApiError, api, buildUrl, errorMessage, request, setUnauthorizedHandler } from './client';

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('buildUrl', () => {
  it('drops empty values and encodes the rest', () => {
    expect(buildUrl('/api/videos', { q: 'a b', page: 2, up: undefined, folder: null, codec: '' })).toBe(
      '/api/videos?q=a+b&page=2',
    );
    expect(buildUrl('/api/videos')).toBe('/api/videos');
  });
});

describe('errorMessage', () => {
  it('reads FastAPI detail strings and validation lists', () => {
    expect(errorMessage(404, { detail: 'unknown video' })).toBe('unknown video');
    expect(errorMessage(422, { detail: [{ msg: 'a' }, { msg: 'b' }] })).toBe('a; b');
    expect(errorMessage(500, 'oops')).toBe('HTTP 500');
    expect(errorMessage(502, null)).toBe('HTTP 502');
  });
});

describe('request', () => {
  const fetchMock = vi.fn<typeof fetch>();
  const unauthorized = vi.fn();

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock);
    setUnauthorizedHandler(unauthorized);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    fetchMock.mockReset();
    unauthorized.mockReset();
  });

  it('returns parsed JSON and sends JSON bodies with same-origin credentials', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { ok: true }));
    await expect(api.post('/api/x', { a: 1 })).resolves.toEqual({ ok: true });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/x');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe('{"a":1}');
    expect(init?.credentials).toBe('same-origin');
    expect((init?.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  it('calls the unauthorized handler on 401 and throws ApiError', async () => {
    fetchMock.mockResolvedValueOnce(json(401, { detail: 'login required' }));
    const error = await api.get('/api/videos').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(401);
    expect((error as ApiError).message).toBe('login required');
    expect(unauthorized).toHaveBeenCalledOnce();
  });

  it('does not redirect for other errors or when disabled', async () => {
    fetchMock.mockResolvedValueOnce(json(404, { detail: 'unknown video' }));
    await expect(api.get('/api/videos/BV1')).rejects.toMatchObject({ status: 404, message: 'unknown video' });
    fetchMock.mockResolvedValueOnce(json(401, { detail: 'invalid password' }));
    await expect(request('/api/auth/login', { method: 'POST', redirectOn401: false })).rejects.toMatchObject({
      status: 401,
    });
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it('maps network failures to status 0', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(api.get('/api/health')).rejects.toMatchObject({ status: 0 });
  });

  it('forwards cancellation and leaves abort errors unchanged', async () => {
    const controller = new AbortController();
    const error = new DOMException('Aborted', 'AbortError');
    controller.abort();
    fetchMock.mockRejectedValueOnce(error);
    await expect(api.get('/api/videos', {}, controller.signal)).rejects.toBe(error);
    expect(fetchMock.mock.calls[0]![1]?.signal).toBe(controller.signal);
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it('keeps the QR polling route and forwards its cancellation signal', async () => {
    const controller = new AbortController();
    const result = { state: 'waiting', message: null };
    fetchMock.mockResolvedValueOnce(json(200, result));
    await expect(pollQrcode('key/a b', controller.signal)).resolves.toEqual(result);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/bili/qrcode/key%2Fa%20b/status');
    expect(init?.method).toBe('GET');
    expect(init?.signal).toBe(controller.signal);
    expect(init?.credentials).toBe('same-origin');
  });

  it('handles text and empty responses', async () => {
    fetchMock.mockResolvedValueOnce(new Response('plain', { status: 200 }));
    await expect(api.get('/metrics')).resolves.toBe('plain');
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(api.delete('/api/x')).resolves.toBeNull();
  });
});

describe('login', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('returns false on a wrong password without redirecting', async () => {
    const unauthorized = vi.fn();
    setUnauthorizedHandler(unauthorized);
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(json(401, { detail: 'invalid password' })));
    await expect(login('x')).resolves.toBe(false);
    expect(unauthorized).not.toHaveBeenCalled();
  });

  it('returns true on success and rethrows server errors', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValueOnce(json(200, { ok: true })));
    await expect(login('pw')).resolves.toBe(true);
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValueOnce(json(500, {})));
    await expect(login('pw')).rejects.toMatchObject({ status: 500 });
  });
});
