import { initDetector, detectHeads, toWorkCanvas, DEFAULTS } from './counter.js';

const $ = (id) => document.getElementById(id);
const THR = [0.55, 0.47, 0.4, 0.35, 0.3, 0.26, 0.22, 0.18, 0.15];
const SENS_LABEL = ['아주 적게', '적게', '조금 적게', '조금 적게', '보통', '조금 많이', '조금 많이', '많이', '아주 많이'];
const HKEY = 'headcount-history-v1';

let ready = false;
let photo = null;         // 처리용 캔버스
let boxes = [];           // 자동으로 찾은 머리 후보
let removed = new Set();  // 사용자가 뺀 자동 표시
let added = [];           // 사용자가 더한 표시 {x,y,r}
let undo = [];
let sens = 4;
let showMarks = true;
let view = { s: 1, tx: 0, ty: 0 };
let fitS = 1;

/* ---------- 준비 ---------- */
function setStatus(text, frac) {
  $('statusText').textContent = text;
  if (frac != null) $('loadBar').style.width = Math.round(frac * 100) + '%';
}
function showErr(el, msg) { const e = $(el); e.textContent = msg; e.style.display = msg ? 'block' : 'none'; }

function prepare() {
  setStatus('세는 도구를 내려받고 있어요… (처음 한 번만, 약 27MB)', 0.02);
  return initDetector((got, total) => {
    if (got < 0) { setStatus('거의 다 됐어요. 세는 도구를 여는 중이에요…', 0.7); return; }
    const mb = (Math.min(got, total) / 1048576).toFixed(1);
    setStatus(`세는 도구를 내려받고 있어요… ${mb} / ${(total / 1048576).toFixed(1)}MB`, Math.min(1, got / total) * 0.6);
  }).then(() => {
    ready = true;
    setStatus('준비됐어요. 사진을 찍거나 골라 주세요.', 1);
    $('loadWrap').style.display = 'none';
  }).catch((e) => {
    setStatus('준비하지 못했어요.', 0);
    showErr('err', '세는 도구를 열지 못했어요. 인터넷 연결을 확인하고 새로고침해 주세요. (' + e.message + ')');
  });
}
let prepPromise = prepare();

/* ---------- 사진 고르기 ---------- */
$('btnCam').onclick = () => $('fileCam').click();
$('btnPick').onclick = () => $('filePick').click();
$('fileCam').onchange = (e) => onFile(e.target);
$('filePick').onchange = (e) => onFile(e.target);

async function onFile(input) {
  const f = input.files && input.files[0];
  input.value = '';
  if (!f) return;
  showErr('err', ''); showErr('err2', '');
  let img;
  try {
    img = await loadImage(f);
  } catch (e) {
    showErr('err', '이 사진을 열지 못했어요. 다른 사진으로 해 보세요.');
    return;
  }
  photo = toWorkCanvas(img, DEFAULTS.maxSide);
  boxes = []; removed = new Set(); added = []; undo = [];
  $('start').style.display = 'none';
  $('result').style.display = 'block';
  window.scrollTo(0, 0);
  fitViewer(); sizeCanvas(); fit(); draw(); update();
  busy(true, '세는 도구를 준비하는 중…', 0);
  if (!ready) await prepPromise;
  if (!ready) { busy(false); showErr('err2', '세는 도구가 준비되지 않았어요. 새로고침해 주세요.'); return; }
  try {
    const t0 = performance.now();
    const r = await detectHeads(photo, DEFAULTS, (k, n) => busy(true, `머리를 찾는 중… ${Math.round(k / n * 100)}%`, k / n));
    boxes = r.boxes;
    console.log('조각', r.tiles, '개,', Math.round(performance.now() - t0), 'ms');
  } catch (e) {
    showErr('err2', '세는 중에 문제가 생겼어요. (' + e.message + ')');
  }
  busy(false);
  draw(); update(); saveHistory();
}

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { resolve(img); setTimeout(() => URL.revokeObjectURL(url), 1000); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
    img.src = url;
  });
}

function busy(on, text, frac) {
  $('busy').style.display = on ? 'flex' : 'none';
  if (text) $('busyText').textContent = text;
  if (frac != null) $('busyBar').style.width = Math.round(frac * 100) + '%';
}

/* ---------- 세기 ---------- */
const thr = () => THR[sens];
const autoOn = () => boxes.filter((b) => b.score >= thr());
function total() { return autoOn().filter((b) => !removed.has(b.id)).length + added.length; }

