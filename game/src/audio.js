// audio.js — tiny WebAudio synth: every sound is an oscillator or a burst of
// filtered noise, no audio files. Mute state persists in localStorage.

let ctx = null;
let muted = false;

export function initAudio() {
  try {
    const saved = localStorage.getItem('curling-muted');
    if (saved === '1') muted = true;
  } catch { /* localStorage unavailable on file:// in some browsers */ }
}

export function isMuted() { return muted; }
export function toggleMute() { muted = !muted; try { localStorage.setItem('curling-muted', muted ? '1' : '0'); } catch { /* ignore */ } return muted; }

function ac() {
  if (muted) return null;
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { ctx = new AC(); } catch { return null; }
  }
  if (ctx.state === 'suspended') { ctx.resume().catch(() => {}); }
  return ctx;
}

function tone(freq, dur, { type = 'sine', gain = 0.12, slide = 0, delay = 0 } = {}) {
  const c = ac();
  if (!c) return;
  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(20, freq + slide), t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g).connect(c.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

function noise(dur, { gain = 0.15, freq = 1800, q = 0.8, delay = 0 } = {}) {
  const c = ac();
  if (!c) return;
  const t0 = c.currentTime + delay;
  const len = Math.max(1, Math.floor(c.sampleRate * dur));
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  const src = c.createBufferSource();
  src.buffer = buf;
  const filter = c.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = freq;
  filter.Q.value = q;
  const g = c.createGain();
  g.gain.setValueAtTime(gain, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filter).connect(g).connect(c.destination);
  src.start(t0);
  src.stop(t0 + dur + 0.02);
}

export function sfx(name, strength = 1) {
  const s = Math.max(0.15, Math.min(1, strength));
  switch (name) {
    case 'release':
      tone(180, 0.16, { type: 'triangle', gain: 0.1, slide: 60 });
      noise(0.18, { gain: 0.05, freq: 900, q: 0.6 });
      break;
    case 'collide':
      tone(220, 0.1, { type: 'square', gain: 0.07 * s, slide: -140 });
      tone(90, 0.14, { type: 'sine', gain: 0.14 * s, slide: -50 });
      noise(0.08, { gain: 0.12 * s, freq: 2600, q: 1.1 });
      break;
    case 'board':
      tone(70, 0.14, { type: 'sine', gain: 0.12 * s, slide: -25 });
      break;
    case 'out':
      tone(320, 0.28, { type: 'triangle', gain: 0.08, slide: -200 });
      break;
    case 'sweep':
      noise(0.22, { gain: 0.09, freq: 1500, q: 0.5 });
      noise(0.22, { gain: 0.07, freq: 700, q: 0.4, delay: 0.06 });
      break;
    case 'click':
      tone(660, 0.05, { type: 'triangle', gain: 0.06 });
      break;
    case 'score':
      tone(523, 0.12, { gain: 0.1, delay: 0 });
      tone(659, 0.12, { gain: 0.1, delay: 0.09 });
      tone(784, 0.16, { gain: 0.1, delay: 0.18 });
      break;
    case 'win':
      [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.2, { gain: 0.11, delay: i * 0.13 }));
      break;
    case 'lose':
      [392, 330, 262].forEach((f, i) => tone(f, 0.24, { type: 'triangle', gain: 0.11, delay: i * 0.16 }));
      break;
    case 'hammer':
      tone(880, 0.07, { type: 'triangle', gain: 0.09 });
      tone(1100, 0.09, { type: 'triangle', gain: 0.09, delay: 0.07 });
      break;
    default: break;
  }
}
