import { describe, expect, it } from 'vitest';
import { decodeLink, encodeLink } from '../src/core/codec';
import { MATERIALS, buildMachine, pegId, type Machine } from '../src/core/machine';
import { SEEDS } from './helpers';

const open = (link: string): Machine => {
  const d = decodeLink(link);
  if (!d.ok) throw new Error(d.reason);
  return buildMachine(d.seed, d.tuning);
};

describe('links', () => {
  it('an untouched machine is just its name', () => {
    expect(encodeLink(buildMachine('Copper Heron 412'))).toBe('1.copper-heron-412');
  });
  it.each([...SEEDS, 'a.b.c', '50% off?', '#hash/&=+', "o'neill"])('%s survives the trip', (seed) => {
    const machine = buildMachine(seed);
    const back = open(`#${encodeLink(machine)}`);
    expect(back).toEqual(machine);
    expect(encodeLink(machine)).toMatch(/^[\w.%~!*'()-]+$/);
  });
  it('edits survive the trip', () => {
    let state = 7;
    const random = (n: number): number => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) % n;
    for (let i = 0; i < 300; i++) {
      const base = buildMachine(`trip ${i}`);
      const pegs = new Map(base.pegs.map((p) => [pegId(p), p]));
      for (let k = random(40); k > 0; k--) {
        const p = { lane: random(base.lanes.length), step: random(base.steps) };
        if (!pegs.delete(pegId(p)) && pegs.size < 60) pegs.set(pegId(p), p);
      }
      const edited = buildMachine(base.seed, {
        change: random(5),
        material: MATERIALS[random(4)]!,
        pegs: [...pegs.values()],
      });
      const link = encodeLink(edited);
      expect(open(link)).toEqual(edited);
      expect(link.length).toBeLessThan(120);
    }
  });
  it('never throws, and catches nearly all damage', () => {
    const base = buildMachine('fragile');
    const link = encodeLink(buildMachine('fragile', { change: (base.change + 1) % 5, pegs: base.pegs.slice(5) }));
    const start = link.lastIndexOf('.') + 1;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let tried = 0;
    let missed = 0;
    for (let i = start; i < link.length; i++)
      for (const c of alphabet) {
        if (c === link[i]) continue;
        const d = decodeLink(link.slice(0, i) + c + link.slice(i + 1));
        tried++;
        if (d.ok && encodeLink(buildMachine(d.seed, d.tuning)) !== link) missed++;
      }
    expect(tried).toBeGreaterThan(500);
    expect(missed / tried).toBeLessThan(0.01);
    for (let i = 0; i < link.length; i++) expect(() => decodeLink(link.slice(0, i))).not.toThrow();
  });
  it('explains what is wrong with a bad link', () => {
    expect(decodeLink('')).toMatchObject({ ok: false, reason: 'empty' });
    expect(decodeLink('#9.future')).toMatchObject({ ok: false, reason: 'version' });
    expect(decodeLink('#1.')).toMatchObject({ ok: false, reason: 'damaged', seed: null });
    expect(decodeLink('#1.%E0%A4%A')).toMatchObject({ ok: false, reason: 'damaged', seed: null });
    expect(decodeLink('#1.otter.!!!')).toMatchObject({ ok: false, reason: 'damaged', seed: 'otter' });
    expect(decodeLink(`#1.otter.${'A'.repeat(5000)}`)).toMatchObject({ ok: false, seed: 'otter' });
    expect(decodeLink('#1.otter.AAAA.BBBB')).toMatchObject({ ok: false, seed: 'otter' });
  });
});
