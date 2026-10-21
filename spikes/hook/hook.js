// M0 spike: page-context hook, injected via Playwright page.add_init_script to
// emulate a Tampermonkey `@run-at document-start` script that injects into the
// page context (F-US-1). Config comes from window.__M0_CFG (set by a prior init
// script). Everything is logged into window.__m0.events with performance.now().
(() => {
  'use strict';
  const CFG = Object.assign({
    suppressPlayinfo: false,   // F-US-4: keep __playinfo__ empty
    playurlDelayMs: 0,         // A1(c): delay the playurl response
    nas: false,                // A3: replace responses with mock-NAS data
    segMode: 'route',          // 'route' (network-level) | 'bridge' (hook + ArrayBuffer)
    hookWorkers: false,        // A2: inject hook into dedicated workers
  }, window.__M0_CFG || {});
  const T0 = 0; // times are performance.now(), i.e. ms since navigation start
  const ev = [];
  const now = () => Math.round((performance.now() - T0) * 10) / 10;
  const push = (type, data) => { const e = Object.assign({ t: now(), type }, data); ev.push(e); return e; };
  window.__m0 = { events: ev, cfg: CFG, stash: {} };

  push('hook-installed', {
    readyState: document.readyState,
    scriptsInDom: document.scripts ? document.scripts.length : -1,
    hasDocEl: !!document.documentElement,
    url: location.href,
  });

  // ---------------------------------------------------------------- rules (F-US-13)
  const RULES = {
    playurl: /\/x\/player\/(wbi\/)?playurl(\?|$)/,
    view: /\/x\/web-interface\/(wbi\/)?view(\?|$)/,
    dmseg: /\/x\/v2\/dm\/(wbi\/)?web\/seg\.so(\?|$)/,
    replyMain: /\/x\/v2\/reply\/wbi\/main(\?|$)/,
    replyReply: /\/x\/v2\/reply\/reply(\?|$)/,
    playerV2: /\/x\/player\/wbi\/v2(\?|$)/,
    placeholder: /^https:\/\/bili-archive\.invalid\//,
    media: /\.m4s(\?|$)|\.mp4(\?|$)|\.flv(\?|$)/,
  };
  const classify = (u) => {
    for (const k of Object.keys(RULES)) if (RULES[k].test(u)) return k;
    return null;
  };
  const abs = (u) => { try { return new URL(u, location.href).href; } catch (e) { return String(u); } };

  // ---------------------------------------------------------------- init data setters
  function trap(name, suppress) {
    let val;
    const desc = Object.getOwnPropertyDescriptor(window, name);
    if (desc) push('trap-preexisting', { name });
    Object.defineProperty(window, name, {
      configurable: true,
      get() { return suppress ? undefined : val; },
      set(v) {
        const cs = document.currentScript;
        push('init-set', {
          name,
          suppressed: !!suppress,
          readyState: document.readyState,
          scriptsInDom: document.scripts.length,
          byInlineScript: !!(cs && !cs.src),
          scriptSrc: cs ? (cs.src || '(inline)') : null,
          keys: v && typeof v === 'object' ? Object.keys(v).slice(0, 30) : typeof v,
        });
        if (suppress) window.__m0.stash[name] = v; else val = v;
      },
    });
  }
  trap('__playinfo__', CFG.suppressPlayinfo);
  trap('__INITIAL_STATE__', false);

  // ---------------------------------------------------------------- bridge (emulated GM_xmlhttpRequest)
  // window.__m0_gm is a Playwright expose_function; returns {status, headers, b64}
  const b64ToBuf = (b64) => {
    const bin = atob(b64); const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8.buffer;
  };
  async function gm(req) {
    const t = now();
    const r = await window.__m0_gm(req);
    const t2 = now();
    const buf = b64ToBuf(r.b64);
    push('gm', { url: req.url, range: req.range || null, status: r.status, bytes: buf.byteLength, rtt: t2 - t, decode: now() - t2 });
    return { status: r.status, headers: r.headers, buf };
  }
  // map a bilibili API url -> mock NAS compat url (returns null if not taken over)
  function compatUrl(kind, u) {
    if (!CFG.nas) return null;
    const q = new URL(u).searchParams;
    const bv = CFG.nasBvid;
    switch (kind) {
      case 'playurl': return `/compat/playurl?bvid=${bv}&cid=${q.get('cid')}&qn=${q.get('qn') || ''}&mode=proxy`;
      case 'view': return `/compat/view?bvid=${bv}`;
      case 'dmseg': return `/compat/dm/seg.so?oid=${q.get('oid')}&segment_index=${q.get('segment_index')}`;
      case 'replyMain': return `/compat/reply/main?oid=${q.get('oid')}&mode=${q.get('mode') || ''}&pagination_str=${encodeURIComponent(q.get('pagination_str') || '')}`;
      case 'replyReply': return `/compat/reply/reply?oid=${q.get('oid')}&root=${q.get('root')}&pn=${q.get('pn') || 1}&ps=${q.get('ps') || 10}`;
      case 'playerV2': return null; // pass-through in spike (subtitle rewrite not needed)
      case 'placeholder': return u; // bridge maps it
    }
    return null;
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------------------------------------------------------------- fetch
  const origFetch = window.fetch;
  window.fetch = async function (input, init) {
    const url = abs(typeof input === 'string' ? input : (input && input.url) || String(input));
    const kind = classify(url);
    let range = null;
    try {
      const h = new Headers((init && init.headers) || (input instanceof Request ? input.headers : undefined));
      range = h.get('range');
    } catch (e) {}
    const e = push('fetch', { url: url.slice(0, 300), kind, range, method: (init && init.method) || 'GET' });
    if (kind === 'playurl' && CFG.playurlDelayMs) { await sleep(CFG.playurlDelayMs); e.delayed = CFG.playurlDelayMs; }
    const cu = kind && compatUrl(kind, url);
    if (cu && (kind !== 'placeholder' || CFG.segMode === 'bridge')) {
      const r = await gm({ url: cu, range });
      e.servedBy = 'nas';
      const resp = new Response(r.buf, { status: r.status, headers: r.headers });
      Object.defineProperty(resp, 'url', { value: url });
      return resp;
    }
    return origFetch.apply(this, arguments);
  };

  // ---------------------------------------------------------------- XHR
  const XP = XMLHttpRequest.prototype;
  const oOpen = XP.open, oSend = XP.send, oSRH = XP.setRequestHeader;
  XP.open = function (method, url) {
    this.__m0 = { method, url: abs(url), headers: {} };
    return oOpen.apply(this, arguments);
  };
  XP.setRequestHeader = function (k, v) {
    if (this.__m0) this.__m0.headers[k.toLowerCase()] = v;
    return oSRH.apply(this, arguments);
  };
  function fakeXhr(xhr, status, headers, buf) {
    const rt = xhr.responseType;
    let body = buf;
    if (rt === '' || rt === 'text') body = new TextDecoder().decode(buf);
    else if (rt === 'json') body = JSON.parse(new TextDecoder().decode(buf));
    else if (rt === 'blob') body = new Blob([buf]);
    const hdrs = Object.entries(headers || {}).map(([k, v]) => `${k}: ${v}`).join('\r\n');
    const def = (k, v) => Object.defineProperty(xhr, k, { configurable: true, get: () => v });
    def('readyState', 4); def('status', status); def('statusText', status === 206 ? 'Partial Content' : 'OK');
    def('response', body); def('responseURL', xhr.__m0.url);
    if (rt === '' || rt === 'text') def('responseText', body);
    xhr.getAllResponseHeaders = () => hdrs;
    xhr.getResponseHeader = (k) => { k = k.toLowerCase(); for (const [a, b] of Object.entries(headers || {})) if (a.toLowerCase() === k) return b; return null; };
    const n = buf.byteLength;
    xhr.dispatchEvent(new Event('readystatechange'));
    xhr.dispatchEvent(new ProgressEvent('progress', { lengthComputable: true, loaded: n, total: n }));
    xhr.dispatchEvent(new ProgressEvent('load', { lengthComputable: true, loaded: n, total: n }));
    xhr.dispatchEvent(new ProgressEvent('loadend', { lengthComputable: true, loaded: n, total: n }));
  }
  XP.send = function (body) {
    const m = this.__m0 || {};
    const kind = classify(m.url || '');
    const e = push('xhr', { url: (m.url || '').slice(0, 300), kind, range: m.headers ? m.headers.range || null : null, method: m.method, responseType: this.responseType });
    const cu = kind && compatUrl(kind, m.url);
    const take = cu && (kind !== 'placeholder' || CFG.segMode === 'bridge');
    const doSend = () => oSend.call(this, body);
    if (take) {
      e.servedBy = 'nas';
      (async () => {
        if (kind === 'playurl' && CFG.playurlDelayMs) { e.delayed = CFG.playurlDelayMs; await sleep(CFG.playurlDelayMs); }
        const r = await gm({ url: cu, range: m.headers.range || null });
        fakeXhr(this, r.status, r.headers, r.buf);
      })();
      return;
    }
    if (kind === 'playurl' && CFG.playurlDelayMs) { e.delayed = CFG.playurlDelayMs; setTimeout(doSend, CFG.playurlDelayMs); return; }
    return doSend();
  };

  // ---------------------------------------------------------------- Workers / SW / WebRTC observation
  const OW = window.Worker;
  if (OW) {
    window.Worker = function (url, opts) {
      const u = abs(url);
      push('worker-new', { url: u.slice(0, 300), opts: opts || null });
      if (CFG.hookWorkers && window.__M0_WORKER_HOOK) {
        // Blob wrapper: run our hook first, then the original script.
        const isModule = opts && opts.type === 'module';
        const src = isModule
          ? `${window.__M0_WORKER_HOOK}\nimport ${JSON.stringify(u)};`
          : `${window.__M0_WORKER_HOOK}\nimportScripts(${JSON.stringify(u)});`;
        const blobUrl = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
        const w = new OW(blobUrl, opts);
        w.addEventListener('message', (m) => {
          const d = m.data;
          if (d && d.__m0w) { m.stopImmediatePropagation(); push('worker-msg', d.__m0w); }
          else if (d && d.__m0req) {  // proxy request from inside the worker
            m.stopImmediatePropagation();
            const q = d.__m0req;
            gm({ url: q.url, range: q.range }).then((r) => {
              const n = r.buf.byteLength;
              w.postMessage({ __m0resp: 1, id: q.id, status: r.status, headers: r.headers, buf: r.buf }, [r.buf]);
              push('worker-proxied', { id: q.id, bytes: n, transferred: r.buf.byteLength === 0 });
            });
          }
        });
        return w;
      }
      return new OW(url, opts);
    };
    window.Worker.prototype = OW.prototype;
  }
  if (window.SharedWorker) {
    const OSW = window.SharedWorker;
    window.SharedWorker = function (url, o) { push('sharedworker-new', { url: abs(url) }); return new OSW(url, o); };
    window.SharedWorker.prototype = OSW.prototype;
  }
  if (navigator.serviceWorker) {
    const oReg = navigator.serviceWorker.register.bind(navigator.serviceWorker);
    navigator.serviceWorker.register = function (u, o) { push('sw-register', { url: abs(u) }); return oReg(u, o); };
  }
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection']) {
    const O = window[name];
    if (!O) continue;
    window[name] = function (cfg) { push('rtc-new', { name, cfg: JSON.stringify(cfg || {}).slice(0, 300) }); return new O(cfg); };
    window[name].prototype = O.prototype;
  }
  const oCOU = URL.createObjectURL;
  URL.createObjectURL = function (o) {
    const r = oCOU.apply(this, arguments);
    if (o && o.constructor && o.constructor.name === 'MediaSource') push('mse-objecturl', {});
    return r;
  };
  if (window.MediaSource) {
    const oASB = MediaSource.prototype.addSourceBuffer;
    MediaSource.prototype.addSourceBuffer = function (mime) { push('mse-addsb', { mime }); return oASB.apply(this, arguments); };
  }

  // ---------------------------------------------------------------- F-US-7 DOM title/desc replacement
  if (CFG.nas) {
    const nasView = gm({ url: `/compat/view?bvid=${CFG.nasBvid}` })
      .then((r) => JSON.parse(new TextDecoder().decode(r.buf)).data);
    document.addEventListener('DOMContentLoaded', async () => {
      const v = await nasView;
      const h1 = document.querySelector('h1.video-title');
      if (h1) { h1.textContent = v.title; h1.title = v.title; }
      const desc = document.querySelector('#v_desc .desc-info-text, #v_desc');
      if (desc && v.desc) desc.textContent = v.desc;
      document.title = `${v.title}_哔哩哔哩_bilibili`;
      push('dom-replace', { title: v.title, h1: !!h1, desc: !!desc });
    });
  }

  // ---------------------------------------------------------------- media events
  for (const n of ['loadstart', 'loadedmetadata', 'canplay', 'playing', 'waiting', 'seeking', 'seeked', 'error', 'pause']) {
    document.addEventListener(n, (e) => {
      if (!(e.target instanceof HTMLMediaElement)) return;
      const v = e.target;
      push('media', { name: n, currentTime: v.currentTime, src: (v.currentSrc || '').slice(0, 80), err: v.error ? v.error.code + ':' + v.error.message : null });
    }, true);
  }
})();
