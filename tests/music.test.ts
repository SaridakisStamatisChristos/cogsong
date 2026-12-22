import { describe, expect, it } from 'vitest';
import { compose, euclid } from '../src/core/composer';
import { buildMachine } from '../src/core/machine';
import { createRng, normalizeSeed } from '../src/core/rng';
import { displayName } from '../src/core/names';
import { SEEDS } from './helpers';

describe('seeds', () => {
  it('treats spelling variants of a name as one machine', () => {
    for (const variant of ['Copper-Heron 412', ' copper  heron_412 ', 'COPPER HERON 412'])
      expect(normalizeSeed(variant)).toBe('copper heron 412');
    expect(normalizeSeed('\u0000\u200b  ')).toBe('');
    expect(Array.from(normalizeSeed('🙂'.repeat(90)))).toHaveLength(48);
    expect(displayName('copper heron 412')).toBe('Copper Heron 412');
  });
  it('normalizing twice changes nothing', () => {
    for (const seed of [...SEEDS, 'İstanbul', 'e\u0301 é', `${'a'.repeat(47)} b`]) {
      const once = normalizeSeed(seed);
      expect(normalizeSeed(once)).toBe(once);
    }
  });
  it('draws unbiased integers', () => {
    const rng = createRng('fair', 'test');
    const bins = new Array<number>(7).fill(0);
    for (let i = 0; i < 70_000; i++) bins[rng.int(7)]!++;
    // 6 degrees of freedom; 22.5 is the 99.9th percentile.
    expect(bins.reduce((sum, n) => sum + (n - 10_000) ** 2 / 10_000, 0)).toBeLessThan(22.5);
    expect(() => rng.int(0)).toThrow(RangeError);
  });
});

describe('composer', () => {
  it('spreads hits evenly', () => {
    expect(euclid(3, 8)).toEqual([0, 3, 6]);
    expect(euclid(4, 16)).toEqual([0, 4, 8, 12]);
  });
  it('writes playable music for 1500 seeds', () => {
    for (let i = 0; i < 1500; i++) {
      const song = compose(createRng(`song ${i}`, 'music'));
      const where = `song ${i}`;
      expect(song.lanes.length, where).toBeGreaterThanOrEqual(9);
      expect(song.lanes.length, where).toBeLessThanOrEqual(14);
      expect(song.steps, where).toBe(song.stepsPerBar * 4);
      expect(song.pegs.length, where).toBeGreaterThan(24);
      const cells = new Set(song.pegs.map((p) => p.lane * 64 + p.step));
      expect(cells.size, where).toBe(song.pegs.length);
      for (const { lane, step } of song.pegs) {
        expect(song.lanes[lane], where).toBeDefined();
        expect(step >= 0 && step < song.steps, where).toBe(true);
      }
      // Every bar starts on its chord root.
      for (let bar = 0; bar < 4; bar++) {
        const bass = song.pegs.filter(
          (p) => p.step === bar * song.stepsPerBar && song.lanes[p.lane]!.kind === 'bar' && song.lanes[p.lane]!.midi < 60,
        );
        expect(bass, where).toHaveLength(1);
      }
      const melody = song.lanes.filter((l) => l.kind === 'bar' && l.midi >= 62).map((l) => l.midi);
      expect(melody, where).toEqual([...melody].sort((a, b) => a - b));
    }
  });
  it('gives different seeds different tunes', () => {
    const tunes = new Set<string>();
    for (let i = 0; i < 1000; i++) tunes.add(JSON.stringify(buildMachine(`tune ${i}`).pegs));
    expect(tunes.size).toBe(1000);
  });
});
