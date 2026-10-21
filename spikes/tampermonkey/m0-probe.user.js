// ==UserScript==
// @name         Bili-Archive M0 probe
// @namespace    bili-archive-m0
// @version      0.1.1
// @description  M0 spike: document-start timing + page<->sandbox postMessage ArrayBuffer bridge + GM_xmlhttpRequest throughput
// @match        https://www.bilibili.com/video/*
// @match        http://127.0.0.1:8770/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      127.0.0.1
// ==/UserScript==
(function () {
  'use strict';
  const T = performance.now();
  const CHAN = 'm0-' + Math.random().toString(36).slice(2);
  const sandboxInfo = {
    t: T, readyState: document.readyState, hasDocEl: !!document.documentElement,
    scriptsInDom: document.scripts ? document.scripts.length : -1,
    sameWindowAsPage: typeof unsafeWindow !== 'undefined' ? unsafeWindow === window : null,
  };

  // ---- page-context part (F-US-1: injected as an independent script, no GM API)
  function pageMain(chan, sandboxInfo) {
    const ev = [];
    const push = (type, d) => ev.push(Object.assign({ t: Math.round(performance.now() * 10) / 10, type }, d));
    window.__m0tm = { events: ev, sandbox: sandboxInfo, chan };
    push('page-hook-installed', { readyState: document.readyState, scriptsInDom: document.scripts.length });
    for (const name of ['__playinfo__', '__INITIAL_STATE__']) {
      let val;
      Object.defineProperty(window, name, {
        configurable: true,
        get() { return name === '__playinfo__' ? undefined : val; },   // F-US-4: keep __playinfo__ empty
        set(v) {
          const cs = document.currentScript;
          push('init-set', { name, byInlineScript: !!(cs && !cs.src), scriptsInDom: document.scripts.length });
          if (name === '__playinfo__') window.__m0tm.stash = v; else val = v;
        },
      });
    }
    // bridge: page -> sandbox (postMessage, channel id) -> GM_xmlhttpRequest -> ArrayBuffer back
    let seq = 0; const pending = new Map();
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (e.source !== window || !d || d.chan !== chan || d.dir !== 'res') return;
      const cb = pending.get(d.id); pending.delete(d.id); cb && cb(d);
    });
    const gm = (url, range) => new Promise((res) => {
      const id = ++seq; pending.set(id, res);
      window.postMessage({ chan, dir: 'req', id, url, range }, '*');
    });
    window.__m0tm.gm = gm;
    window.__m0tm.bench = async (url, totalMB, chunkMB) => {
      const total = totalMB * 1048576, chunk = chunkMB * 1048576;
      let bytes = 0, n = 0, firstBox = null, types = new Set(), err = null;
      const t0 = performance.now();
      for (let off = 0; off < total; off += chunk) {
        const d = await gm(url, `bytes=${off}-${Math.min(off + chunk, total) - 1}`);
        if (d.error) { err = d.error; break; }
        types.add(Object.prototype.toString.call(d.buf));
        if (!(d.buf instanceof ArrayBuffer)) { err = 'not an ArrayBuffer in page world: ' + Object.prototype.toString.call(d.buf); break; }
        if (n === 0) firstBox = String.fromCharCode(...new Uint8Array(d.buf, 4, 4));
        bytes += d.buf.byteLength; n++;
      }
      const ms = performance.now() - t0;
      return { chunkMB, n, bytes, ms, MBps: bytes / 1e6 / (ms / 1000), firstBox, types: [...types], err };
    };
  }

  const s = document.createElement('script');
  s.textContent = `(${pageMain})(${JSON.stringify(CHAN)}, ${JSON.stringify(sandboxInfo)});`;
  (document.head || document.documentElement).appendChild(s);
  s.remove();

  // ---- sandbox part: serve bridge requests with GM_xmlhttpRequest(arraybuffer)
  let transferOk = null, nreq = 0;
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.chan !== CHAN || d.dir !== 'req') return;   // (e.source differs across worlds; channel id is the check)
    document.documentElement.dataset.m0Req = String(++nreq);
    GM_xmlhttpRequest({
      method: 'GET', url: d.url, headers: d.range ? { Range: d.range } : {}, responseType: 'arraybuffer',
      onload: (r) => {
        const buf = r.response;
        const msg = { chan: CHAN, dir: 'res', id: d.id, status: r.status, buf };
        try { window.postMessage(msg, '*', [buf]); transferOk = true; }
        catch (err) { transferOk = String(err); window.postMessage(msg, '*'); }
        document.documentElement.dataset.m0Transfer = String(transferOk);
      },
      onerror: (r) => (document.documentElement.dataset.m0GmErr = JSON.stringify(r).slice(0, 200)) && window.postMessage({ chan: CHAN, dir: 'res', id: d.id, error: 'GM error ' + (r && r.error) }, '*'),
    });
  });
  document.documentElement && (document.documentElement.dataset.m0Sandbox = JSON.stringify(sandboxInfo));
})();
