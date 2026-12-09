/* AUDIO ARCHIVER app: import, polish, library, publish. The global player deck lives in aa-player.js. */
(() => {
const SR = 48000;
const $ = s => document.querySelector(s);
const statusEl = $('#status');
let statusT = null;
const setStatus = t => { statusEl.textContent = t; clearTimeout(statusT); if (t && !/…$/.test(t)) statusT = setTimeout(() => { if (statusEl.textContent === t) statusEl.textContent = ''; }, 9000); };
const setBanner = t => { document.getElementById('bannerTxt').textContent = t; document.getElementById('banner').hidden = false; };

/* ---------- IndexedDB ---------- */
let dbp;
function idb(){
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open('lak-memos', 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('memos', {keyPath:'id'}); d.createObjectStore('blobs'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
let memMode = false; const mem = {memos:new Map(), blobs:new Map()};
function goMemory(){ if (memMode) return; memMode = true;
  setBanner('This browser won’t let the page save files, so memos stay only until you close this tab. Download your songs before you leave.'); }
async function tx(store, mode, fn){
  const d = await idb();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode); const s = t.objectStore(store);
    const out = fn(s); t.oncomplete = () => res(out instanceof IDBRequest ? out.result : out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
/* Storage: IndexedDB first. If one save fails (e.g. the device is out of space), only THAT item falls back to memory
   and the rest of the library keeps reading from IndexedDB (previously one failure flipped the whole app into memory mode,
   so older songs couldn't play and new ones silently weren't saved). Whole-app memory mode only if IndexedDB can't open. */
const idbOk = () => idb().then(() => true, () => false);
function noteUnsaved(e){
  const full = e && (e.name === 'QuotaExceededError' || /quota|space|storage/i.test(e.message || ''));
  setBanner((full ? 'This device is out of room for saving songs, so ' : 'This browser couldn’t save everything, so ') +
    'the newest ones will only stay until you close this tab. Download them before you leave, or free up space and add them again.'); }
async function safeTx(memFn, dbFn){ // reads
  if (!memMode){ try { return await dbFn(); } catch(e){ if (!(await idbOk())) goMemory(); } }
  return memFn();
}
async function saveTx(memFn, dbFn){ // writes; resolves true if it reached IndexedDB
  if (!memMode){ try { await dbFn(); memFn(true); return true; } catch(e){ if (!(await idbOk())) goMemory(); else noteUnsaved(e); } }
  memFn(false); return false;
}
const putMemo = m => m._volatile ? (mem.memos.set(m.id, m), Promise.resolve(false))
  : saveTx(ok => ok ? mem.memos.delete(m.id) : mem.memos.set(m.id, m), () => tx('memos','readwrite', s => s.put(m)));
const allMemos = () => safeTx(() => [...mem.memos.values()], async () => {
  const rows = await tx('memos','readonly', s => s.getAll()), byId = new Map(rows.map(r => [r.id, r]));
  for (const [id, m] of mem.memos) byId.set(id, m); return [...byId.values()]; });
const putBlob = (k,b) => saveTx(ok => ok ? mem.blobs.delete(k) : mem.blobs.set(k,b), async () => {
  // store raw bytes: some browsers refuse to store File objects
  const buf = await b.arrayBuffer(); return tx('blobs','readwrite', s => s.put({type:b.type||'', buf}, k)); });
const getBlob = k => mem.blobs.has(k) ? Promise.resolve(mem.blobs.get(k)) : safeTx(() => mem.blobs.get(k), async () => { const r = await tx('blobs','readonly', s => s.get(k));
  return r instanceof Blob ? r : (r && r.buf) ? new Blob([r.buf], {type:r.type||''}) : undefined; });
const hasBlob = k => mem.blobs.has(k) ? Promise.resolve(true) : safeTx(() => false, async () => (await tx('blobs','readonly', s => s.count(k))) > 0);
const delMemo = id => { dropFromPlaylists(id); mem.memos.delete(id); mem.blobs.delete(id+':orig'); mem.blobs.delete(id+':master');
  return safeTx(() => {}, () => Promise.all([tx('memos','readwrite', s=>s.delete(id)), tx('blobs','readwrite', s=>{s.delete(id+':orig'); s.delete(id+':master');})])); };
// ask the browser not to clear saved songs when space runs low (Chrome/Edge/Firefox/Safari 17+; silently ignored elsewhere)
try { navigator.storage && navigator.storage.persisted && navigator.storage.persisted().then(p => p || navigator.storage.persist()).catch(() => {}); } catch(e){}

/* ---------- DSP helpers ---------- */
function fft(re, im){ // in-place radix-2
  const n = re.length;
  for (let i=1,j=0;i<n;i++){ let b=n>>1; for(;j&b;b>>=1) j^=b; j^=b; if(i<j){ let t=re[i];re[i]=re[j];re[j]=t; t=im[i];im[i]=im[j];im[j]=t; } }
  for (let len=2; len<=n; len<<=1){
    const ang = -2*Math.PI/len, wr=Math.cos(ang), wi=Math.sin(ang);
    for (let i=0;i<n;i+=len){ let cr=1, ci=0;
      for (let k=0;k<len/2;k++){
        const a=i+k, b=a+len/2, xr=re[b]*cr-im[b]*ci, xi=re[b]*ci+im[b]*cr;
        re[b]=re[a]-xr; im[b]=im[a]-xi; re[a]+=xr; im[a]+=xi;
        const t=cr*wr-ci*wi; ci=cr*wi+ci*wr; cr=t;
      }
    }
  }
}
function percentile(arr, p){ const a=Float64Array.from(arr).sort(); return a[Math.min(a.length-1, Math.floor(p/100*(a.length-1)))]; }
const tick = () => new Promise(r => setTimeout(r, 0));

function findSong(x){
  const w = Math.round(0.05*SR), n = Math.floor(x.length/w);
  if (n < 40) return [0, x.length/SR];
  const db = new Float64Array(n);
  for (let i=0;i<n;i++){ let s=0; for (let k=i*w;k<(i+1)*w;k++) s+=x[k]*x[k]; db[i]=10*Math.log10(s/w+1e-18); }
  const body = percentile(db,70), floor = percentile(db,1), thr = Math.max(body-10, floor+6);
  const loud = [];
  for (let i=0;i<n;i++){ let c=0; for (let k=Math.max(0,i-10);k<Math.min(n,i+10);k++) if (db[k]>thr) c++; if (c>=14) loud.push(i); }
  if (!loud.length) return [0, x.length/SR];
  // let the last chord ring out, but stop before handling noise
  let e = loud[loud.length-1]+10; const tail = Math.max(thr-12, floor+8), cap = Math.min(n-1, e+100);
  while (e < cap && db[e] > tail) e++;
  return [Math.max(0, (loud[0]-10)*0.05 - 0.1), Math.min(x.length/SR, e*0.05 + 0.3)];
}

async function denoise(full, a0, a1){
  const N=2048, H=512, win=new Float64Array(N);
  for (let i=0;i<N;i++) win[i]=0.5-0.5*Math.cos(2*Math.PI*i/N);
  // noise profile: quietest 10% of frames across the whole memo
  const nf = Math.max(1, Math.floor((full.length-N)/H));
  const en = new Float64Array(nf);
  for (let f=0;f<nf;f++){ let s=0; const o=f*H; for (let i=0;i<N;i+=4) s+=full[o+i]*full[o+i]; en[f]=s; }
  const thr = percentile(en,10), prof = new Float64Array(N/2+1); let cnt=0;
  const re=new Float64Array(N), im=new Float64Array(N);
  for (let f=0;f<nf;f++){ if (en[f]>thr) continue; const o=f*H;
    for (let i=0;i<N;i++){ re[i]=full[o+i]*win[i]; im[i]=0; } fft(re,im);
    for (let k=0;k<=N/2;k++) prof[k]+=Math.hypot(re[k],im[k]); cnt++; }
  for (let k=0;k<=N/2;k++) prof[k]/=Math.max(cnt,1);
  // process segment
  const seg = full.subarray(Math.floor(a0*SR), Math.floor(a1*SR)), n=seg.length;
  const xp = new Float64Array(n+2*N); xp.set(seg, N);
  const yp = new Float64Array(n+2*N);
  const g = new Float64Array(N/2+1), gs = new Float64Array(N/2+1), prev = new Float64Array(N/2+1).fill(1);
  const frames = Math.floor((xp.length-N)/H)+1;
  for (let f=0; f<frames; f++){
    const o=f*H;
    for (let i=0;i<N;i++){ re[i]=xp[o+i]*win[i]; im[i]=0; } fft(re,im);
    for (let k=0;k<=N/2;k++){ const m=Math.hypot(re[k],im[k]); g[k]=Math.max(1-1.2*prof[k]/(m+1e-12), 0.25); }
    for (let k=0;k<=N/2;k++){ let s=0,c=0; for (let j=Math.max(0,k-2);j<=Math.min(N/2,k+2);j++){s+=g[j];c++;} gs[k]=0.5*(s/c)+0.5*prev[k]; }
    prev.set(gs);
    for (let k=0;k<=N/2;k++){ re[k]*=gs[k]; im[k]*=gs[k]; if (k>0 && k<N/2){ re[N-k]=re[k]; im[N-k]=-im[k]; } }
    for (let i=0;i<N;i++) im[i]=-im[i]; fft(re,im);
    for (let i=0;i<N;i++) yp[o+i]+= (re[i]/N)*win[i]/1.5;
    if (f % 4000 === 0) await tick();
  }
  return Float32Array.from(yp.subarray(N, N+n));
}

async function toneAndComp(x, k){
  const ctx = new OfflineAudioContext(1, x.length, SR);
  const buf = ctx.createBuffer(1, x.length, SR); buf.copyToChannel(x, 0);
  const src = ctx.createBufferSource(); src.buffer = buf;
  const hp = ctx.createBiquadFilter(); hp.type='highpass'; hp.frequency.value=95; hp.Q.value=0.707;
  const lowTrim = ctx.createBiquadFilter(); lowTrim.type='lowshelf'; lowTrim.frequency.value=150; lowTrim.gain.value=-2;   // less boom by default
  const mud = ctx.createBiquadFilter(); mud.type='peaking'; mud.frequency.value=250; mud.Q.value=1.41; mud.gain.value=-2.5;
  const pres = ctx.createBiquadFilter(); pres.type='peaking'; pres.frequency.value=3000; pres.Q.value=1.17; pres.gain.value=2.5;
  const air = ctx.createBiquadFilter(); air.type='highshelf'; air.frequency.value=10000; air.gain.value=2;
  const comp = ctx.createDynamicsCompressor(); comp.threshold.value=-22; comp.ratio.value=3; comp.knee.value=4; comp.attack.value=0.012; comp.release.value=0.18;
  const bass = ctx.createBiquadFilter(); bass.type='lowshelf'; bass.frequency.value=120; bass.gain.value=k.bass;
  const treb = ctx.createBiquadFilter(); treb.type='highshelf'; treb.frequency.value=6000; treb.gain.value=k.treble;
  src.connect(hp).connect(lowTrim).connect(mud).connect(pres).connect(air).connect(bass).connect(treb).connect(comp).connect(ctx.destination);
  src.start();
  const out = await ctx.startRendering();
  return out.getChannelData(0).slice();
}


async function phoneFx(x){ // offline: before loudness, so a PHONE song is just as loud as the others
  const ctx = new OfflineAudioContext(1, x.length, SR);
  const buf = ctx.createBuffer(1, x.length, SR); buf.copyToChannel(x instanceof Float32Array ? x : Float32Array.from(x), 0);
  const src = ctx.createBufferSource(); src.buffer = buf; const ph = phoneNodes(ctx);
  src.connect(ph.input); ph.output.connect(ctx.destination); src.start();
  return (await ctx.startRendering()).getChannelData(0).slice();
}
async function tapeFx(x){ // offline: runs after EQ/compression and before loudness + the -1.5 dB ceiling limiter
  let peak = 0; for (let i=0;i<x.length;i++){ const a=Math.abs(x[i]); if (a>peak) peak=a; }
  if (!peak) return x;
  const render = async (withMusic, hissGain) => {
    const ctx = new OfflineAudioContext(1, x.length, SR);
    if (withMusic){
      const buf = ctx.createBuffer(1, x.length, SR); buf.copyToChannel(x instanceof Float32Array ? x : Float32Array.from(x), 0);
      const src = ctx.createBufferSource(); src.buffer = buf;
      const t = tapeNodes(ctx); t.pre.gain.value = 0.84/peak; t.post.gain.value = peak/0.84;   // same drive whatever the memo's level
      src.connect(t.input); t.output.connect(ctx.destination); src.start();
    }
    if (hissGain) hissNode(ctx, 2, hissGain).output.connect(ctx.destination);
    return (await ctx.startRendering()).getChannelData(0).slice();
  };
  const y = await render(true, 0);
  let ss = 0; for (let i=0;i<y.length;i++) ss += y[i]*y[i];
  const rms = Math.sqrt(ss/y.length) || 1e-9;
  const hiss = await render(false, rms*Math.pow(10, TAPE.hissRel/20)*2.4);   // 2.4 ≈ 1 / RMS of the 1-12 kHz filtered white noise
  for (let i=0;i<y.length;i++) y[i] += hiss[i];
  return y;
}

function biquad(x, b, a){ const y=new Float64Array(x.length); let x1=0,x2=0,y1=0,y2=0;
  for (let i=0;i<x.length;i++){ const v=b[0]*x[i]+b[1]*x1+b[2]*x2-a[1]*y1-a[2]*y2; x2=x1;x1=x[i];y2=y1;y1=v;y[i]=v; } return y; }
function lufsDualMono(x){ // integrated loudness of the dual-mono stereo file
  let k = biquad(x,[1.53512485958697,-2.69169618940638,1.19839281085285],[1,-1.69065929318241,0.73248077421585]);
  k = biquad(k,[1,-2,1],[1,-1.99004745483398,0.99007225036621]);
  const bl=Math.round(0.4*SR), st=Math.round(0.1*SR), ms=[];
  for (let o=0;o+bl<=k.length;o+=st){ let s=0; for (let i=o;i<o+bl;i++) s+=k[i]*k[i]; ms.push(2*s/bl); }
  const L = m => -0.691+10*Math.log10(m+1e-20);
  let g1 = ms.filter(m => L(m)>-70); if (!g1.length) return -70;
  const rel = L(g1.reduce((a,b)=>a+b,0)/g1.length) - 10;
  const g2 = g1.filter(m => L(m)>rel);
  return L(g2.reduce((a,b)=>a+b,0)/g2.length);
}
function limit(x, gain, ceilDb){
  const c = Math.pow(10, ceilDb/20), n=x.length, La=Math.round(0.005*SR), half=Math.floor(La/2);
  const req = new Float64Array(n);
  for (let i=0;i<n;i++){ const v=Math.abs(x[i]*gain); req[i]= v>c ? c/v : 1; }
  // sliding minimum over [i-La, i+La] (monotonic deque)
  const mn = new Float64Array(n), dq = new Int32Array(n); let h=0,t=0,j=0;
  for (let i=0;i<n;i++){
    while (j<n && j<=i+La){ while (t>h && req[dq[t-1]]>=req[j]) t--; dq[t++]=j; j++; }
    while (dq[h] < i-La) h++;
    mn[i]=req[dq[h]];
  }
  // centered boxcar smoothing (every value in the box is <= the peak's requirement)
  const ps = new Float64Array(n+1); for (let i=0;i<n;i++) ps[i+1]=ps[i]+mn[i];
  const out = new Float32Array(n), rel = Math.exp(-1/(0.08*SR)); let env=1;
  for (let i=0;i<n;i++){
    const lo=Math.max(0,i-half), hi=Math.min(n,i+half+1), avg=(ps[hi]-ps[lo])/(hi-lo);
    env = avg<env ? avg : env*rel+(1-rel)*avg;
    let v=x[i]*gain*env;
    if (v>c) v=c; else if (v<-c) v=-c;
    out[i]=v;
  }
  return out;
}
function fades(x, fin, fout){
  const a=Math.min(x.length, Math.round(fin*SR)), b=Math.min(x.length, Math.round(fout*SR));
  for (let i=0;i<a;i++) x[i]*=i/a;
  for (let i=0;i<b;i++) x[x.length-1-i]*=i/b;
  return x;
}
function peaks(x, buckets=600){
  const out=new Array(buckets), step=x.length/buckets;
  for (let b=0;b<buckets;b++){ let m=0; const s=Math.floor(b*step), e=Math.floor((b+1)*step); for (let i=s;i<e;i+=8){ const v=Math.abs(x[i]); if(v>m)m=v; } out[b]=m; }
  const mx=Math.max(...out,1e-9); return out.map(v=>+(v/mx).toFixed(3));
}
/* Storage shrink: the master is dual-mono, so it is SAVED as a mono 24-bit WAV (half the bytes, bit-identical audio)
   and expanded to the same stereo 24-bit WAV only when downloading. */
function wav24mono(x){
  const n=x.length, bytes=n*3, buf=new ArrayBuffer(44+bytes), v=new DataView(buf);
  const w=(o,s)=>{for(let i=0;i<s.length;i++)v.setUint8(o+i,s.charCodeAt(i));};
  w(0,'RIFF'); v.setUint32(4,36+bytes,true); w(8,'WAVE'); w(12,'fmt '); v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,1,true);
  v.setUint32(24,SR,true); v.setUint32(28,SR*3,true); v.setUint16(32,3,true); v.setUint16(34,24,true); w(36,'data'); v.setUint32(40,bytes,true);
  const u=new Uint8Array(buf); let o=44;
  for (let i=0;i<n;i++){ let s=Math.max(-1,Math.min(1,x[i])); let q=Math.round(s*8388607); if(q<0)q+=16777216;
    u[o]=q&255; u[o+1]=(q>>8)&255; u[o+2]=(q>>16)&255; o+=3; }
  return new Blob([buf],{type:'audio/wav'});
}
function wavInfo(u){ // -> {ch, bits, dataOff, dataLen} for a PCM WAV
  const v = new DataView(u.buffer, u.byteOffset, u.byteLength); let o = 12, ch = 0, bits = 0;
  while (o + 8 <= u.length){ const id = String.fromCharCode(u[o],u[o+1],u[o+2],u[o+3]), len = v.getUint32(o+4, true);
    if (id === 'fmt '){ ch = v.getUint16(o+10, true); bits = v.getUint16(o+22, true); }
    if (id === 'data') return {ch, bits, dataOff:o+8, dataLen:Math.min(len, u.length-o-8)};
    o += 8 + len + (len & 1); }
  return null;
}
async function stereoWav(blob){ // mono 24-bit -> stereo 24-bit (download format); anything else passes through
  if (!blob) return blob;
  const u = new Uint8Array(await blob.arrayBuffer()), inf = wavInfo(u);
  if (!inf || inf.ch !== 1 || inf.bits !== 24) return blob;
  const n = Math.floor(inf.dataLen/3), bytes = n*6, out = new Uint8Array(44+bytes), v = new DataView(out.buffer);
  const w=(o,s)=>{for(let i=0;i<s.length;i++)out[o+i]=s.charCodeAt(i);};
  w(0,'RIFF'); v.setUint32(4,36+bytes,true); w(8,'WAVE'); w(12,'fmt '); v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,2,true);
  v.setUint32(24,SR,true); v.setUint32(28,SR*6,true); v.setUint16(32,6,true); v.setUint16(34,24,true); w(36,'data'); v.setUint32(40,bytes,true);
  for (let i=0, a=inf.dataOff, o=44; i<n; i++, a+=3, o+=6){ out[o]=out[o+3]=u[a]; out[o+1]=out[o+4]=u[a+1]; out[o+2]=out[o+5]=u[a+2]; }
  return new Blob([out], {type:'audio/wav'});
}
async function monoWav(blob){ // legacy stereo 24-bit dual-mono master -> mono 24-bit (for shrinking old saves); null if not applicable
  const u = new Uint8Array(await blob.arrayBuffer()), inf = wavInfo(u);
  if (!inf || inf.ch !== 2 || inf.bits !== 24) return null;
  const n = Math.floor(inf.dataLen/6), bytes = n*3, out = new Uint8Array(44+bytes); out.set(u.subarray(0,44));
  const v = new DataView(out.buffer); v.setUint32(4,36+bytes,true); v.setUint16(22,1,true); v.setUint32(28,SR*3,true); v.setUint16(32,3,true); v.setUint32(40,bytes,true);
  for (let i=0, a=inf.dataOff, o=44; i<n; i++, a+=6, o+=3){ out[o]=u[a]; out[o+1]=u[a+1]; out[o+2]=u[a+2]; }
  return new Blob([out], {type:'audio/wav'});
}
function wav24stereo(x){
  const n=x.length, bytes=n*6, buf=new ArrayBuffer(44+bytes), v=new DataView(buf);
  const w=(o,s)=>{for(let i=0;i<s.length;i++)v.setUint8(o+i,s.charCodeAt(i));};
  w(0,'RIFF'); v.setUint32(4,36+bytes,true); w(8,'WAVE'); w(12,'fmt '); v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,2,true);
  v.setUint32(24,SR,true); v.setUint32(28,SR*6,true); v.setUint16(32,6,true); v.setUint16(34,24,true); w(36,'data'); v.setUint32(40,bytes,true);
  const u=new Uint8Array(buf); let o=44;
  for (let i=0;i<n;i++){ let s=Math.max(-1,Math.min(1,x[i])); let q=Math.round(s*8388607); if(q<0)q+=16777216;
    const b0=q&255,b1=(q>>8)&255,b2=(q>>16)&255; u[o]=b0;u[o+1]=b1;u[o+2]=b2;u[o+3]=b0;u[o+4]=b1;u[o+5]=b2; o+=6; }
  return new Blob([buf],{type:'audio/wav'});
}

function decodeAny(ab){
  const tryCtx = ctx => new Promise((res, rej) => { try { const p = ctx.decodeAudioData(ab.slice(0), res, rej); if (p && p.then) p.then(res, rej); } catch(e){ rej(e); } });
  return tryCtx(new OfflineAudioContext(1, SR, SR)).catch(() => {
    const AC = window.AudioContext || window.webkitAudioContext; const c = new AC();
    return tryCtx(c).finally(() => c.close && c.close()); });
}
async function master(file, onStep, k){
  k = k || {vol:0,bass:0,treble:0};
  onStep('Opening');
  const ab = await file.arrayBuffer();
  const dec = await decodeAny(ab);
  let full = new Float32Array(dec.length);
  for (let c=0;c<dec.numberOfChannels;c++){ const d=dec.getChannelData(c); for (let i=0;i<d.length;i++) full[i]+=d[i]/dec.numberOfChannels; }
  onStep('Finding the song');
  const [a,b] = findSong(full);
  onStep('Cleaning up hiss');
  let y = await denoise(full, a, b);
  onStep('Shaping the sound');
  y = await toneAndComp(y, k);
  if (k.tape){ onStep('Adding tape'); y = await tapeFx(y); }
  if (k.phone){ onStep('Making it phone-ready'); y = await phoneFx(y); }
  onStep('Evening out the loudness');
  const target = -10 + k.vol, ceil = -1.5;
  let g = Math.pow(10, (target - lufsDualMono(y))/20), out, L;
  for (let it=0; it<4; it++){
    out = limit(y, g, ceil); L = lufsDualMono(out);
    if (Math.abs(L-target) < 0.25) break;
    g *= Math.pow(10, (target-L)/20); await tick();
  }
  fades(out, 0.05, 1.0);
  return { blob: wav24mono(out), start:a, end:b, total: full.length/SR, lufs: L,
           wave: peaks(full), mwave: peaks(out) };
}

/* ---------- zip (store) ---------- */
const CRC = (()=>{ const t=new Uint32Array(256); for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c>>>0;} return t; })();
function crc32(u){ let c=0xFFFFFFFF; for (let i=0;i<u.length;i++) c=CRC[(c^u[i])&255]^(c>>>8); return (c^0xFFFFFFFF)>>>0; }
async function makeZip(entries){ // [{name, blob}]
  const parts=[], central=[]; let off=0; const enc=new TextEncoder();
  for (const e of entries){
    const data=new Uint8Array(await e.blob.arrayBuffer()), nm=enc.encode(e.name), crc=crc32(data);
    const h=new DataView(new ArrayBuffer(30));
    h.setUint32(0,0x04034b50,true); h.setUint16(4,20,true); h.setUint16(6,0x0800,true); h.setUint16(8,0,true);
    h.setUint32(14,crc,true); h.setUint32(18,data.length,true); h.setUint32(22,data.length,true); h.setUint16(26,nm.length,true);
    parts.push(h.buffer,nm,data);
    const c=new DataView(new ArrayBuffer(46));
    c.setUint32(0,0x02014b50,true); c.setUint16(4,20,true); c.setUint16(6,20,true); c.setUint16(8,0x0800,true);
    c.setUint32(16,crc,true); c.setUint32(20,data.length,true); c.setUint32(24,data.length,true); c.setUint16(28,nm.length,true); c.setUint32(42,off,true);
    central.push(c.buffer,nm); off+=30+nm.length+data.length;
  }
  const csize=central.reduce((s,p)=>s+(p.byteLength||p.length),0);
  const end=new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true); end.setUint16(8,entries.length,true); end.setUint16(10,entries.length,true); end.setUint32(12,csize,true); end.setUint32(16,off,true);
  return new Blob([...parts,...central,end.buffer]);
}
const safe = s => s.replace(/[\\/:*?"<>|]+/g,' ').trim() || 'memo';
/* Standard downloads (replaces the Claude-only window.claude.use('downloads')).
   iOS: <a download> is unreliable, so use the share sheet with a File when possible; everywhere else: Blob + object URL + <a download>. */
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const downloads = {
  async save({filename, data}){
    const blob = data instanceof Blob ? data : new Blob([data]);
    const type = blob.type || (/\.zip$/i.test(filename) ? 'application/zip' : /\.wav$/i.test(filename) ? 'audio/wav' : 'application/octet-stream');
    if (isIOS && navigator.share && navigator.canShare){
      try {
        const file = new File([blob], filename, {type});
        if (navigator.canShare({files:[file]})){ await navigator.share({files:[file], title: filename}); return; }
      } catch(e){
        if (e && e.name === 'AbortError'){ const err = new Error('canceled'); err.code = 'declined'; throw err; }
        /* NotAllowedError etc. (e.g. gesture expired while packing): fall through to the link */
      }
    }
    const url = URL.createObjectURL(type === blob.type ? blob : new Blob([blob], {type}));
    const a = document.createElement('a'); a.href = url; a.download = filename; a.rel = 'noopener'; a.style.display = 'none';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
};
async function saveFile(blob, name){
  if (!blob){ setStatus('That song isn’t polished yet.'); return; }
  try { await downloads.save({filename: name, data: blob}); setStatus('Saved ' + name + '.'); }
  catch(e){ setStatus(e && e.code==='declined' ? 'Download canceled.' : 'Download failed: ' + (e && e.message || e)); }
}
async function saveZip(entries, name){
  if (!downloads){ setStatus('Downloads aren’t available in this view.'); return; }
  setStatus('Packing ' + name + '…');
  const z = await makeZip(entries);
  try { await downloads.save({filename: name, data: z}); setStatus('Saved ' + name + '.'); }
  catch(e){ setStatus(e && e.code==='declined' ? 'Download canceled.' : 'Download failed: ' + (e && e.message || e)); }
}

/* ---------- recording date ---------- */
// Voice Memos (m4a/qta) store the recording time in the file itself (mvhd box); otherwise use the file's timestamp.
function recordedAt(ab){
  const u = new Uint8Array(ab), dv = new DataView(ab);
  const latin = (from, to) => { let t=''; for (let i=Math.max(0,from); i<Math.min(u.length,to); i+=8192) t += String.fromCharCode.apply(null, u.subarray(i, Math.min(i+8192, to, u.length))); return t; };
  const valid = ms => ms > Date.UTC(1995,0,1) && ms < Date.now()+864e5 ? ms : null;
  const W = 262144, text = latin(0, W) + '\n' + latin(u.length-W, u.length);
  // ShurePlus MOTIV: "Recorded with Built-in Mic. Date:2024-07-13. Time:20.38.11."
  let r = text.match(/Date:(\d{4})-(\d{2})-(\d{2})\.?\s*Time:(\d{2})[.:](\d{2})[.:](\d{2})/);
  if (r) { const ms = valid(new Date(+r[1], r[2]-1, +r[3], +r[4], +r[5], +r[6]).getTime()); if (ms) return {ms, src:'file'}; }
  // Broadcast WAV bext chunk: OriginationDate/OriginationTime
  const bi = text.indexOf('bext');
  if (bi >= 0){ r = text.substr(bi+8+320, 18).match(/(\d{4})[-:/](\d{2})[-:/](\d{2})(\d{2})[-:.](\d{2})[-:.](\d{2})/);
    if (r){ const ms = valid(new Date(+r[1], r[2]-1, +r[3], +r[4], +r[5], +r[6]).getTime()); if (ms) return {ms, src:'file'}; } }
  // m4a / Voice Memos: ©day tag, then the movie header's creation time
  r = text.match(/\xA9day[\s\S]{0,24}?(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)/);
  if (r){ const ms = valid(Date.parse(r[1])); if (ms) return {ms, src:'file'}; }
  for (let i=4; i<u.length-24; i++){
    if (u[i]===0x6d && u[i+1]===0x76 && u[i+2]===0x68 && u[i+3]===0x64){
      const v = u[i+4], secs = v===1 ? dv.getUint32(i+8)*4294967296 + dv.getUint32(i+12) : dv.getUint32(i+8);
      const ms = valid((secs - 2082844800)*1000); return ms ? {ms, src:'file'} : null;
    }
  }
  return null;
}
const fmtWhen = ms => new Date(ms).toLocaleString(undefined, {month:'short', day:'numeric', year:'numeric', hour:'numeric', minute:'2-digit'});

/* ---------- song titles from the file's own tags ---------- */
// m4a/mp4/qta: moov/udta/meta/ilst ©nam, moov/udta ©nam or titl, moov/meta keys 'com.apple.quicktime.title'
// wav: LIST/INFO INAM, then bext description · mp3: ID3v2 TIT2 (TT2) · aiff: NAME chunk
const RAW_MEMO = /^\d{8} \d{6}(-[0-9A-F]+)?$/i;   // Voice Memos' own file names, e.g. "20240115 143022-1A2B3C4D"
const baseName = fn => String(fn||'').replace(/\.[^.]+$/,'').replace(/[_]+/g,' ').trim();
function cleanTitle(t){ t = String(t||'').replace(/\u0000[\s\S]*$/,'').replace(/[\u0000-\u001f\ufeff]/g,' ').replace(/\s+/g,' ').trim(); return t.length > 200 ? t.slice(0,200) : t; }
function readTitle(ab){
  try {
    const u = new Uint8Array(ab), dv = new DataView(ab), n = u.length;
    const str = (o, len) => String.fromCharCode(...u.subarray(o, Math.min(n, o+len)));
    const utf8 = (o, len) => new TextDecoder('utf-8').decode(u.subarray(o, Math.min(n, o+len)));
    const latin = (o, len) => new TextDecoder('latin1').decode(u.subarray(o, Math.min(n, o+len)));
    const tag = str(0,4), tag8 = str(4,4);
    // ---- MP4 family
    if (/^(ftyp|moov|wide|free|mdat|skip)$/.test(tag8)){
      const boxes = (from, to) => { const out = []; let o = from;
        while (o + 8 <= to){ let size = dv.getUint32(o), hdr = 8; const type = str(o+4, 4);
          if (size === 1){ if (o+16 > to) break; size = dv.getUint32(o+8)*4294967296 + dv.getUint32(o+12); hdr = 16; } else if (size === 0) size = to - o;
          if (size < hdr || o + size > to) break; out.push({type, s:o+hdr, e:o+size}); o += size; }
        return out; };
      const kid = (list, t) => list.find(b => b.type === t);
      const metaKids = b => boxes(str(b.s+4,4) === 'hdlr' ? b.s : b.s+4, b.e);   // 'meta' is a full box in udta, a plain box in QuickTime moov/meta
      const ilstData = item => { const d = boxes(item.s, item.e).find(b => b.type === 'data'); return d && d.e - d.s > 8 ? cleanTitle(utf8(d.s+8, d.e-d.s-8)) : ''; };
      const moov = kid(boxes(0, n), 'moov'); if (!moov) return '';
      const mk = boxes(moov.s, moov.e), udtas = [kid(mk,'udta'), ...mk.filter(b=>b.type==='trak').map(t => kid(boxes(t.s,t.e),'udta'))].filter(Boolean);
      for (const ud of udtas){
        const uk = boxes(ud.s, ud.e), meta = kid(uk, 'meta');
        if (meta){ const t = metaTitle(meta); if (t) return t; }
        const qn = kid(uk, '\xa9nam');   // QuickTime user-data text: 2-byte length, 2-byte language, text
        if (qn && qn.e - qn.s > 4){ const len = dv.getUint16(qn.s); const t = cleanTitle(utf8(qn.s+4, Math.min(len, qn.e-qn.s-4))); if (t) return t; }
        const ti = kid(uk, 'titl');      // 3GPP: version/flags, language, text
        if (ti && ti.e - ti.s > 6){ const t = cleanTitle(utf8(ti.s+6, ti.e-ti.s-6)); if (t) return t; }
      }
      const qm = kid(mk, 'meta'); if (qm){ const t = metaTitle(qm); if (t) return t; }
      return '';
      function metaTitle(meta){ // iTunes-style ilst ©nam, or QuickTime keys + ilst indexed by key number
        const q = metaKids(meta), keys = kid(q,'keys'), ilst = kid(q,'ilst'); if (!ilst) return '';
        const nam = kid(boxes(ilst.s, ilst.e), '\xa9nam'); const t0 = nam && ilstData(nam); if (t0) return t0;
        if (keys){ let o = keys.s + 8, idx = 0, want = 0; const cnt = dv.getUint32(keys.s+4);
          for (let i=1; i<=cnt && o+8 <= keys.e; i++){ const sz = dv.getUint32(o); const name = str(o+8, sz-8); if (/^(com\.apple\.quicktime\.)?(title|displayname)$/.test(name) && !want) want = i; o += sz; }
          if (want) for (const it of boxes(ilst.s, ilst.e)) if (dv.getUint32(it.s-4) === want){ const t = ilstData(it); if (t) return t; } }
        return '';
      }
    }
    // ---- WAV
    if ((tag === 'RIFF' || tag === 'RF64') && str(8,4) === 'WAVE'){
      let o = 12, bext = '';
      while (o + 8 <= n){ const id = str(o,4), sz = dv.getUint32(o+4, true), s0 = o+8;
        if (id === 'LIST' && str(s0,4) === 'INFO'){ let p = s0+4; const end = Math.min(n, s0+sz);
          while (p + 8 <= end){ const sid = str(p,4), ssz = dv.getUint32(p+4, true); if (sid === 'INAM'){ const t = cleanTitle(utf8(p+8, ssz)); if (t) return t; } p += 8 + ssz + (ssz & 1); } }
        if (id === 'bext' && !bext) bext = cleanTitle(utf8(s0, Math.min(256, sz)));
        if (id === 'data' && (sz === 0xFFFFFFFF || s0 + sz > n)) break;
        o = s0 + sz + (sz & 1); }
      return bext;
    }
    // ---- MP3 (ID3v2)
    if (str(0,3) === 'ID3'){
      const ver = u[3], ss = o => (u[o]<<21)|(u[o+1]<<14)|(u[o+2]<<7)|u[o+3];
      const end = Math.min(n, 10 + ss(6)); let o = 10;
      if (u[5] & 0x40){ o += ver === 4 ? ss(10) : 4 + dv.getUint32(10); }   // skip extended header
      const text = (p, len) => { const enc = u[p], b = u.subarray(p+1, p+len);
        if (enc === 0) return cleanTitle(latin(p+1, len-1)); if (enc === 3) return cleanTitle(utf8(p+1, len-1));
        const le = enc === 1 ? !(b[0] === 0xFE && b[1] === 0xFF) : false, start = enc === 1 && ((b[0]===0xFF&&b[1]===0xFE)||(b[0]===0xFE&&b[1]===0xFF)) ? 2 : 0;
        return cleanTitle(new TextDecoder(le ? 'utf-16le' : 'utf-16be').decode(b.subarray(start, b.length - ((b.length-start) & 1)))); };
      while (o + (ver === 2 ? 6 : 10) <= end){
        if (ver === 2){ const id = str(o,3), sz = (u[o+3]<<16)|(u[o+4]<<8)|u[o+5]; if (!sz || id === '\0\0\0') break; if (id === 'TT2'){ const t = text(o+6, sz); if (t) return t; } o += 6 + sz; }
        else { const id = str(o,4), sz = ver === 4 ? ss(o+4) : dv.getUint32(o+4); if (!sz || id === '\0\0\0\0') break; if (id === 'TIT2'){ const t = text(o+10, sz); if (t) return t; } o += 10 + sz; }
      }
      return '';
    }
    // ---- AIFF / AIFC
    if (tag === 'FORM' && /^AIF[FC]$/.test(str(8,4))){
      let o = 12;
      while (o + 8 <= n){ const id = str(o,4), sz = dv.getUint32(o+4); if (id === 'NAME'){ const t = cleanTitle(utf8(o+8, sz)); if (t) return t; } if (id === 'SSND' && o+8+sz > n) break; o += 8 + sz + (sz & 1); }
      return '';
    }
  } catch(e){}
  return '';
}
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function memoDateName(raw, fallbackMs){ // "Memo · Jan 15 2024, 2:30 PM" from the raw Voice Memos name (local time), else the recording date
  const r = String(raw).match(/^(\d{4})(\d{2})(\d{2}) (\d{2})(\d{2})(\d{2})/);
  let d = r ? new Date(+r[1], r[2]-1, +r[3], +r[4], +r[5], +r[6]) : new Date(fallbackMs || Date.now());
  if (isNaN(d)) d = new Date(fallbackMs || Date.now());
  const h = d.getHours(), h12 = h % 12 || 12;
  return `Memo · ${MON[d.getMonth()]} ${d.getDate()} ${d.getFullYear()}, ${h12}:${String(d.getMinutes()).padStart(2,'0')} ${h < 12 ? 'AM' : 'PM'}`;
}
function autoTitle(ab, fileBase, createdMs){ // title tag, else a friendly date for raw Voice Memos names, else the file name
  const t = ab ? readTitle(ab) : '';
  if (t && !RAW_MEMO.test(t)) return t;
  if (RAW_MEMO.test(fileBase)) return memoDateName(fileBase, createdMs);
  return fileBase || 'Untitled memo';
}

/* ---------- lyric transcription (browser speech recognition, fed the master instead of the mic) ---------- */
let trBusy = null;
async function transcribe(m, ta, btn, st, fit){
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (trBusy){ trBusy.stop(); return; }
  if (!SR){ st.textContent = 'This browser can’t transcribe. Use Chrome or Edge on a computer.'; return; }
  if ((m.lyrics||'').trim() && !confirm('Replace the lyrics already in this box?')) return;
  const blob = await getBlob(m.id+':master'); if (!blob){ st.textContent='Not polished yet.'; return; }
  const AC = window.AudioContext || window.webkitAudioContext, ctx = new AC();
  let buf; try { buf = await ctx.decodeAudioData(await blob.arrayBuffer()); } catch(e){ st.textContent='Couldn’t read the polished song.'; ctx.close(); return; }
  const src = ctx.createBufferSource(); src.buffer = buf;
  const dest = ctx.createMediaStreamDestination(); src.connect(dest);           // silent: goes to the recognizer, not the speakers
  const track = dest.stream.getAudioTracks()[0];
  const lines = []; let interim = '', done = false, rec, t0;
  const show = () => { ta.value = lines.join('\n') + (interim ? (lines.length?'\n':'') + interim : ''); fit(); };
  const finish = msg => { if (done) return; done = true; clearInterval(tick); try{src.stop();}catch(e){} ctx.close();
    trBusy = null; btn.textContent = 'Type it out'; m.lyrics = lines.join('\n'); ta.value = m.lyrics; fit(); putMemo(strip(m)); st.textContent = msg; };
  const startRec = () => {
    rec = new SR(); rec.continuous = true; rec.interimResults = true; rec.lang = navigator.language || 'en-US';
    rec.onresult = e => { interim = ''; for (let i=e.resultIndex;i<e.results.length;i++){ const r=e.results[i], t=r[0].transcript.trim();
        if (r.isFinal){ if (t) lines.push(t.charAt(0).toUpperCase()+t.slice(1)); } else interim += t+' '; } show(); };
    rec.onerror = e => { if (e.error==='no-speech' || e.error==='aborted') return;
      finish(e.error==='not-allowed' || e.error==='service-not-allowed' ? 'Speech recognition is blocked in this view. Open the app in Chrome or Edge directly.' :
             e.error==='network' ? 'Transcription needs an internet connection.' : 'Transcription stopped: ' + e.error); };
    rec.onend = () => { if (!done && ctx.currentTime - t0 < buf.duration - 0.3) { try { startRec(); } catch(e){ finish('Transcription stopped early.'); } } else finish(lines.length ? 'Done. Singing trips up transcription, so give it a read-through.' : 'Didn’t catch any words. It works best on clear, upfront vocals.'); };
    rec.start(track);
  };
  try { startRec(); }
  catch(e){ ctx.close(); st.textContent = 'This browser can only transcribe from the mic, not a file. Update Chrome or Edge and try again.'; return; }
  trBusy = { stop: () => { try{ rec.stop(); }catch(e){} finish('Stopped.'); } };
  btn.textContent = 'Stop'; ta.value=''; t0 = ctx.currentTime; src.start();
  src.onended = () => { setTimeout(() => { try{ rec.stop(); }catch(e){} }, 1200); };
  const tick = setInterval(() => { st.textContent = `Listening ${fmt(ctx.currentTime - t0)} of ${fmt(buf.duration)}. It runs in real time, so this takes as long as the song.`; }, 500);
}

/* ---------- UI state ---------- */
let pubMap = {}, pubManifest = null, pubRunning = false, storeTxt = ''; const pubBusy = new Set(), picked = new Set();
const queue = []; let busy = false, polishingNow = null;
const {TAPE, tapeNodes, hissNode, phoneNodes} = AA;
let memos = [], abState = {}, editMode = false, sortMode = 'new', srcMode = 'master', view = null;
try { sortMode = localStorage.getItem('lak-sort') || 'new'; if (!/^(az|new|old|top|added|long|short)$/.test(sortMode)) sortMode = 'new'; } catch(e){}
try { srcMode = localStorage.getItem('aa_src') === 'orig' ? 'orig' : 'master'; } catch(e){}
const recDate = m => m.created || m.added || 0;   // recording date from the file's tags, else the file's date, else when it was added
const lenOf = m => m.state === 'done' ? (m.end - m.start) : (m.total || 0);
const byName = new Intl.Collator(undefined, {numeric:true, sensitivity:'base'});
let tMode = AA.titleMode();
const dn = m => tMode === 'orig' ? m.name : AA.titleOf({name: m.name, date: recDate(m), len: lenOf(m), vibe: m.cls && m.cls.vibe, kind: m.cls && m.cls.kind}, tMode);
const SORTS = { added: (x,y) => ((y.added||0)-(x.added||0)) || recDate(y)-recDate(x), az: (x,y) => byName.compare(dn(x), dn(y)) || recDate(y)-recDate(x), new: (x,y) => recDate(y)-recDate(x), old: (x,y) => recDate(x)-recDate(y), top: (x,y) => ((y.votes||0)-(x.votes||0)) || recDate(y)-recDate(x),
  long: (x,y) => lenOf(y) - lenOf(x), short: (x,y) => lenOf(x) - lenOf(y) };
const player = $('#player');
const fmt = s => { s=Math.max(0,s); const m=Math.floor(s/60), r=Math.round(s%60); return m+':'+String(r).padStart(2,'0'); };
const escH = t => String(t).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let toastT = null;
function toast(t){ const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => el.hidden = true, 2600); }
$('#bannerX').addEventListener('click', () => $('#banner').hidden = true);

/* ---------- buckets: songs dealt at random into up to 6 small piles ---------- */
const BNAMES = ['Deep cuts','Bangers','Night owls','B-sides','Wildcards','Gems','Oddballs','Heaters','Slow burns','Maybes','Keepers','Rainy day','Road trip','Hot takes','Lullabies','Late show'];
const BMAX = 6;
/* ---------- favorites + named playlists ---------- */
const PL_LS = 'lak-playlists';
let pls = []; try { const v = JSON.parse(localStorage.getItem(PL_LS) || '[]'); if (Array.isArray(v)) pls = v.filter(x => x && x.id && Array.isArray(x.ids)).map(x => ({id:String(x.id), name:String(x.name || 'Playlist').slice(0,40), ids:x.ids.map(String)})); } catch(e){ pls = []; }
const savePl = () => { try { localStorage.setItem(PL_LS, JSON.stringify(pls)); } catch(e){} };
const plOf = key => typeof key === 'string' && key.startsWith('pl:') ? pls.find(x => 'pl:' + x.id === key) || null : null;
const isView = a => a === 'all' || a === 'fav' || a === 'notes' || !!plOf(a);
function dropFromPlaylists(id){ let ch = false; for (const x of pls){ const n = x.ids.length; x.ids = x.ids.filter(i => i !== id); if (x.ids.length !== n) ch = true; } if (ch) savePl(); }
async function toggleFav(m){ m.fav = !m.fav; render(); drawSheet(); try { await putMemo(strip(m)); } catch(e){} }
function newPlaylist(ids = []){
  const name = (prompt('Name your new playlist:', 'Playlist ' + (pls.length + 1)) || '').trim(); if (!name) return null;
  const x = {id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: name.slice(0, 40), ids: [...new Set(ids)]}; pls.push(x); savePl(); return x;
}
function addToPl(x, ids){ let n = 0; for (const id of ids) if (!x.ids.includes(id)){ x.ids.push(id); n++; } savePl(); return n; }
let bk = {names:[], map:{}, active:'all'};
try { const s = JSON.parse(localStorage.getItem('lak-buckets')||'null'); if (s && s.map && Array.isArray(s.names)) bk = {names:s.names, map:s.map, active:(isView(s.active)||Number.isInteger(s.active))?s.active:'all'}; } catch(e){}
const saveBk = () => { try { localStorage.setItem('lak-buckets', JSON.stringify(bk)); } catch(e){} };
const shuffled = a => { a = [...a]; for (let i=a.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [a[i],a[j]]=[a[j],a[i]]; } return a; };
const freshName = () => shuffled(BNAMES.filter(n => !bk.names.includes(n)))[0] || 'Bucket';
function deal(){ // random, even deal; fewer buckets when there are fewer songs
  const n = Math.min(BMAX, memos.length); bk.names = shuffled(BNAMES).slice(0, n); bk.map = {};
  shuffled(memos).forEach((m,i) => bk.map[m.id] = i % n);
  bk.active = n ? (isView(bk.active) ? bk.active : Math.floor(Math.random()*n)) : 'all'; saveBk();
}
let bkSig = '';
function syncBk(){ // drop deleted songs, drop new songs into a new bucket (while under 6) or the smallest one, close empty buckets
  const sig = memos.length + ':' + (memos.length ? memos[0].id + memos[memos.length-1].id : '');
  if (sig === bkSig) return; bkSig = sig;
  if (!memos.length){ if (bk.names.length){ bk = {names:[], map:{}, active:isView(bk.active)?bk.active:'all'}; saveBk(); } return; }
  if (!Object.keys(bk.map).length){ deal(); return; }
  const ids = new Set(memos.map(m=>m.id)); let ch = false;
  { let pc = false; for (const x of pls){ const n = x.ids.length; x.ids = x.ids.filter(i => ids.has(i)); if (x.ids.length !== n) pc = true; } if (pc) savePl(); }
  for (const id in bk.map) if (!ids.has(id) || !(bk.map[id] < bk.names.length)){ delete bk.map[id]; ch = true; }
  const z = bk.names.map(()=>0); for (const id in bk.map) z[bk.map[id]]++;
  for (const m of memos) if (!(m.id in bk.map)){
    const empty = z.indexOf(0); let i;
    if (empty >= 0) i = empty; else if (bk.names.length < BMAX){ bk.names.push(freshName()); z.push(0); i = bk.names.length-1; } else i = z.indexOf(Math.min(...z));
    bk.map[m.id] = i; z[i]++; ch = true; }
  if (z.some(x=>!x)){ const remap = {}, names = [];
    z.forEach((x,i) => { if (x){ remap[i] = names.length; names.push(bk.names[i]); } });
    for (const id in bk.map) bk.map[id] = remap[bk.map[id]];
    if (typeof bk.active === 'number') bk.active = remap[bk.active] ?? Math.max(0, Math.min(bk.active, names.length-1));
    bk.names = names; ch = true; }
  if (!isView(bk.active) && !(bk.active < bk.names.length)){ bk.active = 'all'; ch = true; }
  if (ch) saveBk();
}
const goView = i => { bk.active = i; saveBk(); window.scrollTo({top: 0}); render(); const t = document.querySelector('#tabs [aria-selected="true"]'); if (t && t.scrollIntoView) t.scrollIntoView({block:'nearest', inline:'nearest'}); };
const bucketOf = m => { const i = bk.map[m.id]; return i === undefined || !bk.names.length ? 'All songs' : `Bucket ${i+1} · ${bk.names[i]}`; };
const searchQ = () => $('#search').value.trim().toLowerCase();
function visible(){ return visible0().filter(m => !AAROOM.active(RF) || AAROOM.pass(RF, itOf(m))); }
const RF = AAROOM.loadFilter('aa_app_filter');
function visible0(){
  const q = searchQ();
  if (bk.active === 'notes') return [];
  if (!q && bk.active === 'fav') return memos.filter(m => m.fav).sort(SORTS[sortMode] || SORTS.new);
  const pl = !q && plOf(bk.active); if (pl){ const by = new Map(memos.map(m => [m.id, m])); return pl.ids.map(id => by.get(id)).filter(Boolean); }   // playlist order, not the sort
  return memos.filter(m => q ? (m._s || (m._s = (m.name+' '+dn(m)+' '+((m.cls && m.cls.tags) || []).join(' ')+' '+fmtWhen(m.created||m.added)+' '+(m.lyrics||'')+' '+txText(m)).toLowerCase())).includes(q) : (bk.active==='all' || bk.map[m.id]===bk.active))
    .sort(SORTS[sortMode] || SORTS.new);
}
function drawTabs(q){
  const tabs = $('#tabs'), z = bk.names.map(()=>0); for (const id in bk.map) z[bk.map[id]]++;
  const sel = k => !q && bk.active === k;
  let h = `<button role="tab" data-v="all" aria-selected="${sel('all')}">All<small>${memos.length}</small></button>`;
  bk.names.forEach((nm,i) => h += `<button role="tab" data-v="${i}" aria-selected="${sel(i)}" title="Bucket ${i+1}">${i+1} · ${escH(nm)}<small>${z[i]}</small></button>`);
  h += `<button role="tab" data-v="fav" aria-selected="${sel('fav')}">♥ Favorites<small>${memos.filter(m => m.fav).length}</small></button>`;
  for (const x of pls){ const n = x.ids.filter(id => memoById.has(id)).length; h += `<button role="tab" data-v="pl:${escH(x.id)}" aria-selected="${sel('pl:' + x.id)}">♫ ${escH(x.name)}<small>${n}</small></button>`; }
  h += `<button role="tab" data-v="notes" aria-selected="${sel('notes')}">✎ Notes<small>${notes.length}</small></button>`;
  h += `<span class="tsep"></span><button class="tool" data-t="newpl" title="Make a named playlist">+ Playlist</button>`;
  if (memos.length > 1) h += `<button class="tool" data-t="deal" title="Deal every song into new random buckets">Deal buckets</button>`;
  if (bk.names.length > 1) h += `<button class="tool" data-t="nextbk" title="Open the next bucket">Next bucket</button><button class="tool" data-t="jump" title="Open a random bucket">Surprise me</button>`;
  tabs.innerHTML = h;
}
$('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.v != null){ if (searchQ()) $('#search').value = ''; const v = b.dataset.v; goView(/^\d+$/.test(v) ? +v : v); return; }
  const t = b.dataset.t;
  if (t === 'newpl'){ const x = newPlaylist(); if (x){ $('#search').value = ''; goView('pl:' + x.id); } }
  else if (t === 'deal'){ deal(); bk.active = Math.floor(Math.random()*bk.names.length); saveBk(); bkSig = ''; render(); toast('Dealt your songs into ' + bk.names.length + ' new bucket' + (bk.names.length>1?'s':'') + '.'); }
  else if (t === 'nextbk'){ goView(typeof bk.active !== 'number' ? 0 : (bk.active+1) % bk.names.length); }
  else if (t === 'jump'){ const n = bk.names.length; let i; do { i = Math.floor(Math.random()*n); } while (i === bk.active); goView(i); } });
function drawSubbar(q){
  const bar = $('#subbar'), favs = memos.filter(m => m.fav).map(m => m.id), parts = [];
  const btn = (t, a, cls, dis) => `<button data-s="${a}" class="${cls||''}" ${dis?'disabled':''}>${t}</button>`;
  if (editMode){
    const shown = visible(), all = shown.length && shown.every(m => picked.has(m.id)), nd = memos.filter(m => m.state==='done').length;
    parts.push(`<span class="lbl">${picked.size} selected</span>`, btn(all ? 'Select none' : 'Select all', 'selall'), btn('Delete selected' + (picked.size ? ` (${picked.size})` : ''), 'delsel', 'primary', !picked.size),
      btn('Publish selected' + (picked.size ? ` (${picked.size})` : ''), 'pubsel', '', !picked.size || pubRunning), btn('Add to playlist', 'plsel', '', !picked.size), btn('Done', 'done'));
  } else if (!q && bk.active === 'fav'){
    parts.push(`<span class="lbl">♥ Favorites</span>`, btn('Save as playlist', 'favpl', '', !favs.length));
    if (!favs.length) parts.push(`<span class="hint">Tap ♥ on any song to put it here.</span>`);
  } else if (!q && plOf(bk.active)){ const pl = plOf(bk.active);
    parts.push(`<span class="lbl">♫ ${escH(pl.name)}</span>`, btn('Add all favorites', 'plfav', '', !favs.length), btn('Rename', 'plren'), btn('Delete playlist', 'pldel', 'danger'));
    if (!pl.ids.some(id => memoById.has(id))) parts.push(`<span class="hint">Add songs from a song's panel (tap its name).</span>`);
  } else if (!q && bk.active === 'notes'){
    parts.push(`<span class="lbl">✎ Notes</span>`, btn('+ New note', 'newnote'), btn('Attach likely matches', 'notematch', '', !notes.length), `<span class="hint">Freestanding notes and lyric files. Notes named like a memo attach to it automatically.</span>`);
  }
  bar.innerHTML = parts.join('');
}
$('#subbar').addEventListener('click', e => { const b = e.target.closest('button[data-s]'); if (!b) return; const s = b.dataset.s, favs = memos.filter(m => m.fav).map(m => m.id), pl = plOf(bk.active);
  if (s === 'selall'){ const shown = visible(), all = shown.length && shown.every(m => picked.has(m.id)); shown.forEach(m => all ? picked.delete(m.id) : picked.add(m.id)); render(); }
  else if (s === 'delsel') deletePicked();
  else if (s === 'pubsel') publishSongs(memos.filter(m => picked.has(m.id)));
  else if (s === 'plsel'){ const names = pls.map((x, i) => `${i+1}. ${x.name}`).join('\n'); const v = (prompt(`Add ${picked.size} song${picked.size>1?'s':''} to which playlist? Type its number, or a new name.\n\n${names}`) || '').trim(); if (!v) return;
    let x = /^\d+$/.test(v) ? pls[+v - 1] : pls.find(p => p.name.toLowerCase() === v.toLowerCase()); if (!x){ x = {id: Date.now().toString(36), name: v.slice(0, 40), ids: []}; pls.push(x); }
    const n = addToPl(x, [...picked]); toast(`Added ${n} to ${x.name}.`); render(); }
  else if (s === 'done') setEdit(false);
  else if (s === 'favpl'){ const x = newPlaylist(favs); if (x){ toast(`Made “${x.name}” from your favorites.`); goView('pl:' + x.id); } }
  else if (s === 'plfav' && pl){ const n = addToPl(pl, favs); toast(n ? `Added ${n} favorite${n > 1 ? 's' : ''} to ${pl.name}.` : `All your favorites are already in ${pl.name}.`); render(); }
  else if (s === 'plren' && pl){ const v = (prompt('Rename this playlist:', pl.name) || '').trim(); if (v){ pl.name = v.slice(0, 40); savePl(); render(); } }
  else if (s === 'pldel' && pl){ if (!confirm(`Delete the playlist “${pl.name}”? The songs themselves stay.`)) return; pls = pls.filter(x => x !== pl); savePl(); goView('all'); }
  else if (s === 'newnote') openNote(null);
  else if (s === 'notematch'){ (async () => { let k = 0; for (const n of notes.slice()){ const g = noteMatch(n); if (g && g.score >= 2.5){ await attachNote(n, g.m); k++; } } toast(k ? `Attached ${k} note${k > 1 ? 's' : ''} to the memos they match. Notes stay private on this device.` : 'No confident matches. Open a note to pick its memo by hand.'); render(); })(); } });

/* ---------- dice: a random sound for one song, as a live preview only (saved song stays put until Keep it) ---------- */
const pickStep = (lo, hi, step=0.5) => { const v = []; for (let x=Math.round(lo/step); x<=Math.round(hi/step); x++) if (x) v.push(x*step); return v[Math.floor(Math.random()*v.length)]; };
const DICE_RANGE = {vol:[-3,6], bass:[-4,4], treble:[-4,4]};
function roll(m){
  if (m.state !== 'done') return false;
  if (!m._rand){ m._rand = true; m._home = {...KNOB0, ...(m.knobs||{})}; }
  const b = {...KNOB0, ...(m.baked||{})};
  m.knobs = { vol: pickStep(...DICE_RANGE.vol), bass: pickStep(...DICE_RANGE.bass), treble: pickStep(...DICE_RANGE.treble), tape: b.tape || Math.random() < 0.5, phone: b.phone || Math.random() < 0.25 };
  return true;
}
function unroll(m){ const had = m._rand || !same(m.knobs, m.baked); m._rand = false; delete m._home; m.knobs = {...KNOB0, ...(m.baked||m.knobs||{})}; return had; }

/* ---------- the deck (global controls for every song) ---------- */
const whichOf = m => m.state !== 'done' ? 'orig' : (abState[m.id] || srcMode);
function peaksOf(m, w){ const pk = m.wave || [], n = pk.length; if (!n || !m.total) return null; if (w === 'orig') return pk;
  const a = Math.floor(m.start / m.total * n), b = Math.max(a + 1, Math.ceil(m.end / m.total * n)); return pk.slice(a, b); }
let deckReady = false;
const P = AA.create({
  audio: player, deck: $('#deck'), vendorBase: 'vendor/', art: 'icons/',
  key: m => m.id,
  getList: () => (tapeMode ? chrono.filter(m => m._tp && m._tp.pass) : editMode && picked.size ? visible().filter(m => picked.has(m.id)) : visible()),
  canPlay: m => m.state !== 'error',
  async resolve(m){
    let w = whichOf(m), blob = await getBlob(m.id + (w === 'master' ? ':master' : ':orig'));
    if (!blob && w === 'master'){ w = 'orig'; blob = await getBlob(m.id + ':orig'); }
    if (!blob) return null;
    const done = m.state === 'done';
    const hints = !done ? {} : w === 'master' ? {lufs: m.lufs, h: 0, t: 0, d: m.end - m.start, peaks: peaksOf(m, w)} : {h: m.start, t: Math.max(0, m.total - m.end), d: m.total, peaks: peaksOf(m, w)};
    return {blob, tag: w + (w === 'master' ? ':' + (m.lufs || '') + ':' + JSON.stringify(m.baked || '') : ''), hints};
  },
  meta: m => ({title: dn(m), artist: 'AUDIO ARCHIVER', album: bucketOf(m)}),
  songTone(m){ if (whichOf(m) !== 'master') return {}; const k = {...KNOB0, ...(m.knobs||{})}, b = {...KNOB0, ...(m.baked||{})};
    return {loud: k.vol - b.vol, warmth: k.bass - b.bass, sparkle: k.treble - b.treble, tape: k.tape && !b.tape, phone: k.phone && !b.phone}; },
  baked: m => whichOf(m) === 'master' ? {...KNOB0, ...(m.baked||{})} : {},
  subline: m => (whichOf(m) === 'orig' ? 'raw' : ''),
  idle: () => memos.length ? `${memos.length.toLocaleString()} memo${memos.length === 1 ? '' : 's'} ready. Press play.` : 'No signal. Import your memos.',
  voiceOf: m => ({tags: m.cls ? m.cls.tags : null, kind: m.cls ? m.cls.kind : null}),
  onVoice: v => { render(); toast(v === 'nv' ? 'NO VOICE: talk-only and sung-only memos are skipped' : v === 'vo' ? 'VOICE ONLY: pure instrumentals are skipped' : 'ALL: everything plays'); },
  onChange: () => { if (!deckReady) return; drawRows(true); drawSheetPlay(); drawNPx(); syncDock(false); },
  onSettings: () => { if (sheetM) drawSheet(); },
  onResize: () => { if (deckReady) drawRows(true); },
  reveal: m => revealRow(m),
  toast,
  extras(el){
    el.innerHTML = '<button class="aa-fav" aria-label="Favorite" title="Favorite">♥</button><button class="aa-dl" aria-label="Download this song" title="Download (with speed, pitch and reverse baked in)"><svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M7 1h2v8l3-3 1.4 1.4L8 12.8 2.6 7.4 4 6l3 3zM2 14h12v2H2z"/></svg></button>';
    el.querySelector('.aa-fav').addEventListener('click', () => { if (P && P.current) toggleFav(P.current); });
    el.querySelector('.aa-dl').addEventListener('click', e => { if (P && P.current) downloadSong(P.current, e.currentTarget); });
  }
});
deckReady = true;
function drawNPx(){ const c = P.current, f = document.querySelector('.aa-fav'), d = document.querySelector('.aa-dl'); if (!f) return;
  f.disabled = !c; f.setAttribute('aria-pressed', String(!!(c && c.fav))); d.disabled = !c || d.classList.contains('busy'); }

/* ---------- the list: only the rows on screen exist, so thousands of songs scroll smoothly ---------- */
let memoById = new Map(), shown = [], rowH = 56, vS = -1, vE = -1, renderT = 0;
const PLAY='<svg viewBox="0 0 16 16"><path d="M4 2l10 6-10 6z"/></svg>', PAUSE='<svg viewBox="0 0 16 16"><path d="M3 2h4v12H3zM9 2h4v12H9z"/></svg>';
const listEl = $('#list');
const ROW_WIDE = 24, rowHeight = () => matchMedia('(min-width:761px)').matches ? ROW_WIDE : 40;
function scheduleRender(){ if (renderT) return; renderT = setTimeout(() => { renderT = 0; render(); }, 250); }
function render(){
  if (renderT){ clearTimeout(renderT); renderT = 0; }
  memoById = new Map(memos.map(m => [m.id, m]));
  const q = searchQ(); syncBk(); shown = visible(); rowH = rowHeight();
  drawTabs(q); drawSubbar(q); drawSys(); drawNPx();
  $('#count').textContent = memos.length ? `${shown.length.toLocaleString()} of ${memos.length.toLocaleString()}` : '';
  $('#dlAll').disabled = !memos.some(m=>m.state==='done');
  { const nd = memos.filter(m => m.state === 'done').length; for (const b of [$('#pubAll'), $('#pubAllTop')]){ b.disabled = pubRunning || !nd; b.textContent = pubRunning ? 'Publishing…' : `Publish all songs (${nd.toLocaleString()})`; }
    const hn = $('#hearN'), np = pubManifest && pubManifest.songs ? pubManifest.songs.length : 0; hn.textContent = np ? `· ${np.toLocaleString()} songs` : '';
    if (sheetM){ const pub = !!pubMap[sheetM.id]; $('#ssPub').textContent = pubBusy.has(sheetM.id) ? 'Publishing…' : pub ? 'Take off the archive' : 'Publish'; $('#ssPub').disabled = sheetM.state !== 'done' || pubBusy.has(sheetM.id); } }
  { const nb = memos.filter(m => m.state==='error').length, db = $('#delBroken'); db.hidden = !nb; db.textContent = `Delete broken (${nb})`; }
  const nv = bk.active === 'notes' && !q;
  $('#notes').hidden = !nv; if (nv) drawNotes();
  $('#empty').hidden = !!memos.length || nv;
  listEl.style.height = (nv ? 0 : shown.length * rowH) + 'px';
  appHits = null; if (q.length >= 2 && txCache.size){ appHits = new Map(); for (const m of shown){ const h = AATX.find(txCache.get(m.id), q); if (h.length) appHits.set(m.id, h); } } if (typeof DK !== 'undefined') DK.setQuery(q);
  vS = vE = -1; drawRows(true); drawRoom(); feedTape();
}
function subOf(m){
  const p = [];
  if (m.state === 'error') return `<span class="err">${escH(m.error || 'Couldn’t read this file')}</span>`;
  if (m.state !== 'done'){ const qi = queue.findIndex(([x]) => x === m); p.push(`<b>${m === polishingNow ? escH(m.step || 'polishing') + '…' : qi >= 0 ? 'in line #' + (qi + 1) : 'in line'}</b>`); }
  p.push(escH(fmtDay(recDate(m))));
  const len = lenOf(m); if (len) p.push(fmt(len));
  if (searchQ() || typeof bk.active !== 'number'){ const i = bk.map[m.id]; if (i !== undefined) p.push('B' + (i + 1)); }
  if (m.votes) p.push('▲' + m.votes);
  if ((m.lyrics || '').trim()) p.push('✎');
  if (whichOf(m) === 'orig' && m.state === 'done') p.push('raw');
  return p.join(' · ');
}
const fmtDay = ms => ms ? AA.bookDate(ms) : '';
const pad2 = n => String(n).padStart(2, '0');
const isoDay = ms => AA.bookDay(ms), isoDay0 = ms => { if (!ms) return ''; const d = new Date(ms); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); };
const hhmm = ms => AA.bookTime(ms), hhmm0 = ms => { if (!ms) return ''; const d = new Date(ms); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
function stateCell(m){
  if (m.state === 'error') return `<span class="err">${escH(m.error || 'unreadable')}</span>`;
  if (m.state !== 'done'){ const qi = queue.findIndex(([x]) => x === m); return `<span class="tg k">${m === polishingNow ? escH(m.step || 'polishing') + '…' : qi >= 0 ? 'line #' + (qi + 1) : 'in line'}</span>`; }
  return '';
}
function tagCells(m){ const t = []; { const x = txCache.get(m.id); if (x && x.speech) t.push('<span class="r-tx" data-a="tx" title="Transcript">¶ TX</span>'); } if (m.cls){ t.push(`<span class="tg k">${m.cls.kind}</span>`); for (const g of m.cls.tags) t.push(`<span class="tg">${g}</span>`); } if ((m.lyrics || '').trim()) t.push('<span class="tg">✎ notes</span>'); if (m.votes) t.push(`<span class="tg">▲${m.votes}</span>`); if (whichOf(m) === 'orig' && m.state === 'done') t.push('<span class="tg">raw</span>'); return t.join(''); }
function drawRows(force){
  const r = listEl.getBoundingClientRect(), top = -r.top, vh = innerHeight, n = shown.length;

  // the visible window is the part of the list inside the viewport; if the list starts below the fold (tall archive room), keep the first screenful drawn so it is there when you scroll to it
  const a = Math.max(0, top), b = Math.min(n * rowH, top + vh);
  let s, e;
  if (b > a){ s = Math.floor(a / rowH); e = Math.ceil(b / rowH); }
  else if (r.bottom <= 0){ e = n; s = Math.max(0, n - Math.ceil(vh / rowH)); }
  else { s = 0; e = Math.ceil(vh / rowH); }
  s = Math.max(0, s - 10); e = Math.min(n, e + 10);
  if (!force && s === vS && e === vE) return; vS = s; vE = e;
  const pk = P.currentKey, paused = P.paused, wide = rowH === ROW_WIDE; let h = '';
  for (let i = s; i < e; i++){ const m = shown[i], on = m.id === pk, ok = m.state !== 'error', pub = pubMap[m.id], rd = recDate(m), len = lenOf(m), bi = bk.map[m.id];
    h += `<div class="row${i % 2 ? ' odd' : ''}${on ? ' on' : ''}${editMode && picked.has(m.id) ? ' picked' : ''}${AA.voiceOk({tags: m.cls ? m.cls.tags : null, kind: m.cls ? m.cls.kind : null}) ? '' : ' vx'}" role="listitem" data-id="${escH(m.id)}" style="top:${i * rowH}px;height:${rowH}px">`
      + `<span class="c-n">${i + 1}</span>`
      + (editMode ? `<label class="c-sel"><input type="checkbox" data-a="pick" ${picked.has(m.id) ? 'checked' : ''} aria-label="Select ${escH(m.name)}"></label>`
                  : `<span class="c-p"><button data-a="play" ${ok ? '' : 'disabled'} aria-label="${on && !paused ? 'Pause' : 'Play'} ${escH(m.name)}">${on && !paused ? PAUSE : PLAY}</button></span>`)
      + `<div class="c-t" data-a="open" title="Open: sound, notes, download, publish"><span class="r-t"${tMode !== 'orig' ? ` title="${escH(m.name)}"` : ''}>${escH(dn(m))}</span><span class="r-s">${[stateCell(m), isoDay(rd) + ' ' + hhmm(rd), bi !== undefined ? 'B' + (bi + 1) : ''].filter(Boolean).join(' · ')}</span></div>`
      + `<span class="c-d">${isoDay(rd)}</span><span class="c-tm">${hhmm(rd)}</span><span class="c-l">${len ? fmt(len) : ''}</span>`
      + `<span class="c-g">${stateCell(m)}${tagCells(m)}</span><span class="c-b">${bi !== undefined ? 'B' + (bi + 1) + ' ' + escH(bk.names[bi] || '') : ''}</span>`
      + `<span class="c-w">${wide && m.wave ? '<canvas class="r-w"></canvas>' : ''}</span>`
      + `<span class="c-pub" title="${pub ? 'On the public archive' : ''}">${pub ? 'PUB' : pubBusy.has(m.id) ? '…' : ''}</span>`
      + `<span class="c-x"><button class="r-fav" data-a="fav" aria-pressed="${!!m.fav}" aria-label="Favorite ${escH(m.name)}">♥</button></span><span class="c-x"><button data-a="open" aria-label="More for ${escH(m.name)}">⋯</button></span></div>`; }
  listEl.innerHTML = h;
  if (wide) for (const c of listEl.querySelectorAll('canvas.r-w')){ const m = memoById.get(c.closest('.row').dataset.id); if (m) drawWave(c, m); }
}
let listRaf = 0, scrollRaf = 0;
window.addEventListener('scroll', () => { if (!scrollRaf) scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; drawRows(false); }); }, {passive:true});
window.addEventListener('resize', () => { const h = rowHeight(); if (h !== rowH) render(); else drawRows(true); });
if (window.ResizeObserver){ const ro = new ResizeObserver(() => { if (!listRaf) listRaf = requestAnimationFrame(() => { listRaf = 0; drawRows(false); }); }); ro.observe(document.body); }

