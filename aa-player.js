/* AUDIO ARCHIVER: the global player deck. One set of controls up top, applied to EVERY song that plays.
   Shared by the app (./) and the public archive (gallery/). Original code; no third-party UI.
   Speed (pitch held or varispeed), pitch, reverse, loop N / forever, shuffle, start point (begin / middle / random / catchy),
   trim silence, loud (+ limiter), even loudness across songs, warmth, sparkle, tape, phone, dice. Settings persist. */
(function(){
'use strict';
const LS = 'aa_fx', AN_LS = 'aa_an', OPEN_LS = 'aa_rack3';
const DEF = {speed:1, hold:true, pitch:0, rev:false, loop:'off', loopN:3, shuffle:false, start:'begin', trim:false,
             loud:0, norm:true, warmth:0, sparkle:0, tape:false, phone:false, dice:false, eqLo:false, eqHi:false, eqWarm:false, eqAir:false};
// one-tap EQ (live, before TAPE/PHONE): LOW CUT = highpass 120 Hz · HIGH CUT = lowpass 6 kHz · WARM = +4 dB low shelf 180 Hz with a gentle 9 kHz roll-off · AIR = +4 dB high shelf 8 kHz
// strong on purpose: phone and laptop speakers barely play the low end, so gentle EQ is inaudible there
const EQ = {lo:300, loQ:0.9, hi:2500, warmHz:250, warmDb:8, warmCutHz:5000, warmCutDb:-6, airHz:6000, airDb:9, airLoHz:300, airLoDb:-3};
const MODE_KEYS = ['speed','hold','pitch','rev','loop','loopN','shuffle','start','trim'];
const PRESETS = [
  {id:'normal',  label:'Normal',    hint:'Plays straight through, untouched', set:{}},
  {id:'explore', label:'Explore',   hint:'Shuffle, start anywhere, skip the silence', set:{shuffle:true, start:'random', trim:true}},
  {id:'obsess',  label:'Obsess 3×', hint:'Shuffle, every song 3 times, slowed down', set:{shuffle:true, loop:'n', loopN:3, speed:0.85, hold:false}},
  {id:'hooks',   label:'Hooks',     hint:'Shuffle, jump straight to the catchy part', set:{shuffle:true, start:'catchy', trim:true}},
  {id:'slowed',  label:'Slowed',    hint:'0.8× tape speed (deeper)', set:{speed:0.8, hold:false}},
  {id:'sped',    label:'Sped up',   hint:'1.25× tape speed (higher)', set:{speed:1.25, hold:false}},
  {id:'backmask',label:'Backmask',  hint:'Every song backwards', set:{rev:true}},
];
const TARGET = -10;   // even loudness: every song lands near -10 LUFS (where polished masters already sit)
const $c = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const fmt = s => { s = Math.max(0, s || 0); const m = Math.floor(s / 60), r = Math.floor(s % 60); return m + ':' + String(r).padStart(2, '0'); };
const lsGet = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v == null ? d : v; } catch(e){ return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch(e){} };

/* ---------- settings (one set, shared by the app and the archive on this device) ---------- */
function loadSettings(){
  let s = lsGet(LS, null);
  if (!s){ s = {};   // first run: carry over the old archive sound + effects
    const g = lsGet('vmm_gal_sound', {}), f = lsGet('vmm_gal_fx', {});
    if (g.loud) s.loud = +g.loud; if (g.warm) s.warmth = +g.warm; if (g.spark) s.sparkle = +g.spark;
    if (f.rev) s.rev = true; if (f.speed && f.speed !== 1) s.speed = +f.speed; if (f.pitch) s.pitch = +f.pitch; }
  return clean(Object.assign({}, DEF, s));
}
function clean(s){
  s.speed = Math.round(clamp(+s.speed || 1, 0.5, 2) * 100) / 100; s.pitch = Math.round(clamp(+s.pitch || 0, -12, 12));
  s.loud = Math.round(clamp(+s.loud || 0, -24, 18) * 2) / 2; s.warmth = Math.round(clamp(+s.warmth || 0, -9, 9) * 2) / 2; s.sparkle = Math.round(clamp(+s.sparkle || 0, -9, 9) * 2) / 2;
  s.loopN = clamp(Math.round(+s.loopN || 3), 2, 9); if (!/^(off|n|song)$/.test(s.loop)) s.loop = 'off';
  if (!/^(begin|middle|random|catchy)$/.test(s.start)) s.start = 'begin';
  for (const k of ['hold','rev','shuffle','trim','norm','tape','phone','dice','eqLo','eqHi','eqWarm','eqAir']) s[k] = !!s[k];
  return s;
}

/* ---------- live sound nodes (same recipes the app bakes offline) ---------- */
const TAPE = { hpHz:180, lpHz:4500, midHz:1200, midQ:0.8, midDb:4, drive:3.0, wowHz:0.5, wowSec:0.0015, flutHz:6, flutSec:0.00012, baseDelay:0.006, hissRel:-29 };
function tapeCurve(){ const n = 4096, c = new Float32Array(n), k = TAPE.drive; for (let i = 0; i < n; i++){ const x = i / (n - 1) * 2 - 1; c[i] = Math.tanh(k * x) / k; } return c; }
const bq = (ctx, type, f, q, g) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; if (g !== undefined) b.gain.value = g; return b; };
function tapeNodes(ctx){ // HP 180 (24 dB/oct) -> mid bump -> saturation -> LP 4.5k (24 dB/oct) -> wow/flutter delay
  const h1 = bq(ctx,'highpass',TAPE.hpHz,0.707), h2 = bq(ctx,'highpass',TAPE.hpHz,0.707), mid = bq(ctx,'peaking',TAPE.midHz,TAPE.midQ,TAPE.midDb);
  const pre = ctx.createGain(), sat = ctx.createWaveShaper(), post = ctx.createGain(); sat.curve = tapeCurve(); sat.oversample = '4x';
  const l1 = bq(ctx,'lowpass',TAPE.lpHz,0.707), l2 = bq(ctx,'lowpass',TAPE.lpHz,0.707);
  const dl = ctx.createDelay(0.05); dl.delayTime.value = TAPE.baseDelay;
  const wow = ctx.createOscillator(), wowG = ctx.createGain(); wow.frequency.value = TAPE.wowHz; wowG.gain.value = TAPE.wowSec;
  const flut = ctx.createOscillator(), flutG = ctx.createGain(); flut.frequency.value = TAPE.flutHz; flutG.gain.value = TAPE.flutSec;
  wow.connect(wowG).connect(dl.delayTime); flut.connect(flutG).connect(dl.delayTime); wow.start(); flut.start();
  h1.connect(h2).connect(mid).connect(pre).connect(sat).connect(post).connect(l1).connect(l2).connect(dl);
  return { input: h1, output: dl, pre, post };
}
function hissNode(ctx, seconds, gain){ // white noise shaped like tape hiss (1-12 kHz), looped
  const len = Math.max(1, Math.round(seconds * ctx.sampleRate)), b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const s = ctx.createBufferSource(); s.buffer = b; s.loop = true;
  const g = ctx.createGain(); g.gain.value = gain;
  s.connect(bq(ctx,'highpass',1000,0.5)).connect(bq(ctx,'lowpass',12000,0.5)).connect(g); s.start();
  return { src: s, output: g };
}
function phoneNodes(ctx){ // 4th-order HP 300 Hz, presence bump ~2 kHz, 4th-order LP 3.8 kHz
  const h1 = bq(ctx,'highpass',300,0.707), h2 = bq(ctx,'highpass',300,0.707), pk = bq(ctx,'peaking',1900,1.0,2.5), l1 = bq(ctx,'lowpass',3800,0.707), l2 = bq(ctx,'lowpass',3800,0.707);
  h1.connect(h2).connect(pk).connect(l1).connect(l2);
  return { input: h1, output: l2 };
}
function wav16(L, R, sr){
  const ch = R ? 2 : 1, n = L.length, ab = new ArrayBuffer(44 + n * ch * 2), v = new DataView(ab);
  const w4 = (o, s) => { for (let i = 0; i < 4; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w4(0,'RIFF'); v.setUint32(4, 36 + n * ch * 2, true); w4(8,'WAVE'); w4(12,'fmt '); v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,ch,true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true); w4(36,'data'); v.setUint32(40, n * ch * 2, true);
  const pcm = new Int16Array(ab, 44);
  for (let i = 0; i < n; i++){ const a = clamp(L[i] || 0, -1, 1); if (R){ pcm[2*i] = a * 32767; pcm[2*i+1] = clamp(R[i] || 0, -1, 1) * 32767; } else pcm[i] = a * 32767; }
  return new Blob([ab], {type:'audio/wav'});
}
let stMod = null, stBase = 'vendor/';
async function stProcess(L, R, tempo, semis, prog){   // SoundTouch, loaded only the first time pitch is used
  stMod = stMod || await import(new URL(stBase + 'soundtouch.js', document.baseURI).href);
  const st = new stMod.SoundTouch(); st.pitchSemitones = semis; st.tempo = tempo;
  const N = L.length, PAD = 16384;
  const source = { extract(t, n, pos){ let k = 0; for (; k < n; k++){ const i = pos + k; if (i >= N + PAD) break;
      const l = i < N ? L[i] : 0; t[2*k] = l; t[2*k+1] = R ? (i < N ? R[i] : 0) : l; } return k; } };
  const flt = new stMod.SimpleFilter(source, st), CH = 16384, tmp = new Float32Array(CH * 2);
  const M = Math.round(N / tempo), oL = new Float32Array(M), oR = R ? new Float32Array(M) : null;
  let w = 0, t0 = performance.now();
  while (w < M){
    const n = flt.extract(tmp, Math.min(CH, M - w)); if (!n) break;
    for (let k = 0; k < n; k++){ oL[w+k] = tmp[2*k]; if (oR) oR[w+k] = tmp[2*k+1]; }
    w += n;
    if (performance.now() - t0 > 40){ prog && prog(w / M); await new Promise(r => setTimeout(r, 0)); t0 = performance.now(); }
  }
  return [oL, oR];
}

/* ---------- per-song analysis: loudness, silence at each end, catchiest window. Computed once, cached on this device ---------- */
function analyzeBuffer(buf){
  const sr = buf.sampleRate, n = buf.length, c0 = buf.getChannelData(0), c1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
  const B = Math.max(1, Math.round(sr * 0.1)), nb = Math.floor(n / B), d = n / sr;
  if (nb < 5) return {L: TARGET, h: 0, t: 0, c: 0, w: 0, d};
  const e = new Float64Array(nb), st = 3, db = x => 10 * Math.log10(x + 1e-12);
  for (let b = 0; b < nb; b++){ let s = 0, k = 0; for (let i = b * B, z = i + B; i < z; i += st){ const v = c1 ? (c0[i] + c1[i]) * 0.5 : c0[i]; s += v * v; k++; } e[b] = s / k; }
  let s = 0, k = 0; for (const x of e) if (db(x) > -60){ s += x; k++; }
  const ung = k ? s / k : 1e-12, rel = Math.max(-60, db(ung) - 20); s = 0; k = 0;
  for (const x of e) if (db(x) > rel){ s += x; k++; }
  const rms = db(k ? s / k : ung), L = rms + 1;   // gated RMS, nudged toward LUFS for typical voice + guitar
  const thr = Math.max(-55, rms - 26);
  let a = 0; while (a < nb && db(e[a]) < thr) a++;
  let z = nb - 1; while (z > a && db(e[z]) < thr) z--;
  const h = Math.max(0, a * 0.1 - 0.15), t = Math.max(0, d - ((z + 1) * 0.1 + 0.4));
  const W = clamp(Math.round((z - a) * 0.15), 30, 120); let c = h;
  if (z - a > W * 1.6){ let acc = 0; for (let i = a; i < a + W; i++) acc += e[i]; let best = acc, bi = a;
    for (let i = a + W; i <= z; i++){ acc += e[i] - e[i - W]; if (acc > best){ best = acc; bi = i - W + 1; } } c = Math.max(h, bi * 0.1 - 0.5); }
  const r = x => Math.round(x * 100) / 100;
  return {L: r(L), h: r(h), t: r(t), c: r(c), w: W / 10, d: r(d)};
}
function catchyFromPeaks(pk, d){   // quick guess with no decoding: the loudest stretch of the overview waveform
  const n = pk && pk.length; if (!n || !d) return null;
  const W = Math.max(2, Math.round(n * 0.15)); if (n < W * 1.6) return {c: 0, w: d};
  let acc = 0; for (let i = 0; i < W; i++) acc += +pk[i] || 0; let best = acc, bi = 0;
  for (let i = W; i < n; i++){ acc += (+pk[i] || 0) - (+pk[i - W] || 0); if (acc > best){ best = acc; bi = i - W + 1; } }
  return {c: Math.max(0, bi / n * d - 0.5), w: W / n * d};
}
let anCache = lsGet(AN_LS, {}), anT = null;
const anSave = () => { clearTimeout(anT); anT = setTimeout(() => { const ks = Object.keys(anCache); if (ks.length > 6000) ks.slice(0, ks.length - 6000).forEach(k => delete anCache[k]); lsSet(AN_LS, anCache); }, 1500); };

/* ---------- the deck ---------- */
function create(opt){
  stBase = opt.vendorBase || 'vendor/';
  const audio = opt.audio, S = loadSettings();
  let actx = null, n = {}, cur = null, curKey = null, tok = 0, pass = 0, seg = {a:0, b:0}, an = null, srcRev = false, playUrl = null,
      order = null, orderSig = '', ending = false, roll = null, busyMsg = '', rendered = null, decoded = null, lastList = [];
  const key = t => opt.key(t);
  const save = () => lsSet(LS, S);

  /* audio graph: element -> warmth -> sparkle -> tape -> phone -> even-loudness -> loud -> limiter -> soft clip -> speakers */
  function graph(){
    if (actx){ if (actx.state !== 'running' && actx.resume) actx.resume().catch(() => {}); return; }
    try {
      const AC = window.AudioContext || window.webkitAudioContext; actx = new AC();
      const src = actx.createMediaElementSource(audio);
      n.warm = bq(actx,'lowshelf',120,0.707,0); n.spark = bq(actx,'highshelf',6000,0.707,0);
      n.tDry = actx.createGain(); n.tWet = actx.createGain(); n.tWet.gain.value = 0;
      const tp = tapeNodes(actx); tp.post.gain.value = Math.pow(10, 7/20);
      const hs = hissNode(actx, 2, 0.020); n.tHiss = actx.createGain(); n.tHiss.gain.value = 0; hs.output.connect(n.tHiss);
      const tBus = actx.createGain();
      const top = Math.min(20000, actx.sampleRate * 0.45);
      n.eLo = bq(actx,'highpass',10,EQ.loQ); n.eHi = bq(actx,'lowpass',top,0.707); n.eWb = bq(actx,'lowshelf',EQ.warmHz,0.707,0); n.eWc = bq(actx,'highshelf',EQ.warmCutHz,0.707,0); n.eAir = bq(actx,'highshelf',EQ.airHz,0.707,0); n.eAb = bq(actx,'lowshelf',EQ.airLoHz,0.707,0); n.eTop = top;
      src.connect(n.warm).connect(n.spark).connect(n.eLo).connect(n.eHi).connect(n.eWb).connect(n.eWc).connect(n.eAir).connect(n.eAb);
      n.eAb.connect(n.tDry).connect(tBus); n.eAb.connect(tp.input); tp.output.connect(n.tWet).connect(tBus); n.tHiss.connect(tBus);
      n.pDry = actx.createGain(); n.pWet = actx.createGain(); n.pWet.gain.value = 0; const ph = phoneNodes(actx), pm = actx.createGain(); pm.gain.value = Math.pow(10, 5/20);
      n.norm = actx.createGain(); n.vol = actx.createGain();
      tBus.connect(n.pDry).connect(n.norm); tBus.connect(ph.input); ph.output.connect(pm).connect(n.pWet).connect(n.norm);
      n.lim = actx.createDynamicsCompressor(); n.lim.threshold.value = 0; n.lim.knee.value = 0; n.lim.ratio.value = 1; n.lim.attack.value = 0.001; n.lim.release.value = 0.1;
      n.trim = actx.createGain();
      n.clip = actx.createWaveShaper(); { const c = new Float32Array(2049); for (let i = 0; i < 2049; i++){ const x = i / 1024 - 1, a = Math.abs(x); c[i] = a < 0.89 ? x : Math.sign(x) * (0.89 + 0.11 * Math.tanh((a - 0.89) / 0.11)); } n.clip.curve = c; }
      n.norm.connect(n.vol).connect(n.lim).connect(n.trim).connect(n.clip).connect(actx.destination);
      actx.addEventListener && actx.addEventListener('statechange', () => { if (actx.state === 'interrupted' || (actx.state === 'suspended' && cur && !audio.paused)) actx.resume().catch(() => {}); });
      applySound();
    } catch(e){ actx = null; }
  }
  const tone = () => { const p = cur && opt.songTone ? (opt.songTone(cur) || {}) : {}, r = S.dice && roll ? roll : {};
    return { loud: S.loud + (p.loud || 0) + (r.loud || 0), warmth: S.warmth + (p.warmth || 0) + (r.warmth || 0), sparkle: S.sparkle + (p.sparkle || 0) + (r.sparkle || 0),
             tape: (S.tape || p.tape || r.tape) && !(cur && opt.baked && opt.baked(cur).tape), phone: (S.phone || p.phone || r.phone) && !(cur && opt.baked && opt.baked(cur).phone) }; };
  function normDb(){ if (!S.norm || !an || an.L == null) return 0; return clamp(TARGET - an.L, -12, 20); }
  function applySound(){
    if (!actx) return; const k = tone(), now = actx.currentTime, set = (p, v) => p.setTargetAtTime(v, now, 0.03);
    set(n.warm.gain, k.warmth); set(n.spark.gain, k.sparkle);
    set(n.eLo.frequency, S.eqLo ? EQ.lo : 10); set(n.eHi.frequency, S.eqHi ? EQ.hi : n.eTop); set(n.eWb.gain, S.eqWarm ? EQ.warmDb : 0); set(n.eWc.gain, S.eqWarm ? EQ.warmCutDb : 0); set(n.eAir.gain, S.eqAir ? EQ.airDb : 0); set(n.eAb.gain, S.eqAir ? EQ.airLoDb : 0);
    set(n.tDry.gain, k.tape ? 0 : 1); set(n.tWet.gain, k.tape ? 1 : 0); set(n.tHiss.gain, k.tape ? 1 : 0);
    set(n.pDry.gain, k.phone ? 0 : 1); set(n.pWet.gain, k.phone ? 1 : 0);
    const g = normDb(); set(n.norm.gain, Math.pow(10, g / 20)); set(n.vol.gain, Math.pow(10, k.loud / 20));
    const boost = g + k.loud > 0 || k.warmth > 0 || k.sparkle > 0 || k.tape || k.phone || S.eqWarm || S.eqAir, T = -1, R = 20;   // brickwall-ish limiter only while boosting
    n.lim.threshold.value = boost ? T : 0; n.lim.ratio.value = boost ? R : 1;
    n.trim.gain.value = boost ? Math.pow(Math.pow(10, (T + (0 - T) / R) / 20), 0.6) : 1;
  }
  function applyRate(){ try { audio.preservesPitch = S.hold; audio.webkitPreservesPitch = S.hold; audio.mozPreservesPitch = S.hold; } catch(e){}
    audio.defaultPlaybackRate = S.speed; audio.playbackRate = S.speed; posState(); }

  /* sources: the file as-is, or a reversed / pitch-shifted copy rendered on this device */
  async function bytesOf(src){ if (src.blob) return src.blob.arrayBuffer(); const r = await fetch(src.url); if (!r.ok) throw new Error('HTTP ' + r.status); return r.arrayBuffer(); }
  async function decode(k, src){
    if (decoded && decoded.key === k) return decoded.buf;
    const ab = await bytesOf(src); const AC = window.AudioContext || window.webkitAudioContext; const c = actx || new AC();
    const buf = await new Promise((ok, no) => { const r = c.decodeAudioData(ab, ok, no); if (r && r.then) r.then(ok, no); });
    if (!actx && c.close) c.close(); decoded = {key: k, buf}; return buf;
  }
  async function playable(t, src){   // -> {url, rev}
    const k = key(t), rev = S.rev, pitch = S.pitch;
    if (!rev && !pitch) return {url: src.blob ? URL.createObjectURL(src.blob) : src.url, rev: false, own: !!src.blob};
    const rk = [k, src.tag || '', rev, pitch].join('|');
    if (rendered && rendered.key === rk) return {url: rendered.url, rev, own: false};
    try {
      say('Rendering ' + (rev ? 'reverse' : '') + (rev && pitch ? ' + ' : '') + (pitch ? 'pitch' : '') + '…');
      const buf = await decode(k + '|' + (src.tag || ''), src);
      let L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : null;
      if (R){ let same = true; for (let i = 0; i < L.length; i += 997) if (L[i] !== R[i]){ same = false; break; } if (same) R = null; }
      if (rev){ L = L.slice().reverse(); if (R) R = R.slice().reverse(); }
      if (pitch) [L, R] = await stProcess(L, R, 1, pitch, p => say(`Rendering pitch ${Math.round(p * 100)}%`));
      const url = URL.createObjectURL(wav16(L, R, buf.sampleRate));
      if (rendered) URL.revokeObjectURL(rendered.url); rendered = {key: rk, url}; say('');
      if (!an || an.L == null){ setAn(k, src.tag, analyzeBuffer(buf)); }
      return {url, rev, own: false};
    } catch(e){ say(''); opt.toast && opt.toast('That effect didn’t work on this device, so it plays normally.'); return {url: src.blob ? URL.createObjectURL(src.blob) : src.url, rev: false, own: !!src.blob}; }
  }
  const anKey = (k, tag) => k + (tag ? '|' + tag : '');
  function setAn(k, tag, a){ anCache[anKey(k, tag)] = [a.L, a.h, a.t, a.c, a.w, a.d]; anSave(); if (cur && key(cur) === k){ an = Object.assign({}, an || {}, a); applySound(); } }
  function knownAn(k, tag, hints){
    const c = anCache[anKey(k, tag)]; const a = c ? {L:c[0], h:c[1], t:c[2], c:c[3], w:c[4], d:c[5]} : {};
    hints = hints || {};
    if (a.L == null && hints.lufs != null) a.L = hints.lufs;
    if (a.h == null && hints.h != null){ a.h = hints.h; a.t = hints.t || 0; }
    if (a.c == null && hints.peaks && hints.d){ const q = catchyFromPeaks(hints.peaks, hints.d); if (q){ a.c = q.c; a.w = q.w; } }
    if (a.d == null && hints.d) a.d = hints.d;
    return a;
  }
  async function analyzeLater(t, k, src, myTok){
    try { const buf = await decode(k + '|' + (src.tag || ''), src); if (myTok !== tok) return; const a = analyzeBuffer(buf); setAn(k, src.tag, a);
      if (!S.trim && S.start !== 'catchy') return; } catch(e){}
  }

  /* where a pass starts and stops */
  function segment(d){
    let h = 0, t = 0; if (S.trim && an){ h = an.h || 0; t = an.t || 0; }
    if (srcRev){ [h, t] = [t, h]; }
    let a = h, b = d - t; if (!(b - a > 2)){ a = 0; b = d; }
    return {a, b: S.trim ? b : d};
  }
  function startAt(d){
    const L = seg.b - seg.a;
    if (S.start === 'middle') return seg.a + L / 2;
    if (S.start === 'random') return seg.a + Math.random() * Math.max(0, L - Math.min(15, L * 0.25));
    if (S.start === 'catchy' && an && an.c != null){ let c = an.c; if (srcRev) c = d - c - (an.w || 8); return clamp(c, seg.a, Math.max(seg.a, seg.b - 4)); }
    return seg.a;
  }
  function seekStart(){ const d = audio.duration; if (!isFinite(d) || !d) return; seg = segment(d); try { audio.currentTime = startAt(d); } catch(e){} }

  // iPhone only lets an audio element start from a tap; play a blip of silence right inside the tap so later (async) starts are allowed
  const SILENT = 'data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YSADAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==';
  let unlocked = false;
  function unlock(){ if (unlocked || !audio.paused) return; unlocked = true; try { const s = audio.getAttribute('src'); if (!s){ audio.src = SILENT; const pr = audio.play(); if (pr && pr.catch) pr.catch(() => {}); } } catch(e){} }
  async function play(t, from, at){
    unlock(); graph();
    if (from) lastList = from;
    if (LP.on){ if (cur && key(cur) === key(t) && at == null){ lpToggle(); return; } loopOff(false); }
    if (cur && key(cur) !== key(t)) lpCancel();
    if (cur && key(cur) === key(t)){ if (at != null && isFinite(audio.duration)){ try { audio.currentTime = clamp(at, 0, audio.duration - 0.05); } catch(e){} if (audio.paused) audio.play().catch(() => {}); posState(); return; } if (audio.paused) audio.play().catch(() => {}); else audio.pause(); return; }
    const myTok = ++tok; cur = t; curKey = key(t); pass = 0; an = null; ending = false; loading = myTok;
    roll = S.dice ? {loud: pick(-3, 6), warmth: pick(-4, 4), sparkle: pick(-4, 4), tape: Math.random() < 0.5, phone: Math.random() < 0.25} : null;
    if (!audio.paused) audio.pause();
    changed(); meta();
    let src; try { src = await opt.resolve(t); } catch(e){ src = null; }
    if (myTok !== tok) return;
    if (!src){ opt.toast && opt.toast('Couldn’t find that recording.'); cur = null; curKey = null; changed(); return; }
    an = knownAn(curKey, src.tag, src.hints);
    const needAn = (S.norm && an.L == null) || (S.trim && an.h == null) || (S.start === 'catchy' && an.c == null);
    const p = await playable(t, src); if (myTok !== tok){ if (p.own) URL.revokeObjectURL(p.url); return; }
    an = knownAn(curKey, src.tag, src.hints);
    if (playUrl) URL.revokeObjectURL(playUrl); playUrl = p.own ? p.url : null;
    srcRev = p.rev; audio.preload = 'auto'; audio.src = p.url; try { audio.load(); } catch(e){} applyRate(); applySound();
    if (needAn && !(S.rev || S.pitch)){
      const wait = S.trim || S.start === 'catchy';
      const job = analyzeLater(t, curKey, src, myTok);
      if (wait){ say('Finding the good part…'); await Promise.race([job, new Promise(r => setTimeout(r, 2500))]); say(''); if (myTok !== tok) return; an = knownAn(curKey, src.tag, src.hints); applySound(); }
    }
    await new Promise(r => { if (audio.readyState >= 1) r(); else { audio.addEventListener('loadedmetadata', r, {once:true}); setTimeout(r, 6000); } });
    if (myTok !== tok) return;
    if (at != null && isFinite(audio.duration)){ seg = segment(audio.duration); try { audio.currentTime = clamp(srcRev ? audio.duration - at : at, 0, audio.duration - 0.05); } catch(e){} } else seekStart(); applyRate();
    if (loading === myTok) loading = 0; await audio.play().catch(() => {}); changed(); meta();
  }
  let loading = 0;
  const pick = (lo, hi) => { const v = []; for (let x = lo * 2; x <= hi * 2; x++) if (x) v.push(x / 2); return v[Math.floor(Math.random() * v.length)]; };
  const canP = x => (!opt.canPlay || opt.canPlay(x)) && voiceOk(opt.voiceOf ? opt.voiceOf(x) : x);
  function list(){ const l = opt.getList ? opt.getList() : []; return l.length ? l : lastList; }
  function ordered(l){
    if (!S.shuffle) return l;
    const sig = l.length + ':' + (l.length ? key(l[0]) + key(l[l.length - 1]) : '');
    if (!order || sig !== orderSig){ orderSig = sig; order = l.slice(); for (let i = order.length - 1; i > 0; i--){ const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; } }
    return order;
  }
  function step(dir){
    if (LP.on) loopOff(false);
    const l = ordered(list().filter(canP)); if (!l.length) return;
    let i = cur ? l.findIndex(x => key(x) === curKey) : -1;
    if (i < 0 && cur && dir > 0 && !S.shuffle){ i = -1; }
    const nx = l[((i < 0 ? (dir > 0 ? -1 : 0) : i) + dir + l.length) % l.length];
    if (cur && key(nx) === curKey){ pass = 0; seekStart(); audio.play().catch(() => {}); return; }
    play(nx);
  }
  function next(){ step(1); }
  function prev(){ if (LP.on) loopOff(false); if (cur && audio.currentTime - seg.a > 3){ pass = 0; seekStart(); return; } step(-1); }
  function passEnd(){
    if (ending || !cur || audio.src === SILENT) return; ending = true; setTimeout(() => ending = false, 400);
    pass++; const N = S.loop === 'song' ? Infinity : S.loop === 'n' ? S.loopN : 1;
    if (pass < N){ seekStart(); audio.play().catch(() => {}); changed(); return; }
    next();
  }

  /* ---------- LOOP: the longest catchy stretch that loops cleanly, played gaplessly forever ----------
     decode (first ~6 min of long files) -> AALOOP.findLoops (beats + self-similarity, in a Worker) -> fine-tune the seam on the
     full-rate audio -> two AudioBufferSourceNodes: the stretch once as recorded, then a looping copy whose head is crossfaded
     with what follows the end, both started on the audio clock, so every pass lands on the exact sample. */
  const LPS = 'aa_sloop', LP_MAX = 360, LP_FULL = 420;
  let lpCache = lsGet(LPS, {});
  const LP = {on: false, busy: 0, playing: false, res: null, ck: '', idx: 0, dec: null, bufs: null, srcs: [], g: null, t0: 0, rate: 1, phase: 0, seg: null, tk: null};
  const lpSave = () => { const ks = Object.keys(lpCache); if (ks.length > 500) ks.slice(0, ks.length - 500).forEach(k => delete lpCache[k]); lsSet(LPS, lpCache); };
  const isPaused = () => LP.on ? !LP.playing : audio.paused;
  const lpRate = () => S.hold ? 1 : S.speed;   // vari-speed carries over; held speed plays the loop at its real tempo
  async function lpBytes(src, frac){   // the whole file, or about the first `frac` of it (enough for the first ~6 min)
    if (src.blob) return (frac < 1 ? src.blob.slice(0, Math.ceil(src.blob.size * frac) + 65536) : src.blob).arrayBuffer();
    const r = await fetch(src.url); if (!r.ok) throw new Error('HTTP ' + r.status);
    if (frac >= 1) return r.arrayBuffer();
    if (!r.body || !r.body.getReader) throw new Error('long');
    const len = +r.headers.get('content-length') || 0, cap = len ? Math.ceil(len * frac) + 65536 : 9e6, rd = r.body.getReader(), parts = []; let got = 0;
    while (got < cap){ const x = await rd.read(); if (x.done) break; parts.push(x.value); got += x.value.length; }
    try { rd.cancel(); } catch(e){}
    const out = new Uint8Array(got); let o = 0; for (const q of parts){ out.set(q, o); o += q.length; } return out.buffer;
  }
  async function lpDecode(ck, src, d){
    if (LP.dec && LP.dec.ck === ck) return LP.dec;
    LP.dec = null; const frac = d > LP_FULL ? LP_MAX / d : 1;
    const ab = await lpBytes(src, frac);
    const buf = await new Promise((ok, no) => { const r = actx.decodeAudioData(ab, ok, no); if (r && r.then) r.then(ok, no); });
    return LP.dec = {ck, buf, partial: frac < 1};
  }
  let lpW = null;
  function lpAnalyze(y, fs){
    if (lpW === null){ try { lpW = new Worker(URL.createObjectURL(new Blob(['const L=(' + AALOOP.core.toString() + ')();onmessage=e=>{let r;try{r=L.findLoops(e.data.y,e.data.fs,{})}catch(x){r={loops:[],why:String(x)}}postMessage({id:e.data.id,r})}'], {type: 'text/javascript'}))); } catch(e){ lpW = false; } }
    if (!lpW) return Promise.resolve(AALOOP.findLoops(y, fs, {}));
    return new Promise(res => { const id = Math.random(), w = lpW;
      const h = e => { if (e.data.id !== id) return; w.removeEventListener('message', h); res(e.data.r); };
      w.addEventListener('message', h); w.onerror = () => { w.removeEventListener('message', h); lpW = false; res(AALOOP.findLoops(y, fs, {})); };
      w.postMessage({id, y, fs}); });
  }
  const talkyTrack = t => { const x = (opt.voiceOf ? opt.voiceOf(t) : t) || {}; return voiceClass(x) === 'voice' && !((x.tags || []).includes('singing')) || ['spoken', 'memoir'].includes(x && x.kind); };
  async function loopOn(idx){
    if (!cur){ opt.toast && opt.toast('Play a song first, then press LOOP.'); return; }
    graph(); if (!actx){ opt.toast && opt.toast('LOOP needs Web Audio, which this browser doesn’t have.'); return; }
    if (!window.AALOOP){ opt.toast && opt.toast('LOOP is still loading. Try again in a second.'); return; }
    const t = cur, myTok = tok, busy = ++LP.busy; deck.classList.add('lp-busy'); say('LOOP · listening for the catchiest part…');
    try {
      const src = await opt.resolve(t); if (!src) throw new Error('none');
      const ck = anKey(curKey, src.tag) + '|L' + AALOOP.VER, d = isFinite(audio.duration) && audio.duration ? audio.duration : +((src.hints || {}).d) || 0;
      const dec = await lpDecode(ck, src, d); if (busy !== LP.busy || myTok !== tok) return;
      let res = lpCache[ck];
      if (!res){ const b = dec.buf, chs = []; for (let c = 0; c < b.numberOfChannels; c++) chs.push(b.getChannelData(c));
        const m = AALOOP.monoDown(chs, b.sampleRate, LP_MAX); const r = await lpAnalyze(m.y, m.fs); if (busy !== LP.busy || myTok !== tok) return;
        const r3 = v => Math.round(v * 1000) / 1000; res = {l: (r.loops || []).map(l => [r3(l.a), r3(l.b), l.seam, l.beats]), bpm: r.bpm, i: 0}; lpCache[ck] = res; lpSave(); }
      if (!res.l.length){ opt.toast && opt.toast('No clean loop in this one: it’s too short or too quiet.'); return; }
      LP.res = res; LP.ck = ck; LP.tk = curKey; LP.idx = ((idx == null ? res.i || 0 : idx) % res.l.length + res.l.length) % res.l.length; res.i = LP.idx; lpSave();
      lpBuild(); lpStart(null);
      const l = res.l[LP.idx], msg = `LOOP ${fmt(l[0])}–${fmt(l[1])}` + (res.l.length > 1 ? ` · loop ${LP.idx + 1} of ${res.l.length}` : '') + (res.bpm ? ` · ~${Math.round(res.bpm)} BPM` : '');
      opt.toast && opt.toast(talkyTrack(t) ? msg + '. Mostly talking, so this is its steadiest stretch.' : msg + (dec.partial ? '. Picked from the first 6 minutes.' : ''));
    } catch(e){ opt.toast && opt.toast('LOOP couldn’t open this recording, so it keeps playing normally.'); }
    finally { if (busy === LP.busy){ deck.classList.remove('lp-busy'); say(''); } }
  }
  function lpBuild(){   // two buffers: the stretch as recorded, and the looping copy with its head crossfaded into what follows the end
    const l = LP.res.l[LP.idx], buf = LP.dec.buf, sr = buf.sampleRate, nc = buf.numberOfChannels;
    const s = AALOOP.refineSeam(buf.getChannelData(0), sr, l[0], l[1]), L = Math.max(1, s.B - s.A);
    const intro = actx.createBuffer(nc, L, sr), body = actx.createBuffer(nc, L, sr);
    for (let c = 0; c < nc; c++){ const ch = buf.getChannelData(c); intro.getChannelData(c).set(ch.subarray(s.A, s.B)); body.getChannelData(c).set(AALOOP.loopBody(ch, s.A, s.B, s.X, s.r)); }
    LP.bufs = {intro, body}; LP.seg = {a: s.A / sr, b: s.B / sr, L: L / sr};
  }
  function lpKill(fade){ const old = LP.srcs; LP.srcs = []; if (!old.length || !actx) return; const now = actx.currentTime, g = LP.g.gain;
    g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); g.linearRampToValueAtTime(0, now + (fade || 0.03)); old.forEach(x => { try { x.stop(now + (fade || 0.03) + 0.01); } catch(e){} }); }
  function lpStart(phase){   // phase null: from the top of the loop
    lpKill(0.03); graph(); if (!LP.g){ LP.g = actx.createGain(); LP.g.connect(n.warm); }
    if (!audio.paused){ LP.quiet = true; audio.pause(); LP.quiet = false; }
    const rate = LP.rate = lpRate(), now = actx.currentTime + 0.06, g = LP.g.gain, mk = (b, lp) => { const x = actx.createBufferSource(); x.buffer = b; x.loop = lp; x.playbackRate.value = rate; x.connect(LP.g); return x; };
    g.cancelScheduledValues(now); g.setValueAtTime(0, now); g.linearRampToValueAtTime(1, now + 0.015);
    if (phase == null){ const a = mk(LP.bufs.intro, false), b = mk(LP.bufs.body, true); a.start(now); b.start(now + LP.bufs.intro.length / LP.bufs.intro.sampleRate / rate); LP.srcs = [a, b]; LP.t0 = now; }
    else { const b = mk(LP.bufs.body, true); b.start(now, phase); LP.srcs = [b]; LP.t0 = now - phase / rate; }
    LP.on = true; LP.playing = true; deck.classList.add('looping'); changed(); meta();
  }
  function lpPos(){ if (!LP.on || !LP.seg) return 0; const L = LP.seg.L; let e = LP.playing ? (actx.currentTime - LP.t0) * LP.rate : LP.phase; e = ((e % L) + L) % L; return LP.seg.a + e; }
  function lpPause(){ if (!LP.on || !LP.playing) return; LP.phase = lpPos() - LP.seg.a; lpKill(0.02); LP.playing = false; changed(); meta(); }
  function lpResume(){ if (!LP.on || LP.playing) return; graph(); lpStart(LP.phase); }
  function lpToggle(){ if (LP.playing) lpPause(); else lpResume(); }
  function loopOff(resume){   // back to the normal player, right where the loop was
    if (!LP.on) return; const pos = lpPos(), was = LP.playing; LP.busy++; lpKill(0.04); LP.on = false; LP.playing = false; deck.classList.remove('looping', 'lp-busy');
    const d = audio.duration; if (isFinite(d) && d){ try { audio.currentTime = clamp(srcRev ? d - pos : pos, 0, d - 0.05); } catch(e){} }
    if (resume && was) audio.play().catch(() => {}); changed(); drawSeek(); meta();
  }
  function lpCancel(){ LP.busy++; LP.dec = null; deck.classList.remove('lp-busy'); if (busyMsg.startsWith('LOOP')) say(''); }
  function loopPress(){ if (LP.on) loopOff(true); else if (!deck.classList.contains('lp-busy')) loopOn(null); }
  function loopNext(){ if (!LP.on || !LP.res || LP.res.l.length < 2) return; LP.idx = (LP.idx + 1) % LP.res.l.length; LP.res.i = LP.idx; lpSave(); lpBuild(); lpStart(null);
    const l = LP.res.l[LP.idx]; opt.toast && opt.toast(`Loop ${LP.idx + 1} of ${LP.res.l.length}: ${fmt(l[0])}–${fmt(l[1])}`); }
  function lpSeekTo(tt){ if (tt >= LP.seg.a && tt < LP.seg.b){ lpStart(tt - LP.seg.a); return true; } return false; }
  function toggle(){
    graph(); if (LP.on){ lpToggle(); return; }
    if (cur){ if (audio.paused) audio.play().catch(() => {}); else audio.pause(); return; }
    const l = list().filter(canP); if (!l.length) return;
    play(S.shuffle ? ordered(l)[0] : l[0]);
  }
  function stop(){ loopOff(false); lpCancel(); tok++; audio.pause(); cur = null; curKey = null; changed(); meta(); }
  function forget(k){ if (curKey === k) stop(); if (decoded && decoded.key.startsWith(k)) decoded = null; }
  audio.addEventListener('ended', passEnd);
  audio.addEventListener('timeupdate', () => { if (cur && S.trim && seg.b && !audio.paused && audio.currentTime >= seg.b - 0.05 && audio.currentTime < (audio.duration || 1e9) - 0.05) passEnd(); });
  audio.addEventListener('play', () => { graph(); if (LP.on) loopOff(false); changed(); posState(); });
  audio.addEventListener('pause', () => { if (LP.quiet) return; changed(); posState(); });
  audio.addEventListener('loadedmetadata', () => { seg = segment(audio.duration || 0); drawSeek(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && actx && actx.state !== 'running' && cur && !audio.paused) actx.resume().catch(() => {}); });

  /* lock screen / Control Center */
  function meta(){
    if (!('mediaSession' in navigator)) return;
    try {
      if (cur){ const m = opt.meta(cur); navigator.mediaSession.metadata = new MediaMetadata({ title: m.title, artist: m.artist || 'AUDIO ARCHIVER', album: m.album || 'AUDIO ARCHIVER',
        artwork: [{src: opt.art + 'icon-192.png', sizes:'192x192', type:'image/png'}, {src: opt.art + 'icon-512.png', sizes:'512x512', type:'image/png'}] }); }
      navigator.mediaSession.playbackState = !cur ? 'none' : isPaused() ? 'paused' : 'playing';
    } catch(e){}
  }
  function posState(){ try { if (cur && navigator.mediaSession && navigator.mediaSession.setPositionState && isFinite(audio.duration) && audio.duration > 0)
    navigator.mediaSession.setPositionState({duration: audio.duration, playbackRate: audio.playbackRate || 1, position: Math.min(audio.duration, audio.currentTime || 0)}); } catch(e){} }
  if ('mediaSession' in navigator){
    const h = (a, f) => { try { navigator.mediaSession.setActionHandler(a, f); } catch(e){} };
    h('play', () => { graph(); if (LP.on) lpResume(); else if (cur) audio.play().catch(() => {}); else toggle(); }); h('pause', () => { if (LP.on) lpPause(); else audio.pause(); });
    h('nexttrack', next); h('previoustrack', prev);
    h('seekto', d => { if (LP.on) loopOff(LP.playing); if (cur && d && isFinite(d.seekTime)) { audio.currentTime = d.seekTime; posState(); } });
    h('seekbackward', d => { if (cur) audio.currentTime = Math.max(0, audio.currentTime - ((d && d.seekOffset) || 10)); });
    h('seekforward', d => { if (cur) audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + ((d && d.seekOffset) || 10)); });
  }

  /* ---------- UI ---------- */
  const deck = opt.deck; deck.classList.add('aa-deck');
  const I = { play:'<svg viewBox="0 0 16 16"><path d="M4 2l10 6-10 6z"/></svg>', pause:'<svg viewBox="0 0 16 16"><path d="M3 2h4v12H3zM9 2h4v12H9z"/></svg>',
    next:'<svg viewBox="0 0 16 16"><path d="M2 2l8 6-8 6zM11 2h3v12h-3z"/></svg>', prev:'<svg viewBox="0 0 16 16"><path d="M14 2L6 8l8 6zM2 2h3v12H2z"/></svg>' };
  deck.innerHTML = `
  <div class="aa-np" role="region" aria-label="Now playing">
    <button class="aa-b aa-prev" data-a="prev" aria-label="Previous song">${I.prev}</button>
    <button class="aa-b aa-play" data-a="play" aria-label="Play">${I.play}</button>
    <button class="aa-b aa-next" data-a="next" aria-label="Next song">${I.next}</button>
    <button class="aa-np-mid" data-a="where" title="Show this song in the list"><span class="aa-np-t">No signal. Press play.</span><span class="aa-np-s"></span></button>
    <span class="aa-np-x"></span>
    <span class="aa-lpw"><button class="aa-b aa-lpb" data-a="sloop" aria-pressed="false" title="LOOP: find the catchiest part that loops cleanly and play it as one endless song"><b>LOOP</b><span class="aa-lpr"></span></button><button class="aa-b aa-lpn" data-a="snext" title="Next best loop" aria-label="Next best loop" hidden>↻</button></span>
    <button class="aa-b aa-fxt" data-a="rack" aria-expanded="false" aria-controls="aaRack" title="Show or hide every control">FX<b class="aa-car"></b><i></i></button>
    <div class="aa-seek" role="slider" tabindex="0" aria-label="Song position" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><i class="aa-seg"></i><i class="aa-lp" hidden></i><i class="aa-fill"></i></div>
  </div>
  <div class="aa-strip"><div class="aa-vsw" role="radiogroup" aria-label="Voice">${VOICE_MODES.map(([v, l, h]) => `<button data-voice="${v}" role="radio" title="${h}">${l}</button>`).join('')}</div><div class="aa-presets" role="group" aria-label="Quick presets"></div><div class="aa-sum" aria-live="polite"></div></div>
  <div class="aa-rack" id="aaRack" hidden>
    <section class="aa-g" data-g="sound" style="--gc:#8a0303"><button class="aa-gh" data-gt="sound" aria-expanded="true"><b>SOUND</b><span class="aa-gs"></span><i class="aa-gr" data-greset="sound" title="Reset sound" role="button">reset</i><i class="aa-gc"></i></button><div class="aa-gb">
      <div class="aa-c" data-ck="speed"><div class="aa-ch">Speed<output data-o="speed"></output></div><div class="aa-cb"><input type="range" data-k="speed" min="0.5" max="2" step="0.05" aria-label="Speed"></div></div>
      <div class="aa-c" data-ck="hold"><div class="aa-ch">Speed mode</div><div class="aa-cb seg" role="group" aria-label="Speed changes"><button data-set="hold:1" title="Faster or slower, same key">Held</button><button data-set="hold:0" title="Like a tape machine: slower is deeper, faster is higher">Vari</button></div></div>
      <div class="aa-c" data-ck="pitch"><div class="aa-ch">Pitch<output data-o="pitch"></output></div><div class="aa-cb"><input type="range" data-k="pitch" min="-12" max="12" step="1" aria-label="Pitch in half steps"></div></div>
      <div class="aa-c" data-ck="loud"><div class="aa-ch">Loud<output data-o="loud"></output></div><div class="aa-cb"><input type="range" data-k="loud" min="-24" max="18" step="0.5" aria-label="Loud"></div></div>
      <div class="aa-c" data-ck="norm"><div class="aa-ch">Level</div><div class="aa-cb seg"><button data-tog="norm" title="Every song plays equally loud, however it was recorded">Even</button></div></div>
    </div></section>
    <section class="aa-g" data-g="time" style="--gc:#1d4e89"><button class="aa-gh" data-gt="time" aria-expanded="true"><b>TIME</b><span class="aa-gs"></span><i class="aa-gr" data-greset="time" title="Reset time" role="button">reset</i><i class="aa-gc"></i></button><div class="aa-gb">
      <div class="aa-c s2" data-ck="start"><div class="aa-ch">Start each song at</div><div class="aa-cb seg" role="group" aria-label="Start point"><button data-set="start:begin">Start</button><button data-set="start:middle">Middle</button><button data-set="start:random" title="A random spot, different every time">Random</button><button data-set="start:catchy" title="The loudest, busiest stretch of the song">Catchy</button></div></div>
      <div class="aa-c" data-ck="rev"><div class="aa-ch">Direction</div><div class="aa-cb seg"><button data-tog="rev" title="Play every song backwards">Reverse</button></div></div>
      <div class="aa-c" data-ck="trim"><div class="aa-ch">Silence</div><div class="aa-cb seg"><button data-tog="trim" title="Skip the silence and handling noise at the start and end">Trim</button></div></div>
    </div></section>
    <section class="aa-g" data-g="queue" style="--gc:#2f6b2f"><button class="aa-gh" data-gt="queue" aria-expanded="true"><b>QUEUE</b><span class="aa-gs"></span><i class="aa-gr" data-greset="queue" title="Reset queue" role="button">reset</i><i class="aa-gc"></i></button><div class="aa-gb">
      <div class="aa-c" data-ck="shuffle"><div class="aa-ch">Order</div><div class="aa-cb seg" role="group" aria-label="Order"><button data-set="shuffle:0">In order</button><button data-set="shuffle:1">Shuffle</button></div></div>
      <div class="aa-c s2" data-ck="loop"><div class="aa-ch">Loop each song</div><div class="aa-cb seg" role="group" aria-label="Loop"><button data-set="loop:off">Off</button><button data-set="loop:n,loopN:2">2×</button><button data-set="loop:n,loopN:3">3×</button><button data-set="loop:n,loopN:5">5×</button><button data-set="loop:song" title="Repeat the same song until you hit next">∞</button></div></div>
    </div></section>
    <section class="aa-g" data-g="tone" style="--gc:#7a4b00"><button class="aa-gh" data-gt="tone" aria-expanded="true"><b>TONE</b><span class="aa-gs"></span><i class="aa-gr" data-greset="tone" title="Reset tone" role="button">reset</i><i class="aa-gc"></i></button><div class="aa-gb">
      <div class="aa-c" data-ck="warmth"><div class="aa-ch">Warmth<output data-o="warmth"></output></div><div class="aa-cb"><input type="range" data-k="warmth" min="-9" max="9" step="0.5" aria-label="Warmth"></div></div>
      <div class="aa-c" data-ck="sparkle"><div class="aa-ch">Sparkle<output data-o="sparkle"></output></div><div class="aa-cb"><input type="range" data-k="sparkle" min="-9" max="9" step="0.5" aria-label="Sparkle"></div></div>
      <div class="aa-c" data-ck="tape,phone"><div class="aa-ch">Color</div><div class="aa-cb seg"><button data-tog="tape" title="Worn old cassette: boxy, fuzzy, wobbly, hissy">Tape</button><button data-tog="phone" title="Clear and punchy on phone speakers">Phone</button></div></div>
      <div class="aa-c s2 aa-eq" data-ck="eqLo,eqHi,eqWarm,eqAir"><div class="aa-ch">EQ<output>tap to stack</output></div><div class="aa-cb seg" role="group" aria-label="EQ"><button data-tog="eqLo" title="LOW CUT: takes out everything below 300 Hz, thin like a small radio">Low cut</button><button data-tog="eqHi" title="HIGH CUT: muffled, like through a wall: nothing above 2.5 kHz">High cut</button><button data-tog="eqWarm" title="WARM: big low end (+8 dB below 250 Hz) and softer highs (−6 dB above 5 kHz)">Warm</button><button data-tog="eqAir" title="AIR: bright, sparkly top (+9 dB above 6 kHz) with a touch less low end">Air</button></div></div>
      <div class="aa-c" data-ck="dice"><div class="aa-ch">Random</div><div class="aa-cb seg"><button data-tog="dice" title="A random sound for every song">Dice</button></div></div>
      <div class="aa-c"><div class="aa-ch">Everything</div><div class="aa-cb seg"><button class="aa-reset" data-a="reset">Reset all</button></div></div>
    </div></section>
  </div>`;
  const q = s => deck.querySelector(s), qa = s => deck.querySelectorAll(s);
  // control groups: each folds to a one-line summary; on phones they act as an accordion
  const GROUPS = {sound: ['speed','hold','pitch','loud','norm'], time: ['start','rev','trim'], queue: ['shuffle','loop','loopN'], tone: ['warmth','sparkle','tape','phone','dice','eqLo','eqHi','eqWarm','eqAir']};
  const GLS = 'aa_groups', narrow = () => matchMedia('(max-width:760px)').matches;
  let gOpen = {}; try { gOpen = JSON.parse(localStorage.getItem(GLS) || '{}') || {}; } catch(e){}
  const isOpen = g => g in gOpen ? !!gOpen[g] : !narrow();
  function setG(g, o){ if (o && narrow()) for (const k in GROUPS) if (k !== g) gOpen[k] = false; gOpen[g] = o; try { localStorage.setItem(GLS, JSON.stringify(gOpen)); } catch(e){} drawG(); opt.onResize && opt.onResize(); }
  function drawG(){ for (const el of qa('.aa-g')){ const o = isOpen(el.dataset.g); el.classList.toggle('shut', !o); el.querySelector('.aa-gh').setAttribute('aria-expanded', String(o)); } }
  const changedK = k => k === 'loopN' ? S.loop === 'n' && S.loopN !== DEF.loopN : S[k] !== DEF[k];
  function gSum(g){ const a = [];
    if (g === 'sound'){ if (S.speed !== 1) a.push(S.speed.toFixed(2) + '× ' + (S.hold ? 'held' : 'vari')); if (S.pitch) a.push((S.pitch > 0 ? '+' : '−') + Math.abs(S.pitch) + ' st'); if (S.loud) a.push('loud ' + fmtDb(S.loud)); if (!S.norm) a.push('levels as recorded'); }
    if (g === 'time'){ if (S.start !== 'begin') a.push('from ' + S.start); if (S.rev) a.push('reverse'); if (S.trim) a.push('trim'); }
    if (g === 'queue'){ if (S.shuffle) a.push('shuffle'); if (S.loop === 'n') a.push('each ' + S.loopN + '×'); if (S.loop === 'song') a.push('repeat ∞'); }
    if (g === 'tone'){ if (S.warmth) a.push('warmth ' + fmtDb(S.warmth)); if (S.sparkle) a.push('sparkle ' + fmtDb(S.sparkle)); if (S.tape) a.push('tape'); if (S.phone) a.push('phone'); if (S.dice) a.push('dice'); for (const [k, l] of [['eqLo','low cut'],['eqHi','high cut'],['eqWarm','warm'],['eqAir','air']]) if (S[k]) a.push(l); }
    return a; }
  if (opt.extras) opt.extras(q('.aa-np-x'));
  const pre = q('.aa-presets');
  PRESETS.forEach(p => { const b = $c('button', 'aa-pre', p.label); b.dataset.p = p.id; b.title = p.hint; pre.appendChild(b); });
  const presetOn = p => MODE_KEYS.every(k => S[k] === (k in p.set ? p.set[k] : DEF[k]));
  function setOpen(o){ q('#aaRack').hidden = !o; q('.aa-fxt').setAttribute('aria-expanded', String(o)); deck.classList.toggle('open', o); lsSet(OPEN_LS, o ? 1 : 0); opt.onResize && opt.onResize(); }
  drawG(); setOpen(+lsGet(OPEN_LS, matchMedia('(min-width:761px)').matches ? 1 : 0) === 1);
  const fmtDb = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v) + ' dB';
  function summary(){
    const a = [];
    if (S.shuffle) a.push('shuffle'); if (S.loop === 'n') a.push('each ' + S.loopN + '×'); if (S.loop === 'song') a.push('repeat ∞');
    if (S.speed !== 1) a.push(S.speed.toFixed(2) + '× ' + (S.hold ? 'held' : 'vari')); if (S.pitch) a.push((S.pitch > 0 ? '+' : '') + S.pitch + ' st'); if (S.rev) a.push('reverse');
    if (S.start !== 'begin') a.push('from ' + S.start); if (S.trim) a.push('trim');
    if (S.loud) a.push('loud ' + fmtDb(S.loud)); if (!S.norm) a.push('levels as recorded'); if (S.warmth) a.push('warmth ' + fmtDb(S.warmth)); if (S.sparkle) a.push('sparkle ' + fmtDb(S.sparkle));
    if (S.tape) a.push('tape'); if (S.phone) a.push('phone'); if (S.dice) a.push('dice'); for (const [k, l] of [['eqLo','low cut'],['eqHi','high cut'],['eqWarm','warm'],['eqAir','air']]) if (S[k]) a.push(l);
    return a;
  }
  function sync(){
    for (const i of qa('input[data-k]')){ if (document.activeElement !== i) i.value = S[i.dataset.k]; }
    q('[data-o="speed"]').textContent = S.speed.toFixed(2) + '×'; q('[data-o="pitch"]').textContent = (S.pitch > 0 ? '+' : S.pitch < 0 ? '−' : '') + Math.abs(S.pitch) + ' st';
    for (const k of ['loud','warmth','sparkle']) q(`[data-o="${k}"]`).textContent = fmtDb(S[k]);
    for (const b of qa('[data-set]')){ const on = b.dataset.set.split(',').every(kv => { const [k, v] = kv.split(':'); return String(typeof S[k] === 'boolean' ? (S[k] ? 1 : 0) : S[k]) === v; }); b.setAttribute('aria-pressed', String(on)); }
    for (const b of qa('[data-tog]')) b.setAttribute('aria-pressed', String(!!S[b.dataset.tog]));
    { const vm = voiceMode(); for (const b of qa('[data-voice]')){ b.setAttribute('aria-checked', String(b.dataset.voice === vm)); b.setAttribute('aria-pressed', String(b.dataset.voice === vm)); } deck.dataset.vmode = vm; }
    for (const b of qa('.aa-pre')){ const p = PRESETS.find(x => x.id === b.dataset.p); b.setAttribute('aria-pressed', String(presetOn(p))); }
    for (const el of qa('.aa-g')){ const g = el.dataset.g, a = gSum(g); el.querySelector('.aa-gs').textContent = a.length ? a.join(' · ') : 'default'; el.classList.toggle('chg', a.length > 0); }
    for (const c of qa('.aa-c[data-ck]')) c.classList.toggle('chg', c.dataset.ck.split(',').some(changedK));
    const s = summary(); q('.aa-sum').textContent = busyMsg || (s.length ? s.join(' · ') : 'straight playback');
    q('.aa-fxt i').textContent = s.length ? s.length : '';
    deck.classList.toggle('fx-on', s.length > 0);
  }
  function say(t){ busyMsg = t; sync(); }
  function setVoice(m){ if (m === voiceMode()) return; try { localStorage.setItem('aa_voice', m); } catch(e){} sync(); opt.onVoice && opt.onVoice(m);
    if (cur){ if (!voiceOk(opt.voiceOf ? opt.voiceOf(cur) : cur, m)){ if (!audio.paused) next(); } else reload(false); } }
  function change(patch, why){
    const was = {rev: S.rev, pitch: S.pitch}; Object.assign(S, patch); clean(S); save();
    if ('speed' in patch || 'hold' in patch){ applyRate(); if (LP.on && LP.playing && lpRate() !== LP.rate) lpStart(lpPos() - LP.seg.a); }
    applySound();
    if (cur && (was.rev !== S.rev || was.pitch !== S.pitch)) reload(was.rev !== S.rev);
    if ('trim' in patch && cur && isFinite(audio.duration)) { seg = segment(audio.duration); }
    if ('shuffle' in patch) order = null;
    sync(); drawSeek(); opt.onSettings && opt.onSettings(S);
  }
  let reT = null;
  function reload(flip){ clearTimeout(reT); reT = setTimeout(async () => {
    if (!cur) return; const lpWas = LP.on && LP.playing; if (LP.on) loopOff(false); const t = cur, was = lpWas || !audio.paused, at = audio.currentTime, d = audio.duration || 0, myTok = ++tok;
    let src; try { src = await opt.resolve(t); } catch(e){ return; } if (!src || myTok !== tok) return;
    const p = await playable(t, src); if (myTok !== tok) return;
    if (playUrl) URL.revokeObjectURL(playUrl); playUrl = p.own ? p.url : null;
    srcRev = p.rev; audio.src = p.url; applyRate();
    await new Promise(r => { audio.addEventListener('loadedmetadata', r, {once:true}); setTimeout(r, 5000); }); if (myTok !== tok) return;
    seg = segment(audio.duration || 0);
    try { audio.currentTime = clamp(flip && d ? d - at : at, 0, Math.max(0, (audio.duration || at) - 0.05)); } catch(e){}
    if (was) audio.play().catch(() => {}); changed(); }, 300); }
  deck.addEventListener('input', e => { const i = e.target.closest('input[data-k]'); if (!i) return; const k = i.dataset.k;
    if (k === 'pitch'){ S.pitch = +i.value; q('[data-o="pitch"]').textContent = (S.pitch > 0 ? '+' : S.pitch < 0 ? '−' : '') + Math.abs(S.pitch) + ' st'; clearTimeout(i._t); i._t = setTimeout(() => change({pitch: +i.value}), 250); return; }
    change({[k]: +i.value}); });
  deck.addEventListener('dblclick', e => { const i = e.target.closest('input[data-k]'); if (i) change({[i.dataset.k]: DEF[i.dataset.k]}); });
  deck.addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b || !deck.contains(b)) return;
    if (b.dataset.set){ const p = {}; b.dataset.set.split(',').forEach(kv => { const [k, v] = kv.split(':'); p[k] = typeof DEF[k] === 'boolean' ? v === '1' : typeof DEF[k] === 'number' ? +v : v; }); change(p); return; }
    if (b.dataset.tog){ change({[b.dataset.tog]: !S[b.dataset.tog]}); return; }
    if (b.dataset.voice){ setVoice(b.dataset.voice); return; }
    if (b.dataset.gt){ const r = e.target.closest('[data-greset]'); if (r){ const patch = {}; for (const k of GROUPS[r.dataset.greset]) patch[k] = DEF[k]; change(patch); return; } setG(b.dataset.gt, !isOpen(b.dataset.gt)); return; }
    if (b.dataset.p){ const p = PRESETS.find(x => x.id === b.dataset.p); const patch = {}; MODE_KEYS.forEach(k => patch[k] = k in p.set ? p.set[k] : DEF[k]); change(patch);
      opt.toast && opt.toast(p.id === 'normal' ? 'Back to straight playback.' : p.label + ': ' + p.hint.toLowerCase() + '.'); return; }
    const a = b.dataset.a;
    if (a === 'play') toggle(); else if (a === 'next') next(); else if (a === 'prev') prev();
    else if (a === 'sloop') loopPress(); else if (a === 'snext') loopNext();
    else if (a === 'rack') setOpen(q('#aaRack').hidden);
    else if (a === 'reset'){ change(Object.assign({}, DEF)); opt.toast && opt.toast('Every control is back to normal.'); }
    else if (a === 'where' && cur && opt.reveal) opt.reveal(cur);
  });
  document.addEventListener('keydown', e => {
    if (e.target.closest && e.target.closest('input,textarea,select,[contenteditable]')) return;
    if (e.key === ' ' && !e.target.closest('button')){ e.preventDefault(); toggle(); }
    else if (e.shiftKey && e.key === 'ArrowRight'){ e.preventDefault(); next(); }
    else if (e.shiftKey && e.key === 'ArrowLeft'){ e.preventDefault(); prev(); }
  });
  { const bar = q('.aa-seek'); const seekTo = e => { if (!cur || !isFinite(audio.duration)) return; const r = bar.getBoundingClientRect(), fr = clamp((e.clientX - r.left) / r.width, 0, 1); if (LP.on){ if (lpSeekTo(fr * audio.duration)) return; loopOff(false); audio.play().catch(() => {}); } audio.currentTime = fr * audio.duration; drawSeek(); posState(); };
    bar.addEventListener('pointerdown', e => { if (!cur) return; bar.setPointerCapture(e.pointerId); seekTo(e); });
    bar.addEventListener('pointermove', e => { if (bar.hasPointerCapture(e.pointerId)) seekTo(e); });
    bar.addEventListener('keydown', e => { if (!cur || LP.on) return; if (e.key === 'ArrowRight'){ audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 5); } else if (e.key === 'ArrowLeft'){ audio.currentTime = Math.max(0, audio.currentTime - 5); } }); }
  let lastTxt = '';
  function drawSeek(){
    const d = cur && isFinite(audio.duration) ? audio.duration : 0, t = cur ? (LP.on ? (srcRev ? d - lpPos() : lpPos()) : audio.currentTime) : 0;
    { const lp = q('.aa-lp'), lb = q('.aa-lpb'), on = LP.on && LP.seg && d;
      if (on){ const a = srcRev ? d - LP.seg.b : LP.seg.a; lp.style.left = (a / d * 100) + '%'; lp.style.width = (LP.seg.L / d * 100) + '%'; } lp.hidden = !on;
      const lab = on ? `${fmt(LP.seg.a)}–${fmt(LP.seg.b)}` : ''; if (lb._l !== lab){ lb._l = lab; q('.aa-lpr').textContent = lab; lb.setAttribute('aria-pressed', String(!!on)); lb.setAttribute('aria-label', on ? `LOOP on, ${lab}. Press to play the whole song` : 'LOOP: play the catchiest part as one endless song'); }
      q('.aa-lpn').hidden = !(on && LP.res && LP.res.l.length > 1); }
    const f = q('.aa-fill'), sg = q('.aa-seg');
    f.style.transform = `scaleX(${d ? clamp(t / d, 0, 1) : 0})`;
    if (d && (S.trim || seg.a > 0.01)){ sg.style.left = (seg.a / d * 100) + '%'; sg.style.width = ((seg.b - seg.a) / d * 100) + '%'; sg.hidden = false; } else sg.hidden = true;
    const N = S.loop === 'song' ? '∞' : S.loop === 'n' ? S.loopN : 1;
    const txt = cur ? `${LP.on && LP.seg ? `LOOP ${fmt(LP.seg.a)}–${fmt(LP.seg.b)} · ` : ''}${fmt(t)} / ${d ? fmt(d) : '–:––'}${N !== 1 && !LP.on ? ` · pass ${pass + 1}/${N}` : ''}${opt.subline ? ' · ' + opt.subline(cur) : ''}` : '';
    if (txt !== lastTxt){ lastTxt = txt; q('.aa-np-s').textContent = txt; q('.aa-seek').setAttribute('aria-valuenow', d ? Math.round(t / d * 100) : 0); }
  }
  (function loop(){ if (cur && !isPaused()) drawSeek(); requestAnimationFrame(loop); })();
  function changed(){
    const on = !!cur, paused = !on || isPaused();
    const pb = q('.aa-play'); pb.innerHTML = paused ? I.play : I.pause; pb.setAttribute('aria-label', paused ? 'Play' : 'Pause');
    q('.aa-np-t').textContent = on ? opt.meta(cur).title : (opt.idle ? opt.idle() : 'No signal. Press play.');
    deck.classList.toggle('idle', !on); deck.classList.toggle('playing', on && !paused);
    lastTxt = null; drawSeek(); meta();
    opt.onChange && opt.onChange(curKey, paused);
  }
  sync(); changed();
  return {
    play, toggle, next, prev, stop, forget, settings: S, change,
    get current(){ return cur; }, get currentKey(){ return curKey; }, get paused(){ return isPaused(); },
    refreshSound: applySound, refreshTitle: changed, analysis: () => an, frac: () => (cur && audio.duration ? (LP.on ? (srcRev ? audio.duration - lpPos() : lpPos()) : audio.currentTime) / audio.duration : 0),
    loop: () => LP.on && LP.seg ? {a: LP.seg.a, b: LP.seg.b, key: LP.tk} : null, loopOn: () => LP.on ? null : loopOn(null), loopOff: () => loopOff(true), loopNext,
    isRev: () => srcRev, ensure: graph, say,
    // position inside the recording in seconds (same either direction), and jumping to one
    posSec: () => { const d = audio.duration; if (!curKey || !isFinite(d)) return null; if (LP.on) return lpPos(); return srcRev ? d - audio.currentTime : audio.currentTime; },
    seekSec: t => { const d = audio.duration; if (!curKey || loading || !isFinite(d)) return false; if (LP.on){ if (lpSeekTo(t)) return true; loopOff(false); } try { audio.currentTime = Math.max(0, Math.min(d - 0.05, srcRev ? d - t : t)); } catch(e){ return false; } if (audio.paused) audio.play().catch(() => {}); return true; }
  };
}

