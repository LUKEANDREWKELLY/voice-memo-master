/* AUDIO ARCHIVER · transcripts: the court-record dock (shared by app + public archive) and the archive's lazy transcript loader. */
(() => {
const esc = t => String(t).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const mmss = s => { s = Math.max(0, s || 0); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = Math.floor(s % 60); return (h ? h + ':' + String(m).padStart(2, '0') : String(m).padStart(2, '0')) + ':' + String(x).padStart(2, '0'); };
const norm = w => String(w).toLowerCase().replace(/[^a-z0-9'\u00c0-\u024f]+/g, '');

// public archive: tx-index.json (one line per song) + tx/<id>.json, fetched only when needed; missing files are fine
function loader(indexUrl){
  let ix = null, ixP = null, base = '', all = null, allP = null; const got = new Map(), wait = new Map();
  const index = () => ixP || (ixP = fetch(indexUrl, {cache: 'no-cache'}).then(r => r.ok ? r.json() : null).catch(() => null).then(j => {
    ix = new Map(); if (j && Array.isArray(j.songs)){ base = new URL(j.base || 'tx/', new URL(indexUrl, location.href)).href; for (const s of j.songs) ix.set(s.id, s); } return ix; }));
  const has = id => !!(ix && ix.get(id) && ix.get(id).sp);
  const get = id => { if (got.has(id)) return Promise.resolve(got.get(id)); if (wait.has(id)) return wait.get(id);
    const p = index().then(() => has(id) ? fetch(base + encodeURIComponent(id) + '.json').then(r => r.ok ? r.json() : null).catch(() => null) : null).then(t => { got.set(id, t); wait.delete(id); return t; });
    wait.set(id, p); return p; };
  // everything with speech, for word search (a few hundred small files, 6 at a time)
  const loadAll = onProg => allP || (allP = index().then(async () => { const ids = [...ix.values()].filter(s => s.sp).map(s => s.id); let i = 0, done = 0;
    await Promise.all(Array.from({length: 6}, async () => { while (i < ids.length){ const id = ids[i++]; await get(id); done++; onProg && onProg(done, ids.length); } })); all = true; return got; }));
  return { index, has, get, loadAll, ready: () => !!all, peek: id => got.get(id), first: id => ix && ix.get(id) ? ix.get(id).first || '' : '', count: () => ix ? [...ix.values()].filter(s => s.sp).length : 0 };
}

// where a query's words land inside a transcript, in seconds
function find(tx, q){ const out = []; if (!tx || !tx.segs || !q) return out; const qs = q.toLowerCase().split(/\s+/).map(norm).filter(Boolean); if (!qs.length) return out;
  for (const s of tx.segs){ const ws = s.w || []; for (let i = 0; i < ws.length; i++){ let ok = true; for (let k = 0; k < qs.length; k++){ const w = ws[i + k]; if (!w || !(k === qs.length - 1 ? norm(w[2]).startsWith(qs[k]) : norm(w[2]) === qs[k])){ ok = false; break; } } if (ok) out.push(ws[i][0]); }
    if (!ws.length && s.t.toLowerCase().includes(q.toLowerCase())) out.push(s.s); }
  return out; }
const textOf = tx => tx ? (tx.text || (tx.segs || []).map(s => s.t).join(' ')) : '';

// the dock: fixed at the bottom, court-transcript style, follows the playing song
function dock(o){
  const el = document.createElement('section'); el.className = 'txd'; el.hidden = true; el.setAttribute('aria-label', 'Transcript');
  el.innerHTML = '<div class="txd-h"><b>TRANSCRIPT</b><span class="txd-m"></span><button class="txd-f" title="Follow the playing song">FOLLOW</button><button class="txd-o" aria-label="Fold transcript">▾</button><button class="txd-x" aria-label="Close transcript">×</button></div><div class="txd-b"></div>';
  document.body.appendChild(el);
  const body = el.querySelector('.txd-b'), meta = el.querySelector('.txd-m');
  let key = null, tx = null, lines = [], words = [], curL = -1, curW = -1, q = '', closed = false, open = true;
  try { open = localStorage.getItem('aa_txd') !== '0'; } catch(e){}
  const setOpen = v => { open = v; el.classList.toggle('fold', !v); el.querySelector('.txd-o').textContent = v ? '▾' : '▴'; try { localStorage.setItem('aa_txd', v ? 1 : 0); } catch(e){} pad(); };
  const pad = () => { document.body.style.paddingBottom = el.hidden ? '' : el.offsetHeight + 'px'; };
  function draw(){ curL = curW = -1; words = [];
    if (!tx || !tx.segs || !tx.segs.length){ body.innerHTML = `<div class="txd-e">${tx === false ? 'loading…' : 'no speech in this recording.'}</div>`; return; }
    const qs = new Set(q.toLowerCase().split(/\s+/).map(norm).filter(Boolean));
    body.innerHTML = tx.segs.map((s, i) => `<div class="txd-l" data-i="${i}"><span class="txd-t">${mmss(s.s)}</span><span class="txd-n">${i + 1}</span><span class="txd-x">${
      (s.w && s.w.length ? s.w.map((w, j) => `<i data-w="${i}.${j}"${qs.size && [...qs].some(x => norm(w[2]).startsWith(x)) ? ' class="hit"' : ''}>${esc(w[2])}</i>`).join(' ') : esc(s.t))}</span></div>`).join('');
    lines = [...body.querySelectorAll('.txd-l')]; for (const s of tx.segs) words.push(s.w || []); }
  function show(k, title, t, opts){ key = k; tx = t; closed = false; meta.textContent = ' · ' + (title || '') + (t && t.segs ? ` · ${t.words || ''} words · ${t.lang || ''} · ${t.model || ''}` : '');
    el.hidden = false; draw(); setOpen(opts && opts.open ? true : open); }
  function hide(){ el.hidden = true; key = null; pad(); }
  function tick(){ if (el.hidden || !tx || !tx.segs || o.now == null) return; const n = o.now(); if (!n || n.key !== key || n.t == null) return; const t = n.t;
    let L = -1; for (let i = 0; i < tx.segs.length; i++){ if (tx.segs[i].s <= t + 0.05) L = i; else break; }
    if (L !== curL){ if (lines[curL]) lines[curL].classList.remove('on'); curL = L; if (lines[L]){ lines[L].classList.add('on'); if (!el.matches(':hover') || !open) lines[L].scrollIntoView({block: open ? 'center' : 'nearest'}); } }
    let W = -1; const ws = words[L] || []; for (let j = 0; j < ws.length; j++) if (ws[j][0] <= t + 0.05) W = j;
    const id = L + '.' + W; if (id !== curW){ const a = body.querySelector('i.won'); if (a) a.classList.remove('won'); curW = id; const b = body.querySelector(`i[data-w="${id}"]`); if (b) b.classList.add('won'); } }
  body.addEventListener('click', e => { const w = e.target.closest('i[data-w]'), l = e.target.closest('.txd-l'); if (!l || !tx) return; const s = tx.segs[+l.dataset.i];
    let at = s.s; if (w){ const [a, b] = w.dataset.w.split('.').map(Number); at = (tx.segs[a].w[b] || [s.s])[0]; } o.onSeek && o.onSeek(key, Math.max(0, at - 0.15)); });
  el.querySelector('.txd-o').addEventListener('click', () => setOpen(!open));
  el.querySelector('.txd-x').addEventListener('click', () => { closed = true; hide(); });
  el.querySelector('.txd-f').addEventListener('click', () => o.follow && o.follow());
  (function loop(){ tick(); requestAnimationFrame(loop); })();
  return { el, show, hide, tick, key: () => key, closed: () => closed, isOpen: () => !el.hidden, setQuery: v => { if (v !== q){ q = v; if (tx) draw(); } } };
}
window.AATX = { loader, dock, find, textOf, mmss, norm };
})();
