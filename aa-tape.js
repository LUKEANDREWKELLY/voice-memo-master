/* AUDIO ARCHIVER: THE TAPE. Every memo end to end on one chronological strip, drawn like a chart recorder.
   Fixed center playhead; drag the tape to scrub, pinch or wheel to zoom. Gaps fold into break marks. Channels come from the auto-tags. */
(() => {
const LANES = [['speech','voice'],['singing','singing'],['piano','piano'],['guitar','guitar'],['drums','drums'],['ambient','environment']];
const p2 = n => String(n).padStart(2, '0');
const MON = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
function create(o){
  const host = o.host; host.classList.add('tape');
  host.innerHTML = `<div class="tp-bar">
    <button data-t="rew" title="Back (hold to scrub)" aria-label="Scrub back">◀◀</button><button data-t="ff" title="Forward (hold to scrub)" aria-label="Scrub forward">▶▶</button>
    <button data-t="out" title="Zoom out" aria-label="Zoom out">−</button><button data-t="in" title="Zoom in" aria-label="Zoom in">+</button><button data-t="fit" title="Whole archive">ALL</button>
    <button data-t="rnd" title="Jump to a random moment">⚄ RANDOM</button><button data-t="hk-" title="Previous song, straight to its catchy part">◀ HOOK</button><button data-t="hk+" title="Next song, straight to its catchy part">HOOK ▶</button>
    <span class="tp-z"></span><span class="tp-h">THE TAPE</span></div>
    <div class="tp-cv"><canvas></canvas><div class="tp-ph"></div></div>
    <div class="tp-ro" aria-live="off"></div>`;
  const cv = host.querySelector('canvas'), wrap = host.querySelector('.tp-cv'), ro = host.querySelector('.tp-ro'), zl = host.querySelector('.tp-z');
  let items = [], x0 = new Float64Array(0), byKey = new Map(), pps = 0.01, fitPps = 0.01, W = 300, H = 120, pos = {i: 0, off: 0}, dragging = false, dirty = true, colors = {};
  const TICK = 13, DENS = 5, WAVE = 40, LANE = 7, LG = 1;
  const laneTop = TICK + DENS + WAVE + 3;
  const height = () => laneTop + LANES.length * (LANE + LG) + 2;
  const bpx = p => Math.max(0.15, Math.min(46, p * 900));
  function readColors(){ const cs = getComputedStyle(document.documentElement), g = k => cs.getPropertyValue(k).trim();
    colors = {bg: g('--cell'), bg2: g('--cell2'), ink: g('--ink'), mut: g('--muted'), acc: g('--acc'), grid: g('--grid'), wave: g('--wave'), off: g('--waveoff'), head: g('--head'), hi: g('--hi')}; }
  function layout(){
    const b = bpx(pps); x0 = new Float64Array(items.length + 1); let x = 0;
    for (let i = 0; i < items.length; i++){ if (i && items[i].brk) x += b; else if (i) x += Math.min(2, b * .5); x0[i] = x; x += items[i].len * pps; }
    x0[items.length] = x; return x;
  }
  function fit(){ const tot = items.reduce((a, x) => a + x.len, 0); if (!tot){ fitPps = 0.01; return; } const nb = items.filter(x => x.brk).length, ns = Math.max(0, items.length - 1 - nb); let p = (W - 8) / tot;
    for (let k = 0; k < 40; k++){ const b = bpx(p); p = Math.max(1e-6, (W - 8 - nb * b - ns * Math.min(2, b * .5)) / tot); } fitPps = p; }
  function setItems(list){
    const keepKey = items[pos.i] && items[pos.i].key, keepOff = pos.off;
    items = list; byKey = new Map(items.map((x, i) => [x.key, i]));
    for (let i = 0; i < items.length; i++){ const g = i ? (items[i].date - (items[i - 1].date + items[i - 1].len * 1000)) / 864e5 : 0; items[i].gapDays = g; items[i].brk = i > 0 && g >= 1; }
    const wk = {}; for (const x of items){ const k = Math.floor(x.date / 6048e5); wk[k] = (wk[k] || 0) + 1; } let mx = 1; for (const k in wk) mx = Math.max(mx, wk[k]);
    for (const x of items) x.dens = wk[Math.floor(x.date / 6048e5)] / mx;
    resize(true);
    if (keepKey != null && byKey.has(keepKey)) pos = {i: byKey.get(keepKey), off: keepOff}; else if (items.length) pos = at(x0[items.length] / 2);
    dirty = true;
  }
  function resize(refit){ const r = wrap.getBoundingClientRect(); W = Math.max(100, r.width); H = height(); const d = devicePixelRatio || 1; cv.width = Math.round(W * d); cv.height = Math.round(H * d); if (cv.style.height !== H + 'px'){ cv.style.height = H + 'px'; wrap.style.height = H + 'px'; }
    const wasFit = Math.abs(pps - fitPps) < fitPps * 0.01; fit(); if (refit || wasFit || pps < fitPps) pps = fitPps; layout(); dirty = true; }
  const curX = () => (items.length ? x0[pos.i] + pos.off * pps : 0);
  function at(X){ // px -> {i, off}
    let lo = 0, hi = items.length - 1; if (hi < 0) return {i: 0, off: 0};
    while (lo < hi){ const m = (lo + hi + 1) >> 1; if (x0[m] <= X) lo = m; else hi = m - 1; }
    const it = items[lo], off = (X - x0[lo]) / pps;
    if (off > it.len){ return lo + 1 < items.length ? {i: lo + 1, off: 0} : {i: lo, off: it.len}; }
    return {i: lo, off: Math.max(0, off)};
  }
  function nextPass(i, dir){ for (let k = i; k >= 0 && k < items.length; k += dir) if (items[k].pass !== false) return k; return -1; }
  function draw(){
    dirty = false; const d = devicePixelRatio || 1, c = cv.getContext('2d'); c.setTransform(d, 0, 0, d, 0, 0);
    c.fillStyle = colors.bg; c.fillRect(0, 0, W, H);
    if (!items.length){ c.fillStyle = colors.mut; c.font = '10px ui-monospace,monospace'; c.fillText('no recordings on the tape yet', 8, 30); ro.textContent = ''; return; }
    const sx = curX() - W / 2, b = bpx(pps);
    // lanes background + labels
    c.fillStyle = colors.head; c.fillRect(0, 0, W, TICK);
    c.fillStyle = colors.bg2; for (let l = 0; l < LANES.length; l++) c.fillRect(0, laneTop + l * (LANE + LG), W, LANE);
    // visible range
    let i0 = at(Math.max(0, sx)).i; if (i0 > 0) i0--;
    let lastMon = -1, lastYear = -1, lastLabelX = -99;
    c.font = '700 8.5px ui-monospace,monospace'; c.textBaseline = 'middle';
    for (let i = i0; i < items.length; i++){
      const it = items[i], xa = x0[i] - sx, w = Math.max(0.6, it.len * pps); if (xa > W) break;
      const ok = it.pass !== false;
      // break glyph
      if (it.brk && b >= 6){ const bx = xa - b; c.strokeStyle = colors.mut; c.lineWidth = 1; c.beginPath(); for (const dx of [b * .42, b * .58]){ c.moveTo(bx + dx - 2, TICK + DENS + WAVE / 2 + 5); c.lineTo(bx + dx + 2, TICK + DENS + WAVE / 2 - 5); } c.stroke();
        if (b >= 34){ c.fillStyle = colors.mut; c.font = '7.5px ui-monospace,monospace'; c.textAlign = 'center'; const gd = Math.round(it.gapDays); c.fillText('//', bx + b / 2, TICK + DENS + 8); c.fillText(gd >= 365 ? (gd / 365).toFixed(1) + 'y' : gd + 'd', bx + b / 2, TICK + DENS + WAVE - 8); c.textAlign = 'left'; c.font = '700 8.5px ui-monospace,monospace'; } }
      else if (it.brk){ c.fillStyle = colors.mut; c.fillRect(xa - b, TICK + DENS, Math.max(1, b * .5), WAVE); }
      // ticks: year / month
      const dt = new Date(it.date), y = dt.getFullYear(), m = y * 12 + dt.getMonth();
      if (m !== lastMon){ const isY = y !== lastYear; c.fillStyle = colors.ink; c.fillRect(Math.round(xa), isY ? 0 : TICK - 4, 1, isY ? TICK : 4);
        if (xa - lastLabelX > (isY ? 30 : 26) && xa > -30){ c.fillText(isY ? String(y) : MON[dt.getMonth()], Math.round(xa) + 2, TICK / 2 + .5); lastLabelX = xa; }
        lastMon = m; lastYear = y; }
      // density bar
      c.fillStyle = colors.acc; c.globalAlpha = 0.15 + 0.85 * it.dens; c.fillRect(xa, TICK, w, DENS); c.globalAlpha = 1;
      // waveform
      const top = TICK + DENS + 1, mid = top + WAVE / 2;
      if (!ok){ c.fillStyle = colors.bg2; c.fillRect(xa, top, w, WAVE - 2); c.strokeStyle = colors.off; c.lineWidth = 1; c.beginPath(); for (let hx = Math.floor(xa / 5) * 5; hx < xa + w; hx += 5){ c.moveTo(Math.max(xa, hx), top + WAVE - 2); c.lineTo(Math.min(xa + w, hx + WAVE - 2), top); } c.stroke(); }
      else {
        const pk = it.hi && w > (it.peaks ? it.peaks.length : 0) * 1.5 ? it.hi : it.peaks, n = pk ? pk.length : 0, sc = it.hi === pk ? 255 : 99;
        const cA = Math.max(0, Math.floor(-xa)), cB = Math.min(Math.ceil(w), Math.ceil(W - xa));
        c.fillStyle = i === pos.i ? colors.acc : colors.wave;
        if (!n || w < 1.5){ c.fillRect(xa, mid - WAVE * .3, Math.max(.6, w), WAVE * .6); }
        else for (let col = cA; col < cB; col++){ const a = Math.floor(col / w * n), z = Math.max(a + 1, Math.floor((col + 1) / w * n)); let v = 0; for (let k = a; k < z && k < n; k++) if (pk[k] > v) v = pk[k]; const hh = Math.max(1, v / sc * (WAVE - 4)); c.fillRect(xa + col, mid - hh / 2, 1, hh); }
      }
      // channels
      for (let l = 0; l < LANES.length; l++){ const cf = it.conf && it.conf[LANES[l][0]]; if (!(it.tags && it.tags.includes(LANES[l][0]))) continue;
        c.fillStyle = ok ? colors.ink : colors.off; c.globalAlpha = ok ? 0.35 + 0.65 * Math.min(1, (cf || .5) * 1.4) : .5; c.fillRect(xa, laneTop + l * (LANE + LG), w, LANE); c.globalAlpha = 1; }
    }
    // lane labels (left gutter, over the tape)
    c.font = '700 7.5px ui-monospace,monospace';
    for (let l = 0; l < LANES.length; l++){ const ly = laneTop + l * (LANE + LG) + LANE / 2 + .5; const tw = c.measureText(LANES[l][1]).width; c.fillStyle = colors.bg; c.globalAlpha = .85; c.fillRect(0, ly - 4, tw + 6, 8); c.globalAlpha = 1; c.fillStyle = colors.mut; c.fillText(LANES[l][1], 3, ly); }
    // search hits
    if (o.hits){ const hs = o.hits(); if (hs && hs.size){ c.fillStyle = colors.acc; for (let i = i0; i < items.length; i++){ const xa = x0[i] - sx; if (xa > W) break; const h = hs.get(items[i].key); if (h) for (const t of h) c.fillRect(xa + t * pps - 1, TICK + DENS, 2, 6); } } }
    // readout
    const it = items[pos.i]; if (it){ const t = new Date(it.date + pos.off * 1000); const pk = it.hi || it.peaks; let lvl = '';
      if (pk && pk.length && it.len){ let v = pk[Math.min(pk.length - 1, Math.floor(pos.off / it.len * pk.length))] / (it.hi ? 255 : 99); if (it.hi) v = v * v; lvl = v > 0.001 ? Math.round(20 * Math.log10(v)) + ' dB' : '−∞ dB'; }
      const ch = (it.tags || []).filter(t => LANES.some(l => l[0] === t)).map(t => LANES.find(l => l[0] === t)[1]).join('+') || '—';
      let before = 0; for (let k = 0; k < pos.i; k++) before += items[k].len; const tot = x0.length ? items.reduce((a, x) => a + x.len, 0) : 0;
      const txt = `${AA.bookDate(+t)} │ +${fmt(pos.off)}/${fmt(it.len)} │ CH ${ch} │ LVL ${lvl || '—'} │ ${it.title} │ #${pos.i + 1}/${items.length} · ${hrs(before + pos.off)} of ${hrs(tot)}${it.pass === false ? ' │ FILTERED OUT' : ''}`;
      if (ro.textContent !== txt) ro.textContent = txt; }
    const zt = pps >= 1 ? Math.round(pps) + ' px/s' : (1 / pps >= 3600 ? (1 / pps / 3600).toFixed(1) + ' h/px' : Math.round(1 / pps) + ' s/px'); if (zl.textContent !== zt) zl.textContent = zt;
  }
  const fmt = s => { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ':' + p2(s % 60); };
  const hrs = s => (s / 3600).toFixed(1) + 'h';
  function zoom(f, cx){ const X = curX(); const np = Math.min(400, Math.max(fitPps, pps * f)); if (np === pps) return; pps = np; layout(); dirty = true; }
  // landing on a skipped clip snaps to the nearest playable one, whichever side is closer in time
  function seekHere(play){ let i = pos.i; if (items[i] && items[i].pass === false){ const a = nextPass(i, 1), b = nextPass(i, -1); if (a < 0 && b < 0) return;
      const X = curX(), da = a < 0 ? Infinity : x0[a] - X, db = b < 0 ? Infinity : X - (x0[b] + items[b].len * pps); i = da <= db ? a : b; pos = {i, off: i === a ? 0 : Math.max(0, items[b].len - 0.5)}; if (i === b) pos.off = 0; }
    const it = items[i]; if (it) o.onSeek(it, Math.min(pos.off, Math.max(0, it.len - 0.3)), play); dirty = true; }
  function moveBy(px){ const X = Math.min(x0[items.length], Math.max(0, curX() + px)); pos = at(X); dirty = true; }
  // pointer: drag to scrub, two fingers to zoom
  const pts = new Map(); let startX = 0, moved = 0, pinch0 = 0, pps0 = 0, lastTap = 0;
  wrap.addEventListener('pointerdown', e => { wrap.setPointerCapture(e.pointerId); pts.set(e.pointerId, e.clientX); if (pts.size === 1){ startX = e.clientX; moved = 0; dragging = true; } else if (pts.size === 2){ const [a, b2] = [...pts.values()]; pinch0 = Math.abs(a - b2) || 1; pps0 = pps; } });
  wrap.addEventListener('pointermove', e => { if (!pts.has(e.pointerId)) return; const px = pts.get(e.pointerId); pts.set(e.pointerId, e.clientX);
    if (pts.size >= 2){ const [a, b2] = [...pts.values()]; const dd = Math.abs(a - b2) || 1; const np = Math.min(400, Math.max(fitPps, pps0 * dd / pinch0)); if (np !== pps){ pps = np; layout(); dirty = true; } return; }
    const dx = e.clientX - px; moved += Math.abs(dx); if (dx) moveBy(-dx); o.onScrub && o.onScrub(items[pos.i]); });
  const up = e => { if (!pts.has(e.pointerId)) return; pts.delete(e.pointerId); if (pts.size) return; dragging = false;
    if (moved < 4){ const r = wrap.getBoundingClientRect(); moveBy(e.clientX - r.left - W / 2); }
    seekHere(true); };
  wrap.addEventListener('pointerup', up); wrap.addEventListener('pointercancel', e => { pts.delete(e.pointerId); dragging = false; });
  wrap.addEventListener('wheel', e => { e.preventDefault(); if (Math.abs(e.deltaX) > Math.abs(e.deltaY)){ moveBy(e.deltaX); clearTimeout(wrap._t); wrap._t = setTimeout(() => seekHere(true), 450); } else zoom(Math.exp(-e.deltaY * 0.0025)); }, {passive: false});
  let holdT = null;
  host.querySelector('.tp-bar').addEventListener('pointerdown', e => { const b = e.target.closest('[data-t]'); if (!b) return; const t = b.dataset.t;
    if (t === 'rew' || t === 'ff'){ const dir = t === 'ff' ? 1 : -1; moveBy(dir * W * .12); let n = 0; clearInterval(holdT); holdT = setInterval(() => { n++; moveBy(dir * W * Math.min(.5, .04 + n * .01)); }, 60);
      const stop = () => { clearInterval(holdT); holdT = null; seekHere(true); window.removeEventListener('pointerup', stop); window.removeEventListener('pointercancel', stop); }; window.addEventListener('pointerup', stop); window.addEventListener('pointercancel', stop); }
    else if (t === 'in') zoom(2.5); else if (t === 'out') zoom(1 / 2.5); else if (t === 'fit'){ pps = fitPps; layout(); dirty = true; }
    else if (t === 'hk+' || t === 'hk-'){ const j = nextPass(pos.i + (t === 'hk+' ? 1 : -1), t === 'hk+' ? 1 : -1); if (j < 0) return; const it = items[j];
      const c = it.peaks && it.peaks.length && window.AA && AA.catchyFromPeaks ? AA.catchyFromPeaks(it.peaks, it.len) : null; pos = {i: j, off: c ? Math.max(0, c.c) : 0};
      if (pps < 2){ pps = Math.min(400, Math.max(fitPps, 2)); layout(); } seekHere(true); }
    else if (t === 'rnd'){ const ok = items.map((x, i) => i).filter(i => items[i].pass !== false); if (!ok.length) return; const i = ok[Math.floor(Math.random() * ok.length)]; pos = {i, off: Math.random() * items[i].len * .9}; if (pps < 0.5){ pps = Math.min(400, Math.max(fitPps, 3)); layout(); } seekHere(true); } });
  // follow playback
  (function loop(){ if (!dragging && o.now){ const n = o.now(); if (n && byKey.has(n.key)){ const i = byKey.get(n.key), off = n.frac * items[i].len; if (i !== pos.i || Math.abs(off - pos.off) * pps > 0.4){ pos = {i, off}; dirty = true; } } }
    if (dirty && host.offsetParent !== null) draw(); requestAnimationFrame(loop); })();
  let roW = 0; new ResizeObserver(en => { const w = Math.round(en[0].contentRect.width); if (w === roW) return; roW = w; requestAnimationFrame(() => resize(false)); }).observe(wrap);
  readColors();
  return { setItems, theme(){ readColors(); dirty = true; }, redraw(){ dirty = true; }, focus(key, off){ if (byKey.has(key)){ pos = {i: byKey.get(key), off: off || 0}; dirty = true; } }, current: () => items[pos.i] };
}
window.AATAPE = { create, LANES };
})();
