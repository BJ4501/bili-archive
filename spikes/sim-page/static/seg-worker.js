// Simulated "player worker" that fetches media ranges off the main thread (A2 PoC).
self.onmessage = async (e) => {
  const { url, range } = e.data;
  const t = performance.now();
  try {
    const r = await fetch(url, { headers: { Range: range } });
    const b = new Uint8Array(await r.arrayBuffer());
    const box = String.fromCharCode(...b.subarray(4, 8));
    self.postMessage({ ok: true, status: r.status, bytes: b.byteLength, firstBox: box, ms: performance.now() - t });
  } catch (err) {
    self.postMessage({ ok: false, error: String(err) });
  }
};