function update() {
  const on = autoOn();
  const rm = on.filter((b) => removed.has(b.id)).length;
  $('count').textContent = total();
  const parts = [`자동 ${on.length}`];
  if (added.length) parts.push(`더함 ${added.length}`);
  if (rm) parts.push(`뺌 ${rm}`);
  $('parts').textContent = parts.join(' · ');
  $('btnUndo').disabled = undo.length === 0;
  $('sensVal').textContent = SENS_LABEL[sens];
}

$('sens').oninput = (e) => { sens = Number(e.target.value); draw(); update(); };

/* ---------- 그리기 ---------- */
const cv = $('cv');
const ctx = cv.getContext('2d');
function sizeCanvas() {
  const r = cv.getBoundingClientRect(), d = window.devicePixelRatio || 1;
  cv.width = Math.round(r.width * d); cv.height = Math.round(r.height * d);
}
// 사진 비율에 맞춰 보는 칸의 높이를 정한다 (너무 낮으면 누르기 어려우니 최소 높이를 둔다)
function fitViewer() {
  const v = $('viewer'), w = v.getBoundingClientRect().width;
  const want = w * photo.height / photo.width;
  v.style.height = Math.round(Math.min(window.innerHeight * 0.66, Math.max(340, want))) + 'px';
}
function fit() {
  if (!photo) return;
  const r = cv.getBoundingClientRect();
  fitS = Math.min(r.width / photo.width, r.height / photo.height);
  view = { s: fitS, tx: (r.width - photo.width * fitS) / 2, ty: (r.height - photo.height * fitS) / 2 };
}
function clampView() {
  const r = cv.getBoundingClientRect();
  view.s = Math.max(fitS, Math.min(fitS * 12, view.s));
  const w = photo.width * view.s, h = photo.height * view.s;
  view.tx = w <= r.width ? (r.width - w) / 2 : Math.min(0, Math.max(r.width - w, view.tx));
  view.ty = h <= r.height ? (r.height - h) / 2 : Math.min(0, Math.max(r.height - h, view.ty));
}

let raf = 0;
function draw() { if (!raf) raf = requestAnimationFrame(() => { raf = 0; paint(); }); }
function paint() {
  const d = window.devicePixelRatio || 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
  if (!photo) return;
  ctx.setTransform(d * view.s, 0, 0, d * view.s, d * view.tx, d * view.ty);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(photo, 0, 0);
  if (!showMarks) return;
  ctx.setTransform(d, 0, 0, d, 0, 0);
  drawMarks(ctx, (x) => x * view.s + view.tx, (y) => y * view.s + view.ty, view.s, 1);
}

// 표시 그리기 (화면과 저장용 사진에 같이 쓴다)
function drawMarks(c, X, Y, s, k) {
  const on = autoOn();
  for (const b of on) {
    const cx = X((b.x1 + b.x2) / 2), cy = Y((b.y1 + b.y2) / 2);
    const r = Math.max(3.5 * k, Math.min(11 * k, 0.26 * Math.min(b.x2 - b.x1, b.y2 - b.y1) * s));
    if (removed.has(b.id)) cross(c, cx, cy, r, k);
    else dot(c, cx, cy, r, '#d9f74a', k);
  }
  for (const m of added) {
    const r = Math.max(3.5 * k, Math.min(11 * k, 0.26 * m.r * 2 * s));
    dot(c, X(m.x), Y(m.y), r, '#38c6ff', k);
  }
}
function dot(c, x, y, r, col, k) {
  c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2);
  c.fillStyle = col; c.fill();
  c.lineWidth = 2 * k; c.strokeStyle = '#0b1112'; c.stroke();
}
function cross(c, x, y, r, k) {
  c.lineCap = 'round';
  for (const [w, col] of [[5 * k, '#0b1112'], [2.6 * k, '#ff5a4f']]) {
    c.lineWidth = w; c.strokeStyle = col; c.beginPath();
    c.moveTo(x - r, y - r); c.lineTo(x + r, y + r); c.moveTo(x + r, y - r); c.lineTo(x - r, y + r); c.stroke();
  }
}

