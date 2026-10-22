// Stand-in for bilibili's player bundle (userscript e2e). Modelled on PRD §2.8 assumptions:
// use __playinfo__ if present, else request playurl; DASH via dash.js from a SegmentBase MPD;
// danmaku seg.so per 6-minute segment of currentTime; view + /x/player/wbi/v2 + subtitle_url;
// SPA navigation by pushState. UGC is rendered with textContent only.
(function () {
  'use strict'
  const API = 'https://api.bilibili.com'
  const SEGMENT_SECONDS = 360
  const sim = (window.__sim = {
    state: 'loading',
    bvid: null,
    cid: null,
    playurlSource: null,
    playurlRequests: 0,
    view: null,
    danmaku: [],
    segments: [],
    subtitle: null,
    worker: null,
    errors: [],
    navigations: 0,
  })
  const st = window.__INITIAL_STATE__
  if (!st || (st.error && st.error.code)) {
    sim.state = 'error-page'
    return
  }
  const video = document.getElementById('v')
  const layer = document.getElementById('dm-layer')
  const subtitleEl = document.getElementById('sim-subtitle')
  let player = null
  let generation = 0

  const fail = (where, err) => {
    sim.errors.push(where + ': ' + (err && err.message ? err.message : String(err)))
    console.error('[sim-player]', where, err)
  }
  const query = (params) => new URLSearchParams(params).toString()

  function getJson(url) {
    return fetch(url, { credentials: 'include' }).then((r) => r.json())
  }

  function requestPlayurl(s) {
    sim.playurlRequests += 1
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest()
      const params = { avid: s.aid, bvid: s.bvid, cid: s.cid, qn: 0, fnver: 0, fnval: 4048, fourk: 1, from_client: 'BROWSER', web_location: 1315873 }
      x.open('GET', API + '/x/player/wbi/playurl?' + query(params))
      x.withCredentials = true
      x.responseType = 'json'
      x.onload = () => (x.response && x.response.code === 0 ? resolve(x.response.data) : reject(new Error('playurl code ' + (x.response && x.response.code))))
      x.onerror = () => reject(new Error('playurl network error'))
      x.send()
    })
  }

  function getPlayurl(s, initial) {
    const pi = initial ? window.__playinfo__ : null
    if (pi && pi.data && pi.data.dash) {
      sim.playurlSource = 'playinfo'
      return Promise.resolve(pi.data)
    }
    sim.playurlSource = 'xhr'
    return requestPlayurl(s)
  }

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const pick = (t, a, b) => (t[a] !== undefined ? t[a] : t[b])

  function representation(t, kind) {
    const sb = t.SegmentBase || {}
    const sb2 = t.segment_base || {}
    const init = sb.Initialization || sb2.initialization
    const index = sb.indexRange || sb2.index_range
    const extra = kind === 'video' ? ` width="${t.width}" height="${t.height}" frameRate="${pick(t, 'frameRate', 'frame_rate')}"` : ''
    return `<Representation id="${kind}-${t.id}-${t.codecid}" bandwidth="${t.bandwidth}" codecs="${esc(t.codecs)}" mimeType="${esc(pick(t, 'mimeType', 'mime_type'))}"${extra}>` +
      `<BaseURL>${esc(pick(t, 'baseUrl', 'base_url'))}</BaseURL><SegmentBase indexRange="${index}"><Initialization range="${init}"/></SegmentBase></Representation>`
  }

  function mpd(d) {
    const dash = d.dash
    if (!dash) throw new Error('no dash in playurl')
    const playable = (t) => MediaSource.isTypeSupported(`${pick(t, 'mimeType', 'mime_type')}; codecs="${t.codecs}"`)
    const videos = dash.video.filter(playable)
    const audios = (dash.audio || []).filter(playable)
    return `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" type="static" mediaPresentationDuration="PT${dash.duration}S" minBufferTime="PT${pick(dash, 'minBufferTime', 'min_buffer_time') || 1.5}S">` +
      `<Period><AdaptationSet contentType="video" segmentAlignment="true">${videos.map((t) => representation(t, 'video')).join('')}</AdaptationSet>` +
      (audios.length ? `<AdaptationSet contentType="audio" segmentAlignment="true">${audios.map((t) => representation(t, 'audio')).join('')}</AdaptationSet>` : '') +
      '</Period></MPD>'
  }

  // ---- DmSegMobileReply decoder: elems(1) -> id(1) progress(2) mode(3) fontsize(4) color(5) content(7)
  function decodeSegment(buf) {
    const u8 = new Uint8Array(buf)
    const read = (bytes, start, end, onField) => {
      let p = start
      const varint = () => {
        let r = 0n, s = 0n, b
        do { b = bytes[p++]; r |= BigInt(b & 0x7f) << s; s += 7n } while (b & 0x80)
        return r
      }
      while (p < end) {
        const key = Number(varint())
        const field = key >> 3, wire = key & 7
        if (wire === 0) onField(field, varint())
        else if (wire === 2) { const len = Number(varint()); onField(field, bytes.subarray(p, p + len)); p += len }
        else if (wire === 1) p += 8
        else if (wire === 5) p += 4
        else throw new Error('bad wire type ' + wire)
      }
    }
    const elems = []
    read(u8, 0, u8.length, (field, value) => {
      if (field !== 1) return
      const e = {}
      read(value, 0, value.length, (f, v) => {
        if (f === 1) e.id = String(v)
        else if (f === 2) e.progress = Number(v)
        else if (f === 3) e.mode = Number(v)
        else if (f === 4) e.fontsize = Number(v)
        else if (f === 5) e.color = Number(v)
        else if (f === 7) e.content = new TextDecoder().decode(v)
      })
      elems.push(e)
    })
    return elems
  }

  function loadSegment(s, index, gen) {
    if (sim.segments.some((x) => x.index === index)) return
    const entry = { index, status: 0, count: 0 }
    sim.segments.push(entry)
    const params = { type: 1, oid: s.cid, pid: s.aid, segment_index: index, web_location: 1315873 }
    fetch(API + '/x/v2/dm/wbi/web/seg.so?' + query(params), { credentials: 'include' })
      .then((r) => { entry.status = r.status; return r.status === 304 ? new ArrayBuffer(0) : r.arrayBuffer() })
      .then((buf) => {
        if (gen !== generation) return
        const elems = decodeSegment(buf)
        entry.count = elems.length
        sim.danmaku.push(...elems)
        sim.danmaku.sort((a, b) => a.progress - b.progress)
      })
      .catch((err) => fail('seg.so', err))
  }

  let shown = new Set()
  let row = 0
  function renderDanmaku() {
    const now = video.currentTime * 1000
    for (const d of sim.danmaku) {
      if (d.progress > now || now - d.progress > 1500 || shown.has(d.id)) continue
      shown.add(d.id)
      const el = document.createElement('div')
      el.className = 'dm'
      el.textContent = d.content
      el.style.color = '#' + (d.color || 0xffffff).toString(16).padStart(6, '0')
      el.style.top = 20 + (row++ % 8) * 34 + 'px'
      el.style.left = '1100px'
      layer.appendChild(el)
      el.animate([{ left: '1100px' }, { left: '-600px' }], { duration: 8000 }).onfinish = () => el.remove()
    }
  }

  function renderSubtitle() {
    const sub = sim.subtitle
    if (!sub || !sub.body) return
    const t = video.currentTime
    const line = sub.body.find((l) => l.from <= t && t < l.to)
    subtitleEl.textContent = line ? line.content : ''
  }

  function loadSubtitles(s, gen) {
    getJson(API + '/x/player/wbi/v2?' + query({ aid: s.aid, cid: s.cid, bvid: s.bvid }))
      .then((j) => {
        const list = (j.data && j.data.subtitle && j.data.subtitle.subtitles) || []
        if (!list.length || gen !== generation) return
        const url = new URL(list[0].subtitle_url, location.href).href
        sim.subtitle = { lan: list[0].lan, url, body: null }
        return getJson(url).then((bcc) => {
          if (gen === generation) sim.subtitle.body = bcc.body || []
        })
      })
      .catch((err) => fail('subtitle', err))
  }

  function loadView(s, gen) {
    return getJson(API + '/x/web-interface/wbi/view?' + query({ bvid: s.bvid }))
      .then((j) => {
        if (gen !== generation) return null
        if (j.code !== 0) throw new Error('view code ' + j.code)
        sim.view = { title: j.data.title, aid: j.data.aid, cid: j.data.cid }
        return j.data
      })
  }

  function startWorker(d) {
    const t = d.dash.video[0]
    const sb = t.SegmentBase || t.segment_base || {}
    const init = sb.Initialization || sb.initialization
    const w = new Worker('/sim/seg-worker.js')
    w.onmessage = (e) => { sim.worker = e.data }
    w.postMessage({ url: pick(t, 'baseUrl', 'base_url'), range: 'bytes=' + init })
  }

  function reset() {
    generation += 1
    if (player) { player.destroy(); player = null }
    sim.danmaku = []
    sim.segments = []
    sim.subtitle = null
    sim.worker = null
    shown = new Set()
    layer.textContent = ''
    subtitleEl.textContent = ''
  }

  function play(s, initial) {
    reset()
    const gen = generation
    sim.state = 'loading'
    sim.bvid = s.bvid
    sim.cid = s.cid
    getPlayurl(s, initial)
      .then((d) => {
        if (gen !== generation) return
        const url = URL.createObjectURL(new Blob([mpd(d)], { type: 'application/dash+xml' }))
        player = dashjs.MediaPlayer().create()
        player.updateSettings({ debug: { logLevel: dashjs.Debug.LOG_LEVEL_WARNING } })
        player.initialize(video, url, true)
        sim.state = 'playing'
        if (new URLSearchParams(location.search).has('worker')) startWorker(d)
      })
      .catch((err) => { sim.state = 'error'; fail('playurl', err) })
    loadSegment(s, 1, gen)
    loadSubtitles(s, gen)
    document.getElementById('comments').load(s.aid)
  }

  video.addEventListener('timeupdate', () => {
    if (sim.bvid) loadSegment({ aid: current.aid, cid: current.cid }, Math.floor(video.currentTime / SEGMENT_SECONDS) + 1, generation)
    renderDanmaku()
    renderSubtitle()
  })
  video.addEventListener('seeked', () => { shown = new Set() })

  let current = null
  function setTitle(title) {
    document.querySelector('h1.video-title').textContent = title
    document.title = title + '_哔哩哔哩_bilibili'
  }

  function navigate(bvid) {
    sim.navigations += 1
    generation += 1
    const gen = generation
    loadView({ bvid }, gen)
      .then((v) => {
        if (!v) return
        const p = Number(new URLSearchParams(location.search).get('p') || 1)
        const page = (v.pages || []).find((x) => x.page === p) || { cid: v.cid }
        current = { bvid: v.bvid, aid: v.aid, cid: page.cid }
        setTitle(v.title)
        document.getElementById('v_desc').textContent = v.desc
        play(current, false)
      })
      .catch((err) => { sim.state = 'error'; fail('navigate', err) })
  }

  document.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[data-bvid]')
    if (!a) return
    e.preventDefault()
    history.pushState(null, '', a.getAttribute('href'))
    navigate(a.dataset.bvid)
  })
  window.addEventListener('popstate', () => {
    const m = /\/video\/(BV\w+)/.exec(location.pathname)
    if (m) navigate(m[1])
  })

  document.getElementById('dm-send').addEventListener('click', () => {
    const input = document.getElementById('dm-input')
    const body = new URLSearchParams({ type: 1, oid: current.cid, msg: input.value, bvid: current.bvid, progress: Math.round(video.currentTime * 1000), color: 16777215, fontsize: 25, pool: 0, mode: 1, rnd: Date.now(), csrf: 'sim' })
    fetch(API + '/x/v2/dm/post', { method: 'POST', credentials: 'include', body })
      .then((r) => r.json())
      .then((j) => { sim.dmPost = j.code; input.value = '' })
      .catch((err) => fail('dm/post', err))
  })

  current = { bvid: st.bvid, aid: st.aid, cid: st.videoData.cid }
  play(current, true)
  loadView(current, generation).catch((err) => fail('view', err))
})()
