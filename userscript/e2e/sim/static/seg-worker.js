// Simulated "player worker" that fetches a media range off the main thread (F-US-6 Worker case).
self.onmessage = async (e) => {
  const { url, range } = e.data
  try {
    const r = await fetch(url, { headers: { Range: range } })
    const b = new Uint8Array(await r.arrayBuffer())
    self.postMessage({ ok: true, url, status: r.status, bytes: b.byteLength, firstBox: String.fromCharCode(...b.subarray(4, 8)) })
  } catch (err) {
    self.postMessage({ ok: false, url, error: String(err) })
  }
}
