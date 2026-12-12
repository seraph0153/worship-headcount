// 사진을 여러 조각으로 나눠 머리를 찾고, 겹친 결과를 하나로 합치는 부분.
const SIZE = 640;          // 모델이 받는 그림 크기
const KEEP_MIN = 0.05;     // 이 점수보다 낮은 후보는 버린다 (민감도 조절용으로 넉넉히 남김)

export const DEFAULTS = {
  maxSide: 3000,            // 사진 긴 변을 이 크기로 줄여서 센다
  levels: [0, 1200, 640],   // 0 = 사진 전체 한 번, 나머지 = 이 크기 조각으로 나눠 보기
  overlap: 0.3,             // 조각끼리 겹치는 비율
  threshold: 0.3,           // 처음 보여 줄 때 쓰는 점수 기준
};

let workers = [];
let readyPromise = null;
let seq = 0;
const pending = new Map();

async function fetchModel(url, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('모델 파일을 받지 못했어요 (' + res.status + ')');
  // 서버가 압축해서 보내면 Content-Length가 실제 크기보다 작다 → 알려진 크기를 쓴다
  const MODEL_BYTES = 12265630;
  const len = Number(res.headers.get('Content-Length')) || 0;
  const total = res.headers.get('Content-Encoding') || !len ? MODEL_BYTES : len;
  if (!res.body || !res.body.getReader) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const parts = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value); got += value.length;
    onProgress && onProgress(got, total);
  }
  const buf = new Uint8Array(got); let o = 0;
  for (const p of parts) { buf.set(p, o); o += p.length; }
  return buf;
}

function startWorker(base, model) {
  return new Promise((resolve, reject) => {
    const w = new Worker(new URL('detect-worker.js', base));
    w.busy = 0;
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'ready') resolve(w);
      else if (m.type === 'out' || m.type === 'error') {
        const p = pending.get(m.id);
        if (!p) { if (m.type === 'error') reject(new Error(m.message)); return; }
        pending.delete(m.id); w.busy--;
        m.type === 'out' ? p.resolve(m) : p.reject(new Error(m.message));
      }
    };
    w.onerror = (e) => reject(new Error(e.message || '모델을 여는 중 문제가 생겼어요'));
    const copy = model.slice();
    w.postMessage({ type: 'init', model: copy.buffer }, [copy.buffer]);
  });
}

// 휴대폰 성능에 맞춰 1~2개의 일꾼(워커)을 띄운다
export function initDetector(onProgress) {
  if (readyPromise) return readyPromise;
  const base = new URL('.', import.meta.url);
  readyPromise = (async () => {
    const model = await fetchModel(new URL('model/yolo-head-nano.onnx', base).href, onProgress);
    onProgress && onProgress(-1, 0); // 다 받음 → 실행 파일 여는 중
    const n = Math.max(1, Math.min(2, (navigator.hardwareConcurrency || 2) - 1));
    workers = [await startWorker(base, model)];
    for (let i = 1; i < n; i++) {
      try { workers.push(await startWorker(base, model)); } catch (e) { break; }
    }
    return workers.length;
  })();
  readyPromise.catch(() => { readyPromise = null; });
  return readyPromise;
}

function run(data) {
  const id = ++seq;
  const w = workers.reduce((a, b) => (b.busy < a.busy ? b : a));
  w.busy++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ type: 'run', id, data, size: SIZE }, [data.buffer]);
  });
}

