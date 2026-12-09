/* AUDIO ARCHIVER · the TEXT terminal: every written page (notes + what the memos say), one page at a time, like an archive book. */
(() => {
const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const mmss = s => { s = Math.max(0, s || 0); const m = Math.floor(s / 60), x = Math.floor(s % 60); return String(m).padStart(2, '0') + ':' + String(x).padStart(2, '0'); };
const TYPES = [['song', 'Songs', 'SONG'], ['poem', 'Poems', 'POEM'], ['prose', 'Prose', 'PROSE'], ['transcript', 'Transcripts', 'TRANSCRIPT']];
const STAMP = Object.fromEntries(TYPES.map(t => [t[0], t[2]]));
const SRC = [['all', 'All writing'], ['notes', 'Notes'], ['tx', 'Memo words · text only']];
const MON = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
const ls = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch(e){ return null; } };

function create(o){
  const host = o.host, AA = window.AA;
  let notes = [], shards = [], shardP = new Map(), noteText = new Map(), bySong = new Map(), ixLoaded = false;
  let pages = [], view = [], cur = 0, src = ls('aa_txt_src') || 'all', types = new Set(JSON.parse(ls('aa_txt_types') || '[]')), q = '', loadingAll = false, open = false;
  host.innerHTML = `<div class="wt">
    <div class="wt-bar">
      <input type="search" class="wt-q" placeholder="search every word" aria-label="Search all writing">
      <div class="wt-src" role="group" aria-label="What to read">${SRC.map(([v, l]) => `<button data-src="${v}">${l}</button>`).join('')}</div>
      <span class="wt-cnt"></span></div>
    <div class="wt-chips" role="group" aria-label="Kinds of writing"></div>
    <div class="wt-heat"><canvas aria-label="Words over time: tap to jump"></canvas><div class="wt-yrs"></div></div>
    <div class="wt-main">
      <nav class="wt-toc" aria-label="Contents"><div class="wt-toch">CONTENTS</div><div class="wt-tocl"></div></nav>
      <div class="wt-book">
        <div class="wt-nav"><button class="wt-prev" aria-label="Previous page">◀ PREV</button><span class="wt-pg"></span><button class="wt-rnd" aria-label="Random page" title="Random page">⁂ RANDOM</button><button class="wt-next" aria-label="Next page">NEXT ▶</button></div>
        <article class="wt-page" aria-live="polite"></article>
        <div class="wt-nav wt-nav2"><button class="wt-prev" aria-label="Previous page">◀ PREV</button><span class="wt-pg"></span><button class="wt-next" aria-label="Next page">NEXT ▶</button></div>
      </div></div></div>`;
  const $ = s => host.querySelector(s), $$ = s => [...host.querySelectorAll(s)];
  const qEl = $('.wt-q'), pageEl = $('.wt-page'), tocEl = $('.wt-tocl'), cv = $('.wt-heat canvas');

  // ---- data ----
  const idx = fetch(o.notesIndex || 'notes-index.json', {cache: 'no-cache'}).then(r => r.ok ? r.json() : null).catch(() => null).then(j => {
    ixLoaded = true; if (!j || !Array.isArray(j.notes)) return;
    const base = new URL(o.notesIndex || 'notes-index.json', location.href);
    shards = (j.shards || []).map(u => new URL(u, base).href);
    notes = j.notes.filter(n => n && n.id && STAMP[n.type]).map(n => ({k: 'n:' + n.id, id: n.id, src: 'note', type: n.type, title: n.title || 'untitled', t: Date.parse(n.created) || 0, wc: n.wc || 0, song: n.song || null, sh: n.sh || 0}));
    bySong = new Map(); for (const n of notes) if (n.song){ if (!bySong.has(n.song)) bySong.set(n.song, []); bySong.get(n.song).push(n); }
    build(); o.onNotes && o.onNotes();
  });
  let txIx = null; if (o.TX) o.TX.index().then(m => { txIx = m; build(); });
  const shard = i => shardP.get(i) || (shardP.set(i, fetch(shards[i]).then(r => r.ok ? r.json() : {}).catch(() => ({})).then(j => { for (const k in j) noteText.set(k, j[k]); return j; })), shardP.get(i));
  const loadAll = () => { if (loadingAll) return; loadingAll = true; const ps = [shards.map((_, i) => shard(i))].flat(); if (o.TX) ps.push(o.TX.loadAll()); Promise.all(ps).then(() => { filter(); draw(); }); };
  function build(){
    const songs = o.getSongs(), byId = new Map(songs.map(s => [s.id, s])), tx = [];
    if (txIx) for (const s of songs){ const e = txIx.get(s.id); if (!e || !e.sp || (e.n || 0) < 6) continue;
      tx.push({k: 't:' + s.id, id: s.id, src: 'tx', type: 'transcript', title: o.dn(s), t: o.tms(s), wc: e.n, song: s.id}); }
    for (const n of notes) n.s = n.song ? byId.get(n.song) || null : null;
    pages = notes.concat(tx).sort((a, b) => a.t - b.t || (a.src === 'note' ? -1 : 1));
    filter(); if (open) draw();
  }
  const textOfPage = p => p.src === 'note' ? noteText.get(p.id) || '' : (o.TX && window.AATX ? AATX.textOf(o.TX.peek(p.id)) : '');
  function filter(){
    const keep = view[cur] && view[cur].k, kt = view[cur] && view[cur].t, ql = q.toLowerCase();
    view = pages.filter(p => (src === 'all' || (src === 'notes' ? p.src === 'note' : p.src === 'tx')) && (!types.size || types.has(p.type))
      && (!ql || (p.title + ' ' + textOfPage(p) + ' ' + (p.s ? o.dn(p.s) : '')).toLowerCase().includes(ql)));
    let i = keep ? view.findIndex(p => p.k === keep) : -1;
    if (i < 0 && kt){ let bd = Infinity; view.forEach((p, j) => { const dd = Math.abs((p.t || 0) - kt); if (dd < bd){ bd = dd; i = j; } }); }
    cur = i >= 0 ? i : Math.min(cur, Math.max(0, view.length - 1));
  }

  // ---- drawing ----
  function drawBar(){
    for (const b of $$('[data-src]')){ b.setAttribute('aria-pressed', String(b.dataset.src === src)); const n = b.dataset.src === 'all' ? pages.length : pages.filter(p => (b.dataset.src === 'notes') === (p.src === 'note')).length; b.innerHTML = esc(SRC.find(x => x[0] === b.dataset.src)[1]) + ` <em>${n.toLocaleString()}</em>`; }
    const pool = pages.filter(p => src === 'all' || (src === 'notes' ? p.src === 'note' : p.src === 'tx'));
    $('.wt-chips').innerHTML = TYPES.map(([v, l]) => { const n = pool.filter(p => p.type === v).length; return `<button data-ty="${v}" aria-pressed="${types.has(v)}"${n ? '' : ' disabled'}><i class="wt-sw wt-${v}"></i>${l} <em>${n.toLocaleString()}</em></button>`; }).join('')
      + (types.size ? '<button data-ty="" class="wt-clr">✕ every kind</button>' : '');
    const w = view.reduce((a, p) => a + (p.wc || 0), 0);
    $('.wt-cnt').textContent = pages.length ? `${view.length.toLocaleString()} of ${pages.length.toLocaleString()} pages · ${w.toLocaleString()} words` : (ixLoaded ? 'no pages yet' : 'loading…');
  }
  function drawToc(){
    if (getComputedStyle($('.wt-toc')).display === 'none'){ tocEl.innerHTML = ''; return; }
    let h = ''; for (let i = 0; i < view.length; i++){ const p = view[i], d = p.t ? new Date(p.t) : null;
      h += `<button data-i="${i}" class="${i === cur ? 'on' : ''}"><span class="wt-tn">${String(i + 1).padStart(4, '0')}</span><span class="wt-td">${d ? MON[d.getMonth()] + ' ' + String(d.getDate()).padStart(2, '0') + ' ' + d.getFullYear() : '—'}</span><i class="wt-sw wt-${p.type}"></i><span class="wt-tt">${esc(p.title)}</span></button>`; }
    tocEl.innerHTML = h || '<div class="wt-empty">nothing matches</div>';
    const on = tocEl.querySelector('.on'); if (on){ const r = on.offsetTop - tocEl.clientHeight / 2; tocEl.scrollTop = Math.max(0, r); }
  }
  function para(t){ return String(t).trim().split(/\n\s*\n+/).map(b => '<p>' + esc(b) + '</p>').join(''); }
  function hl(html){ if (q.length < 2) return html; const r = new RegExp('(' + esc(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi'); return html.replace(/(<[^>]*>)|([^<]+)/g, (m, tag, tx) => tag || tx.replace(r, '<mark>$1</mark>')); }
  function drawPage(){
    const p = view[cur]; $$('.wt-pg').forEach(e => e.textContent = view.length ? `PAGE ${(cur + 1).toLocaleString()} / ${view.length.toLocaleString()}` : 'PAGE — / —');
    $$('.wt-prev').forEach(b => b.disabled = cur <= 0); $$('.wt-next').forEach(b => b.disabled = cur >= view.length - 1);
    if (!p){ pageEl.innerHTML = `<div class="wt-blank">${pages.length ? '> no page matches. Clear the search or pick another kind.' : (ixLoaded ? '> the written archive is being bound. Pages appear here as they are filed.' : '> loading the written archive')}<span class="cur"></span></div>`; return; }
    const s = p.s || (p.song ? o.getSongs().find(x => x.id === p.song) : null), d = p.t, hidId = (p.src === 'note' ? 'N-' : 'TX-') + p.id.slice(0, 8).toUpperCase();
    const playing = s && o.playingKey() === s.id && !o.paused();
    const memo = s ? `<button class="wt-c wt-play" data-play="${esc(s.id)}" title="Play the memo this page belongs to"><b>${playing ? '❚❚' : '▶'}</b><span><small>LINKED MEMO</small>${esc(o.dn(s))}</span></button>` : `<span class="wt-c wt-ww"><small>SOURCE</small>written word · no recording</span>`;
    const mins = Math.max(1, Math.round((p.wc || 0) / 200));
    const head = `<div class="wt-cells"><span class="wt-c wt-stamp wt-${p.type}"><b>${STAMP[p.type]}</b></span>${memo}<span class="wt-c wt-num"><small>WORDS</small>${(p.wc || 0).toLocaleString()}</span><span class="wt-c wt-num wt-rd"><small>READ</small>${p.type === 'transcript' && s && s.duration ? AA.fmt(s.duration) : '≈' + mins + ' min'}</span></div>`;
    const mar = `<aside class="wt-mar"><b>${String(cur + 1).padStart(4, '0')}</b><span>${d ? esc(AA.bookDay(d)) : 'undated'}</span><span>${d ? esc(AA.bookTime(d)) : ''}</span><span class="wt-id">${hidId}</span>${p.src === 'note' ? '<span>NOTE</span>' : '<span>FROM THE RECORDING</span>'}</aside>`;
    const frame = body => `${mar}<div class="wt-body">${head}<h2 class="wt-title">${hl(esc(p.title))}</h2><div class="wt-date">${d ? esc(AA.bookDate(d)) : 'undated'}</div>${body}</div>`;
    if (p.src === 'note'){
      const t = noteText.get(p.id);
      pageEl.innerHTML = frame(t != null ? `<div class="wt-text">${hl(para(t))}</div>` : '<div class="wt-text wt-wait">unsealing this page<span class="cur"></span></div>');
      if (t == null) shard(p.sh).then(() => { if (view[cur] === p) drawPage(); });
    } else {
      const tx = o.TX.peek(p.id);
      pageEl.innerHTML = frame(tx ? `<div class="wt-text wt-txl">${(tx.segs || []).map((g, i) => `<p data-t="${g.s}" data-g="${i}"><time>${mmss(g.s)}</time><span>${hl(esc(g.t.trim()))}</span></p>`).join('')}</div><div class="wt-fine">Heard by machine from the recording, so some words may be off. Tap a line to hear it.</div>` : '<div class="wt-text wt-wait">unsealing this page<span class="cur"></span></div>');
      if (!tx) o.TX.get(p.id).then(() => { if (view[cur] === p) drawPage(); });
    }
    const on = tocEl.querySelector('.on'); if (on) on.classList.remove('on'); const nb = tocEl.querySelector(`[data-i="${cur}"]`); if (nb){ nb.classList.add('on'); const r = nb.offsetTop - tocEl.scrollTop; if (r < 0 || r > tocEl.clientHeight - 20) tocEl.scrollTop = nb.offsetTop - tocEl.clientHeight / 2; }
    try { history.replaceState(null, '', '#t=' + encodeURIComponent(p.k)); } catch(e){}
    drawHeat();
  }
  // words over time: one bar per month; what's in view is solid, the rest faint; the current page is the red needle
  let hb = null;
  function drawHeat(){
    const d = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight; if (!W) return; cv.width = W * d; cv.height = H * d; const c = cv.getContext('2d'); c.scale(d, d);
    const cs = getComputedStyle(document.documentElement), ink = cs.getPropertyValue('--ink').trim(), acc = cs.getPropertyValue('--acc').trim();
    const dated = pages.filter(p => p.t); if (!dated.length){ hb = null; $('.wt-yrs').innerHTML = ''; return; }
    const m0 = (x => x.getFullYear() * 12 + x.getMonth())(new Date(dated[0].t)), m1 = (x => x.getFullYear() * 12 + x.getMonth())(new Date(dated[dated.length - 1].t)), N = m1 - m0 + 1;
    const all = new Float64Array(N), vis = new Float64Array(N), mi = t => { const x = new Date(t); return x.getFullYear() * 12 + x.getMonth() - m0; };
    for (const p of dated) all[mi(p.t)] += Math.max(1, p.wc || 0); for (const p of view) if (p.t) vis[mi(p.t)] += Math.max(1, p.wc || 0);
    let mx = 0; for (const v of all) mx = Math.max(mx, Math.sqrt(v)); const bw = W / N;
    for (let i = 0; i < N; i++){ if (!all[i]) continue; const h = Math.max(1, Math.sqrt(all[i]) / mx * (H - 3)); c.globalAlpha = .18; c.fillStyle = ink; c.fillRect(i * bw, H - h, Math.max(1, bw - (bw > 3 ? 1 : 0)), h);
      if (vis[i]){ const h2 = Math.max(1, Math.sqrt(vis[i]) / mx * (H - 3)); c.globalAlpha = 1; c.fillRect(i * bw, H - h2, Math.max(1, bw - (bw > 3 ? 1 : 0)), h2); } }
    c.globalAlpha = 1; const p = view[cur]; if (p && p.t){ const x = (mi(p.t) + .5) * bw; c.fillStyle = acc; c.fillRect(x - 1, 0, 2, H); }
    hb = {m0, N, bw};
    let yh = ''; const y0 = Math.floor(m0 / 12), y1 = Math.floor(m1 / 12), step = Math.max(1, Math.ceil((y1 - y0 + 1) / Math.max(1, Math.floor(W / 44))));
    for (let y = y0; y <= y1; y += step){ const l = Math.max(0, (y * 12 - m0) * bw); if (l < W - 20) yh += `<span style="left:${l}px">${y}</span>`; }
    $('.wt-yrs').innerHTML = yh;
  }
  function heatJump(e){ if (!hb || !view.length) return; const r = cv.getBoundingClientRect(), m = Math.max(0, Math.min(hb.N - 1, Math.floor((e.clientX - r.left) / hb.bw))) + hb.m0;
    const t = new Date(Math.floor(m / 12), m % 12, 1).getTime(); let best = 0, bd = Infinity; view.forEach((p, i) => { if (!p.t) return; const dd = Math.abs(p.t - t); if (dd < bd){ bd = dd; best = i; } }); go(best); }
  function draw(){ drawBar(); drawToc(); drawPage(); }
  function go(i){ if (!view.length) return; cur = Math.max(0, Math.min(view.length - 1, i)); drawPage(); if (o.onPage) o.onPage(); }

  // ---- input ----
  host.addEventListener('click', e => {
    const b = e.target.closest('button'), ln = e.target.closest('.wt-txl p');
    if (ln && !b){ const p = view[cur], s = p && o.getSongs().find(x => x.id === p.id); if (s) o.play(s, +ln.dataset.t); return; }
    if (!b) return;
    if (b.dataset.src){ src = b.dataset.src; ls('aa_txt_src', src); filter(); draw(); return; }
    if (b.dataset.ty != null){ const v = b.dataset.ty; if (!v) types.clear(); else if (types.has(v)) types.delete(v); else types.add(v); ls('aa_txt_types', JSON.stringify([...types])); filter(); draw(); return; }
    if (b.dataset.i != null){ go(+b.dataset.i); return; }
    if (b.dataset.play){ const s = o.getSongs().find(x => x.id === b.dataset.play); if (s){ if (o.playingKey() === s.id) o.toggle(); else o.play(s); } return; }
    if (b.classList.contains('wt-prev')) go(cur - 1); else if (b.classList.contains('wt-next')) go(cur + 1); else if (b.classList.contains('wt-rnd')) go(Math.floor(Math.random() * view.length));
  });
  { let t; qEl.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { q = qEl.value.trim(); if (q.length >= 2) loadAll(); filter(); draw(); }, 150); }); }
  { let drag = false; cv.addEventListener('pointerdown', e => { drag = true; cv.setPointerCapture(e.pointerId); heatJump(e); }); cv.addEventListener('pointermove', e => { if (drag) heatJump(e); }); cv.addEventListener('pointerup', () => drag = false); }
  { let x0 = 0, y0 = 0, t0 = 0; pageEl.addEventListener('touchstart', e => { const t = e.touches[0]; x0 = t.clientX; y0 = t.clientY; t0 = Date.now(); }, {passive: true});
    pageEl.addEventListener('touchend', e => { const t = e.changedTouches[0], dx = t.clientX - x0, dy = t.clientY - y0; if (Date.now() - t0 < 700 && Math.abs(dx) > 60 && Math.abs(dy) < Math.abs(dx) * .6){ go(cur + (dx < 0 ? 1 : -1)); scrollTo({top: 0}); } }, {passive: true}); }
  document.addEventListener('keydown', e => { if (!open || e.shiftKey || e.metaKey || e.ctrlKey || (e.target.closest && e.target.closest('input,textarea,select'))) return; if (e.key === 'ArrowRight' || e.key === 'j'){ e.preventDefault(); go(cur + 1); } else if (e.key === 'ArrowLeft' || e.key === 'k'){ e.preventDefault(); go(cur - 1); } }, true);
  window.addEventListener('resize', () => { if (open){ drawHeat(); } });
  // follow the playing transcript line
  setInterval(() => { if (!open) return; const p = view[cur]; if (!p) return; const btn = pageEl.querySelector('.wt-play b'); if (btn){ const k = btn.parentNode.dataset.play; btn.textContent = o.playingKey() === k && !o.paused() ? '❚❚' : '▶'; }
    if (p.src !== 'tx' || o.playingKey() !== p.id) return; const t = o.posSec(); let on = null; for (const el of pageEl.querySelectorAll('.wt-txl p')){ if (+el.dataset.t <= t + .05) on = el; else break; }
    for (const el of pageEl.querySelectorAll('.wt-txl p.on')) if (el !== on) el.classList.remove('on'); if (on) on.classList.add('on'); }, 300);

  return {
    show(){ open = true; build(); draw(); }, hide(){ open = false; },
    refresh(){ build(); },
    notesFor: id => bySong.get(id) || [], ready: () => idx,
    openKey(k){ build(); const i = view.findIndex(p => p.k === k); if (i < 0){ q = ''; qEl.value = ''; types.clear(); src = 'all'; filter(); } const j = view.findIndex(p => p.k === k); if (j >= 0) cur = j; if (open) draw(); },
    get count(){ return pages.length; }
  };
}
window.AATEXT = { create };
})();
