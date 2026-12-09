/* AUDIO ARCHIVER: the archive room. Shared by the app and the public archive.
   Tags + content type from sound features, the include/exclude filter chips, the stats strip and the recording heat map. */
(() => {
const TAGS = ['piano','guitar','drums','synth','singing','speech','humming','beatbox','ambient','silence'];
const KINDS = [['demo','song demo'],['instrumental','instrumental'],['master','master'],['memoir','memoir'],['spoken','poem / spoken'],['field','field / ambient'],['empty','near-empty']];
const TH = {speech:.3, singing:.1, piano:.2, guitar:.2, drums:.12, synth:.15, humming:.1, beatbox:.1, ambient:.25, silence:.5};
/* f = fractions of the recording where each sound shows up (0..1), plus music */
function classify(f, dur, title){
  f = f || {}; const t = String(title || '').toLowerCase(), tags = [], conf = {};
  for (const k of TAGS){ let ok = (f[k] || 0) >= TH[k];
    if (k === 'piano' && ok && (f.guitar || 0) > 2 * f.piano) ok = false;
    if (k === 'guitar' && ok && (f.piano || 0) > 2 * f.guitar) ok = false;
    if (ok){ tags.push(k); conf[k] = Math.round(f[k] * 100) / 100; } }
  const inst = ['piano','guitar','drums','synth'].filter(k => tags.includes(k)).sort((a, b) => f[b] - f[a]);
  const music = f.music || 0, sp = f.speech || 0, sg = f.singing || 0;
  let kind;
  if (/\b(diary|journal|memoir|vlog|update)\b/.test(t) && sp >= .3) kind = 'memoir';
  else if (/\b(poem|poetry|spoken)\b/.test(t)) kind = 'spoken';
  else if (/\b(master|mastered|mix|mixed|bounce|eq\d*|final)\b/.test(t) && music >= .3) kind = 'master';
  else if ((f.silence || 0) >= .5) kind = 'empty';
  else if (sp >= .5 && music < .3 && sg < .2) kind = (dur || 0) >= 150 ? 'memoir' : 'spoken';
  else if ((f.ambient || 0) >= .3 && music < .3 && sp < .3) kind = 'field';
  else if (music >= .3 || inst.length){ kind = (sg >= TH.singing || (sp >= .12 && sp < .5) || (f.humming || 0) >= .1) ? 'demo' : 'instrumental';
    if ((f.drums || 0) >= .25 && inst.length >= 2 && music >= .85) kind = 'master'; }
  else kind = sp >= .3 ? ((dur || 0) >= 150 ? 'memoir' : 'spoken') : 'field';
  const vibe = inst[0] || (tags.includes('singing') ? 'vocal' : tags.includes('speech') ? 'spoken' : tags.includes('ambient') ? 'ambient' : tags.includes('silence') ? 'empty' : music >= .5 ? 'music' : 'memo');
  return {tags, conf, kind, vibe};
}
const VOICE = ['speech','singing'];
/* filter state: {inc:Set, exc:Set, kinds:Set, from:ms, to:ms, label} */
function newFilter(){ return {inc: new Set(), exc: new Set(), kinds: new Set(), from: 0, to: 0, label: ''}; }
function loadFilter(key){ const f = newFilter(); try { const o = JSON.parse(localStorage.getItem(key) || 'null'); if (o){ f.inc = new Set(o.inc || []); f.exc = new Set(o.exc || []); f.kinds = new Set(o.kinds || []); f.from = o.from || 0; f.to = o.to || 0; f.label = o.label || ''; } } catch(e){} return f; }
function saveFilter(key, f){ try { localStorage.setItem(key, JSON.stringify({inc: [...f.inc], exc: [...f.exc], kinds: [...f.kinds], from: f.from, to: f.to, label: f.label})); } catch(e){} }
const active = f => f.inc.size || f.exc.size || f.kinds.size || f.from;
function pass(f, it){   // it: {tags, kind, date}
  const tg = it.tags || [];
  for (const k of f.inc) if (!tg.includes(k)) return false;
  for (const k of f.exc) if (tg.includes(k)) return false;
  if (f.kinds.size && !f.kinds.has(it.kind)) return false;
  if (f.from && !(it.date >= f.from && it.date < f.to)) return false;
  return true;
}
const esc = t => String(t).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const fmtH = s => { const h = s / 3600; return h >= 10 ? Math.round(h) + 'h' : h >= 1 ? h.toFixed(1) + 'h' : Math.round(s / 60) + 'm'; };
/* chips: counts are for the set that passes every OTHER filter, so you can see what a tap would leave */
function drawChips(host, items, f, opt){
  const noVoice = VOICE.every(k => f.exc.has(k));
  const cnt = {}, kc = {}; let untagged = 0;
  for (const it of items){ if (!it.tags){ untagged++; continue; } for (const k of it.tags) cnt[k] = (cnt[k] || 0) + 1; if (it.kind) kc[it.kind] = (kc[it.kind] || 0) + 1; }
  const st = k => f.inc.has(k) ? 'inc' : f.exc.has(k) ? 'exc' : '';
  let h = `<button class="ch big${noVoice ? ' exc' : ''}" data-f="novoice" aria-pressed="${noVoice}" title="Hide anything with talking or singing">${noVoice ? '✕ ' : ''}No voice</button>`;
  h += `<span class="ch-l">sounds</span>`;
  for (const k of TAGS){ const n = cnt[k] || 0; if (!n && !st(k)) continue; h += `<button class="ch ${st(k)}" data-f="t:${k}" title="Tap: only ${k} · again: no ${k} · again: off">${st(k) === 'inc' ? '+' : st(k) === 'exc' ? '−' : ''}${k}<small>${n}</small></button>`; }
  h += `<span class="ch-l">type</span>`;
  for (const [k, l] of KINDS){ const n = kc[k] || 0; if (!n && !f.kinds.has(k)) continue; h += `<button class="ch${f.kinds.has(k) ? ' inc' : ''}" data-f="k:${k}">${l}<small>${n}</small></button>`; }
  if (f.from) h += `<button class="ch inc" data-f="period" title="Clear the time filter">⌚ ${esc(f.label)} ✕</button>`;
  if (active(f)) h += `<button class="ch clr" data-f="clear">clear all</button>`;
  if (untagged && opt && opt.untaggedNote) h += `<span class="ch-l">${opt.untaggedNote(untagged)}</span>`;
  host.innerHTML = h;
}
function chipClick(e, f){
  const b = e.target.closest('[data-f]'); if (!b) return false; const v = b.dataset.f;
  if (v === 'novoice'){ const on = VOICE.every(k => f.exc.has(k)); VOICE.forEach(k => { if (on) f.exc.delete(k); else { f.exc.add(k); f.inc.delete(k); } }); }
  else if (v === 'clear'){ f.inc.clear(); f.exc.clear(); f.kinds.clear(); f.from = f.to = 0; f.label = ''; }
  else if (v === 'period'){ f.from = f.to = 0; f.label = ''; }
  else if (v.startsWith('t:')){ const k = v.slice(2); if (f.inc.has(k)){ f.inc.delete(k); f.exc.add(k); } else if (f.exc.has(k)) f.exc.delete(k); else f.inc.add(k); }
  else if (v.startsWith('k:')){ const k = v.slice(2); if (f.kinds.has(k)) f.kinds.delete(k); else f.kinds.add(k); }
  return true;
}
/* stats strip */
function drawStats(host, items, shownItems){
  let tot = 0; const byK = {}, byMonth = {}, days = new Set(); let longest = null;
  for (const it of items){ const d = it.len || 0; tot += d; if (it.kind) byK[it.kind] = (byK[it.kind] || 0) + d;
    if (!longest || d > longest.len) longest = it;
    if (it.date){ const dt = new Date(it.date), mk = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0'); byMonth[mk] = (byMonth[mk] || 0) + 1; days.add(Math.floor((it.date - dt.getTimezoneOffset() * 6e4) / 864e5)); } }
  let bm = '', bn = 0; for (const k in byMonth) if (byMonth[k] > bn){ bn = byMonth[k]; bm = k; }
  const ds = [...days].sort((a, b) => a - b); let run = 0, best = 0, bestEnd = 0, prev = -9;
  for (const d of ds){ run = d === prev + 1 ? run + 1 : 1; prev = d; if (run > best){ best = run; bestEnd = d; } }
  const yrs = ds.length ? new Date(ds[0] * 864e5).getUTCFullYear() + '–' + new Date(ds[ds.length - 1] * 864e5).getUTCFullYear() : '';
  const c = (l, v, t) => `<div class="st"><b>${l}</b><span title="${esc(t || '')}">${v}</span></div>`;
  let h = c('total', fmtH(tot), 'Total recorded time') + c('memos', items.length.toLocaleString()) + (shownItems && shownItems.length !== items.length ? c('in view', shownItems.length.toLocaleString() + ' · ' + fmtH(shownItems.reduce((a, x) => a + (x.len || 0), 0))) : '');
  for (const [k, l] of KINDS) if (byK[k]) h += c(l.replace(' / ', '/'), fmtH(byK[k]));
  if (yrs) h += c('years', yrs) + c('days recorded', days.size.toLocaleString());
  if (bm) h += c('busiest month', `${bm} · ${bn}`);
  if (best > 1) h += c('longest streak', best + ' days', 'ending ' + new Date(bestEnd * 864e5).toISOString().slice(0, 10));
  if (longest && longest.len) h += c('longest memo', fmtH(longest.len), longest.title || '');
  host.innerHTML = h;
}
/* heat map: one row per year, 53 week cells; tap a cell for that week, a year label for that year */
function drawHeat(host, items, f){
  const wk = {}, yrs = new Set(); let max = 0;
  const weekOf = t => { const d = new Date(t), y = d.getFullYear(), j = new Date(y, 0, 1); return [y, Math.min(52, Math.floor((d - j) / 6048e5))]; };
  for (const it of items){ if (!it.date) continue; const [y, w] = weekOf(it.date); yrs.add(y); const k = y * 100 + w; wk[k] = (wk[k] || 0) + 1; if (wk[k] > max) max = wk[k]; }
  const ys = [...yrs].sort((a, b) => b - a); if (!ys.length){ host.innerHTML = ''; return; }
  let h = '<div class="hm-g">';
  for (const y of ys){ let yc = 0; let cells = ''; for (let w = 0; w < 53; w++){ const n = wk[y * 100 + w] || 0; yc += n; const lv = !n ? 0 : n >= max * .6 ? 4 : n >= max * .3 ? 3 : n >= max * .1 ? 2 : 1;
      const from = new Date(y, 0, 1 + w * 7).getTime(), sel = f.from === from && f.to === from + 6048e5 ? ' sel' : '';
      cells += `<i class="l${lv}${sel}" data-w="${y}:${w}" title="${y} week ${w + 1}: ${n} memo${n === 1 ? '' : 's'}"></i>`; }
    const ysel = f.from === new Date(y, 0, 1).getTime() && f.to === new Date(y + 1, 0, 1).getTime() ? ' sel' : '';
    h += `<button class="hm-y${ysel}" data-y="${y}" title="${yc} memos in ${y}">${y}<small>${yc}</small></button><div class="hm-r">${cells}</div>`; }
  host.innerHTML = h + '</div>';
}
function heatClick(e, f){
  const c = e.target.closest('[data-w],[data-y]'); if (!c) return false;
  if (c.dataset.y){ const y = +c.dataset.y, from = new Date(y, 0, 1).getTime(), to = new Date(y + 1, 0, 1).getTime(); if (f.from === from && f.to === to){ f.from = f.to = 0; f.label = ''; } else { f.from = from; f.to = to; f.label = String(y); } return true; }
  const [y, w] = c.dataset.w.split(':').map(Number), from = new Date(y, 0, 1 + w * 7).getTime(), to = from + 6048e5;
  if (f.from === from && f.to === to){ f.from = f.to = 0; f.label = ''; } else { f.from = from; f.to = to; f.label = new Date(from).toISOString().slice(0, 10) + ' wk'; }
  return true;
}
window.AAROOM = { TAGS, KINDS, classify, newFilter, loadFilter, saveFilter, active, pass, drawChips, chipClick, drawStats, drawHeat, heatClick, fmtH };
})();
