/* AUDIO ARCHIVER · on-device transcription worker (Whisper base, word timings). Loaded only when you turn transcripts on. */
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/transformers.min.js';
env.allowLocalModels = false;
let asr = null;
const MODEL = 'onnx-community/whisper-base_timestamped';
async function load(){
  if (asr) return asr;
  const prog = p => { if (p.status === 'progress' && p.total) postMessage({type: 'load', file: p.file, loaded: p.loaded, total: p.total}); };
  let device = 'wasm'; try { if (self.navigator.gpu && await navigator.gpu.requestAdapter()) device = 'webgpu'; } catch(e){}
  try { asr = await pipeline('automatic-speech-recognition', MODEL, {dtype: {encoder_model: device === 'webgpu' ? 'fp32' : 'q8', decoder_model_merged: 'q8'}, device, progress_callback: prog}); }
  catch(e){ if (device === 'wasm') throw e; asr = await pipeline('automatic-speech-recognition', MODEL, {dtype: 'q8', device: 'wasm', progress_callback: prog}); }
  return asr;
}
onmessage = async e => {
  const {id, pcm} = e.data;
  try {
    const a = await load();
    const out = await a(pcm, {return_timestamps: 'word', chunk_length_s: 30, stride_length_s: 5});
    postMessage({type: 'done', id, chunks: out.chunks || [], text: out.text || ''});
  } catch(err){ postMessage({type: 'error', id, error: String(err && err.message || err)}); }
};
