let ctx = null;
let noiseBuffer = null;

function ensureContext() {
  if (typeof window === 'undefined') return null;
  const AudioCtor = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtor) return null;
  if (!ctx) {
    ctx = new AudioCtor();
    const length = Math.floor(ctx.sampleRate * 1.2);
    noiseBuffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) data[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

export function unlockAudio() {
  ensureContext();
}

function clink(time, { freq = 1800, gain = 0.12, duration = 0.05 } = {}) {
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = 'triangle';
  osc.frequency.setValueAtTime(freq, time);
  osc.frequency.exponentialRampToValueAtTime(freq * 0.72, time + duration);
  g.gain.setValueAtTime(0.0001, time);
  g.gain.exponentialRampToValueAtTime(gain, time + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, time + duration);
  osc.connect(g).connect(ctx.destination);
  osc.start(time);
  osc.stop(time + duration + 0.02);
}

function noiseBurst(time, { duration = 0.25, gain = 0.2, type = 'bandpass', freq = 1500, q = 0.8 } = {}) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.frequency.setValueAtTime(freq, time);
  filter.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, time);
  g.gain.exponentialRampToValueAtTime(gain, time + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, time + duration);
  src.connect(filter).connect(g).connect(ctx.destination);
  src.start(time, Math.random() * 0.4, duration + 0.05);
}

export function playHeard(heard) {
  const audio = ensureContext();
  if (!audio || heard === 'none' || !heard) return;
  const now = audio.currentTime + 0.02;

  if (heard === 'light') {
    clink(now, { freq: 2200, gain: 0.1, duration: 0.06 });
    clink(now + 0.055, { freq: 1900, gain: 0.055, duration: 0.05 });
    noiseBurst(now, { duration: 0.08, gain: 0.05, type: 'highpass', freq: 2400 });
    return;
  }

  if (heard === 'some') {
    const times = [0, 0.035, 0.08, 0.12, 0.17, 0.23, 0.28, 0.34];
    for (const t of times) {
      clink(now + t, {
        freq: 1300 + Math.random() * 1300,
        gain: 0.045 + Math.random() * 0.03,
        duration: 0.045 + Math.random() * 0.03,
      });
    }
    noiseBurst(now, { duration: 0.38, gain: 0.16, type: 'bandpass', freq: 1400, q: 0.7 });
    noiseBurst(now + 0.05, { duration: 0.3, gain: 0.1, type: 'bandpass', freq: 2200, q: 0.9 });
    return;
  }

  if (heard === 'many') {
    const times = [0, 0.03, 0.05, 0.08, 0.11, 0.14, 0.17, 0.19, 0.22, 0.26, 0.3, 0.34, 0.39, 0.44, 0.5, 0.57, 0.63];
    for (const t of times) {
      clink(now + t, {
        freq: 1100 + Math.random() * 1600,
        gain: 0.05 + Math.random() * 0.035,
        duration: 0.04 + Math.random() * 0.035,
      });
    }
    noiseBurst(now, { duration: 0.72, gain: 0.26, type: 'bandpass', freq: 1100, q: 0.6 });
    noiseBurst(now + 0.08, { duration: 0.62, gain: 0.18, type: 'bandpass', freq: 1900, q: 0.8 });
    noiseBurst(now, { duration: 0.5, gain: 0.09, type: 'lowpass', freq: 240 });
    return;
  }

  if (heard === 'blurry') {
    noiseBurst(now, { duration: 0.4, gain: 0.2, type: 'lowpass', freq: 260, q: 0.4 });
    noiseBurst(now + 0.06, { duration: 0.28, gain: 0.12, type: 'bandpass', freq: 380, q: 0.5 });
  }
}