listEl.addEventListener('click', e => { const el = e.target.closest('[data-a]'), row = e.target.closest('.row'); if (!el || !row) return; const m = memoById.get(row.dataset.id); if (!m) return;
  const a = el.dataset.a;
  if (a === 'tx'){ if (P.currentKey !== m.id){ tapeMode = false; P.play(m, shown); } DK.hide(); setTimeout(() => syncDock(true, true), 60); return; }
  if (a === 'play'){ tapeMode = false; P.play(m, shown); }
  else if (a === 'fav') toggleFav(m);
  else if (a === 'open'){ if (editMode){ if (picked.has(m.id)) picked.delete(m.id); else picked.add(m.id); drawRows(true); drawSubbar(searchQ()); } else openSheet(m); }
  else if (a === 'pick'){ if (el.checked) picked.add(m.id); else picked.delete(m.id); row.classList.toggle('picked', el.checked); drawSubbar(searchQ()); } });
function revealRow(m){
  let i = shown.findIndex(x => x.id === m.id);
  if (i < 0){ $('#search').value = ''; bk.active = bk.map[m.id] ?? 'all'; saveBk(); render(); i = shown.findIndex(x => x.id === m.id); if (i < 0){ bk.active = 'all'; render(); i = shown.findIndex(x => x.id === m.id); } }
  if (i < 0) return;
  const hdr = document.querySelector('.top').offsetHeight, y = listEl.getBoundingClientRect().top + scrollY + i * rowH - hdr - (innerHeight - hdr) / 2 + rowH;
  window.scrollTo({top: Math.max(0, y), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
  setTimeout(() => { drawRows(true); const r = listEl.querySelector(`.row[data-id="${CSS.escape(m.id)}"]`); if (r){ r.classList.remove('flash'); void r.offsetWidth; r.classList.add('flash'); } }, 450);
}
const cssC = {kept:'#111', rest:'#999', head:'#8a0303'};
function readTheme(){ const cs = getComputedStyle(document.documentElement); cssC.kept = cs.getPropertyValue('--wave').trim() || '#111'; cssC.rest = cs.getPropertyValue('--waveoff').trim() || '#999'; cssC.head = cs.getPropertyValue('--waveplay').trim() || '#8a0303'; }
readTheme();
function drawWave(cv, m, big){
  const dpr = window.devicePixelRatio||1, W = cv.clientWidth, Hh = cv.clientHeight; if (!W) return;
  cv.width = W*dpr; cv.height = Hh*dpr; const c = cv.getContext('2d'); c.scale(dpr,dpr);
  const pk = m.wave||[], n = pk.length; if (!n) return;
  const a = m.state === 'done' ? m.start/m.total : 0, b = m.state === 'done' ? m.end/m.total : 1, step = big ? 1 : Math.max(1, Math.floor(n / W * 2)), bw = W / n * step;
  for (let i = 0; i < n; i += step){ let v = 0; for (let k = i; k < i + step && k < n; k++) v = Math.max(v, pk[k]); const f = (i + .5)/n, h = Math.max(1, v*(Hh-2));
    c.fillStyle = (f>=a && f<=b) ? cssC.kept : cssC.rest; c.fillRect(i/n*W, (Hh-h)/2, Math.max(1, bw - (bw > 2 ? 1 : 0)), h); }
  if (P.currentKey === m.id && player.duration){
    const fr = P.isRev() ? 1 - P.frac() : P.frac(), pos = whichOf(m) === 'master' && m.state === 'done' ? a + fr*(b-a) : fr;
    c.fillStyle = cssC.head; c.fillRect(pos*W - 1, 0, 2, Hh);
  }
}
(function loop(){ if (P.currentKey && !player.paused){ const c = listEl.querySelector(`.row.on canvas`); const m = memoById.get(P.currentKey); if (c && m) drawWave(c, m); if (sheetM && sheetM.id === P.currentKey) drawWave($('#ssWave'), sheetM, true); }
  requestAnimationFrame(loop); })();

/* ---------- song panel: name, its own sound, notes, download, publish ---------- */
let sheetM = null;
function openSheet(m){ sheetM = m; $('#songSheet').hidden = false; document.body.style.overflow = 'hidden'; drawSheet(); $('#ssLyr').value = m.lyrics || ''; $('#ssTrSt').textContent = ''; $('#ssClose').focus(); }
function closeSheet(){ if (trBusy) trBusy.stop(); $('#songSheet').hidden = true; document.body.style.overflow = ''; sheetM = null; render(); }
$('#ssClose').addEventListener('click', closeSheet);
$('#songSheet').addEventListener('click', e => { if (e.target === $('#songSheet')) closeSheet(); });
function drawSheetPlay(){ if (!sheetM) return; const on = P.currentKey === sheetM.id && !P.paused; $('#ssPlay').textContent = on ? 'Pause' : 'Play'; }
function drawSheet(){
  const m = sheetM; if (!m) return; const done = m.state === 'done';
  if (document.activeElement !== $('#ssName')) $('#ssName').value = m.name;
  $('#ssSub').textContent = [m.state === 'error' ? m.error : !done ? 'Polishing soon; you can play the raw recording now.' : `Polished keeps ${fmt(m.start)}–${fmt(m.end)} of ${fmt(m.total)}`, fmtWhen(recDate(m)), bucketOf(m), m.srcName ? 'file: ' + m.srcName : ''].filter(Boolean).join(' · ');
  requestAnimationFrame(() => drawWave($('#ssWave'), m, true));
  drawSheetPlay(); $('#ssPlay').disabled = m.state === 'error';
  $('#ssFav').setAttribute('aria-pressed', String(!!m.fav)); $('#ssVotes').textContent = m.votes || 0;
  $('#ssRaw').disabled = !done; $('#ssRaw').setAttribute('aria-pressed', String(whichOf(m) === 'orig'));
  $('#ssPlAdd').innerHTML = '<option value="">+ Add to playlist…</option>' + pls.map(x => `<option value="${escH(x.id)}">${x.ids.includes(m.id) ? '✓ In ' : 'Add to '}${escH(x.name)}</option>`).join('') + '<option value="new">New playlist…</option>';
  const pl = plOf(bk.active), mv = $('#ssPlMove'); mv.innerHTML = '';
  if (pl && pl.ids.includes(m.id)){ const i = pl.ids.indexOf(m.id);
    mv.innerHTML = `<span class="fine" style="align-self:center;margin:0">In ♫ ${escH(pl.name)}:</span><button data-mv="-1" ${i <= 0 ? 'disabled' : ''}>▲ Move up</button><button data-mv="1" ${i >= pl.ids.length - 1 ? 'disabled' : ''}>▼ Move down</button><button data-mv="x">✕ Take out</button>`; }
  const f = fxNow(), on = fxActive(f); $('#ssDl').textContent = on ? `Download (${fxLabel(f)})` : 'Download'; $('#ssDl').disabled = !done;
  const pub = !!pubMap[m.id]; $('#ssPub').textContent = pubBusy.has(m.id) ? 'Publishing…' : pub ? 'Take off the archive' : 'Publish'; $('#ssPub').disabled = !done || pubBusy.has(m.id);
  buildKnobs($('#ssKnobs'), m, done);
  $('#ssTr').disabled = !done;
}
$('#ssName').addEventListener('change', async e => { const m = sheetM; if (!m) return; const v = e.target.value.trim();
  if (v && v !== m.name){ const prev = m.name, prevAuto = m.autoName, orig = m.srcName ? baseName(m.srcName) : '';
    m.name = v; m.autoName = false; m._s = null; await putMemo(strip(m)); P.refreshTitle();
    showUndo(`Renamed to “${v}”.`, async () => { m.name = prev; m.autoName = prevAuto; m._s = null; await putMemo(strip(m)); render(); drawSheet(); },
      orig && orig !== prev && orig !== v ? async () => { m.name = orig; m.autoName = false; m._s = null; await putMemo(strip(m)); render(); drawSheet(); } : null); }
  e.target.value = m.name; });
$('#ssPlay').addEventListener('click', () => sheetM && P.play(sheetM, shown));
$('#ssFav').addEventListener('click', () => sheetM && toggleFav(sheetM));
$('#ssVote').addEventListener('click', async () => { const m = sheetM; if (!m) return; m.votes = (m.votes||0)+1; $('#ssVotes').textContent = m.votes; await putMemo(strip(m)); });
$('#ssRaw').addEventListener('click', () => { const m = sheetM; if (!m) return; abState[m.id] = whichOf(m) === 'orig' ? 'master' : 'orig'; const was = P.currentKey === m.id && !P.paused;
  if (P.currentKey === m.id){ P.stop(); if (was) P.play(m, shown); } drawSheet(); });
$('#ssPlAdd').addEventListener('change', () => { const m = sheetM, sel = $('#ssPlAdd'), v = sel.value; sel.value = ''; if (!m || !v) return; const x = v === 'new' ? newPlaylist() : pls.find(y => y.id === v); if (!x) return;
  const n = addToPl(x, [m.id]); toast(n ? `Added “${m.name}” to ${x.name}.` : `“${m.name}” is already in ${x.name}.`); drawSheet(); });
$('#ssPlMove').addEventListener('click', e => { const b = e.target.closest('button[data-mv]'), m = sheetM, pl = plOf(bk.active); if (!b || !m || !pl) return; const i = pl.ids.indexOf(m.id); if (i < 0) return;
  if (b.dataset.mv === 'x') pl.ids.splice(i, 1); else { const j = i + +b.dataset.mv; [pl.ids[i], pl.ids[j]] = [pl.ids[j], pl.ids[i]]; } savePl(); render(); drawSheet(); });
$('#ssDl').addEventListener('click', e => sheetM && downloadSong(sheetM, e.currentTarget));
$('#ssPub').addEventListener('click', () => { const m = sheetM; if (!m) return; pubMap[m.id] ? unpublishSong(m) : publishSongs([m]); });
$('#ssDel').addEventListener('click', async () => { const m = sheetM; if (!m || !confirm(`Delete “${m.name}”? This removes the raw and polished versions.`)) return;
  P.forget(m.id); await delMemo(m.id); memos = memos.filter(x => x.id !== m.id); closeSheet(); });
$('#ssLyr').addEventListener('input', () => { const m = sheetM; if (!m) return; m.lyrics = $('#ssLyr').value; m._s = null; clearTimeout(saveT); saveT = setTimeout(() => putMemo(strip(m)), 500); });
$('#ssTr').addEventListener('click', () => { const m = sheetM, ta = $('#ssLyr'); if (m) transcribe(m, ta, $('#ssTr'), $('#ssTrSt'), () => {}); });
$('#ssWave').addEventListener('click', e => { const m = sheetM, cv = e.currentTarget; if (!m) return; const f = e.offsetX / cv.clientWidth;
  const go = () => { if (!player.duration) return; const w = whichOf(m); const T = w === 'master' && m.state === 'done' ? Math.min(1, Math.max(0, (f - m.start/m.total) / ((m.end - m.start)/m.total))) * player.duration : f * player.duration;
    player.currentTime = P.isRev() ? Math.max(0, player.duration - T) : T; };
  if (P.currentKey !== m.id){ P.play(m, shown).then(() => setTimeout(go, 50)); } else go(); });
document.addEventListener('keydown', e => { if (e.key !== 'Escape') return; if (!$('#songSheet').hidden) closeSheet(); else if (!$('#noteSheet').hidden) closeNote(); else if (!$('#menuSheet').hidden) closeMenu(); else if (!$('#pubSheet').hidden) closePub(); });

/* ---------- this song's own sound (saved into the song with Keep it) ---------- */
const KNOB0 = {vol:0, bass:0, treble:0, tape:false, phone:false};
const KNOBS = [ {key:'vol', label:'Loud', min:-12, max:12, step:0.5}, {key:'bass', label:'Warmth', min:-9, max:9, step:0.5}, {key:'treble', label:'Sparkle', min:-9, max:9, step:0.5} ];
const same = (a,b) => KNOBS.every(d => (a||KNOB0)[d.key] === (b||KNOB0)[d.key]) && !!(a||KNOB0).tape === !!(b||KNOB0).tape && !!(a||KNOB0).phone === !!(b||KNOB0).phone;
let saveT = null;
const sgn = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v);
function buildKnobs(host, m, done){
  m.knobs = {...KNOB0, ...(m.knobs||{})}; host.innerHTML = '';
  const live = () => { if (P.currentKey === m.id) P.refreshSound(); clearTimeout(saveT); saveT = setTimeout(() => putMemo(strip(m)), 400); };
  const apply = document.createElement('button'); apply.className = 'primary'; apply.textContent = 'Keep it'; apply.title = 'Re-polish this song with this sound';
  const refresh = () => { apply.disabled = !done || same(m.knobs, m.baked); };
  for (const d of KNOBS){
    const l = document.createElement('label'); l.className = 'aa-sl';
    l.innerHTML = `<span>${d.label}</span><input type="range" min="${d.min}" max="${d.max}" step="${d.step}" aria-label="${d.label} for this song"><output></output>`;
    const i = l.querySelector('input'), o = l.querySelector('output'); i.value = m.knobs[d.key]; o.textContent = sgn(m.knobs[d.key]) + ' dB'; i.disabled = !done;
    i.addEventListener('input', () => { m.knobs[d.key] = +i.value; o.textContent = sgn(+i.value) + ' dB'; refresh(); live(); });
    i.addEventListener('dblclick', () => { i.value = 0; i.dispatchEvent(new Event('input')); });
    host.appendChild(l);
  }
  const row = document.createElement('div'); row.className = 'btnrow';
  const tog = (k, t, title) => { const b = document.createElement('button'); b.textContent = t; b.title = title; b.disabled = !done; b.setAttribute('aria-pressed', String(!!m.knobs[k]));
    b.addEventListener('click', () => { m.knobs[k] = !m.knobs[k]; b.setAttribute('aria-pressed', String(m.knobs[k])); refresh(); live(); }); row.appendChild(b); };
  tog('tape', 'Tape', 'Worn old cassette: boxy, fuzzy, wobbly and hissy'); tog('phone', 'Phone', 'Clear and punchy on phone speakers');
  const dice = document.createElement('button'); dice.textContent = '⚄ Dice'; dice.title = 'A random sound for this song (just a preview until Keep it)'; dice.disabled = !done;
  dice.addEventListener('click', () => { if (!roll(m)) return; live(); buildKnobs(host, m, done); });
  const reset = document.createElement('button'); reset.textContent = 'Reset'; reset.title = 'Back to the saved sound'; reset.disabled = !done;
  reset.addEventListener('click', () => { unroll(m); live(); buildKnobs(host, m, done); });
  apply.addEventListener('click', async () => {
    const f = await getBlob(m.id+':orig'); if (!f){ setStatus('The raw recording for this memo is missing, so it can’t be polished again.'); return; }
    if (P.currentKey === m.id) P.stop();
    m._rand = false; delete m._home;
    m.state='queued'; m.step='Waiting'; queue.push([m, new File([f], m.name+'.audio', {type:f.type})]); render(); drawSheet(); run(); });
  row.append(dice, reset, apply); host.appendChild(row); refresh();
}

/* ---------- notes: lyric files and freestanding notes (their own database, so nothing about memos changes) ---------- */
let notes = [], ndbp = null, noteCur = null;
function ndb(){ return ndbp || (ndbp = new Promise((res, rej) => { const r = indexedDB.open('aa-notes', 1); r.onupgradeneeded = () => r.result.createObjectStore('notes', {keyPath:'id'}); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); })); }
async function ntx(mode, fn){ const d = await ndb(); return new Promise((res, rej) => { const t = d.transaction('notes', mode), s = t.objectStore('notes'), out = fn(s); t.oncomplete = () => res(out && out.result); t.onerror = () => rej(t.error); }); }
const notePut = n => ntx('readwrite', s => s.put(n)).catch(() => {}), noteDel = id => ntx('readwrite', s => s.delete(id)).catch(() => {});
async function loadNotes(){ try { notes = (await ntx('readonly', s => s.getAll())) || []; } catch(e){ notes = []; } }
/* notes ↔ memos: plain text from .txt/.md/.html (Notes exports too), and a best-guess memo for each note */
function noteText(raw, name){ let t = String(raw || '');
  if (/\.html?$/i.test(name || '') || /^\s*<(!doctype|html|div|p|body)/i.test(t)){ try { const d = new DOMParser().parseFromString(t.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d)>/gi, '\n'), 'text/html'); t = d.body ? d.body.textContent : t; } catch(e){} }
  return t.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim(); }