// 사진을 처리용 크기의 캔버스로 만든다
export function toWorkCanvas(img, maxSide = DEFAULTS.maxSide) {
  const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
  const s = Math.min(1, maxSide / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.round(w0 * s); c.height = Math.round(h0 * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}

function starts(len, T, ov) {
  if (len <= T) return [0];
  const n = Math.ceil((len - ov) / (T - ov));
  const step = (len - T) / (n - 1);
  return Array.from({ length: n }, (_, i) => Math.round(i * step));
}

export function planTiles(W, H, opt = DEFAULTS) {
  const jobs = [];
  for (const L of opt.levels) {
    const T = L === 0 ? Infinity : L;
    if (T >= Math.max(W, H) * 0.9) {
      if (!jobs.some(j => j.full)) jobs.push({ x: 0, y: 0, w: W, h: H, full: true, level: L });
      continue;
    }
    const ov = Math.round(T * opt.overlap);
    for (const y of starts(H, T, ov)) for (const x of starts(W, T, ov))
      jobs.push({ x, y, w: Math.min(T, W - x), h: Math.min(T, H - y), level: L });
  }
  return jobs;
}

const scratch = document.createElement('canvas');
scratch.width = scratch.height = SIZE;
const sctx = scratch.getContext('2d', { willReadFrequently: true });

function prep(src, j) {
  const s = SIZE / Math.max(j.w, j.h);
  sctx.fillStyle = 'rgb(114,114,114)';
  sctx.fillRect(0, 0, SIZE, SIZE);
  sctx.drawImage(src, j.x, j.y, j.w, j.h, 0, 0, Math.round(j.w * s), Math.round(j.h * s));
  const px = sctx.getImageData(0, 0, SIZE, SIZE).data;
  const n = SIZE * SIZE, out = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) {
    out[i] = px[4 * i] / 255;
    out[n + i] = px[4 * i + 1] / 255;
    out[2 * n + i] = px[4 * i + 2] / 255;
  }
  return { data: out, s };
}

function iou(a, b) {
  const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
  const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const inter = ix * iy;
  const aa = (a.x2 - a.x1) * (a.y2 - a.y1), bb = (b.x2 - b.x1) * (b.y2 - b.y1);
  return { iou: inter / (aa + bb - inter), ios: inter / Math.min(aa, bb) };
}

export function nms(boxes, iouT = 0.45, iosT = 0.6) {
  boxes.sort((a, b) => b.score - a.score);
  const keep = [];
  for (const b of boxes) {
    let ok = true;
    for (const k of keep) {
      if (b.x2 < k.x1 || b.x1 > k.x2 || b.y2 < k.y1 || b.y1 > k.y2) continue;
      const r = iou(b, k);
      if (r.iou > iouT || r.ios > iosT) { ok = false; break; }
    }
    if (ok) keep.push(b);
  }
  return keep;
}

function decode(res, j, s, W, H) {
  const n = res.dims[2], d = res.data, out = [];
  const edge = 4 / s; // 조각 가장자리에 걸린 머리는 옆 조각에서 다시 본다
  for (let i = 0; i < n; i++) {
    const sc = d[4 * n + i];
    if (sc < KEEP_MIN) continue;
    const cx = d[i], cy = d[n + i], w = d[2 * n + i], h = d[3 * n + i];
    const b = {
      x1: j.x + (cx - w / 2) / s, y1: j.y + (cy - h / 2) / s,
      x2: j.x + (cx + w / 2) / s, y2: j.y + (cy + h / 2) / s,
      score: sc, level: j.level,
    };
    if (!j.full) {
      if (j.x > 0 && b.x1 < j.x + edge) continue;
      if (j.y > 0 && b.y1 < j.y + edge) continue;
      if (j.x + j.w < W && b.x2 > j.x + j.w - edge) continue;
      if (j.y + j.h < H && b.y2 > j.y + j.h - edge) continue;
    }
    b.x1 = Math.max(0, b.x1); b.y1 = Math.max(0, b.y1);
    b.x2 = Math.min(W, b.x2); b.y2 = Math.min(H, b.y2);
    out.push(b);
  }
  return nms(out, 0.5, 0.8);
}

// 사진 한 장에서 머리 후보를 모두 찾는다. 점수 기준은 나중에 화면에서 고른다.
export async function detectHeads(src, opt = DEFAULTS, onStep) {
  const W = src.width, H = src.height;
  const jobs = planTiles(W, H, opt);
  let all = [], done = 0, next = 0;
  const lanes = Math.max(1, workers.length);
  async function lane() {
    while (next < jobs.length) {
      const j = jobs[next++];
      const { data, s } = prep(src, j);
      const res = await run(data);
      all = all.concat(decode(res, j, s, W, H));
      onStep && onStep(++done, jobs.length);
    }
  }
  await Promise.all(Array.from({ length: lanes }, lane));
  const merged = nms(all, 0.4, 0.6);
  merged.forEach((b, i) => { b.id = i; });
  return { W, H, boxes: merged, tiles: jobs.length, raw: opt.keepRaw ? all : undefined };
}
