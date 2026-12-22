import { describe, expect, it } from 'vitest';
import { MATERIALS } from '../src/core/machine';
import { midiToHz, renderStrike } from '../src/core/synth';

const RATE = 44100;
/** Strength of one frequency in a windowed slice. */
function level(samples: Float32Array, hz: number, from: number, length: number): number {
  let re = 0;
  let im = 0;
  for (let n = 0; n < length; n++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / length);
    const a = (2 * Math.PI * hz * n) / RATE;
    re += w * samples[from + n]! * Math.cos(a);
    im += w * samples[from + n]! * Math.sin(a);
  }
  return Math.hypot(re, im);
}

describe('struck bars', () => {
  it.each(MATERIALS)('%s bars are in tune and fade away', (material) => {
    for (const midi of [45, 57, 62, 69, 79]) {
      const s = renderStrike({ kind: 'bar', midi }, material, RATE);
      const hz = midiToHz(midi);
      const at = (cents: number): number => level(s, hz * 2 ** (cents / 1200), 900, 16384);
      let [best, peak] = [0, 0];
      for (let cents = -100; cents <= 100; cents += 4) if (at(cents) > peak) [best, peak] = [cents, at(cents)];
      expect(Math.abs(best)).toBeLessThanOrEqual(8);
      let max = 0;
      // One assertion for all samples: a quarter of a million of them take seconds.
      expect(s.every(Number.isFinite)).toBe(true);
      for (const v of s) max = Math.max(max, Math.abs(v));
      expect(max).toBeGreaterThan(0.2);
      expect(max).toBeLessThan(1.3);
      expect(Math.abs(s[0]!)).toBeLessThan(1e-6);
      expect(Math.abs(s[s.length - 1]!)).toBeLessThan(1e-6);
    }
  });
  it('drops partials the sample rate cannot hold', () => {
    const s = renderStrike({ kind: 'bar', midi: 96 }, 'brass', 22050);
    expect(s.every(Number.isFinite)).toBe(true);
  });
});