const nWords = t => new Set(String(t || '').toLowerCase().match(/[a-z\u00c0-\u024f']{4,}/g) || []);
function noteDate(n){ const a = AA.nameDate(n.title || ''); if (a) return a; const m = String(n.text || '').slice(0, 200).match(/\b(20\d\d|19\d\d)[-\/.](\d{1,2})[-\/.](\d{1,2})\b/); if (m){ const d = new Date(+m[1], +m[2] - 1, +m[3], 12).getTime(); if (d) return d; } return n.fileDate || 0; }
function noteMatch(n){ const nt = (n.title || '').toLowerCase().trim(), nd = noteDate(n), nw = nWords(n.text); let best = null;
  for (const m of memos){ let sc = 0; const why = [];
    const a = m.name.toLowerCase(), c = AA.cleanName(m.name).replace(/-/g, ' '), ntc = AA.cleanName(n.title || '').replace(/-/g, ' ');
    if (nt && (nt === a || (ntc.length > 3 && (ntc === c || c.includes(ntc) || ntc.includes(c) && c.length > 3)))){ sc += 3; why.push('same name'); }
    const rd = recDate(m); if (nd && rd){ const h = Math.abs(rd - nd) / 3.6e6; if (h < 0.5){ sc += 2.6; why.push('written within 30 minutes of it'); } else if (h < 3){ sc += 2 * (1 - h / 3); why.push(h < 1 ? 'same hour' : 'same afternoon'); } else if (h < 36){ sc += 0.5; why.push('same day'); } }
    const tx = txText(m); if (tx && nw.size){ const tw = nWords(tx); let k = 0; for (const w of nw) if (tw.has(w)) k++; const ov = k / Math.max(1, Math.min(nw.size, tw.size)); if (k >= 5 && ov >= .2){ sc += 3 * ov; why.push(Math.round(ov * 100) + '% of words heard in it'); } }
    if (sc > 0.9 && (!best || sc > best.score)) best = {m, score: Math.round(sc * 10) / 10, why: why.join(', ')}; }
  return best; }
async function attachNote(n, m){ m.lyrics = ((m.lyrics || '').trim() ? m.lyrics.trim() + '\n\n' : '') + (n.text || ''); m._s = null; await putMemo(strip(m)); await noteDel(n.id); notes = notes.filter(x => x !== n); }
function drawNotes(){
  const q = searchQ(), list = notes.filter(n => !q || (n.title + ' ' + n.text).toLowerCase().includes(q)).sort((a, b) => (b.edited || b.added) - (a.edited || a.added));
  $('#notes').innerHTML = list.length ? list.map(n => { const g = noteMatch(n); return `<button class="note" data-id="${escH(n.id)}"><b>${escH(n.title || 'Untitled note')}</b>${n.fileDate || noteDate(n) ? `<i class="n-d">${escH(AA.bookDate(noteDate(n)))}</i>` : ''}<span>${escH((n.text || '').slice(0, 300))}</span>${g ? `<em class="n-m">→ probably “${escH(dn(g.m))}” · ${escH(g.why)}</em>` : ''}</button>`; }).join('')
    : '<p class="fine" style="padding:8px">No notes yet. Import .txt lyric files with your memos, or tap + New note.</p>';
}
$('#notes').addEventListener('click', e => { const b = e.target.closest('.note'); if (b) openNote(notes.find(n => n.id === b.dataset.id)); });
function openNote(n){
  if (!n){ n = {id: 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title: 'New note', text: '', added: Date.now()}; notes.push(n); notePut(n); }
  noteCur = n; $('#noteTitle').value = n.title; $('#noteText').value = n.text || ''; { const g = noteMatch(n); $('#noteTo').value = g ? g.m.name : ''; $('#noteTo').title = g ? 'Best guess: ' + g.why : ''; }
  $('#noteSongs').innerHTML = memos.slice(0, 3000).map(m => `<option value="${escH(m.name)}"></option>`).join('');
  $('#noteSheet').hidden = false; document.body.style.overflow = 'hidden'; $('#noteText').focus();
}
function closeNote(){ $('#noteSheet').hidden = true; document.body.style.overflow = ''; noteCur = null; render(); }
$('#noteClose').addEventListener('click', closeNote);
$('#noteSheet').addEventListener('click', e => { if (e.target === $('#noteSheet')) closeNote(); });
let noteT = null; const noteSave = () => { if (!noteCur) return; noteCur.title = $('#noteTitle').value.trim() || 'Untitled note'; noteCur.text = $('#noteText').value; noteCur.edited = Date.now(); clearTimeout(noteT); const n = noteCur; noteT = setTimeout(() => notePut(n), 400); };
$('#noteTitle').addEventListener('input', noteSave); $('#noteText').addEventListener('input', noteSave);
$('#noteDel').addEventListener('click', async () => { if (!noteCur || !confirm('Delete this note?')) return; await noteDel(noteCur.id); notes = notes.filter(n => n !== noteCur); closeNote(); });
$('#noteAttach').addEventListener('click', async () => { if (!noteCur) return; const v = $('#noteTo').value.trim().toLowerCase(); const m = memos.find(x => x.name.toLowerCase() === v) || memos.find(x => x.name.toLowerCase().includes(v));
  if (!v || !m){ toast('Type the name of one of your songs.'); return; }
  m.lyrics = ((m.lyrics || '').trim() ? m.lyrics.trim() + '\n\n' : '') + (noteCur.text || ''); m._s = null; await putMemo(strip(m));
  await noteDel(noteCur.id); notes = notes.filter(n => n !== noteCur); toast(`Attached to “${m.name}”.`); closeNote(); });

/* ---------- menu ---------- */
function openMenu(){ $('#menuSheet').hidden = false; document.body.style.overflow = 'hidden'; showStorage(); loadLog(); $('#menuClose').focus(); }
function closeMenu(){ $('#menuSheet').hidden = true; document.body.style.overflow = ''; }
$('#menuOpen').addEventListener('click', openMenu); $('#menuClose').addEventListener('click', closeMenu);
$('#menuSheet').addEventListener('click', e => { if (e.target === $('#menuSheet')) closeMenu(); });
function setEdit(on){ editMode = on; if (!on) picked.clear(); $('#edit').textContent = on ? 'Done selecting' : 'Select songs'; render(); }
$('#edit').addEventListener('click', () => { setEdit(!editMode); closeMenu(); if (editMode) toast('Tap songs to select them. The deck plays just the selected ones.'); });
const drawSrc = () => { $('#srcMaster').setAttribute('aria-pressed', String(srcMode === 'master')); $('#srcRaw').setAttribute('aria-pressed', String(srcMode === 'orig')); };
const setSrc = v => { srcMode = v; try { localStorage.setItem('aa_src', v); } catch(e){} drawSrc(); if (P.current){ const m = P.current, was = !P.paused; P.stop(); if (was) P.play(m, shown); } render(); };
$('#srcMaster').addEventListener('click', () => setSrc('master')); $('#srcRaw').addEventListener('click', () => setSrc('orig')); drawSrc();
let logDone = false;
function loadLog(){ if (logDone) return; logDone = true; const ol = $('#buildLog');
  fetch('changelog.json?t=' + Date.now(), {cache:'no-store'}).then(r => r.json()).then(list => {
    ol.innerHTML = list.slice(0, 120).map(c => { const d = new Date(c.date); return `<li><time>${d.toLocaleDateString(undefined, {month:'short', day:'numeric'})} ${d.toLocaleTimeString(undefined, {hour:'numeric', minute:'2-digit'})}</time><span>${escH(c.msg)}</span></li>`; }).join(''); })
  .catch(() => { logDone = false; ol.innerHTML = '<li><time>—</time><span>Couldn’t load the log right now.</span></li>'; }); }
$('#hearShare').addEventListener('click', async () => { const url = new URL('gallery/', location.href).href;
  if (navigator.share){ try { await navigator.share({title: 'AUDIO ARCHIVER: public archive', url}); return; } catch(e){ if (e && e.name === 'AbortError') return; } }
  try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch(e){ prompt('Copy this link:', url); } });
function drawSys(){
  const nd = memos.filter(m => m.state === 'done').length, err = memos.filter(m => m.state === 'error').length, sec = memos.reduce((a, m) => a + lenOf(m), 0);
  $('#sys').textContent = memos.length ? `${memos.length.toLocaleString()} memos · ${Math.round(sec / 60).toLocaleString()} min${nd < memos.length - err ? ` · ${nd.toLocaleString()} polished` : ''}${storeTxt ? ' · ' + storeTxt : ''}` : 'no memos yet · everything stays on this device';
}

/* color themes: Original (default), Paper, Terminal */
const THEMES = [['original', 'Original', '#e1ad01'], ['paper', 'Paper', '#ebe4d1'], ['terminal', 'Terminal', '#0b0a07']];
function applyTheme(id, say){
  const t = THEMES.find(x => x[0] === id) || THEMES[0]; document.documentElement.dataset.theme = t[0];
  try { localStorage.setItem('aa_theme', t[0]); } catch(e){}
  const mt = document.querySelector('meta[name="theme-color"]'); if (mt) mt.content = t[2];
  const b = document.getElementById('themeBtn'); if (b){ b.textContent = '◐ ' + t[1]; b.title = 'Color theme: ' + t[1] + ' (tap for the next one)'; }
  readTheme(); if (typeof drawRows === 'function' && listEl) drawRows(true); if (typeof TP !== 'undefined' && TP) TP.theme();
  if (say) toast('Theme: ' + t[1]);
}
document.getElementById('themeBtn').addEventListener('click', () => { const cur = document.documentElement.dataset.theme || 'original'; const i = THEMES.findIndex(x => x[0] === cur); applyTheme(THEMES[(i + 1) % THEMES.length][0], true); });
applyTheme(document.documentElement.dataset.theme || 'original');

/* Titles switch: one tap renames everything on screen (display only) */
{ const sel = document.getElementById('titles'); sel.innerHTML = AA.TITLE_MODES.map(([v, l]) => `<option value="${v}">${l}</option>`).join(''); sel.value = tMode;
  sel.addEventListener('change', () => { tMode = sel.value; AA.setTitleMode(tMode); memos.forEach(m => m._s = null); render(); P.refreshTitle(); toast('Titles: ' + sel.options[sel.selectedIndex].text + ' (the real names are kept)'); }); }

/* archive room + THE TAPE in the app */
var tapeMode = false, chrono = [], TP = null;
function drawRoom(){ if (!memos.length){ $('#room').hidden = true; return; } $('#room').hidden = false; const all = memos.map(itOf); AAROOM.drawStats($('#stats'), all, shown.map(itOf)); AAROOM.drawHeat($('#heat'), all, RF);
  AAROOM.drawChips($('#chips'), shown.map(itOf), RF, {untaggedNote: n => `${n} not tagged yet`}); tagUi(); txUi(); drawDistill(); }
// distill → publish: filter down, pick, publish only those (picks are the same as "Select songs")
function drawDistill(){ const el = $('#distill'), done = shown.filter(m => m.state === 'done'), nf = done.filter(m => m.fav).length, np = memos.filter(m => picked.has(m.id) && m.state === 'done').length, onArc = done.filter(m => pubMap[m.id]).length;
  el.innerHTML = `<span class="ds-t">DISTILL → PUBLISH</span><span class="ds-s"><b>1</b><i class="ds-k">filter</i><em>${shown.length.toLocaleString()} in view</em></span>`
    + `<span class="ds-s"><b>2</b><i class="ds-k">pick</i><button data-d="all"${done.length ? '' : ' disabled'}>all in view (${done.length.toLocaleString()})</button><button data-d="fav"${nf ? '' : ' disabled'}>♥ in view (${nf})</button><button data-d="hand">by hand</button>${np ? '<button data-d="clr">clear</button>' : ''}</span>`
    + `<span class="ds-s"><b>3</b><button data-d="pub" class="ds-go"${np && !pubRunning ? '' : ' disabled'}>${pubRunning ? 'publishing…' : `publish ${np.toLocaleString()} picked`}</button><em>${onArc.toLocaleString()} in view already public</em></span>`; }
$('#distill').addEventListener('click', e => { const b = e.target.closest('button[data-d]'); if (!b) return; const d = b.dataset.d, done = shown.filter(m => m.state === 'done');
  if (d === 'all' || d === 'fav'){ if (!editMode){ editMode = true; $('#edit').textContent = 'Done selecting'; } picked.clear(); for (const m of done) if (d === 'all' || m.fav) picked.add(m.id); render(); toast(`${picked.size} picked. Publish them in step 3.`); }
  else if (d === 'hand'){ if (!editMode) setEdit(true); toast('Tick the songs you want, then publish in step 3.'); }
  else if (d === 'clr'){ picked.clear(); render(); }
  else if (d === 'pub') publishSongs(memos.filter(m => picked.has(m.id) && m.state === 'done')); });
function feedTape(){ if (!TP) return; const ok = new Set(shown.map(m => m.id)); chrono = memos.slice().sort((a, b) => recDate(a) - recDate(b));
  for (const m of chrono){ const t = m._tp || (m._tp = {key: m.id}); t.date = recDate(m); t.len = Math.max(0.5, lenOf(m)); t.peaks = m.wave ? tapePeaks(m) : null; t.tags = m.cls ? m.cls.tags : null; t.conf = m.cls ? m.cls.conf : null; t.title = dn(m); t.pass = ok.has(m.id) && m.state !== 'error' && AA.voiceOk({tags: m.cls ? m.cls.tags : null, kind: m.cls ? m.cls.kind : null}); }
  $('#tape').hidden = !memos.length; TP.setItems(chrono.map(m => m._tp)); }
function tapePeaks(m){ // the polished part of the waveform, as 0..99
  if (m._tpk && m._tpk.k === m.state + m.start) return m._tpk.v; const w = m.wave, n = w.length, a = m.state === 'done' && m.total ? Math.floor(m.start / m.total * n) : 0, b = m.state === 'done' && m.total ? Math.ceil(m.end / m.total * n) : n;
  let mx = 0; for (let i = a; i < b; i++) mx = Math.max(mx, w[i]); const v = []; for (let i = a; i < b; i++) v.push(Math.round(w[i] / (mx || 1) * 99)); m._tpk = {k: m.state + m.start, v}; return v; }
$('#chips').addEventListener('click', e => { if (e.target.closest('#tagBtn')) return; if (AAROOM.chipClick(e, RF)){ AAROOM.saveFilter('aa_app_filter', RF); render(); } });
$('#heat').addEventListener('click', e => { if (AAROOM.heatClick(e, RF)){ AAROOM.saveFilter('aa_app_filter', RF); render(); } });
{ const set = o => { $('#roomBody').hidden = !o; $('#roomT').textContent = 'Archive room ' + (o ? '▴' : '▾'); try { localStorage.setItem('aa_room', o ? 1 : 0); } catch(e){} };
  let o = matchMedia('(min-width:761px)').matches; try { const v = localStorage.getItem('aa_room'); if (v != null) o = v === '1'; } catch(e){} set(o); $('#roomT').addEventListener('click', () => set($('#roomBody').hidden)); }
TP = AATAPE.create({host: $('#tape'),
  onSeek: (it, off, play) => { const m = memoById.get(it.key); if (!m) return; tapeMode = true; if (play || !player.paused) P.play(m, chrono.filter(x => x._tp.pass), off); },
  onScrub: it => { if (it) scrubRow(it.key); },
  now: () => P.currentKey ? {key: P.currentKey, frac: P.isRev() ? 1 - P.frac() : P.frac()} : null, hits: () => appHits });
var appHits = null;
let scrubT = 0; function scrubRow(id){ const now = performance.now(); if (now - scrubT < 120) return; scrubT = now; const i = shown.findIndex(x => x.id === id); if (i < 0) return;
  const hdr = document.querySelector('.top').offsetHeight, y = listEl.getBoundingClientRect().top + scrollY + i * rowH - hdr - 40; window.scrollTo({top: Math.max(0, y)}); setTimeout(() => { drawRows(true); const r = listEl.querySelector(`.row[data-id="${CSS.escape(id)}"]`); if (r) r.classList.add('flash'); }, 30); }


/* ---------- auto-tags: what each memo sounds like (YAMNet, on this device, lazy) ---------- */
const TAG_DB = 'aa-tags';
let tagDb = null, tagRun = null, tagState = {done: 0, total: 0, on: false};
const tagOpen = () => tagDb || (tagDb = new Promise((res, rej) => { const r = indexedDB.open(TAG_DB, 1); r.onupgradeneeded = () => r.result.createObjectStore('f'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
async function tagGetAll(){ const d = await tagOpen(); return new Promise(res => { const out = new Map(), tx = d.transaction('f'), st = tx.objectStore('f'), c = st.openCursor(); c.onsuccess = () => { const cu = c.result; if (cu){ out.set(cu.key, cu.value); cu.continue(); } else res(out); }; c.onerror = () => res(out); }); }
async function tagPut(id, v){ const d = await tagOpen(); return new Promise(res => { const tx = d.transaction('f', 'readwrite'); tx.objectStore('f').put(v, id); tx.oncomplete = res; tx.onerror = res; }); }
const lenOfM = m => m.state === 'done' ? (m.end - m.start) : (m.total || 0);
function applyCls(m, v){ m.cls = v && v.f ? AAROOM.classify(v.f, lenOfM(m), m.name) : null; m._it = null; }
async function loadTags(){ try { const all = await tagGetAll(); for (const m of memos){ const v = all.get(m.id); if (v) applyCls(m, v); } } catch(e){} }
const itOf = m => m._it || (m._it = {tags: m.cls ? m.cls.tags : null, kind: m.cls ? m.cls.kind : null, date: recDate(m), len: lenOfM(m), title: m.name});
/* model, loaded once and only when tagging starts */
let yam = null;
async function loadYam(){
  if (yam) return yam;
  if (!window.tf) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'vendor/tf.min.js'; s.onload = ok; s.onerror = () => no(new Error('tf')); document.head.appendChild(s); });
  const [model, labels] = await Promise.all([tf.loadGraphModel('vendor/yamnet/model.json'), fetch('vendor/yamnet/labels.txt').then(r => r.text())]);
  const LAB = labels.split('\n').map(x => x.trim()), ix = names => names.map(n => LAB.indexOf(n)).filter(i => i >= 0);
  const G = { speech: ix(['Speech','Conversation','Narration, monologue','Child speech, kid speaking']), singing: ix(['Singing','Choir','Male singing','Female singing','Child singing','Rapping','Chant']),
    piano: ix(['Piano','Electric piano','Keyboard (musical)']), guitar: ix(['Guitar','Acoustic guitar','Electric guitar','Bass guitar','Strum','Plucked string instrument','Steel guitar, slide guitar','Tapping (guitar technique)']),
    drums: ix(['Drum','Drum kit','Drum machine','Snare drum','Bass drum','Percussion','Hi-hat','Cymbal','Drum roll']), humming: ix(['Humming','Whistling']), beatbox: ix(['Beatboxing']), synth: ix(['Synthesizer']) };
  const MUSIC = LAB.indexOf('Music'), SIL = LAB.indexOf('Silence'), VM = new Set([].concat(...Object.values(G), [MUSIC, SIL, LAB.indexOf('Musical instrument')]));
  LAB.forEach((l, i) => { if (/music|song/i.test(l)) VM.add(i); });
  return (yam = {model, G, MUSIC, SIL, VM});
}
async function featuresOf(m){
  const Y = await loadYam();
  let b = m.state === 'done' ? await getBlob(m.id + ':master') : null; if (!b) b = await getBlob(m.id + ':orig'); if (!b) throw new Error('no audio');
  const ab = await b.arrayBuffer(), AC = window.AudioContext || window.webkitAudioContext, ac = new AC();
  const buf = await new Promise((ok, no) => { const r = ac.decodeAudioData(ab, ok, no); if (r && r.then) r.then(ok, no); }); ac.close && ac.close();
  const n16 = Math.max(15600, Math.ceil(buf.duration * 16000)), oc = new OfflineAudioContext(1, n16, 16000), src = oc.createBufferSource(); src.buffer = buf; src.connect(oc.destination); src.start();
  const x = (await oc.startRendering()).getChannelData(0), N = 15600, nf = Math.floor(x.length / N); if (!nf) return {silence: 1};
  const K = Math.min(nf, 60), rows = [], rms = [];
  for (let k = 0; k < K; k++){ const i = Math.floor(k * (nf - 1) / Math.max(1, K - 1)), fr = x.subarray(i * N, (i + 1) * N); let e = 0; for (let j = 0; j < N; j += 4) e += fr[j] * fr[j]; rms.push(Math.sqrt(e / (N / 4)));
    const out = tf.tidy(() => { const r = Y.model.execute(tf.tensor1d(fr)); const sc = Array.isArray(r) ? r[0] : r; return sc.mean(0).dataSync().slice(); }); rows.push(out);
    if (k % 8 === 7) await new Promise(r => setTimeout(r, 0)); }
  const f = {}, frac = fn => rows.reduce((a, s, i) => a + (fn(s, i) ? 1 : 0), 0) / rows.length;
  const top5 = s => { const ix = Array.from(s.keys()).sort((a, b) => s[b] - s[a]).slice(0, 5); return new Set(ix); };
  const tops = rows.map(top5), argmax = rows.map(s => { let b = 0; for (let i = 1; i < s.length; i++) if (s[i] > s[b]) b = i; return b; });
  for (const g in Y.G){ const ii = Y.G[g]; f[g] = frac((s, i) => ii.some(k => tops[i].has(k)) && Math.max(...ii.map(k => s[k])) > 0.05); }
  f.music = frac(s => s[Y.MUSIC] > .4);
  const quiet = rows.map((s, i) => rms[i] < 0.003 || s[Y.SIL] > .5); f.silence = quiet.filter(Boolean).length / rows.length;
  f.ambient = frac((s, i) => !Y.VM.has(argmax[i]) && !quiet[i]);
  for (const k in f) f[k] = Math.round(f[k] * 1000) / 1000;
  return f;
}
function tagUi(){ const b = document.getElementById('tagBtn'); if (!b) return; const left = memos.filter(m => !m.cls && m.state !== 'error').length;
  b.hidden = !left && !tagState.on; b.textContent = tagState.on ? `tagging sounds ${tagState.done}/${tagState.total} · pause` : `⚙ auto-tag ${left} memo${left === 1 ? '' : 's'} (16 MB model, once)`; }
async function runTags(){
  if (tagRun) return; tagState.on = true; try { localStorage.setItem('aa_autotag', '1'); } catch(e){}
  tagRun = (async () => {
    const todo = memos.filter(m => !m.cls && m.state !== 'error'); tagState.total = todo.length; tagState.done = 0; tagUi();
    try { await loadYam(); } catch(e){ toast('Couldn’t load the sound tagger. Check your connection and try again.'); tagState.on = false; tagRun = null; tagUi(); return; }
    for (const m of todo){ if (!tagState.on) break; if (polishingNow === m){ await new Promise(r => setTimeout(r, 1500)); }
      try { const f = await featuresOf(m); const v = {f, v: 1, at: Date.now()}; await tagPut(m.id, v); applyCls(m, v); } catch(e){ applyCls(m, {f: {silence: 0}}); }
      tagState.done++; tagUi(); scheduleRender(); await new Promise(r => setTimeout(r, document.hidden ? 50 : 20)); }
    tagState.on = false; tagRun = null; tagUi(); render();
  })();
}
document.addEventListener('click', e => { if (e.target.closest('#tagBtn')){ if (tagState.on){ tagState.on = false; tagUi(); } else runTags(); } });

/* ---------- transcripts on this device (off until you turn them on; Whisper runs in a worker) ---------- */
const TXDB = 'aa-tx', BUILD_V = '202612091611';
let txDb = null, txRun = null, txState = {done: 0, total: 0, on: false, load: ''}; const txCache = new Map();
const txOpen = () => txDb || (txDb = new Promise((res, rej) => { const r = indexedDB.open(TXDB, 1); r.onupgradeneeded = () => r.result.createObjectStore('t'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
async function txGetAll(){ const d = await txOpen(); return new Promise(res => { const out = new Map(), c = d.transaction('t').objectStore('t').openCursor(); c.onsuccess = () => { const cu = c.result; if (cu){ out.set(cu.key, cu.value); cu.continue(); } else res(out); }; c.onerror = () => res(out); }); }
async function txPut(id, v){ const d = await txOpen(); return new Promise(res => { const t = d.transaction('t', 'readwrite'); t.objectStore('t').put(v, id); t.oncomplete = res; t.onerror = res; }); }
async function loadTx(){ try { const all = await txGetAll(); for (const [k, v] of all) txCache.set(k, v); for (const m of memos) if (txCache.has(m.id)){ m._s = null; } } catch(e){} }
const txText = m => { const t = txCache.get(m.id); return t && t.speech ? t.text : ''; };
// words → court-record lines: break on sentence ends, long pauses, or every ~14 words
function txFromWords(chunks){ const segs = []; let cur = null;
  for (const c of chunks){ const w = (c.text || '').trim(); if (!w) continue; const [s, e] = c.timestamp || [0, 0]; const st = +s || 0, en = e == null ? st + 0.3 : +e;
    if (!cur || st - cur.e > 1.2 || cur.w.length >= 14 || /[.?!]$/.test(cur.w[cur.w.length - 1][2])){ cur = {s: Math.round(st * 10) / 10, e: en, t: '', w: []}; segs.push(cur); }
    cur.w.push([Math.round(st * 100) / 100, Math.round((en - st) * 100) / 100, w]); cur.e = Math.round(en * 10) / 10; }
  for (const s of segs) s.t = s.w.map(w => w[2]).join(' ');
  const bad = /^(thank you\.?|thanks for watching!?|you|\.+|♪+|\[.*\]|\(.*\))$/i, good = segs.filter(s => !bad.test(s.t.trim()));
  const words = good.reduce((a, s) => a + s.w.length, 0), speech = words >= 4;
  return {model: 'whisper-base (this device)', speech, words: speech ? words : 0, lang: null, text: speech ? good.map(s => s.t).join(' ') : '', segs: speech ? good : []}; }
let txWorker = null, txWait = new Map();
function txW(){ if (txWorker) return txWorker; txWorker = new Worker('aa-whisper.js?v=' + BUILD_V, {type: 'module'});
  txWorker.onmessage = e => { const d = e.data; if (d.type === 'load'){ txState.load = `loading speech model ${Math.round(d.loaded / 1e6)}/${Math.round(d.total / 1e6)} MB`; txUi(); return; }
    const w = txWait.get(d.id); if (!w) return; txWait.delete(d.id); txState.load = ''; d.type === 'done' ? w.ok(d) : w.no(new Error(d.error)); };
  txWorker.onerror = e => { for (const w of txWait.values()) w.no(new Error('worker')); txWait.clear(); txWorker = null; };
  return txWorker; }
async function pcm16(m){ let b = m.state === 'done' ? await getBlob(m.id + ':master') : null; if (!b) b = await getBlob(m.id + ':orig'); if (!b) throw new Error('no audio');
  const ab = await b.arrayBuffer(), AC = window.AudioContext || window.webkitAudioContext, ac = new AC();
  const buf = await new Promise((ok, no) => { const r = ac.decodeAudioData(ab, ok, no); if (r && r.then) r.then(ok, no); }); ac.close && ac.close();
  const n = Math.max(1600, Math.ceil(buf.duration * 16000)), oc = new OfflineAudioContext(1, n, 16000), src = oc.createBufferSource(); src.buffer = buf; src.connect(oc.destination); src.start();
  return (await oc.startRendering()).getChannelData(0); }
async function transcribe(m){ const pcm = await pcm16(m), id = m.id + ':' + Date.now();
  const r = await new Promise((ok, no) => { txWait.set(id, {ok, no}); txW().postMessage({id, pcm}, [pcm.buffer]); });
  const t = txFromWords(r.chunks); t.id = m.id; t.at = Date.now(); return t; }
// only memos that might have words in them (skip ones the sound tagger heard as pure instrument/silence)
const txWorth = m => m.state === 'done' && !txCache.has(m.id) && (!m.cls || m.cls.tags.includes('speech') || m.cls.tags.includes('singing') || (m.cls.conf && ((m.cls.conf.speech || 0) > .05 || (m.cls.conf.singing || 0) > .03)));
function txUi(){ const b = document.getElementById('txBtn'); if (!b) return; const left = memos.filter(txWorth).length, have = [...txCache.values()].filter(t => t.speech).length;
  b.hidden = !memos.length; b.textContent = txState.on ? `${txState.load || `transcribing ${txState.done}/${txState.total}`} · pause` : left ? `¶ transcribe all (${left.toLocaleString()} · 55 MB model, once, on this device)` : `¶ ${have.toLocaleString()} transcripts`; b.disabled = !txState.on && !left; }
async function runTx(){
  if (txRun) return; txState.on = true; try { localStorage.setItem('aa_tx_on', '1'); } catch(e){}
  txRun = (async () => { const todo = memos.filter(txWorth).sort((a, b) => recDate(b) - recDate(a)); txState.total = todo.length; txState.done = 0; txUi();
    for (const m of todo){ if (!txState.on) break; if (polishingNow === m) await new Promise(r => setTimeout(r, 1500));
      try { const t = await transcribe(m); await txPut(m.id, t); txCache.set(m.id, t); m._s = null; if (P.currentKey === m.id) syncDock(true); }
      catch(e){ if (!txCache.size && txState.done === 0){ toast('Couldn’t load the speech model. Check your connection and try again.'); break; } }
      txState.done++; txUi(); scheduleRender(); }
    txState.on = false; txState.load = ''; txRun = null; txUi(); render(); })(); }
document.addEventListener('click', e => { if (e.target.closest('#txBtn')){ if (txState.on){ txState.on = false; try { localStorage.setItem('aa_tx_on', '0'); } catch(e){} txUi(); } else runTx(); } });
// the court-record dock follows whatever is playing
const DK = AATX.dock({ now: () => P.currentKey ? {key: P.currentKey, t: P.posSec()} : null,
  onSeek: (k, t) => { if (P.currentKey === k && P.seekSec(t)) return; const m = memoById.get(k); if (m){ tapeMode = false; P.play(m, shown, t); } },
  follow: () => syncDock(true) });
function syncDock(force, open){ const k = P.currentKey; if (!k || (DK.closed() && !force)) return; if (k === DK.key() && !force) return;
  const t = txCache.get(k), m = memoById.get(k); if (!t || !t.speech){ if (!force) DK.hide(); else if (m) toast(t ? 'No words heard in this one.' : 'Not transcribed yet. Use “transcribe all” in the archive room.'); return; }
  DK.show(k, m ? dn(m) + ' · ' + AA.bookDate(recDate(m)) : '', t, {open}); DK.setQuery(searchQ()); }

/* ---------- downloads with the deck's speed / pitch / reverse baked in ---------- */
const fxNow = () => { const s = P.settings; return {rev: s.rev, speed: s.speed, pitch: s.pitch, hold: s.hold}; };
const fxActive = f => f.rev || f.speed !== 1 || f.pitch !== 0;
const fxLabel = f => [f.rev ? 'reverse' : '', f.speed !== 1 ? (+f.speed) + 'x' + (f.hold ? '' : ' tape') : '', f.pitch ? (f.pitch > 0 ? '+' : '') + f.pitch : ''].filter(Boolean).join(', ');
async function masterFloats(blob){   // polished master -> float samples at its own rate (no resampling)
  const u = new Uint8Array(await blob.arrayBuffer()), w = wavInfo(u);
  if (w && w.bits === 24 && w.ch >= 1 && w.ch <= 2){
    const n = Math.floor(w.dataLen / (3 * w.ch)), L = new Float32Array(n), R = w.ch === 2 ? new Float32Array(n) : null; let o = w.dataOff;
    const rd = () => { let v = u[o] | (u[o+1] << 8) | (u[o+2] << 16); if (v & 0x800000) v -= 0x1000000; o += 3; return v / 8388608; };
    for (let i = 0; i < n; i++){ L[i] = rd(); if (R) R[i] = rd(); }
    const dv = new DataView(u.buffer); let rate = SR; try { let q = 12; while (q + 8 <= u.length){ const id = String.fromCharCode(u[q],u[q+1],u[q+2],u[q+3]), len = dv.getUint32(q+4, true); if (id === 'fmt '){ rate = dv.getUint32(q+12, true); break; } q += 8 + len + (len & 1); } } catch(e){}
    let same = !!R; if (R) for (let i = 0; i < n; i += 997) if (L[i] !== R[i]){ same = false; break; }
    return {L, R: same ? null : R, rate};
  }
  const AC = window.OfflineAudioContext || window.webkitOfflineAudioContext, ctx = new AC(1, 2, SR);
  const buf = await new Promise((ok, no) => { const r = ctx.decodeAudioData(u.buffer.slice(0), ok, no); if (r && r.then) r.then(ok, no); });
  return {L: buf.getChannelData(0), R: buf.numberOfChannels > 1 ? buf.getChannelData(1) : null, rate: buf.sampleRate};
}
function wav24(L, R, sr){   // stereo 24-bit, same format as the normal download (mono is written to both sides)
  const n = L.length, bytes = n * 6, out = new Uint8Array(44 + bytes), v = new DataView(out.buffer);
  const w = (o, t) => { for (let i = 0; i < t.length; i++) out[o+i] = t.charCodeAt(i); };
  w(0,'RIFF'); v.setUint32(4, 36 + bytes, true); w(8,'WAVE'); w(12,'fmt '); v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,2,true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 6, true); v.setUint16(32, 6, true); v.setUint16(34, 24, true); w(36,'data'); v.setUint32(40, bytes, true);
  const put = (o, x) => { let q = Math.round(Math.max(-1, Math.min(1, x || 0)) * 8388607); if (q < 0) q += 0x1000000; out[o] = q & 255; out[o+1] = (q >> 8) & 255; out[o+2] = (q >> 16) & 255; };
  for (let i = 0, o = 44; i < n; i++, o += 6){ put(o, L[i]); put(o + 3, R ? R[i] : L[i]); }
  return new Blob([out], {type:'audio/wav'});
}
async function songFile(m, prog){   // -> {blob, name}: exactly the plain download when the deck has no speed / pitch / reverse
  const master = await getBlob(m.id + ':master'); if (!master) return {blob: null, name: ''};
  const f = fxNow();
  if (!fxActive(f)) return {blob: await stereoWav(master), name: safe(m.name) + ' (polished).wav'};
  let {L, R, rate} = await masterFloats(master);
  if (f.rev){ L = L.slice().reverse(); if (R) R = R.slice().reverse(); }
  if (f.hold){ if (f.speed !== 1 || f.pitch) [L, R] = await AA.stProcess(L, R, f.speed, f.pitch, prog); }
  else { if (f.pitch) [L, R] = await AA.stProcess(L, R, 1, f.pitch, prog); rate = Math.round(rate * f.speed); }   // tape speed: same samples, played faster or slower
  return {blob: wav24(L, R, rate), name: safe(m.name) + ` (${fxLabel(f)}).wav`};
}
async function downloadSong(m, btn){
  if (btn){ if (btn.classList.contains('busy')) return; btn.classList.add('busy'); btn.disabled = true; }
  try {
    const f = fxNow(), say = pc => setStatus(`Baking ${fxLabel(f)} into “${m.name}”… ${Math.round(pc * 100)}%`);
    if (fxActive(f)) say(0);
    const {blob, name} = await songFile(m, say);
    await saveFile(blob, name);
  } catch(e){ setStatus('Couldn’t make that download: ' + (e && e.message || e)); }
  finally { if (btn){ btn.classList.remove('busy'); btn.disabled = false; } }
}

/* ---------- delete / fix names ---------- */
async function deleteBroken(){
  const ids = memos.filter(m => m.state==='error').map(m => m.id); if (!ids.length) return;
  if (!confirm(`Delete ${ids.length} song${ids.length>1?'s':''} that couldn’t be read as audio?`)) return;
  for (const id of ids){ P.forget(id); try { await delMemo(id); } catch(e){} picked.delete(id); }
  const gone = new Set(ids); memos = memos.filter(x => !gone.has(x.id)); render(); setStatus(`Deleted ${ids.length} broken song${ids.length>1?'s':''}.`);
}
async function deletePicked(){
  const ids = [...picked].filter(id => memoById.has(id)); if (!ids.length) return;
  if (!confirm(`Delete ${ids.length} song${ids.length>1?'s':''}? This removes the raw and polished versions and can’t be undone.`)) return;
  for (const id of ids){ P.forget(id); try { await delMemo(id); } catch(e){} picked.delete(id); }
  const gone = new Set(ids); memos = memos.filter(x => !gone.has(x.id)); render(); setStatus(`Deleted ${ids.length} song${ids.length>1?'s':''}.`);
}
const nameIsAuto = m => m.autoName === false ? false : m.autoName === true ? true : RAW_MEMO.test(m.name);
async function fixNames(force){
  let n = 0;
  for (const m of memos){
    if (!force && m.namesChecked) continue;
    if (!nameIsAuto(m)){ if (!m.namesChecked){ m.namesChecked = 1; putMemo(strip(m)); } continue; }
    if (!m.srcName) m.srcName = m.name;
    let ab = null; try { const b = await getBlob(m.id+':orig'); if (b) ab = await b.arrayBuffer(); } catch(e){}
    const name = autoTitle(ab, baseName(m.srcName), m.created);
    m.namesChecked = 1; m.autoName = true;
    if (name && name !== m.name && nameIsAuto(m)){ m.name = name; m._s = null; n++; }
    await putMemo(strip(m));
  }
  return n;
}
const strip = m => { const {_cv, _rand, _home, _s, cls, _it, _tp, ...rest} = m; if (_rand) rest.knobs = {...KNOB0, ..._home}; return rest; };   // dice values are never saved
$('#delBroken').addEventListener('click', () => { closeMenu(); deleteBroken(); });
$('#fixNames').addEventListener('click', async () => { const b = $('#fixNames'); b.disabled = true; setStatus('Reading song titles…');
  const before = new Map(memos.map(m => [m.id, [m.name, m.autoName]]));
  const n = await fixNames(true); b.disabled = false; render(); setStatus(n ? `Renamed ${n} song${n>1?'s':''}. Names you typed yourself were left alone.` : 'All names already look good.');
  if (n) showUndo(`Renamed ${n} song${n>1?'s':''}.`, async () => { for (const m of memos){ const o = before.get(m.id); if (o && m.name !== o[0]){ m.name = o[0]; m.autoName = o[1]; m._s = null; await putMemo(strip(m)); } } render(); }); });
$('#dlAll').addEventListener('click', async () => { closeMenu();
  const done = memos.filter(m=>m.state==='done'); const entries=[]; const used=new Set(), f = fxNow();
  for (let i = 0; i < done.length; i++){ const m = done[i]; setStatus(`Getting song ${i+1} of ${done.length} ready${fxActive(f) ? ' (baking ' + fxLabel(f) + ')' : ''}…`);
    const {blob, name} = await songFile(m, pc => setStatus(`Getting song ${i+1} of ${done.length} ready (baking ${Math.round(pc*100)}%)…`)); if (!blob) continue;
    let nm = name, k = 2; while (used.has(nm)) nm = name.replace(/\)\.wav$/, ` ${k++}).wav`); used.add(nm); entries.push({name:nm, blob}); }
  saveZip(entries, 'AUDIO ARCHIVER songs.zip');
});

/* ---------- import: thousands of files, with progress; polishing runs one at a time in the background ---------- */
async function fingerprint(ab){
  try { const h = await crypto.subtle.digest('SHA-256', ab); return [...new Uint8Array(h)].map(x=>x.toString(16).padStart(2,'0')).join(''); }
  catch(e){ const u = new Uint8Array(ab); let h = 2166136261; const step = Math.max(1, Math.floor(u.length/65536));
    for (let i=0;i<u.length;i+=step){ h ^= u[i]; h = Math.imul(h, 16777619) >>> 0; } return 'f'+u.length+'-'+h; }
}
const AUDIO_EXT = /\.(m4a|qta|wav|mp3|aif|aiff|aifc|caf|aac|mp4|mov|ogg|oga|opus|flac|webm|3gp|amr|wma)$/i;
const NOTE_EXT = /\.(txt|text|md|markdown|lrc|html?)$/i;
const isNoteFile = f => !!f && (NOTE_EXT.test(f.name || '') || (f.type === 'text/plain' && !AUDIO_EXT.test(f.name || ''))) && f.size < 2e6;
const isAudioFile = f => !!f && !isNoteFile(f) && (/^(audio\/|video\/(mp4|quicktime))/.test(f.type || '') || AUDIO_EXT.test(f.name || '') || (!f.type && !/\./.test(f.name || '') && f.size > 0));
let imp = null;   // {total, done} while importing
function drawProg(){
  const el = $('#prog'), nq = queue.length + (polishingNow ? 1 : 0);
  if (!imp && !nq){ el.hidden = true; return; }
  el.hidden = false; let f = 0, t = '';
  if (imp){ f = imp.done / Math.max(1, imp.total); t = `IMPORT ${imp.done.toLocaleString()}/${imp.total.toLocaleString()}`; }
  else { const tot = memos.filter(m => m.state !== 'error').length, done = memos.filter(m => m.state === 'done').length; f = done / Math.max(1, tot);
    t = `POLISH ${done.toLocaleString()}/${tot.toLocaleString()}${polishingNow ? ` · ${polishingNow.name} · ${(polishingNow.step || '').toLowerCase()}` : ''}${document.hidden ? ' · paused while hidden' : ''}`; }
  $('#progBar').style.width = (f * 100).toFixed(1) + '%'; $('#progTxt').textContent = t;
}
async function addFiles(files){
  if (!files.length){ setBanner('No files came through that time. Try Import and pick the files, or drop the folder again.'); return; }
  const total = files.length, noteFiles = files.filter(isNoteFile), notAudio = files.filter(f => !isAudioFile(f) && !isNoteFile(f)); files = files.filter(isAudioFile); let unreadable = 0;
  if (!memMode) $('#banner').hidden = true;
  const known = new Map(memos.filter(m=>m.hash).map(m => [m.hash, m]));
  const dupes = []; let added = 0, refilled = 0;
  imp = {total: files.length + noteFiles.length, done: 0}; drawProg();
  for (const f of files){
    imp.done++; if (imp.done % 4 === 0) drawProg();
    let ab; try { ab = await f.arrayBuffer(); } catch(e){ unreadable++; continue; }
    const hash = await fingerprint(ab);
    if (known.has(hash)){ const old = known.get(hash);
      if (old.state === 'error' && !queue.some(([x]) => x === old)){   // audio was missing or it failed: fill it in, keep its name, bucket and votes
        let stored = false; try { stored = await putBlob(old.id+':orig', f); } catch(e){}
        if (!stored) old._volatile = true;
        old.state = 'queued'; delete old.error; delete old.missing; delete old.step; queue.push([old, f]); refilled++;
        try { await putMemo(strip(old)); } catch(e){} scheduleRender(); continue; }
      dupes.push(`${f.name} (same as ${old.name})`); continue; }
    const m = { id: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now())+Math.random()), name: baseName(f.name), srcName: f.name, autoName: true,
                added: Date.now(), state:'queued', step:'Waiting', hash, dateChecked: 1 };
    known.set(hash, m);
    try { const r = recordedAt(ab); if (r){ m.created = r.ms; m.createdSrc = 'file'; } else { m.created = f.lastModified || m.added; m.createdSrc = 'timestamp'; } }
    catch(e){ m.created = f.lastModified || m.added; m.createdSrc = 'timestamp'; }
    m.name = autoTitle(ab, baseName(f.name), m.created); m.namesChecked = 1;
    memos.push(m); queue.push([m,f]); added++; scheduleRender();
    try { if (!(await putBlob(m.id+':orig', f))) m._volatile = true; await putMemo(strip(m)); } catch(e){ setStatus('Couldn’t store ' + f.name + ': ' + (e && e.message || e)); }
    if (added === 1) run();   // start polishing while the rest come in
  }
  let attached = 0, freeNotes = 0;
  if (noteFiles.length){
    const byBase = new Map(); for (const m of memos){ byBase.set(baseName(m.srcName || '').toLowerCase(), m); if (!byBase.has(m.name.toLowerCase())) byBase.set(m.name.toLowerCase(), m); }
    for (const f of noteFiles){ imp.done++; let text = ''; try { text = noteText(await f.text(), f.name); } catch(e){ unreadable++; continue; } if (!text) continue;
      const b = baseName(f.name).toLowerCase(), m = byBase.get(b);
      if (m){ if (!(m.lyrics || '').includes(text)){ m.lyrics = ((m.lyrics || '').trim() ? m.lyrics.trim() + '\n\n' : '') + text; m._s = null; try { await putMemo(strip(m)); } catch(e){} } attached++; }
      else { const n = {id: 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title: baseName(f.name), text, added: Date.now(), srcName: f.name, fileDate: f.lastModified || 0}; notes.push(n); await notePut(n); freeNotes++; } }
  }
  imp = null;
  if (added){ syncBk(); bk.active = 'all'; saveBk(); sortMode = 'added'; $('#sort').value = 'added'; try { localStorage.setItem('lak-sort', sortMode); } catch(e){} if ($('#search').value) $('#search').value = ''; }
  render(); drawProg(); run();
  const pl = (n, w) => `${n.toLocaleString()} ${w}${n===1?'':'s'}`;
  const parts = [`added ${pl(added, 'new memo')}`];
  if (refilled) parts.push(`filled in the missing audio for ${refilled}`);
  if (attached) parts.push(`attached ${pl(attached, 'note')} to memos`);
  if (freeNotes) parts.push(`saved ${pl(freeNotes, 'note')} in Notes`);
  if (dupes.length) parts.push(`skipped ${pl(dupes.length, 'duplicate')} (already in your library${dupes.length<=3 ? ': '+dupes.join(', ') : ', e.g. '+dupes.slice(0,2).join(', ')})`);
  if (notAudio.length) parts.push(`skipped ${notAudio.length} that ${notAudio.length===1?'isn’t':'aren’t'} audio or text`);
  if (unreadable) parts.push(`couldn’t open ${unreadable}`);
  setBanner(`${pl(total, 'file')} in: ` + parts.join(', ') + '.' + (added ? ' You can play them now; polishing runs in the background.' : ''));
}
const WATCHDOG_MS = +window.__vmmWatchdogMs || 180000;   // one song may take at most ~3 minutes of on-screen time to polish
let pausedHidden = false;
function withWatchdog(p){
  p.catch(() => {});
  return new Promise((res, rej) => { let seen = 0, last = Date.now();
    const iv = setInterval(() => { const now = Date.now(); if (!document.hidden) seen += now - last; last = now;
      if (seen > WATCHDOG_MS){ clearInterval(iv); const e = new Error('timeout'); e.timeout = true; rej(e); } }, 1000);
    p.then(v => { clearInterval(iv); res(v); }, e => { clearInterval(iv); rej(e); }); });
}
async function run(){
  if (busy) return; busy = true;
  try {
    while (queue.length){
      let [m,f] = queue.shift(); polishingNow = m;
      if (!f){ try { f = await getBlob(m.id+':orig'); } catch(e){} if (!f){ polishingNow = null; m.state = 'error'; m.missing = true; m.error = 'Audio missing. Import the file again to fill it in.'; delete m.step; try { await putMemo(strip(m)); } catch(e){} continue; } } m.step = m.step && m.step !== 'Waiting' ? m.step : 'Starting';
      drawProg(); scheduleRender();
      try{
        const k = {...KNOB0, ...((m._rand ? m._home : m.knobs) || {})};   // a dice preview is never baked unless you tap Keep it
        const r = await withWatchdog(master(f, s => { m.step = s; drawProg(); }, k));
        await putBlob(m.id+':master', r.blob);
        const wasPlaying = P.currentKey === m.id;
        Object.assign(m, {state:'done', start:r.start, end:r.end, total:r.total, lufs:r.lufs, wave:r.wave, baked:k, mono:true});
        if (wasPlaying && whichOf(m) === 'master'){ /* keep playing the raw copy until the song ends */ }
        delete m.step; delete m.missing;
      } catch(e){ m.state='error'; delete m.step;
        m.error = e && e.timeout ? 'Took over 3 minutes to polish, so it was skipped. Export it again as m4a or wav and import it again.'
          : /\.qta$/i.test((f && f.name) || '') ? 'This browser can’t read .qta files. In Voice Memos, share the memo and choose Save to Files (it saves as .m4a), then import that.'
          : 'Couldn’t read this file as audio (' + (String((f && f.name) || 'audio').split('.').pop()) + '). Export it as m4a, wav, or mp3 and import it again.'; }
      polishingNow = null;
      try { await putMemo(strip(m)); } catch(e){}
      scheduleRender(); if (sheetM === m) drawSheet();
    }
  } finally { busy = false; polishingNow = null; }
  drawProg(); render(); showStorage(); shrinkOld();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden){ if (busy || queue.length){ pausedHidden = true; drawProg(); } return; }
  if (pausedHidden){ pausedHidden = false; drawProg(); }
  if (queue.length && !busy) run();
});
const fileIn = $('#file'), folderIn = $('#folder');
fileIn.addEventListener('change', () => { addFiles([...fileIn.files]); fileIn.value=''; });
folderIn.addEventListener('change', () => { addFiles([...folderIn.files]); folderIn.value=''; });
if ('webkitdirectory' in folderIn && !isIOS){ $('#folderBtn').hidden = false; $('#folderBtn2').hidden = false; }
function filesFromDrop(dt){   // plain files, or whole folders (walked inside, subfolders too)
  const entries = [...(dt.items || [])].filter(i => i.kind === 'file').map(i => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  const plain = [...(dt.files || [])];
  if (!entries.some(en => en.isDirectory)) return Promise.resolve(plain);
  const out = [], readAll = r => new Promise(res => { const all = []; const step = () => r.readEntries(b => { if (!b.length) res(all); else { all.push(...b); step(); } }, () => res(all)); step(); });
  const walk = async en => { if (en.isFile){ try { out.push(await new Promise((res, rej) => en.file(res, rej))); } catch(e){} }
    else if (en.isDirectory){ for (const c of await readAll(en.createReader())) await walk(c); } };
  setStatus('Opening the folder…');
  return (async () => { for (const en of entries) await walk(en); setStatus(''); return out; })();
}
const hasFiles = e => e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files');
window.addEventListener('dragover', e => { if (hasFiles(e)){ e.preventDefault(); document.body.classList.add('dropping'); } });
window.addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
window.addEventListener('drop', async e => { if (!hasFiles(e)) return; e.preventDefault(); document.body.classList.remove('dropping'); addFiles(await filesFromDrop(e.dataTransfer)); });
{ let sT = null; $('#search').addEventListener('input', () => { clearTimeout(sT); sT = setTimeout(() => { window.scrollTo({top: 0}); render(); }, 120); }); }
$('#sort').value = sortMode;
$('#sort').addEventListener('change', () => { sortMode = $('#sort').value; try { localStorage.setItem('lak-sort', sortMode); } catch(e){} render(); });
let undoT = null;
function showUndo(msg, undo, orig){
  let t = document.getElementById('undoToast');
  if (!t){ t = document.createElement('div'); t.id = 'undoToast'; t.className = 'undo-toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  const hide = () => { t.hidden = true; clearTimeout(undoT); };
  t.textContent = ''; const s = document.createElement('span'); s.textContent = msg; t.appendChild(s);
  const mk = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = label; b.addEventListener('click', async () => { hide(); if (fn){ await fn(); setStatus('Put back.'); } }); t.appendChild(b); };
  mk('Undo', undo); if (orig) mk('Original file name', orig); mk('×', null);
  t.lastChild.setAttribute('aria-label', 'Dismiss');
  t.hidden = false; clearTimeout(undoT); undoT = setTimeout(hide, 10000);
}
window.addEventListener('unhandledrejection', e => setStatus('Something failed: ' + (e.reason && e.reason.message || e.reason)));

/* ---------- storage ---------- */
const fmtBytes = b => b >= 1e9 ? (b/1e9).toFixed(1)+' GB' : b >= 1e6 ? Math.round(b/1e6)+' MB' : Math.max(0, Math.round(b/1e3))+' KB';
async function showStorage(){
  try { if (!navigator.storage || !navigator.storage.estimate) return; const e = await navigator.storage.estimate();
    if (e.quota){ storeTxt = fmtBytes(e.usage||0) + ' used'; $('#store').textContent = 'Saved on this device: ' + fmtBytes(e.usage||0) + ' of ' + fmtBytes(e.quota) + ' available to this browser.'; drawSys(); } } catch(e){}
}
let shrinking = false;
async function shrinkOld(){ // one at a time, only while nothing is being polished
  if (shrinking || memMode) return; shrinking = true; let n = 0;
  try {
    for (const m of memos){
      if (busy) break;
      if (m.state !== 'done' || m.mono) continue;
      const b = await getBlob(m.id+':master'); if (!b) continue;
      const mono = await monoWav(b);
      if (mono){ if (!(await putBlob(m.id+':master', mono))) break; n++; }
      m.mono = true; await putMemo(strip(m)); await tick();
    }
  } catch(e){} finally { shrinking = false; }
  if (n){ setStatus(`Made ${n} saved song${n>1?'s':''} take half the space.`); showStorage(); }
}

/* ---------- start up: show the library first, then tidy older saves in the background ---------- */
(async () => {
  try {
    memos = await allMemos();
    let keys = null; try { keys = new Set(await tx('blobs', 'readonly', s => s.getAllKeys())); } catch(e){}
    for (const m of memos) if (m.state==='done' && keys && !keys.has(m.id+':master')) m.state = 'queued';
    for (const m of memos) if (m.state!=='done' && m.state!=='error'){
      if (keys ? keys.has(m.id+':orig') : true){ queue.push([m, null]); }
      else { m.state = 'error'; m.missing = true; m.error = 'Audio missing. Import the file again to fill it in.'; delete m.step; try { await putMemo(strip(m)); } catch(e){} } }
    await loadNotes(); await loadTags(); await loadTx();
    render(); tagUi(); try { if (localStorage.getItem('aa_autotag') === '1') setTimeout(runTags, 4000); if (localStorage.getItem('aa_tx_on') === '1') setTimeout(runTx, 9000); } catch(e){}
    run(); drawProg();
    // one-time tidying for older saves (each memo only once, then flagged)
    for (const m of memos) if (!m.hash){ try { const b = await getBlob(m.id+':orig'); if (b){ m.hash = await fingerprint(await b.arrayBuffer()); putMemo(strip(m)); } } catch(e){} }
    for (const m of memos) if (m.createdSrc !== 'file' && !m.dateChecked){
      try { const b = await getBlob(m.id+':orig'); const r = b && recordedAt(await b.arrayBuffer());
        if (r){ m.created = r.ms; m.createdSrc = 'file'; } else if (!m.createdSrc){ m.created = m.created || m.added; m.createdSrc = 'upload'; } } catch(e){}
      m.dateChecked = 1; putMemo(strip(m)); }
  } catch(e){ goMemory(); render(); }
  importShared(); showStorage();
  fixNames(false).then(n => { if (n){ render(); setStatus(`Gave ${n} song${n>1?'s':''} a real name instead of a Voice Memos code.`); } }).catch(() => {});
})();

/* ---------- publish: songs (small mono MP3s) + photos to the public gallery, spread over up to 3 "shelves" (free GitHub Pages sites), via the Git Data API ---------- */
// The key lives only in this device's localStorage and is only ever sent to api.github.com.
const GH_OWNER = 'LUKEANDREWKELLY', GH_API = 'https://api.github.com', KEY_LS = 'vmm_github_token';   // shared with the portfolio's owner mode
const GH_REPO = GH_OWNER + '/voice-memo-master', HOME_REPO = 'voice-memo-master', INDEX_PATH = 'gallery/gallery.json';
try { const old = localStorage.getItem('lak-gh-key'); if (old && !localStorage.getItem(KEY_LS)) localStorage.setItem(KEY_LS, old); localStorage.removeItem('lak-gh-key'); } catch(e){}
// Every shelf is a project site under lukeandrewkelly.github.io, so it's the same origin as the gallery: playback just works.
const SHELVES = [
  {n:1, repo:'voice-memo-master',    dir:'gallery/tracks/', base:'/voice-memo-master/gallery/tracks/'},
  {n:2, repo:'voice-memo-gallery-2', dir:'tracks/',         base:'/voice-memo-gallery-2/tracks/'},
  {n:3, repo:'voice-memo-gallery-3', dir:'tracks/',         base:'/voice-memo-gallery-3/tracks/'}];
const SHELF_SITE = 1e9;   // GitHub Pages: about 1 GB per site
const SHELF_FILL = (() => { try { const t = +localStorage.getItem('vmm_test_shelf_cap'); if (t > 0) return t; } catch(e){} return 0.9e9; })();   // fill a shelf to ~900 MB, then move to the next
const APP_BYTES = 4e6;    // the app itself also lives on shelf 1
const QUALITY = { standard:{kbps:96, label:'Standard'}, compact:{kbps:64, label:'Compact'}, tiny:{kbps:48, label:'Tiny'}, voice:{kbps:32, label:'Voice'} };   // 48 and 32 kbps are resampled (32 / 22 kHz) by the encoder, so they stay clean
const getQuality = () => { try { const q = localStorage.getItem('vmm_pub_quality'); if (QUALITY[q]) return q; } catch(e){} return 'compact'; };
const perMin = kbps => kbps * 1000 / 8 * 60;
const getKey = () => { try { return localStorage.getItem(KEY_LS) || ''; } catch(e){ return ''; } };
const pubId = m => String(m.id).replace(/[^A-Za-z0-9]/g,'').slice(0, 20).toLowerCase();
const sleep = ms => new Promise(r => setTimeout(r, ms));
const pubSay = (t, err) => { const el = $('#pubMsg'); if (el){ el.textContent = t; el.classList.toggle('err', !!err); } setStatus(t); };
class PubErr extends Error {}
const repoApi = repo => `/repos/${GH_OWNER}/${repo}`;
const needAll = 'Make a new key that includes all three: voice-memo-master, voice-memo-gallery-2 and voice-memo-gallery-3, each with Contents: Read and write.';
async function gh(path, opt = {}, tries = 0){
  const key = getKey(); if (!key) throw new PubErr('No key saved yet. Tap Publish at the top and paste your GitHub key.');
  let r;
  try { r = await fetch(GH_API + path, { ...opt, cache:'no-store', headers: { 'Accept':'application/vnd.github+json', 'Authorization':'Bearer ' + key, 'X-GitHub-Api-Version':'2022-11-28', ...(opt.body ? {'Content-Type':'application/json'} : {}), ...(opt.headers||{}) } }); }
  catch(e){ if (tries < 4){ await sleep(1500 * 2**tries); return gh(path, opt, tries+1); } throw new PubErr('Couldn’t reach GitHub. Check your internet and try again. Everything already published stays live.'); }
  if ((r.status === 403 || r.status === 429) && tries < 6){   // rate limits and secondary rate limits: wait and carry on
    const ra = +r.headers.get('retry-after'), left = r.headers.get('x-ratelimit-remaining'), reset = +r.headers.get('x-ratelimit-reset');
    let secondary = false; if (!ra && left !== '0' && r.status === 403){ try { secondary = /secondary rate|abuse/i.test((await r.clone().json()).message || ''); } catch(e){} }
    if (ra || left === '0' || r.status === 429 || secondary){ const wait = Math.min(15*60, ra || (left === '0' && reset ? Math.max(5, reset - Date.now()/1000) : 30 * 2**tries));
      pubSay(`GitHub asked us to slow down. Waiting ${Math.ceil(wait)} seconds, then carrying on…`); await sleep(wait*1000); return gh(path, opt, tries+1); }
  }
  if ((r.status >= 500) && tries < 4){ await sleep(2000 * 2**tries); return gh(path, opt, tries+1); }
  return r;
}
async function ghFail(r, what, repo = HOME_REPO){
  let msg = ''; try { msg = (await r.json()).message || ''; } catch(e){}
  if (r.status === 401) return new PubErr('That key didn’t work (it may be mistyped, expired or deleted). Make a new one and paste it in Publish.');
  if (r.status === 404 || (r.status === 403 && /not accessible|permission|forbidden/i.test(msg))) return new PubErr(`Your key needs access to ${repo} too. ${needAll} Everything already published stays live.`);
  if (r.status === 413 || /too large|too big/i.test(msg)) return new PubErr(`${what} is too big for GitHub. Try a shorter song.`);
  if (/quota|storage|exceed/i.test(msg)) return new PubErr(`GitHub says ${repo} is out of space. Take some songs off first.`);
  return new PubErr(`GitHub said no while ${what.toLowerCase()} (${r.status}${msg ? ': ' + msg : ''}).`);
}
const b64 = u8 => { let s = ''; for (let i=0;i<u8.length;i+=0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i+0x8000)); return btoa(s); };
const unb64 = t => Uint8Array.from(atob(t.replace(/\s/g,'')), c => c.charCodeAt(0));
const emptyIndex = () => ({version:2, artist:'Luke Andrew motherfucking Kelly', updated:null, shelves:[], songs:[], photos:[]});
async function readRepoJson(repo, path, ref){
  const r = await gh(`${repoApi(repo)}/contents/${path}?ref=${ref}`);
  if (r.status === 404) return null;
  if (!r.ok) throw await ghFail(r, 'Reading the song list', repo);
  const j = await r.json(); let text;
  if (j.content && j.encoding === 'base64') text = new TextDecoder().decode(unb64(j.content));
  else { const raw = await gh(`${repoApi(repo)}/contents/${path}?ref=${ref}`, {headers:{Accept:'application/vnd.github.raw'}}); text = await raw.text(); }
  try { return JSON.parse(text); } catch(e){ return null; }
}
function normIndex(d){ const x = Object.assign(emptyIndex(), d || {}); x.version = 2; x.songs = (x.songs || []).map(e => e.shelf ? e : {...e, shelf:1, path: e.path || e.file, url: e.url || '/voice-memo-master/' + e.file}); x.photos = x.photos || []; return x; }
async function readIndex(ref = 'main'){ // -> {data}; the old root songs.json (written by older copies of the app) is folded in, and left in place so they keep working
  const d = normIndex(await readRepoJson(HOME_REPO, INDEX_PATH, ref)), old = await readRepoJson(HOME_REPO, 'songs.json', ref);
  if (old){ const ids = new Set(d.songs.map(e => e.id)), pids = new Set(d.photos.map(p => p.id)), o = normIndex(old);   // fold in anything an older copy of the app published
    const gone = new Set(d.removed || []);   // songs taken off with this version stay off, even though the old list still names them
    for (const e of o.songs) if (!ids.has(e.id) && !gone.has(e.id)) d.songs.push(e); for (const p of o.photos) if (!pids.has(p.id)) d.photos.push(p); }
  return {data: d};
}
const shelfBytes = (d, n) => (d.songs||[]).filter(e => (e.shelf||1) === n).reduce((a,e) => a + (e.bytes||0), 0);
const photoBytes = d => (d.photos||[]).reduce((a,e) => a + (e.bytes||0), 0);
function recountShelves(d){ d.shelves = SHELVES.map(s => ({n:s.n, repo:s.repo, site:`https://lukeandrewkelly.github.io/${s.repo}/`, bytes: shelfBytes(d, s.n), songs: d.songs.filter(e => (e.shelf||1) === s.n).length}));
  d.photoBytes = photoBytes(d); d.totalBytes = d.shelves.reduce((a,s) => a + s.bytes, 0) + d.photoBytes; }
function syncPubMap(){ pubMap = {}; if (!pubManifest) return; const byPid = new Map((pubManifest.songs||[]).map(e => [e.id, e])); for (const m of memos){ const e = byPid.get(pubId(m)); if (e) pubMap[m.id] = e; } }
async function loadPublic(){ // what's live, from the public site (no key needed)
  try { const get = async u => { try { const r = await fetch(u + '?t=' + Date.now(), {cache:'no-store'}); return r.ok ? await r.json() : null; } catch(e){ return null; } };
    const [idx, old] = await Promise.all([get('gallery/gallery.json'), get('songs.json')]);   // both lists: older copies of the app still add to songs.json
    if (idx || old){ const d = normIndex(idx), ids = new Set(d.songs.map(e => e.id)), gone = new Set(d.removed || []);
      if (old) for (const e of normIndex(old).songs) if (!ids.has(e.id) && !gone.has(e.id)) d.songs.push(e);
      pubManifest = d; syncPubMap(); render(); } } catch(e){}
  drawSpace();
}
const LIVE_LISTS = ['gallery/gallery.json', 'songs.json'];
/* saved vs actually live: Pages takes ~20-45 s to put each commit on the site, so watch the public list until the saved songs show up */
let pubSaved = new Set(), pubSavedAt = 0, liveWatchT = null;
function noteSaved(ids){ ids.forEach(i => pubSaved.add(i)); pubSavedAt = Date.now(); watchLive(); }
async function liveIds(){ const ids = new Set();
  for (const u of LIVE_LISTS){ try { const r = await fetch(u + '?t=' + Date.now(), {cache:'no-store'}); if (r.ok) ((await r.json()).songs || []).forEach(e => ids.add(e.id)); } catch(e){} }
  return ids; }
async function watchLive(){ clearTimeout(liveWatchT); const n = pubSaved.size, el = $('#pubLiveLine'); if (!n){ if (el) el.hidden = true; return; }
  const ids = await liveIds(); let live = 0; for (const i of pubSaved) if (ids.has(i)) live++;
  const left = Math.max(5, Math.round(45 - (Date.now() - pubSavedAt) / 1000));
  if (el){ el.hidden = false; el.classList.toggle('ok', live >= n);
    el.textContent = live >= n ? `Saved ${n} · all ${n} live on the site` : `Saved ${n} · ${live ? `${live} live now · ` : ''}${live ? 'the rest' : 'live on the site'} in about ${left}s`; }
  if (live < n) liveWatchT = setTimeout(watchLive, 5000);
}
/* Git Data API on any shelf repo: blobs, then one tree + one commit per batch, then move main (build again on top if the site moved meanwhile) */
async function ghJson(path, opt, what, repo){ const r = await gh(path, opt); if (!r.ok) throw await ghFail(r, what, repo); return r.json(); }
async function siteHead(repo){ const ref = await ghJson(`${repoApi(repo)}/git/ref/heads/main`, {}, 'Reading the site', repo);
  const c = await ghJson(`${repoApi(repo)}/git/commits/${ref.object.sha}`, {}, 'Reading the site', repo); return {head: ref.object.sha, tree: c.tree.sha}; }
async function ghBlob(repo, bytes, what){ return (await ghJson(`${repoApi(repo)}/git/blobs`, {method:'POST', body: JSON.stringify({content: b64(bytes), encoding:'base64'})}, what || 'Uploading', repo)).sha; }
async function gitCommit(repo, build, message){ // build(head) -> [{path, sha}] (sha null = remove)
  for (let i=0; i<6; i++){
    const {head, tree} = await siteHead(repo);
    let entries = (await build(head)).map(f => ({path: f.path, mode:'100644', type:'blob', sha: f.sha}));
    if (!entries.length) return;
    let r = await gh(`${repoApi(repo)}/git/trees`, {method:'POST', body: JSON.stringify({base_tree: tree, tree: entries})});
    if (!r.ok && r.status === 422 && entries.some(e => e.sha === null)){   // a file to remove was already gone: carry on without it
      entries = entries.filter(e => e.sha !== null); if (!entries.length) return;
      r = await gh(`${repoApi(repo)}/git/trees`, {method:'POST', body: JSON.stringify({base_tree: tree, tree: entries})}); }
    if (!r.ok) throw await ghFail(r, 'Saving', repo); const t = await r.json();
    const c = await ghJson(`${repoApi(repo)}/git/commits`, {method:'POST', body: JSON.stringify({message, tree: t.sha, parents: [head]})}, 'Saving', repo);
    const u = await gh(`${repoApi(repo)}/git/refs/heads/main`, {method:'PATCH', body: JSON.stringify({sha: c.sha, force: false})});
    if (u.ok) return c.sha;
    if (u.status === 422 || u.status === 409){ await sleep(700 * (i+1)); continue; }
    throw await ghFail(u, 'Saving', repo);
  }
  throw new PubErr('The site kept changing while saving. Try again in a minute. Everything already published stays live.');
}
async function commitIndex(files, change, message){ // one commit on voice-memo-master: files + the updated gallery/gallery.json
  let saved = null;
  await gitCommit(HOME_REPO, async head => { const {data} = await readIndex(head); change(data); recountShelves(data); data.updated = new Date().toISOString(); saved = data;
    const mSha = await ghBlob(HOME_REPO, new TextEncoder().encode(JSON.stringify(data, null, 1)), 'Saving the song list');
    return files.concat([{path: INDEX_PATH, sha: mSha}]); }, message);
  pubManifest = saved; syncPubMap(); drawSpace(); return saved;
}
const shelfOk = new Set();
async function ensureShelf(s){ if (shelfOk.has(s.repo)) return;
  const r = await gh(repoApi(s.repo)); if (!r.ok) throw await ghFail(r, 'Checking ' + s.repo, s.repo);
  const j = await r.json(); if (j.permissions && !j.permissions.push) throw new PubErr(`Your key can see ${s.repo} but can’t change it. ${needAll} Everything already published stays live.`);
  shelfOk.add(s.repo); }
let lameP = null;
const loadLame = () => lameP || (lameP = new Promise((res, rej) => { if (window.lamejs) return res(window.lamejs); const sc = document.createElement('script'); sc.src = 'vendor/lame.min.js';
  sc.onload = () => window.lamejs ? res(window.lamejs) : rej(new Error('lame')); sc.onerror = () => { lameP = null; rej(new PubErr('Couldn’t load the song squeezer. Check your internet and try again.')); }; document.head.appendChild(sc); }));
async function masterPcm(m){ // polished song -> mono 16-bit samples
  const b = await getBlob(m.id+':master'); if (!b) throw new PubErr(`“${m.name}” isn’t polished on this device yet.`);
  const u = new Uint8Array(await b.arrayBuffer()), w = wavInfo(u);
  if (w && w.bits === 24 && w.ch >= 1){ const n = Math.floor(w.dataLen / (3*w.ch)), out = new Int16Array(n); let o = w.dataOff;
    for (let i=0;i<n;i++){ let acc = 0; for (let c=0;c<w.ch;c++){ let v = u[o] | (u[o+1]<<8) | (u[o+2]<<16); if (v & 0x800000) v -= 0x1000000; acc += v; o += 3; } out[i] = Math.max(-32768, Math.min(32767, Math.round(acc / w.ch / 256))); }
    return {pcm: out, rate: SR}; }
  const AC = window.OfflineAudioContext || window.webkitOfflineAudioContext, ctx = new AC(1, 2, SR), buf = await ctx.decodeAudioData(u.buffer.slice(0));
  const ch = buf.getChannelData(0), out = new Int16Array(ch.length); for (let i=0;i<ch.length;i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(ch[i]*32767))); return {pcm: out, rate: buf.sampleRate};
}
async function encodeMp3(m, kbps, onPct){
  const lame = await loadLame(), {pcm, rate} = await masterPcm(m), enc = new lame.Mp3Encoder(1, rate, kbps), parts = []; const step = 1152 * 40; let t = performance.now();
  for (let i=0;i<pcm.length;i+=step){ const d = enc.encodeBuffer(pcm.subarray(i, Math.min(pcm.length, i+step))); if (d.length) parts.push(new Uint8Array(d));
    if (performance.now() - t > 40){ onPct && onPct(i / pcm.length); await tick(); t = performance.now(); } }
  const f = enc.flush(); if (f.length) parts.push(new Uint8Array(f));
  const out = new Uint8Array(parts.reduce((a,p) => a + p.length, 0)); let o = 0; for (const p of parts){ out.set(p, o); o += p.length; } return out;
}
const songSig = m => JSON.stringify([m.baked||null, m.start, m.end, m.lufs]);
async function songHash(m){ // content hash of the polished master: the same sound is never uploaded twice
  const b = await getBlob(m.id+':master'); if (!b) throw new PubErr(`“${m.name}” isn’t polished on this device yet.`);
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer())); return [...h.subarray(0, 12)].map(x => x.toString(16).padStart(2,'0')).join(''); }
function peaks64(m){ const w = m.wave||[], n = w.length; if (!n || !m.total) return []; const a = Math.floor(m.start/m.total*n), b = Math.max(a+1, Math.min(n, Math.ceil(m.end/m.total*n))), out = [];
  for (let i=0;i<64;i++){ const j0 = a + Math.floor(i*(b-a)/64), j1 = Math.max(j0+1, a + Math.floor((i+1)*(b-a)/64)); let mx = 0; for (let j=j0; j<j1 && j<n; j++) mx = Math.max(mx, w[j]||0); out.push(Math.round(Math.min(1, mx)*99)); }
  return out; }
