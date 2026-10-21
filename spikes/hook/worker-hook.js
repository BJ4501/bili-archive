// Injected at the top of dedicated workers (Blob wrapper, see hook.js) to observe
// fetch/XHR issued from inside the worker. Reports back via postMessage.
(() => {
  const post = (d) => { try { self.postMessage({ __m0w: Object.assign({ t: Math.round(performance.now()) }, d) }); } catch (e) {} };
  // Placeholder URLs are proxied through the page (which owns the GM bridge):
  // worker -> postMessage({__m0req}) -> page hook -> GM_xmlhttpRequest -> ArrayBuffer (transferred) -> worker
  const pending = new Map(); let seq = 0;
  self.addEventListener('message', (e) => {
    const d = e.data;
    if (d && d.__m0resp) { e.stopImmediatePropagation(); const cb = pending.get(d.id); pending.delete(d.id); cb && cb(d); }
  });
  const of = self.fetch;
  if (of) self.fetch = function (i, init) {
    const u = typeof i === 'string' ? i : (i && i.url) || String(i);
    let range = null; try { range = new Headers((init && init.headers) || (i instanceof Request ? i.headers : undefined)).get('range'); } catch (e) {}
    const placeholder = /^https:\/\/bili-archive\.invalid\//.test(String(u));
    post({ type: 'w-fetch', url: String(u).slice(0, 300), range, proxied: placeholder });
    if (placeholder) {
      return new Promise((res) => {
        const id = ++seq;
        pending.set(id, (d) => res(new Response(d.buf, { status: d.status, headers: d.headers })));
        self.postMessage({ __m0req: { id, url: String(u), range } });
      });
    }
    return of.apply(this, arguments);
  };
  if (self.XMLHttpRequest) {
    const P = XMLHttpRequest.prototype, oo = P.open, os = P.send, oh = P.setRequestHeader;
    P.open = function (m, u) { this.__u = String(u); this.__r = null; return oo.apply(this, arguments); };
    P.setRequestHeader = function (k, v) { if (k.toLowerCase() === 'range') this.__r = v; return oh.apply(this, arguments); };
    P.send = function () { post({ type: 'w-xhr', url: (this.__u || '').slice(0, 300), range: this.__r }); return os.apply(this, arguments); };
  }
  post({ type: 'w-hook-installed', href: String(self.location && self.location.href).slice(0, 200) });
})();
