// Stand-in for bilibili's player bundle (M0 spike). Behaviour modelled on the
// assumptions in PRD §2.8: use __playinfo__ if present, else request playurl;
// build a SegmentBase DASH manifest from dash.video/audio; load danmaku seg.so
// (protobuf) and comments (reply/wbi/main) and render them.
(function () {
  const st = window.__INITIAL_STATE__ || {};
  const bvid = st.bvid, cid = st.videoData.cid, aid = st.aid;
  const API = 'https://api.bilibili.com';
  const log = (...a) => console.log('[sim-player]', ...a);

  function getPlayurl() {
    const pi = window.__playinfo__;
    if (pi && pi.data && pi.data.dash) { log('using __playinfo__'); return Promise.resolve(pi.data); }
    log('no __playinfo__, requesting playurl');
    return new Promise((res, rej) => {
      const x = new XMLHttpRequest();
      x.open('GET', `${API}/x/player/wbi/playurl?avid=${aid}&bvid=${bvid}&cid=${cid}&qn=0&fnver=0&fnval=4048&fourk=1&gaia_source=&from_client=BROWSER&is_main_page=true&need_fragment=false&isGaiaAvoided=false&web_location=1315873&w_rid=sim&wts=0`);
      x.withCredentials = true;
      x.responseType = 'json';
      x.onload = () => (x.response && x.response.code === 0 ? res(x.response.data) : rej(new Error('playurl code ' + (x.response && x.response.code))));
      x.onerror = rej;
      x.send();
    });
  }
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
  function rep(t, kind) {
    const sb = t.SegmentBase || {}; const sb2 = t.segment_base || {};
    const init = sb.Initialization || sb2.initialization, idx = sb.indexRange || sb2.index_range;
    const url = t.baseUrl || t.base_url;
    const extra = kind === 'video' ? ` width="${t.width}" height="${t.height}" frameRate="${t.frameRate || t.frame_rate}"` : '';
    return `<Representation id="${kind}-${t.id}-${t.codecid}" bandwidth="${t.bandwidth}" codecs="${t.codecs}" mimeType="${t.mimeType || t.mime_type}"${extra}>
      <BaseURL>${esc(url)}</BaseURL><SegmentBase indexRange="${idx}"><Initialization range="${init}"/></SegmentBase></Representation>`;
  }
  function mpd(d) {
    const dash = d.dash;
    if (!dash) throw new Error('no dash in playurl');
    const v = dash.video.filter((t) => MediaSource.isTypeSupported(`${t.mimeType || t.mime_type}; codecs="${t.codecs}"`));
    return `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" type="static" mediaPresentationDuration="PT${dash.duration}S" minBufferTime="PT${dash.minBufferTime || dash.min_buffer_time || 1.5}S">
      <Period><AdaptationSet contentType="video" segmentAlignment="true">${v.map((t) => rep(t, 'video')).join('')}</AdaptationSet>
      <AdaptationSet contentType="audio" segmentAlignment="true">${dash.audio.map((t) => rep(t, 'audio')).join('')}</AdaptationSet></Period></MPD>`;
  }
  // ---- minimal protobuf decoder for DmSegMobileReply.elems (field 1) -> {progress(2), mode(3), color(5), content(7)}
  function pbRead(buf) {
    const u8 = new Uint8Array(buf); let p = 0;
    const varint = () => { let r = 0n, s = 0n, b; do { b = u8[p++]; r |= BigInt(b & 0x7f) << s; s += 7n; } while (b & 0x80); return r; };
    const fields = (end) => { const out = []; while (p < end) { const k = Number(varint()); const f = k >> 3, w = k & 7;
      if (w === 0) out.push([f, varint()]); else if (w === 2) { const l = Number(varint()); out.push([f, u8.subarray(p, p + l)]); p += l; }
      else if (w === 1) p += 8; else if (w === 5) p += 4; } return out; };
    const elems = [];
    for (const [f, v] of fields(u8.length)) if (f === 1) {
      const o = {}; let q = 0; const s8 = v;
      const vi = () => { let r = 0n, sh = 0n, b; do { b = s8[q++]; r |= BigInt(b & 0x7f) << sh; sh += 7n; } while (b & 0x80); return r; };
      while (q < s8.length) { const k = Number(vi()); const ff = k >> 3, w = k & 7;
        if (w === 0) { const x = vi(); if (ff === 2) o.progress = Number(x); if (ff === 3) o.mode = Number(x); if (ff === 5) o.color = Number(x); }
        else if (w === 2) { const l = Number(vi()); const bytes = s8.subarray(q, q + l); q += l; if (ff === 7) o.content = new TextDecoder().decode(bytes); }
        else if (w === 1) q += 8; else if (w === 5) q += 4; }
      elems.push(o);
    }
    return elems;
  }
  function danmaku(video) {
    fetch(`${API}/x/v2/dm/wbi/web/seg.so?type=1&oid=${cid}&pid=${aid}&segment_index=1&web_location=1315873`, { credentials: 'include' })
      .then((r) => r.arrayBuffer()).then((b) => {
        const list = pbRead(b).sort((a, b) => a.progress - b.progress);
        window.__simDanmaku = list;
        const layer = document.getElementById('dm-layer'); let i = 0; let row = 0;
        video.addEventListener('timeupdate', () => {
          const t = video.currentTime * 1000;
          while (i < list.length && list[i].progress <= t) {
            const d = list[i++]; if (t - d.progress > 2000) continue;
            const el = document.createElement('div'); el.className = 'dm'; el.textContent = d.content;
            el.style.color = '#' + (d.color || 0xffffff).toString(16).padStart(6, '0');
            el.style.top = (20 + (row++ % 8) * 34) + 'px'; el.style.left = '1100px';
            layer.appendChild(el);
            el.animate([{ left: '1100px' }, { left: '-600px' }], { duration: 8000 }).onfinish = () => el.remove();
          }
        });
        video.addEventListener('seeked', () => { i = list.findIndex((d) => d.progress >= video.currentTime * 1000); if (i < 0) i = list.length; });
      });
  }
  function comments() {
    const host = document.getElementById('comments');
    const root = host.attachShadow({ mode: 'open' });  // bilibili uses <bili-comments> web components with shadow DOM
    fetch(`${API}/x/v2/reply/wbi/main?oid=${aid}&type=1&mode=3&pagination_str=${encodeURIComponent('{"offset":""}')}&plat=1&web_location=1315875`, { credentials: 'include' })
      .then((r) => r.json()).then((j) => {
        const d = j.data;
        root.innerHTML = `<style>.r{border-bottom:1px solid #eee;padding:8px 0;font-size:14px}.u{color:#fb7299;font-size:13px}</style>
          <h3>评论 ${d.cursor.all_count}</h3>` + d.replies.map((r) =>
          `<div class="r"><div class="u">${esc(r.member.uname)} · ${r.reply_control && r.reply_control.time_desc || ''} · 赞 ${r.like}</div><div>${esc(r.content.message)}</div></div>`).join('');
      });
  }
  getPlayurl().then((d) => {
    const video = document.getElementById('v');
    const url = URL.createObjectURL(new Blob([mpd(d)], { type: 'application/dash+xml' }));
    const p = dashjs.MediaPlayer().create();
    p.updateSettings({ debug: { logLevel: dashjs.Debug.LOG_LEVEL_WARNING } });
    p.initialize(video, url, true);
    window.__simPlayer = p;
    danmaku(video);
    if (location.search.includes('worker')) {  // A2 PoC: segment fetch from a dedicated worker
      const w = new Worker('/sim/seg-worker.js');
      const t = d.dash.video[0];
      w.onmessage = (e) => { window.__simWorkerResult = e.data; log('worker result', JSON.stringify(e.data)); };
      w.postMessage({ url: t.baseUrl, range: 'bytes=' + (t.SegmentBase || {}).Initialization });
    }
  }).catch((e) => { console.error('[sim-player] failed', e); document.title = 'PLAYER ERROR ' + e.message; });
  comments();
})();
