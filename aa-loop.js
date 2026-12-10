/* AUDIO ARCHIVER · LOOP finder.
   Finds the longest catchy stretch of a recording whose end flows straight back into its start:
   onsets -> tempo + beat grid -> beat-by-beat chroma / timbre / loudness -> self-similarity ->
   every (start beat, end beat) pair is scored on how well the music around the end matches the music around the start
   (harmony, timbre, energy, beat phase), how loud / busy / repeated the stretch is, and how long it is.
   Pure math, no DOM: runs in a Worker when it can, in Node for tests, or on the page as a fallback. */
(function(root){
'use strict';
function core(){
  const VER = 3;
  function fft(re, im){ const n = re.length;
    for (let i = 1, j = 0; i < n; i++){ let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j){ let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2; len <= n; len <<= 1){ const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a), h = len >> 1;
      for (let i = 0; i < n; i += len){ let cr = 1, ci = 0;
        for (let k = 0; k < h; k++){ const p = i + k, q = p + h, tr = re[q] * cr - im[q] * ci, ti = re[q] * ci + im[q] * cr;
          re[q] = re[p] - tr; im[q] = im[p] - ti; re[p] += tr; im[p] += ti; const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr; } } } }
  const quant = (arr, q) => { const s = Array.from(arr).sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))] : 0; };
  const zs = arr => { let m = 0; for (const v of arr) m += v; m /= arr.length || 1; let v2 = 0; for (const v of arr) v2 += (v - m) * (v - m); const sd = Math.sqrt(v2 / (arr.length || 1)) || 1; return Array.from(arr, v => (v - m) / sd); };

  // y: mono samples at fs (about 11 kHz). Returns {loops:[{a,b,seam,score,catchy,beats,bpm}], bpm, conf, talky}
  function findLoops(y, fs, o){
    o = o || {};
    const N = 1024, H = 256, nF = y.length >= N ? Math.floor((y.length - N) / H) + 1 : 0, hop = H / fs;
    if (nF < 200) return {v: VER, loops: [], why: 'short'};
    const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (N - 1));
    const K = N / 2, NB = 16, pcOf = new Int8Array(K).fill(-1), bandOf = new Int8Array(K).fill(-1);
    for (let k = 1; k < K; k++){ const f = k * fs / N;
      if (f >= 60 && f <= 2100) pcOf[k] = ((Math.round(12 * Math.log2(f / 440)) % 12) + 12) % 12;
      if (f >= 50 && f <= 5000) bandOf[k] = Math.min(NB - 1, Math.floor(NB * Math.log(f / 50) / Math.log(100))); }
    const chroma = new Float32Array(nF * 12), band = new Float32Array(nF * NB), flux = new Float32Array(nF), en = new Float32Array(nF), ton = new Float32Array(nF);
    const re = new Float64Array(N), im = new Float64Array(N); let prev = new Float32Array(K), cur = new Float32Array(K);
    for (let f = 0; f < nF; f++){ const o0 = f * H; let e = 0;
      for (let i = 0; i < N; i++){ const s = y[o0 + i]; e += s * s; re[i] = s * win[i]; im[i] = 0; }
      en[f] = 10 * Math.log10(e / N + 1e-10);
      fft(re, im);
      let fl = 0; const c = f * 12, b = f * NB;
      for (let k = 1; k < K; k++){ const m = Math.sqrt(re[k] * re[k] + im[k] * im[k]); const l = Math.log(1 + 40 * m); cur[k] = l; const d = l - prev[k]; if (d > 0) fl += d;
        if (pcOf[k] >= 0) chroma[c + pcOf[k]] += m * m; if (bandOf[k] >= 0) band[b + bandOf[k]] += m * m; }
      flux[f] = fl; const t = prev; prev = cur; cur = t;
      let cs = 0, cm = 0; for (let p = 0; p < 12; p++){ const v = Math.sqrt(chroma[c + p]); chroma[c + p] = v; cs += v; if (v > cm) cm = v; }
      ton[f] = cs > 0 ? cm / cs : 0;
      for (let p = 0; p < NB; p++) band[b + p] = Math.log10(band[b + p] + 1e-9);
    }
    // onset envelope: flux minus its local mean, rectified
    const W = Math.max(3, Math.round(0.4 / hop)), on = new Float32Array(nF); { let acc = 0; const q = [];
      for (let f = 0; f < nF; f++){ acc += flux[f]; q.push(flux[f]); if (q.length > W) acc -= q.shift(); on[f] = Math.max(0, flux[f] - acc / q.length); } }
    { let m = 0; for (const v of on) m = Math.max(m, v); if (m > 0) for (let f = 0; f < nF; f++) on[f] /= m; }
    // tempo: autocorrelation of the onset envelope, weighted toward ~110 BPM
    const lo = Math.max(2, Math.round(60 / 200 / hop)), hi = Math.round(60 / 55 / hop); let bestL = lo, bestV = -1, ac0 = 0;
    for (let f = 0; f < nF; f++) ac0 += on[f] * on[f];
    const acv = new Float64Array(hi + 1);
    for (let L = lo; L <= hi; L++){ let s = 0; for (let f = L; f < nF; f++) s += on[f] * on[f - L]; acv[L] = s; }
    for (let L = lo; L <= hi; L++){ const bpm = 60 / (L * hop), w = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 110) / 0.9, 2)); const v = acv[L] * w; if (v > bestV){ bestV = v; bestL = L; } }
    const conf = ac0 > 0 ? acv[bestL] / ac0 : 0, P = bestL, bpm = 60 / (P * hop);
    // beat tracking (dynamic programming, Ellis 2007)
    const sc = new Float64Array(nF), bk = new Int32Array(nF).fill(-1), alpha = 120;
    for (let t = 0; t < nF; t++){ let bv = 0, bi = -1;
      for (let tau = t - 2 * P; tau <= t - Math.round(P / 2); tau++){ if (tau < 0) continue; const r = Math.log((t - tau) / P), v = sc[tau] - alpha * r * r; if (bi < 0 || v > bv){ bv = v; bi = tau; } }
      sc[t] = on[t] + (bi >= 0 ? Math.max(0, bv) : 0); bk[t] = bi >= 0 && bv > 0 ? bi : -1; }
    let tEnd = nF - 1; { let bv = -1; for (let t = Math.max(0, nF - P); t < nF; t++) if (sc[t] > bv){ bv = sc[t]; tEnd = t; } }
    let beats = []; for (let t = tEnd; t >= 0; t = bk[t]){ beats.push(t); if (bk[t] < 0) break; } beats.reverse();
    // fill gaps (silence breaks the chain) with the grid
    { const g = [beats[0]]; for (let i = 1; i < beats.length; i++){ let p = g[g.length - 1]; while (beats[i] - p > 1.6 * P){ p += P; g.push(p); } g.push(beats[i]); } beats = g;
      let f0 = beats[0]; while (f0 - P >= 0){ f0 -= P; beats.unshift(f0); } let f1 = beats[beats.length - 1]; while (f1 + P < nF){ f1 += P; beats.push(f1); } }
    const B = beats.length - 1; if (B < 12) return {v: VER, loops: [], bpm, conf, why: 'few beats'};
    // beat-synchronous features
    const C = new Float32Array(B * 12), T = new Float32Array(B * NB), E = new Float32Array(B), O = new Float32Array(B), TN = new Float32Array(B);
    const gb = new Float64Array(NB); { for (let f = 0; f < nF; f++) for (let p = 0; p < NB; p++) gb[p] += band[f * NB + p]; for (let p = 0; p < NB; p++) gb[p] /= nF; }
    for (let i = 0; i < B; i++){ const s = beats[i], e = Math.max(s + 1, beats[i + 1]), n = e - s; let ee = 0;
      for (let f = s; f < e; f++){ for (let p = 0; p < 12; p++) C[i * 12 + p] += chroma[f * 12 + p]; for (let p = 0; p < NB; p++) T[i * NB + p] += band[f * NB + p]; ee += Math.pow(10, en[f] / 10); O[i] += on[f]; TN[i] += ton[f]; }
      E[i] = 10 * Math.log10(ee / n + 1e-10); O[i] /= n; TN[i] /= n;
      let nc = 0; for (let p = 0; p < 12; p++) nc += C[i * 12 + p] * C[i * 12 + p]; nc = Math.sqrt(nc) || 1; for (let p = 0; p < 12; p++) C[i * 12 + p] /= nc;
      let mt = 0; for (let p = 0; p < NB; p++){ T[i * NB + p] = T[i * NB + p] / n - gb[p]; mt += T[i * NB + p]; } mt /= NB;
      let nt = 0; for (let p = 0; p < NB; p++){ T[i * NB + p] -= mt; nt += T[i * NB + p] * T[i * NB + p]; } nt = Math.sqrt(nt) || 1; for (let p = 0; p < NB; p++) T[i * NB + p] /= nt; }
    const eTop = quant(E, 0.9), silent = new Uint8Array(B); for (let i = 0; i < B; i++) silent[i] = E[i] < eTop - 24 ? 1 : 0;
    // self-similarity
    const S = new Float32Array(B * B);
    for (let i = 0; i < B; i++) for (let j = i; j < B; j++){ let c = 0, t = 0; for (let p = 0; p < 12; p++) c += C[i * 12 + p] * C[j * 12 + p]; for (let p = 0; p < NB; p++) t += T[i * NB + p] * T[j * NB + p];
      const v = 0.5 * c + 0.3 * (0.5 + 0.5 * t) + 0.2 * Math.exp(-Math.abs(E[i] - E[j]) / 6); S[i * B + j] = v; S[j * B + i] = v; }
    // how much each beat recurs elsewhere (repetition), and a catchiness score per beat
    const rep = new Float32Array(B); for (let i = 0; i < B; i++){ let m = 0; for (let j = 0; j < B; j++) if (Math.abs(j - i) > 8 && S[i * B + j] > m) m = S[i * B + j]; rep[i] = m; }
    const zE = zs(E), zR = zs(rep), zT = zs(TN), zO = zs(O), cat = new Float64Array(B + 1), sil = new Float64Array(B + 1);
    for (let i = 0; i < B; i++){ const v = Math.max(-2.5, Math.min(2.5, 0.5 * zE[i] + 0.8 * zR[i] + 0.35 * zT[i] + 0.3 * zO[i])); cat[i + 1] = cat[i] + v; sil[i + 1] = sil[i] + silent[i]; }
    const beatSec = P * hop, minB = Math.max(4, Math.ceil((o.minSec || 4) / beatSec)), dur = nF * hop;
    const maxSec = Math.min(o.maxSec || 120, Math.max(o.minSec || 4, dur * 0.5)), maxB = Math.max(minB, Math.floor(maxSec / beatSec)), KC = 4;
    // seam quality: the beats around the end look like the beats around the start
    const cand = [], seams = [];
    for (let i = KC; i < B - KC; i++) for (let j = i + minB; j <= Math.min(B - KC, i + maxB); j++){
      let s = 0; for (let k = -KC; k < KC; k++) s += S[(i + k) * B + j + k]; s /= 2 * KC;
      seams.push(s); cand.push(i, j, s); }
    if (!cand.length) return {v: VER, loops: [], bpm, conf, why: 'no room'};
    const thr = Math.max(o.minSeam || 0.72, quant(seams, 0.96)), out = [];
    for (let c = 0; c < cand.length; c += 3){ const i = cand[c], j = cand[c + 1], s = cand[c + 2]; if (s < thr) continue;
      const n = j - i, sf = (sil[j] - sil[i]) / n; if (sf > 0.35 || silent[i] || silent[j - 1]) continue;
      const catchy = (cat[j] - cat[i]) / n, lenS = n * beatSec;
      const bar = n % 16 === 0 ? 0.4 : n % 8 === 0 ? 0.3 : n % 4 === 0 ? 0.2 : -0.3;
      const score = 1.0 * Math.log2(lenS / 4) + 1.1 * catchy + 6 * (s - thr) - 3 * sf + bar;
      out.push({i, j, s, catchy, score}); }
    out.sort((a, b) => b.score - a.score);
    const tOf = bi => (beats[bi] * H + N / 2) / fs, picks = [];
    for (const c of out){ if (picks.length >= (o.keep || 5)) break;
      if (picks.some(p => { const ov = Math.max(0, Math.min(p.j, c.j) - Math.max(p.i, c.i)), un = Math.max(p.j, c.j) - Math.min(p.i, c.i); return ov / un > 0.7; })) continue; picks.push(c); }
    let mT = 0; for (let i = 0; i < B; i++) mT += TN[i]; mT /= B;
    const talky = conf < 0.12 && mT < 0.2;
    return {v: VER, bpm: Math.round(bpm * 10) / 10, conf: Math.round(conf * 1000) / 1000, talky, ton: Math.round(mT * 1000) / 1000, dur,
      loops: picks.map(c => ({a: tOf(c.i), b: tOf(c.j), seam: Math.round(c.s * 1000) / 1000, score: Math.round(c.score * 100) / 100, catchy: Math.round(c.catchy * 100) / 100, beats: c.j - c.i}))};
  }
  // mono mix at ~11 kHz for analysis (box-filter decimation; the analysis only looks below 5 kHz)
  function monoDown(chs, sr, maxSec){
    const f = Math.max(1, Math.round(sr / 11025)), fs = sr / f, n0 = Math.min(chs[0].length, maxSec ? Math.floor(maxSec * sr) : Infinity), n = Math.floor(n0 / f), y = new Float32Array(n), k = 1 / (f * chs.length);
    for (let c of chs) for (let i = 0, p = 0; i < n; i++){ let s = 0; for (let q = 0; q < f; q++) s += c[p++]; y[i] += s * k; }
    return {y, fs};
  }
  // fine-tune the seam on the full-rate audio: slide the end a few ms so the waveforms line up, pick a fade length
  function refineSeam(x, sr, a, b){
    const A = Math.round(a * sr), W = Math.round(0.05 * sr), R = Math.round(0.012 * sr); let B0 = Math.round(b * sr);
    if (A < 0 || B0 + R + W + Math.round(0.3 * sr) >= x.length) return {A, B: Math.min(B0, x.length - 1), X: Math.round(0.08 * sr), r: 0};
    let ea = 0; for (let k = 0; k < W; k++) ea += x[A + k] * x[A + k];
    let best = -2, bd = 0;
    for (let d = -R; d <= R; d++){ let xy = 0, eb = 0; const o = B0 + d; for (let k = 0; k < W; k += 2){ const u = x[o + k]; xy += u * x[A + k]; eb += u * u; }
      const r = xy / Math.sqrt((eb + 1e-12) * (ea / 2 + 1e-12)); if (r > best){ best = r; bd = d; } }
    const r = Math.max(-1, Math.min(1, best)), X = Math.round((r > 0.8 ? 0.05 : r > 0.5 ? 0.11 : r > 0.25 ? 0.18 : 0.28) * sr);
    return {A, B: B0 + bd, X, r};
  }
  // gains for a crossfade of length X: equal-power for unrelated material, leaning to equal-gain when the two sides are in phase
  function fadeGains(X, r){ const gi = new Float32Array(X), go = new Float32Array(X), w = Math.max(0, Math.min(1, r));
    for (let k = 0; k < X; k++){ const t = (k + 0.5) / X; gi[k] = (1 - w) * Math.sin(t * Math.PI / 2) + w * t; go[k] = (1 - w) * Math.cos(t * Math.PI / 2) + w * (1 - t); } return {gi, go}; }
  // the looping body: samples [A,B) with the first X samples blended with what follows B, so B-1 -> 0 is seamless
  function loopBody(ch, A, B, X, r){ const L = B - A, out = new Float32Array(L); out.set(ch.subarray(A, B)); X = Math.min(X, L >> 2, ch.length - B);
    const g = fadeGains(X, r); for (let k = 0; k < X; k++) out[k] = ch[A + k] * g.gi[k] + ch[B + k] * g.go[k]; return out; }
  return {VER, findLoops, monoDown, refineSeam, fadeGains, loopBody};
}
const api = core(); api.core = core;
if (typeof module !== 'undefined' && module.exports) module.exports = api;
else if (typeof self !== 'undefined' && typeof document === 'undefined' && typeof importScripts === 'function'){ /* worker scope via blob: handled below */ }
if (root) root.AALOOP = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