/* ---------- uniform titles (display only; the real names are never changed) ---------- */
const TITLE_MODES = [['orig','Original names'],['clean','Clean names'],['date','Date + time'],['std','date.time.len.vibe'],['suggest','Suggested titles']];
const TITLE_LS = 'aa_titles';
const STOP = new Set('the a an and or of to in on at for with my me i you it is this that new recording memo voice copy final master mix demo version take idea untitled audio track song edit luke lyrics part v1 v2 v3 am pm'.split(' '));
const p2 = n => String(n).padStart(2, '0');
function cleanName(n){
  let t = String(n || '').toLowerCase();
  t = t.replace(/['’`]/g,'').replace(/\s*-\s*\d{1,2}:\d{2}:\d{2},?\s*\d{1,2}[.:]\d{2}\s*(am|pm)?/,'');
  t = t.replace(/\.(m4a|wav|mp3|aiff?|caf|aac|ogg|opus|flac|webm|qta|mov|mp4)$/,'');
  t = t.replace(/^memo\s*·.*$/,'').replace(/\bnew recording\b\s*\d*/g,' ').replace(/\((\d+|copy)\)/g,' ').replace(/\bcopy\b(\s*\d+)?/g,' ');
  t = t.replace(/^\d{8}\s+\d{6}(-[0-9a-f]{8})?$/,'');           // raw Voice Memos file names
  t = t.replace(/[_\s]+\d{1,2}$/,'').replace(/\s+-\s+luke andrew kelly$/,'');
  t = t.replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
  return t;
}
function lenTag(s){ s = Math.round(s || 0); return s >= 3600 ? Math.floor(s / 3600) + 'h' + p2(Math.floor(s % 3600 / 60)) : Math.floor(s / 60) + 'm' + p2(s % 60); }
function dayOf(ms){ if (!ms) return ''; const d = new Date(ms); return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); }
function timeOf(ms){ if (!ms) return ''; const d = new Date(ms); return p2(d.getHours()) + p2(d.getMinutes()); }
function nameDate(n){ let m = /^memo\s*·\s*(.+)$/i.exec(n || ''); if (m){ const t = Date.parse(m[1].replace(',', '')); if (t) return t; }
  m = /^(\d{4})-(\d\d)-(\d\d)[ _](\d\d)[.:](\d\d)/.exec(n || ''); if (m) return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]).getTime(); return 0; }
