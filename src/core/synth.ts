/**
 * Struck-bar sounds by modal synthesis: a sum of decaying sine partials whose
 * ratios come from how a free bar, a tuned bar or a drum skin vibrates.
 */
import type { LaneGeometry, Material } from './machine';
import type { LaneKind } from './composer';

interface Voice {
  ratios: readonly number[];
  levels: readonly number[];
  /** Seconds to fall by 60 dB at A4. */
  decays: readonly number[];
  click: number;
  gain: number;
}

const BARS: Record<Material, Voice> = {
  // Untuned free bar (Euler-Bernoulli): 1 : 2.756 : 5.404 : 8.933.
  brass: {
    ratios: [1, 2.756, 5.404, 8.933],
    levels: [1, 0.42, 0.2, 0.07],
    decays: [3.4, 1.7, 0.7, 0.3],
    click: 0.05,
    gain: 0.5,
  },
  // Undercut like a marimba: second mode pulled to two octaves.
  rosewood: {
    ratios: [1, 3.98, 9.6],
    levels: [1, 0.24, 0.09],
    decays: [0.95, 0.22, 0.07],
    click: 0.14,
    gain: 0.85,
  },
  glass: {
    ratios: [1, 2.71, 5.15, 8.43],
    levels: [1, 0.3, 0.24, 0.1],
    decays: [1.6, 0.9, 0.42, 0.2],
    click: 0.03,
    gain: 0.56,
  },
  // Undercut like a vibraphone: long, nearly pure.
  steel: {
    ratios: [1, 4, 10.1],
    levels: [1, 0.2, 0.07],
    decays: [4.6, 1.4, 0.35],
    click: 0.06,
    gain: 0.5,
  },
};

// Circular membrane, from the zeros of the Bessel functions.
const SKIN: Voice = {
  ratios: [1, 1.593, 2.136, 2.296, 2.653],
  levels: [1, 0.45, 0.25, 0.2, 0.12],
  decays: [0.34, 0.2, 0.14, 0.12, 0.1],
  click: 0.1,
  gain: 0.95,
};
const BLOCK: Voice = {
  ratios: [1, 1.58, 2.42],
  levels: [1, 0.6, 0.25],
  decays: [0.09, 0.06, 0.04],
  click: 0.22,
  gain: 0.42,
};

export const midiToHz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

const voiceFor = (kind: LaneKind, material: Material): Voice =>
  kind === 'drum' ? SKIN : kind === 'block' ? BLOCK : BARS[material];

/** Render one strike. The same input always gives the same samples. */
export function renderStrike(
  lane: Pick<LaneGeometry, 'kind' | 'midi'>,
  material: Material,
  sampleRate: number,
): Float32Array<ArrayBuffer> {
  const voice = voiceFor(lane.kind, material);
  const hz = midiToHz(lane.midi);
  const stretch = lane.kind === 'bar' ? Math.sqrt(440 / hz) : 1;
  const seconds = Math.min(5, voice.decays[0]! * stretch * 1.05 + 0.02);
  const out = new Float32Array(Math.ceil(seconds * sampleRate));
  voice.ratios.forEach((ratio, i) => {
    const f = hz * ratio;
    if (f > sampleRate * 0.45) return;
    // Two-pole resonator: y[n] = 2 r cos(w) y[n-1] - r^2 y[n-2].
    const w = (2 * Math.PI * f) / sampleRate;
    const r = 10 ** (-3 / (voice.decays[i]! * stretch * sampleRate));
    const c = 2 * r * Math.cos(w);
    const rr = r * r;
    let y1 = 0;
    let y0 = Math.sin(w) * r * voice.levels[i]!;
    for (let n = 1; n < out.length; n++) {
      out[n]! += y0;
      const y = c * y0 - rr * y1;
      y1 = y0;
      y0 = y;
    }
  });
  // The marble itself: a few milliseconds of filtered noise.
  let state = 0x2545f491;
  let low = 0;
  const clickLength = Math.min(out.length, Math.floor(sampleRate * 0.012));
  for (let n = 0; n < clickLength; n++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    low += 0.45 * ((state | 0) / 2147483648 - low);
    out[n]! += voice.click * low * (1 - n / clickLength) ** 3 * 2;
  }
  // Soft attack and a clean tail, then a common level.
  let peak = 1e-9;
  const attack = Math.max(1, Math.floor(sampleRate * 0.0006));
  const tail = Math.floor(sampleRate * 0.02);
  for (let n = 0; n < out.length; n++) {
    if (n < attack) out[n]! *= n / attack;
    if (n >= out.length - tail) out[n]! *= (out.length - 1 - n) / tail;
    peak = Math.max(peak, Math.abs(out[n]!));
  }
  // Low bars need more energy to sound as loud as high ones.
  const level = (voice.gain * Math.min(1.25, stretch ** 0.4)) / peak;
  for (let n = 0; n < out.length; n++) out[n]! *= level;
  return out;
}
