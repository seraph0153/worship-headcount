// 한 번 받은 파일을 휴대폰에 보관해, 다음부터 빨리 열리고 인터넷 없이도 쓰게 한다.
// 사진은 여기에 저장하지 않는다.
const VER = 'v3';      // 화면 파일 판 (고치면 올린다)
const BIGVER = 'm1';   // 모델·실행 파일 판 (바뀔 때만 올린다)
const BIG = ['model/yolo-head-nano.onnx', 'ort/ort-wasm-simd-threaded.wasm', 'ort/ort-wasm-simd-threaded.mjs', 'ort/ort.wasm.min.js'];
const SHELL = ['./', 'index.html', 'app.js', 'counter.js', 'detect-worker.js', 'manifest.webmanifest', 'icon-192.png', 'apple-touch-icon.png'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open('shell-' + VER).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== 'shell-' + VER && k !== 'big-' + BIGVER).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const rel = url.pathname.slice(new URL('./', self.registration.scope).pathname.length);
  if (BIG.includes(rel)) {
    // 큰 파일: 보관한 것을 먼저 쓴다
    e.respondWith(caches.open('big-' + BIGVER).then(async (c) => {
      const hit = await c.match(e.request);
      if (hit) return hit;
      const res = await fetch(e.request);
      if (res.ok) c.put(e.request, res.clone());
      return res;
    }));
  } else {
    // 화면 파일: 새 것을 먼저 받고, 안 되면 보관한 것을 쓴다
    e.respondWith(fetch(e.request).then((res) => {
      if (res.ok) caches.open('shell-' + VER).then((c) => c.put(e.request, res.clone()));
      return res;
    }).catch(() => caches.match(e.request).then((r) => r || caches.match('index.html'))));
  }
});