function titleOf(x, mode){   // x: {name, date(ms), len(s), vibe, kind}
  if (mode !== 'orig'){ const nd = nameDate(x.name); if (nd) x = Object.assign({}, x, {date: nd}); }
  const c = cleanName(x.name), dt = dayOf(x.date) + (x.date ? '.' + timeOf(x.date) : '');
  if (mode === 'clean') return c || ('memo-' + dt.replace('.', '-'));
  if (mode === 'date') return dt || c;
  if (mode === 'std') return [dt, lenTag(x.len), x.vibe || 'memo'].filter(Boolean).join('.');
  if (mode === 'suggest'){
    const words = c.split('-').filter(w => w && !STOP.has(w) && !/^\d+$/.test(w)).slice(0, 3);
    const d = x.date ? new Date(x.date) : null;
    return [x.vibe || 'memo', words.length ? words.join('-') : (x.kind || 'untitled'), d ? d.getFullYear() + '-' + p2(d.getMonth() + 1) : ''].filter(Boolean).join(' · ');
  }
  return x.name;
}
function titleMode(){ try { const m = localStorage.getItem(TITLE_LS); return TITLE_MODES.some(t => t[0] === m) ? m : 'suggest'; } catch(e){ return 'suggest'; } }
function setTitleMode(m){ try { localStorage.setItem(TITLE_LS, m); } catch(e){} }
/* the VOICE switch: ALL · VOICE ONLY · NO VOICE (one setting for every page) */
const VOICE_MODES = [['all', 'ALL', 'Everything plays'], ['vo', 'VOICE ONLY', 'Only recordings with talking or singing; vocal stems where they exist'], ['nv', 'NO VOICE', 'Skips talk-only and sung-only clips; instrumental stems for songs with vocals']];
const VOX = ['speech', 'singing', 'humming', 'beatbox'], INST = ['piano', 'guitar', 'drums', 'synth'];
// 'voice' = only voice, 'inst' = no voice, 'mix' = both, null = not tagged yet (plays in every mode)
function voiceClass(x){ const t = x && x.tags; if (!Array.isArray(t)) return null; const v = t.some(g => VOX.includes(g)), i = t.some(g => INST.includes(g)) || ['instrumental', 'master', 'demo'].includes(x.kind);
  return v && !i ? 'voice' : !v ? 'inst' : 'mix'; }