/* ---------- 손으로 고치기 ---------- */
function toImg(px, py) { return { x: (px - view.tx) / view.s, y: (py - view.ty) / view.s }; }
function headR(y) {
  const on = autoOn().filter((b) => !removed.has(b.id));
  const near = on.filter((b) => Math.abs((b.y1 + b.y2) / 2 - y) < photo.height * 0.08);
  const use = near.length >= 3 ? near : on;
  if (!use.length) return photo.width / 80;
  const sz = use.map((b) => Math.min(b.x2 - b.x1, b.y2 - b.y1) / 2).sort((a, b) => a - b);
  return sz[sz.length >> 1];
}
function tap(px, py) {
  if (!photo || !boxes) return;
  const p = toImg(px, py);
  const minR = 22 / view.s;
  let best = null, bd = Infinity;
  for (const b of autoOn()) {
    const cx = (b.x1 + b.x2) / 2, cy = (b.y1 + b.y2) / 2;
    const rr = Math.max(minR, Math.min(b.x2 - b.x1, b.y2 - b.y1) / 2);
    const dd = Math.hypot(p.x - cx, p.y - cy);
    if (dd < rr && dd < bd) { bd = dd; best = { kind: 'auto', b }; }
  }
  added.forEach((m, i) => {
    const dd = Math.hypot(p.x - m.x, p.y - m.y);
    if (dd < Math.max(minR, m.r) && dd < bd) { bd = dd; best = { kind: 'add', i }; }
  });
  if (best && best.kind === 'auto') {
    const id = best.b.id;
    removed.has(id) ? removed.delete(id) : removed.add(id);
    undo.push({ t: 'toggle', id });
  } else if (best) {
    const m = added.splice(best.i, 1)[0];
    undo.push({ t: 'del', m, i: best.i });
  } else {
    if (p.x < 0 || p.y < 0 || p.x > photo.width || p.y > photo.height) return;
    const m = { x: p.x, y: p.y, r: headR(p.y) };
    added.push(m);
    undo.push({ t: 'add', m });
  }
  if (navigator.vibrate) navigator.vibrate(8);
  draw(); update(); saveHistory();
}
$('btnUndo').onclick = () => {
  const u = undo.pop(); if (!u) return;
  if (u.t === 'toggle') removed.has(u.id) ? removed.delete(u.id) : removed.add(u.id);
  else if (u.t === 'add') added.splice(added.indexOf(u.m), 1);
  else if (u.t === 'del') added.splice(u.i, 0, u.m);
  draw(); update(); saveHistory();
};
$('btnReset').onclick = () => {
  if (!removed.size && !added.length && sens === 4) return;
  removed = new Set(); added = []; undo = []; sens = 4; $('sens').value = 4;
  draw(); update(); saveHistory();
};
$('btnMarks').onclick = () => {
  showMarks = !showMarks;
  $('btnMarks').textContent = showMarks ? '표시 숨기기' : '표시 보이기';
  draw();
};

/* ---------- 확대·이동 ---------- */
const pts = new Map();
let gesture = null;
cv.addEventListener('pointerdown', (e) => {
  cv.setPointerCapture(e.pointerId);
  pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
  if (pts.size === 1) gesture = { kind: 'maybeTap', x0: e.offsetX, y0: e.offsetY, t0: performance.now(), tx: view.tx, ty: view.ty };
  else if (pts.size === 2) {
    const [a, b] = [...pts.values()];
    gesture = { kind: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y), m0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, v0: { ...view } };
  }
});
cv.addEventListener('pointermove', (e) => {
  if (!pts.has(e.pointerId) || !gesture) return;
  pts.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
  if (gesture.kind === 'pinch' && pts.size >= 2) {
    const [a, b] = [...pts.values()];
    const d = Math.hypot(a.x - b.x, a.y - b.y), m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const s = gesture.v0.s * d / gesture.d0;
    const ix = (gesture.m0.x - gesture.v0.tx) / gesture.v0.s, iy = (gesture.m0.y - gesture.v0.ty) / gesture.v0.s;
    view.s = s; clampScaleOnly();
    view.tx = m.x - ix * view.s; view.ty = m.y - iy * view.s;
    clampView(); draw();
  } else if (gesture.kind === 'maybeTap' || gesture.kind === 'pan') {
    const dx = e.offsetX - gesture.x0, dy = e.offsetY - gesture.y0;
    if (gesture.kind === 'maybeTap' && Math.hypot(dx, dy) > 9) gesture.kind = 'pan';
    if (gesture.kind === 'pan') { view.tx = gesture.tx + dx; view.ty = gesture.ty + dy; clampView(); draw(); }
  }
});
function endPtr(e) {
  if (!pts.has(e.pointerId)) return;
  pts.delete(e.pointerId);
  if (gesture && gesture.kind === 'maybeTap' && e.type === 'pointerup' && performance.now() - gesture.t0 < 600) tap(e.offsetX, e.offsetY);
  if (pts.size === 0) gesture = null;
  else if (pts.size === 1) { const [p] = [...pts.values()]; gesture = { kind: 'pan', x0: p.x, y0: p.y, tx: view.tx, ty: view.ty }; }
}
cv.addEventListener('pointerup', endPtr);
cv.addEventListener('pointercancel', endPtr);
function clampScaleOnly() { view.s = Math.max(fitS, Math.min(fitS * 12, view.s)); }
function zoomAt(f, px, py) {
  const ix = (px - view.tx) / view.s, iy = (py - view.ty) / view.s;
  view.s *= f; clampScaleOnly();
  view.tx = px - ix * view.s; view.ty = py - iy * view.s;
  clampView(); draw();
}
cv.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(Math.exp(-e.deltaY * 0.0015), e.offsetX, e.offsetY); }, { passive: false });
const mid = () => { const r = cv.getBoundingClientRect(); return [r.width / 2, r.height / 2]; };
$('zIn').onclick = () => zoomAt(1.6, ...mid());
$('zOut').onclick = () => zoomAt(1 / 1.6, ...mid());
$('zFit').onclick = () => { fit(); draw(); };
new ResizeObserver(() => { if (!photo) return; const keep = view.s <= fitS * 1.001; sizeCanvas(); if (keep) fit(); else clampView(); draw(); }).observe(cv);