const estBytes = (m, kbps) => Math.max(1, (m.end - m.start)) * kbps * 1000 / 8 + 1500;
const unpublished = () => memos.filter(m => m.state === 'done' && (!pubMap[m.id] || pubMap[m.id].sig !== songSig(m)));
const avgSongSec = () => { const d = memos.filter(m => m.state === 'done' && m.end > m.start); return d.length ? d.reduce((a,m) => a + (m.end - m.start), 0) / d.length : 210; };
const fmtMin = s => { if (s < 45) return Math.round(s) + ' s'; const mm = Math.round(s / 30) / 2; return (mm % 1 ? Math.floor(mm) + '½' : mm) + ' min'; };
let pubLive = null;   // extra bytes per shelf while a publish is running (uploaded, not yet saved)
function drawSpace(){
  const box = $('#pubShelves'); if (!box) return;
  const d = pubManifest || emptyIndex(), extra = pubLive || {}, used = SHELVES.map(s => shelfBytes(d, s.n) + (extra[s.n] || 0) + (s.n === 1 ? photoBytes(d) + APP_BYTES : 0));
  const total = used.reduce((a,b) => a + b, 0), cap = SHELF_SITE * SHELVES.length;
  const bar = (label, u, c, warn) => `<div class="shelf${warn ? ' warn' : ''}"><div class="shelf-top"><b>${label}</b><span>${fmtBytes(u)} of ${c >= 1e9 ? (c/1e9) + ' GB' : fmtBytes(c)}</span></div><div class="meter"><i style="width:${Math.min(100, u/c*100).toFixed(1)}%"></i></div></div>`;
  box.innerHTML = SHELVES.map((s, i) => bar(`Shelf ${s.n} · ${s.repo}`, used[i], SHELF_SITE, shelfBytes(d, s.n) + (extra[s.n] || 0) > SHELF_FILL * 0.97)).join('') + `<div class="shelf-total">${bar('Total', total, cap, total > SHELF_FILL * SHELVES.length)}</div>`;
  const q = QUALITY[getQuality()], free = SHELVES.reduce((a, s) => a + Math.max(0, SHELF_FILL - shelfBytes(d, s.n) - (extra[s.n] || 0)), 0);
  const avg = avgSongSec(), fits = Math.max(0, Math.floor(free / (avg / 60 * perMin(q.kbps)))), un = unpublished(), est = un.reduce((a,m) => a + estBytes(m, q.kbps), 0);
  $('#pubSpace').textContent = `${(d.songs||[]).length} song${(d.songs||[]).length===1?'':'s'} published. `
    + `At ${q.label} (${q.kbps} kbps, ${(perMin(q.kbps)/1e6).toFixed(2)} MB a minute) there’s room for about ${fits.toLocaleString()} more song${fits === 1 ? '' : 's'} of ${fmtMin(avg)}.`;
  $('#pubEst').textContent = un.length ? `Your ${un.length} unpublished song${un.length===1?'':'s'}: about ${fmtBytes(est)} at ${q.label}.${est > free ? ' That’s more than the free space, so some won’t fit. Try a smaller quality.' : ''}` : 'Every polished song is already published.';
  document.querySelectorAll('input[name="pubq"]').forEach(r => { r.checked = r.value === getQuality(); r.disabled = pubRunning; });
}
function pickShelf(d, extra, bytes){ for (const s of SHELVES){ if (shelfBytes(d, s.n) + (extra[s.n] || 0) + bytes <= SHELF_FILL) return s; } return null; }
async function publishSongs(list){
  list = list.filter(m => m.state === 'done'); if (!list.length){ pubSay('No polished songs to publish yet.'); return; }
  if (!getKey()){ openPub(); pubSay('Paste your GitHub key first, then publish.', true); return; }
  if (pubRunning){ pubSay('Already publishing. Hang on until it finishes.'); return; }
  pubRunning = true; list.forEach(m => pubBusy.add(m.id)); pubLive = {}; render(); drawSpace(); pubSaved = new Set(); watchLive();
  let done = 0, skipped = 0, updated = 0; const qk = getQuality(), kbps = QUALITY[qk].kbps;
  let pending = [], metaOnly = [], pendShelf = null, pendBytes = 0, lastFlush = Date.now();
  const flush = async () => {
    if (!pending.length && !metaOnly.length) return;
    const batch = pending.splice(0), metas = metaOnly.splice(0), s = pendShelf; pendBytes = 0; lastFlush = Date.now();
    const entries = batch.map(b => b.entry).concat(metas), fresh = batch.filter(b => !b.old).length;
    const stale = batch.filter(b => b.old && (b.old.path || b.old.file) && (b.old.path || b.old.file) !== b.entry.path).map(b => ({shelf: b.old.shelf || 1, path: b.old.path || b.old.file}));
    const msg = fresh ? `${fresh} song${fresh>1?'s':''} on the public gallery: ${entries.map(e=>e.title).join(', ').slice(0,120)}` : batch.length ? `Fresh versions of ${batch.length} song${batch.length>1?'s':''} on the public gallery` : 'Public gallery song names updated';
    if (batch.length && s && s.n !== 1) await gitCommit(s.repo, async () => batch.map(b => b.file), msg + ` (shelf ${s.n})`);   // the sound files first…
    const home = (batch.length && s && s.n === 1 ? batch.map(b => b.file) : []).concat(stale.filter(x => x.shelf === 1).map(x => ({path: x.path, sha: null})));
    await commitIndex(home, d => { const ids = new Set(entries.map(e => e.id)); d.removed = (d.removed || []).filter(id => !ids.has(id)); for (const e of entries){ const i = d.songs.findIndex(x => x.id === e.id); if (i >= 0) d.songs[i] = e; else d.songs.push(e); } }, msg);   // …then the list that points at them
    if (s) pubLive[s.n] = 0;
    for (const x of stale.filter(x => x.shelf !== 1)){ const sh = SHELVES.find(z => z.n === x.shelf); if (sh) try { await gitCommit(sh.repo, async () => [{path: x.path, sha: null}], 'Tidied up an old version of a song'); } catch(e){} }
    noteSaved(batch.map(b => b.entry.id));
    entries.forEach(e => { for (const m of list) if (pubId(m) === e.id) pubBusy.delete(m.id); }); render(); drawSpace();
  };
  try {
    pubSay('Checking what’s already on the gallery…');
    const {data} = await readIndex(); pubManifest = data; syncPubMap(); drawSpace();
    const have = new Map(data.songs.map(e => [e.id, e]));
    const need = list.filter(m => { const e = have.get(pubId(m)); return !e || e.sig !== songSig(m); });
    const est = need.reduce((a,m) => a + estBytes(m, kbps), 0), free = SHELVES.reduce((a,s) => a + Math.max(0, SHELF_FILL - shelfBytes(data, s.n)), 0);
    const sizeLine = `${need.length} song${need.length===1?'':'s'} to publish at ${QUALITY[qk].label} (${kbps} kbps): about ${fmtBytes(est)}.${list.length > need.length ? ` ${list.length - need.length} already on the gallery.` : ''} Free space on your 3 shelves: about ${fmtBytes(free)}.`;
    pubSay(need.length ? sizeLine : 'Everything picked is already on the gallery. Checking names…');
    if (est > free){ if (!confirm(`${sizeLine}\n\nNot all of them will fit. It will publish until the shelves are full, then stop. Carry on?`)){ pubSay('Nothing published.'); return; } }
    else if (need.length > 1 && !confirm(`Publish now?\n\n${sizeLine}`)){ pubSay('Nothing published.'); return; }
    const N = need.length; let n = 0;
    for (const m of list){
      const id = pubId(m), old = have.get(id), sig = songSig(m);
      const meta = { id, title: m.name, date: new Date(recDate(m)).toISOString(), duration: Math.round((m.end-m.start)*10)/10,
                     bucket: bk.names[bk.map[m.id]] || '', bucketNo: bk.map[m.id] === undefined ? null : bk.map[m.id]+1, peaks: peaks64(m), ...(m.cls ? {tags: m.cls.tags, tagc: m.cls.conf, kind: m.cls.kind, vibe: m.cls.vibe} : {}) };
      const changed = e => e.title !== meta.title || e.bucket !== meta.bucket || e.date !== meta.date || (meta.tags && JSON.stringify(e.tags || []) !== JSON.stringify(meta.tags));
      if (old && old.sig === sig){ if (changed(old)){ metaOnly.push({...old, ...meta}); updated++; } else { skipped++; pubBusy.delete(m.id); } continue; }
      n++; const lead = `Publishing ${n} of ${N}`;
      pubSay(`${lead}: checking “${m.name}”…`);
      const hash = await songHash(m);
      if (old && old.hash === hash){ metaOnly.push({...old, ...meta, sig}); updated++; continue; }   // same sound, just new settings saved
      const twin = data.songs.find(e => e.hash === hash && e.id !== id);
      if (twin){ skipped++; pubBusy.delete(m.id); pubSay(`${lead}: “${m.name}” sounds identical to “${twin.title}”, already on the gallery. Skipping.`); continue; }
      pubSay(`${lead}: making “${m.name}” small…`);
      const mp3 = await encodeMp3(m, kbps, f => pubSay(`${lead}: making “${m.name}” small… ${Math.round(f*100)}%`));
      if (mp3.length > 45e6) throw new PubErr(`“${m.name}” is too long to publish (${fmtBytes(mp3.length)}). GitHub’s limit per file is much smaller.`);
      const s = pickShelf(pubManifest, pubLive, mp3.length);
      if (!s) throw new PubErr(`All ${SHELVES.length} shelves are full (about ${fmtBytes(SHELF_FILL)} each). Take some songs off, or pick a smaller quality for the rest.`);
      if (pendShelf && pendShelf !== s){ pubSay(`${lead}: shelf ${pendShelf.n} is full, saving it…`); await flush(); }
      pendShelf = s; await ensureShelf(s);
      pubSay(`${lead}: uploading “${m.name}” (${fmtBytes(mp3.length)}) to shelf ${s.n}…`);
      const name = `${id}-${hash.slice(0, 8)}.mp3`, sha = await ghBlob(s.repo, mp3, 'Uploading');
      pending.push({file: {path: s.dir + name, sha}, old, entry: {...meta, shelf: s.n, path: s.dir + name, url: s.base + name, bytes: mp3.length, kbps, hash, sig, added: old ? old.added : new Date().toISOString()}});
      pubLive[s.n] = (pubLive[s.n] || 0) + mp3.length; pendBytes += mp3.length; done++; drawSpace();
      if (pending.length >= 20 || pendBytes > 50e6 || Date.now() - lastFlush > 60000){ pubSay(`${lead}: saving songs so far…`); await flush(); }   // about one save a minute, so the site has time to update between saves
    }
    if (pending.length || metaOnly.length){ pubSay('Saving…'); await flush(); }
    pubSay(`Done. ${done ? `Published ${done} song${done>1?'s':''}. ` : ''}${updated ? `Updated ${updated}. ` : ''}${skipped ? `${skipped} already on the gallery. ` : ''}The gallery page updates in about a minute.`);
  } catch(e){
    let saved = false; if (pending.length && !(e instanceof PubErr && /needs access|can’t change/.test(e.message))) { try { await flush(); saved = true; } catch(e2){} }
    pubSay((e instanceof PubErr ? e.message : 'Publishing stopped: ' + (e && e.message || e)) + ((done && (saved || !pending.length) && !(e instanceof PubErr && /stays live/.test(e.message))) ? ' Songs saved before this stay published. Tap Publish again to carry on.' : ''), true); }
  finally { pubRunning = false; pubLive = null; list.forEach(m => pubBusy.delete(m.id)); render(); drawSpace(); }
}
async function unpublishSong(m){
  const e = pubMap[m.id]; if (!e) return;
  if (!getKey()){ openPub(); pubSay('Paste your GitHub key first.', true); return; }
  if (!confirm(`Take “${m.name}” off the public gallery? It stays in your app.`)) return;
  pubBusy.add(m.id); render();
  try { pubSay(`Taking “${m.name}” off the gallery…`); const path = e.path || e.file, sh = SHELVES.find(z => z.n === (e.shelf || 1)) || SHELVES[0];
    await commitIndex(sh.n === 1 ? [{path, sha: null}] : [], d => { d.songs = d.songs.filter(x => x.id !== e.id); d.removed = [...new Set([...(d.removed || []), e.id])]; }, `Took a song off the public gallery: ${m.name}`);
    if (sh.n !== 1) await gitCommit(sh.repo, async () => [{path, sha: null}], `Took a song off the public gallery: ${m.name}`);
    pubSay(`Took “${m.name}” off the gallery.`); }
  catch(err){ pubSay(err instanceof PubErr ? err.message : 'Couldn’t take it off: ' + (err && err.message || err), true); }
  finally { pubBusy.delete(m.id); render(); }
}
function drawKeyState(){ const k = getKey(), el = $('#keyState'); el.textContent = k ? '· saved on this device' : '· none yet'; el.className = 'keystate ' + (k ? 'ok' : 'bad'); $('#keyForget').disabled = !k; $('#keyCheck').disabled = !k; $('#keySteps').hidden = !!k; $('#keyStepsShow').hidden = !k; }
$('#keyStepsShow').addEventListener('click', () => { $('#keyStepsShow').hidden = true; $('#keySteps').hidden = false; });
function openPub(){ closeMenu(); drawKeyState(); $('#pubSheet').hidden = false; document.body.style.overflow = 'hidden'; $('#pubClose').focus(); drawSpace();
  if (getKey() && !pubRunning) readIndex().then(({data}) => { pubManifest = data; syncPubMap(); drawSpace(); }).catch(() => {}); }
