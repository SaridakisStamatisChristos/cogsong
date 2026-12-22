/**
 * The gear train. Three compound stages turn one crank revolution per second
 * into one drum revolution per loop:
 *
 *   crank z1 : z2 = z3 : z4 = z5 : z6 drum
 *
 * The last pair is the set of change gears. Every pair has the same tooth sum,
 * so the shafts never move when the tempo does.
 */
import type { Rng } from './rng';

export const CRANK_PERIOD_US = 1_000_000;
export const GEAR_MODULE = 5;
const PRESSURE_ANGLE = (20 * Math.PI) / 180;

export const CHANGE_GEARS: readonly (readonly [number, number])[] = [
  [18, 48],
  [20, 46],
  [22, 44],
  [24, 42],
  [26, 40],
  [28, 38],
  [30, 36],
];

export interface GearTrain {
  z1: number;
  z2: number;
  z3: number;
  z4: number;
}

/** First two stages, chosen so all seven change gears stay between 60 and 150 bpm. */
export function chooseTrain(rng: Rng, beats: number): GearTrain {
  const options: GearTrain[] = [];
  for (let z1 = 18; z1 <= 24; z1++)
    for (let z3 = 18; z3 <= 24; z3++)
      for (let z2 = 34; z2 <= 50; z2 += 2)
        for (let z4 = 34; z4 <= 50; z4 += 2) {
          // bpm = 60 * beats / (z2 z4 z6 / (z1 z3 z5)), compared in integers.
          const fast = 60 * beats * z1 * z3 * 30 <= 148 * z2 * z4 * 36;
          const slow = 60 * beats * z1 * z3 * 18 >= 60 * z2 * z4 * 48;
          if (fast && slow) options.push({ z1, z2, z3, z4 });
        }
  if (options.length === 0) throw new Error(`no gear train for ${beats} beats`);
  return rng.pick(options);
}

/** One drum turn, in whole microseconds. */
export function loopMicros(train: GearTrain, change: number): number {
  const [z5, z6] = CHANGE_GEARS[change]!;
  return Math.round(
    (CRANK_PERIOD_US * train.z2 * train.z4 * z6) / (train.z1 * train.z3 * z5),
  );
}

export function bpmOf(loopUs: number, beats: number): number {
  return (60_000_000 * beats) / loopUs;
}

const involute = (a: number): number => Math.tan(a) - a;

/**
 * Outline of an involute spur gear, 20 degree pressure angle, tooth 0 centred
 * on angle 0. Flat [x, y, x, y, ...].
 */
export function gearOutline(teeth: number, module = GEAR_MODULE, flankSteps = 5): number[] {
  const pitch = (teeth * module) / 2;
  const base = pitch * Math.cos(PRESSURE_ANGLE);
  const tip = pitch + module;
  const root = pitch - 1.25 * module;
  const backlash = (0.04 * module) / pitch;
  const half = Math.PI / (2 * teeth) + involute(PRESSURE_ANGLE) - backlash / 2;
  const start = Math.max(base, root);
  const flank: [number, number][] = [];
  if (root < base) flank.push([root, half]);
  for (let i = 0; i <= flankSteps; i++) {
    const r = start + ((tip - start) * i) / flankSteps;
    flank.push([r, half - involute(Math.acos(Math.min(1, base / r)))]);
  }
  const out: number[] = [];
  for (let k = 0; k < teeth; k++) {
    const mid = (2 * Math.PI * k) / teeth;
    for (const [r, h] of flank) out.push(r * Math.cos(mid - h), r * Math.sin(mid - h));
    for (let i = flank.length - 1; i >= 0; i--) {
      const [r, h] = flank[i]!;
      out.push(r * Math.cos(mid + h), r * Math.sin(mid + h));
    }
  }
  return out;
}

/**
 * Angle of a driven gear, given its driver, so a tooth always meets a gap.
 * `direction` points from the driver's centre to the driven gear's centre.
 */
export function meshAngle(
  driver: number,
  driverTeeth: number,
  drivenTeeth: number,
  direction: number,
): number {
  return (
    direction +
    Math.PI -
    Math.PI / drivenTeeth +
    ((direction - driver) * driverTeeth) / drivenTeeth
  );
}
