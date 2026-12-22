import { describe, expect, it } from 'vitest';
import { bpmOf, CHANGE_GEARS, GEAR_MODULE, gearOutline, loopMicros, meshAngle } from '../src/core/gears';
import { buildMachine } from '../src/core/machine';

type Point = [number, number];

function placed(teeth: number, angle: number, x: number, y: number): Point[] {
  const flat = gearOutline(teeth);
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const out: Point[] = [];
  for (let i = 0; i < flat.length; i += 2)
    out.push([x + flat[i]! * cos - flat[i + 1]! * sin, y + flat[i]! * sin + flat[i + 1]! * cos]);
  return out;
}

/** How deep a point is inside a polygon; 0 when outside. */
function depth([px, py]: Point, poly: readonly Point[]): number {
  let inside = false;
  let nearest = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[i]!;
    const [bx, by] = poly[j]!;
    if (ay > py !== by > py && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
    const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
    nearest = Math.min(nearest, Math.hypot(px - ax - t * (bx - ax), py - ay - t * (by - ay)));
  }
  return inside ? nearest : 0;
}

/** Deepest overlap of two meshed gears over a full tooth pitch. */
function worstOverlap(za: number, zb: number, direction: number, slip = 0): number {
  const distance = ((za + zb) * GEAR_MODULE) / 2;
  const [bx, by] = [distance * Math.cos(direction), distance * Math.sin(direction)];
  let worst = 0;
  for (let i = 0; i < 24; i++) {
    const a = 0.3 + ((2 * Math.PI) / za) * (i / 24);
    const one = placed(za, a, 0, 0);
    const two = placed(zb, meshAngle(a, za, zb, direction) + slip, bx, by);
    for (const p of one) if (Math.hypot(p[0] - bx, p[1] - by) < distance) worst = Math.max(worst, depth(p, two));
    for (const p of two) if (Math.hypot(...p) < distance) worst = Math.max(worst, depth(p, one));
  }
  return worst;
}

describe('gear teeth', () => {
  it.each([...CHANGE_GEARS, [18, 50], [24, 34], [21, 44]] as [number, number][])(
    '%i drives %i without teeth cutting into each other',
    (za, zb) => {
      // Under 1% of a tooth's height, whatever direction the pair points in.
      for (const direction of [0, 1.1, -1.7]) expect(worstOverlap(za, zb, direction)).toBeLessThan(0.1);
    },
  );
  it('would notice teeth that do not mesh', () => {
    expect(worstOverlap(20, 46, 0.4, Math.PI / 46)).toBeGreaterThan(1);
  });
  it('turns the driven gear backwards by the tooth ratio', () => {
    const step = meshAngle(0.7, 18, 48, 0.2) - meshAngle(0.5, 18, 48, 0.2);
    expect(step).toBeCloseTo((-0.2 * 18) / 48, 12);
  });
});

describe('gear train', () => {
  it('fits the frame and keeps every tempo playable', () => {
    for (let i = 0; i < 1000; i++) {
      const m = buildMachine(`train ${i}`);
      const { z1, z2, z3, z4 } = m.train;
      CHANGE_GEARS.forEach(([z5, z6], change) => {
        const loop = loopMicros(m.train, change);
        expect(loop).toBe(Math.round((1e6 * z2 * z4 * z6) / (z1 * z3 * z5)));
        const bpm = bpmOf(loop, m.song.beats);
        expect(bpm).toBeGreaterThan(59);
        expect(bpm).toBeLessThan(149);
      });
      const gap = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y);
      const { crank, second, third, drum } = m.shafts;
      expect(gap(crank, second)).toBeCloseTo(((z1 + z2) * GEAR_MODULE) / 2, 6);
      expect(gap(second, third)).toBeCloseTo(((z3 + z4) * GEAR_MODULE) / 2, 6);
      expect(gap(third, drum)).toBeCloseTo((66 * GEAR_MODULE) / 2, 6);
      for (const [at, z] of [[second, z2], [third, z4], [drum, 48]] as const) {
        const reach = ((z + 2) * GEAR_MODULE) / 2;
        expect(at.x - reach).toBeGreaterThan(-14);
        expect(at.x + reach).toBeLessThan(300);
      }
      expect(crank.y).toBeLessThan(712);
    }
  });
});