/* ---------- 저장 ---------- */
function today() {
  const d = new Date();
  const z = (n) => String(n).padStart(2, '0');
  return { iso: `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`, text: `${d.getMonth() + 1}월 ${d.getDate()}일 (${'일월화수목금토'[d.getDay()]}) ${z(d.getHours())}:${z(d.getMinutes())}` };
}
$('btnSave').onclick = async () => {
  if (!photo) return;
  const W = photo.width, H = photo.height, band = Math.round(W * 0.07);
  const c = document.createElement('canvas'); c.width = W; c.height = H + band;
  const g = c.getContext('2d');
  g.drawImage(photo, 0, 0);
  const k = Math.max(1, W / 1400);
  drawMarks(g, (x) => x, (y) => y, 1, k);
  g.fillStyle = '#0b5258'; g.fillRect(0, H, W, band);
  g.fillStyle = '#fff'; g.textBaseline = 'middle';
  g.font = `800 ${Math.round(band * 0.5)}px -apple-system, "Apple SD Gothic Neo", sans-serif`;
  const t = today();
  g.fillText(`${total()}명`, band * 0.35, H + band / 2);
  g.font = `500 ${Math.round(band * 0.3)}px -apple-system, "Apple SD Gothic Neo", sans-serif`;
  g.textAlign = 'right'; g.fillText(t.text, W - band * 0.35, H + band / 2);
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9));
  const name = `예배인원_${t.iso}_${total()}명.jpg`;
  const file = new File([blob], name, { type: 'image/jpeg' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: `예배 인원 ${total()}명` });
      return;
    }
  } catch (e) { if (e.name === 'AbortError') return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
};

$('btnNew').onclick = () => {
  photo = null; boxes = []; added = []; removed = new Set(); undo = [];
  $('result').style.display = 'none';
  $('start').style.display = 'block';
  renderHistory();
  window.scrollTo(0, 0);
};

/* ---------- 기록 (숫자만, 이 휴대폰에만) ---------- */
let histKey = null;
function readHist() { try { return JSON.parse(localStorage.getItem(HKEY)) || []; } catch { return []; } }
function saveHistory() {
  if (!photo || !boxes.length && !added.length) return;
  const t = today();
  const list = readHist();
  if (!histKey) { histKey = Date.now(); }
  const item = { k: histKey, when: t.text, n: total() };
  const i = list.findIndex((x) => x.k === histKey);
  if (i >= 0) list[i] = item; else list.unshift(item);
  try { localStorage.setItem(HKEY, JSON.stringify(list.slice(0, 30))); } catch {}
}
function renderHistory() {
  histKey = null;
  const list = readHist();
  $('histCard').hidden = list.length === 0;
  const ul = $('hist'); ul.textContent = '';
  for (const x of list.slice(0, 8)) {
    const li = document.createElement('li');
    const a = document.createElement('span'); a.textContent = x.when;
    const b = document.createElement('b'); b.textContent = x.n + '명';
    li.append(a, b); ul.append(li);
  }
}
let clearArmed = false;
$('btnClear').onclick = () => {
  if (!clearArmed) { clearArmed = true; $('btnClear').textContent = '한 번 더 누르면 지워요'; setTimeout(() => { clearArmed = false; $('btnClear').textContent = '기록 지우기'; }, 3000); return; }
  try { localStorage.removeItem(HKEY); } catch {}
  clearArmed = false; $('btnClear').textContent = '기록 지우기';
  renderHistory();
};
renderHistory();

/* ---------- 오프라인용 저장 ---------- */
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