const voiceMode = () => { try { const v = localStorage.getItem('aa_voice'); return v === 'vo' || v === 'nv' ? v : 'all'; } catch(e){ return 'all'; } };
const voiceOk = (x, m) => { m = m || voiceMode(); if (m === 'all') return true; const c = voiceClass(x); return !c || (m === 'nv' ? c !== 'voice' : c !== 'inst'); };
// which file to play in this mode: the stem when there is one; pending = it should have a stem but none is made yet
function stemOf(x, m){ m = m || voiceMode(); const c = voiceClass(x); if (m === 'nv' && c === 'mix') return x.nv ? {url: x.nv, stem: 'nv'} : {stem: 'pending'}; if (m === 'vo' && c === 'mix') return x.vo ? {url: x.vo, stem: 'vo'} : {stem: 'pending'}; return {}; }
/* dates that read like a book: September 26th, 2026 · 6:50 PM (the viewer's own clock) */
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const ordn = n => n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th','st','nd','rd'][n % 10] || 'th');
const bookDay = ms => { if (!ms) return ''; const d = new Date(ms); return isNaN(d) ? '' : `${MONTHS[d.getMonth()]} ${ordn(d.getDate())}, ${d.getFullYear()}`; };
const bookTime = ms => { if (!ms) return ''; const d = new Date(ms); if (isNaN(d)) return ''; const h = d.getHours(); return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const bookDate = ms => ms ? bookDay(ms) + ' · ' + bookTime(ms) : '';
window.AA = { catchyFromPeaks, bookDay, bookTime, bookDate, VOICE_MODES, voiceClass, voiceMode, voiceOk, stemOf, nameDate, titleOf, cleanName, lenTag, TITLE_MODES, titleMode, setTitleMode, create, tapeNodes, hissNode, phoneNodes, TAPE, wav16, stProcess, analyzeBuffer, fmt, PRESETS, DEF };
})();