function closePub(){ $('#pubSheet').hidden = true; document.body.style.overflow = ''; $('#pubOpen').focus(); render(); }
$('#pubOpen').addEventListener('click', openPub); $('#pubClose').addEventListener('click', closePub);
$('#pubSheet').addEventListener('click', e => { if (e.target === $('#pubSheet')) closePub(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#pubSheet').hidden) closePub(); });
document.querySelectorAll('input[name="pubq"]').forEach(r => r.addEventListener('change', () => { if (r.checked){ try { localStorage.setItem('vmm_pub_quality', r.value); } catch(e){} drawSpace(); } }));
$('#keySave').addEventListener('click', async () => { const v = $('#keyIn').value.trim(); if (!v){ pubSay('Paste the key into the box first.', true); return; }
  if (!/^(github_pat_|ghp_|gho_|ghs_)[A-Za-z0-9_]{20,}$/.test(v)){ pubSay('That doesn’t look like a GitHub key. It should start with github_pat_.', true); return; }
  try { localStorage.setItem(KEY_LS, v); } catch(e){ pubSay('This browser won’t save the key.', true); return; } $('#keyIn').value = ''; shelfOk.clear(); drawKeyState(); checkKey(); });
$('#keyForget').addEventListener('click', () => { if (!confirm('Forget the GitHub key on this device? Published songs stay on the gallery.')) return; try { localStorage.removeItem(KEY_LS); } catch(e){} shelfOk.clear(); drawKeyState(); pubSay('Key forgotten on this device.'); });
async function checkKey(){ pubSay('Checking the key with GitHub…');
  try { const missing = [];
    for (const s of SHELVES){ try { await ensureShelf(s); } catch(e){ if (s.n === 1 || !(e instanceof PubErr)) throw e; missing.push(s.repo); } }
    const {data} = await readIndex(); pubManifest = data; syncPubMap(); drawSpace();
    if (missing.length) pubSay(`The key works for voice-memo-master, but it needs access to ${missing.join(' and ')} too before the first shelf fills up. ${needAll}`, true);
    else pubSay('The key works on all three shelves. You’re ready to publish.'); }
  catch(e){ pubSay(e instanceof PubErr ? e.message : String(e), true); } }
$('#keyCheck').addEventListener('click', checkKey);
$('#pubAll').addEventListener('click', () => publishSongs(memos));
$('#pubAllTop').addEventListener('click', () => publishSongs(memos));
(window.requestIdleCallback || (f => setTimeout(f, 1500)))(() => loadPublic(), {timeout: 4000});   // what's live is only needed for the PUB tags, so it waits until the app is up

async function importShared(){
  if (!/[?&]shared=1/.test(location.search)) return;
  try { history.replaceState(null, '', location.pathname); } catch(e){}
  try {
    const d = await new Promise((res, rej) => { const r = indexedDB.open('lak-share', 1); r.onupgradeneeded = () => r.result.createObjectStore('files', {autoIncrement:true}); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const recs = await new Promise((res, rej) => { const t = d.transaction('files','readwrite'), s = t.objectStore('files'), q = s.getAll(); t.oncomplete = () => res(q.result); t.onerror = () => rej(t.error); s.clear(); });
    d.close();
    const files = recs.map(r => new File([r.buf], r.name || 'Shared memo', {type: r.type || '', lastModified: r.lastModified || Date.now()}));
    if (files.length) addFiles(files); else setStatus('Nothing came through from the share. Try Import instead.');
  } catch(e){ setStatus('Couldn’t import the shared memo: ' + (e && e.message || e)); }
}
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const reg = () => navigator.serviceWorker.register('./sw.js', {updateViaCache:'none'}).then(r => r.update && r.update()).catch(() => {});
  if (document.readyState === 'complete') reg(); else window.addEventListener('load', reg);
}
})();
