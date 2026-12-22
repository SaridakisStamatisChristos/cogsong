/**
 * From a seed to a complete machine: song, gears, geometry and timing.
 *
 * World units: 1 unit is 3 mm, so the machine is about 3 m tall and gravity is
 * 3270 units/s^2. Time is whole microseconds everywhere in the core.
 */
import { compose, type Lane, type Peg, type Song } from './composer';
import {
  bpmOf,
  CHANGE_GEARS,
  chooseTrain,
  GEAR_MODULE,
  loopMicros,
  type GearTrain,
} from './gears';
import { createRng, normalizeSeed, type Rng } from './rng';

export const WORLD = { x: -14, y: -78, width: 1044, height: 1052 } as const;
export const GRAVITY = 3270;
export const MARBLE_R = 8;
export const TUBE_CAPACITY = 6;

export const DRUM = { x0: 300, x1: 888, y: 165, r: 78 } as const;
export const RAIL_Y = 284;
export const RAIL_END_X = 284;
export const GATE_Y = 389;
export const PAN_Y = 880;
export const LIFT = { x: 932, half: 18, topY: 165, bottomY: 892, spacing: 34 } as const;
export const FOOT_X = LIFT.x - LIFT.half;

/** The rail falls gently to the left, the pan to the right. */
export const railY = (x: number): number => RAIL_Y + (FOOT_X - x) * 0.014;
export const panY = (x: number): number => PAN_Y - (FOOT_X - x) * 0.02;

/** Rolling speed in the pan and on the rail, units per second. */
export const ROLL_SPEED = 560;
/** Fraction of impact speed a marble keeps when it bounces. */
export const RESTITUTION = 0.42;
/** Speed towards the viewer after a bounce: bars tilt forward, so marbles clear the ones below. */
export const FORWARD_SPEED = 190;
/** Tubes and bars hang this far behind the rail, so rolling marbles pass in front of them. */
export const SETBACK = 2 * MARBLE_R;
/** Gap between the drum starting and the first beat, so early marbles have time to fall. */
export const LEAD_US = 600_000;

export const MATERIALS = ['brass', 'rosewood', 'glass', 'steel'] as const;
export type Material = (typeof MATERIALS)[number];
export const LIVERY_COUNT = 6;
export const FIGURES = ['bird', 'moon', 'fish'] as const;
export type Figure = (typeof FIGURES)[number];

/** Centre of a resting marble when the gate lets go. */
export const RELEASE_Y = GATE_Y - MARBLE_R;

export interface LaneGeometry extends Lane {
  x: number;
  /** Top surface of the bar. */
  y: number;
  length: number;
  /** Gate to strike. */
  fallUs: number;
  /** Strike to pan. */
  bounceUs: number;
  /** Gate to pan when the bar has been taken out. */
  missUs: number;
}

export interface Shaft {
  x: number;
  y: number;
}

/** What a person can change. Everything else follows from the seed. */
export interface Tuning {
  change: number;
  material: Material;
  pegs: Peg[];
}

export interface Machine {
  seed: string;
  song: Song;
  lanes: LaneGeometry[];
  pegs: Peg[];
  steps: number;
  train: GearTrain;
  change: number;
  loopUs: number;
  bpm: number;
  material: Material;
  livery: number;
  figure: Figure;
  /** Lift buckets passing the pan per drum turn. */
  buckets: number;
  shafts: { crank: Shaft; second: Shaft; third: Shaft; drum: Shaft };
}

export const secondsToUs = (s: number): number => Math.round(s * 1e6);
export const fallUs = (distance: number): number => secondsToUs(Math.sqrt((2 * distance) / GRAVITY));

/** Upward speed just after hitting a bar `drop` units below the gate. */
export const bounceSpeed = (drop: number): number => RESTITUTION * Math.sqrt(2 * GRAVITY * drop);

/** Microseconds from drum zero to a step, swing included. */
export function stepTimeUs(song: Song, loopUs: number, step: number): number {
  const hundredths = step * 100 + (step % 2 === 1 ? song.swing : 0);
  return Math.floor((hundredths * loopUs) / (song.steps * 100));
}

/** Most pegs the lift can keep supplied without marbles touching on the rail. */
export function maxPegs(loopUs: number): number {
  const spaced = Math.floor((ROLL_SPEED * loopUs) / 1e6 / (2 * MARBLE_R + 2));
  return Math.min(120, spaced - 8);
}

/** Slowest to fastest lift gearing worth trying for this many pegs. */
export function liftOptions(pegs: number, loopUs: number): number[] {
  const fastest = maxPegs(loopUs) + 8;
  const slowest = Math.min(fastest, Math.max(40, Math.ceil((pegs + 6) / 4) * 4));
  const middle = Math.round((slowest + fastest) / 2);
  return [...new Set([slowest, middle, fastest])];
}

const PROFILES: readonly ((t: number) => number)[] = [
  (t) => 1 - t,
  (t) => t,
  (t) => Math.abs(2 * t - 1),
  (t) => 1 - Math.abs(2 * t - 1),
  (t) => (t < 0.5 ? 1 - 2 * t : 2 - 2 * t),
];

function placeLanes(song: Song, profile: number): LaneGeometry[] {
  const count = song.lanes.length;
  const pitch = (DRUM.x1 - DRUM.x0) / count;
  const bars = song.lanes.filter((l) => l.kind === 'bar');
  const lowest = Math.min(...bars.map((l) => l.midi));
  const longest = pitch - 7;
  return song.lanes.map((lane, i) => {
    const t = count > 1 ? i / (count - 1) : 0;
    const x = DRUM.x0 + pitch * (i + 0.5);
    const y = Math.round(500 + 290 * PROFILES[profile]!(t));
    // A free bar's pitch goes with 1/length^2, so length goes with 2^(-semitones/24).
    const length =
      lane.kind === 'bar' ? Math.max(17, longest * 2 ** (-(lane.midi - lowest) / 24)) : longest;
    const drop = y - MARBLE_R - RELEASE_Y;
    const toPan = panY(x) - y;
    const v = bounceSpeed(drop);
    return {
      ...lane,
      x,
      y,
      length,
      fallUs: fallUs(drop),
      bounceUs: secondsToUs((v + Math.sqrt(v * v + 2 * GRAVITY * toPan)) / GRAVITY),
      missUs: fallUs(panY(x) - MARBLE_R - RELEASE_Y),
    };
  });
}

function placeShafts(rng: Rng, train: GearTrain): Machine['shafts'] {
  const drum = { x: 145, y: DRUM.y };
  const spread = (a: number, b: number): number => ((a + b) * GEAR_MODULE) / 2;
  // Zigzag down the left column. Big wheels must stay inside x = 14..292.
  const hang = (from: Shaft, distance: number, dx: number): Shaft => {
    const x = Math.max(from.x - distance, Math.min(from.x + distance, dx));
    return { x, y: from.y + Math.sqrt(distance * distance - (x - from.x) ** 2) };
  };
  const reach = (teeth: number): number => ((teeth + 2) * GEAR_MODULE) / 2;
  const side = rng.chance(50) ? 1 : -1;
  const slack = (teeth: number): number => Math.max(0, 139 - reach(teeth));
  const third = hang(drum, spread(...CHANGE_GEARS[0]!), 153 + side * slack(train.z4));
  const second = hang(third, spread(train.z3, train.z4), 153 - side * slack(train.z2));
  const crank = hang(second, spread(train.z1, train.z2), 153 + side * 62);
  return { crank, second, third, drum };
}

export function nearestChange(train: GearTrain, beats: number, bpm: number): number {
  let best = 0;
  CHANGE_GEARS.forEach((_, i) => {
    const off = (c: number): number => Math.abs(bpmOf(loopMicros(train, c), beats) - bpm);
    if (off(i) < off(best)) best = i;
  });
  return best;
}

/** The machine a seed gives before anyone touches it. */
export function buildMachine(rawSeed: string, tuning?: Partial<Tuning>): Machine {
  const seed = normalizeSeed(rawSeed) || 'cogsong';
  const song = compose(createRng(seed, 'music'));
  const look = createRng(seed, 'look');
  const train = chooseTrain(createRng(seed, 'gears'), song.beats);
  const change = tuning?.change ?? nearestChange(train, song.beats, song.bpmWish);
  const loopUs = loopMicros(train, change);
  const pegs = sortPegs(tuning?.pegs ?? song.pegs);
  const livery = look.int(LIVERY_COUNT);
  const profile = look.int(PROFILES.length);
  const figure = look.pick(FIGURES);
  const material = tuning?.material ?? look.pick(MATERIALS);
  return {
    seed,
    song,
    lanes: placeLanes(song, profile),
    pegs,
    steps: song.steps,
    train,
    change,
    loopUs,
    bpm: bpmOf(loopUs, song.beats),
    material,
    livery,
    figure,
    buckets: liftOptions(pegs.length, loopUs)[0]!,
    shafts: placeShafts(createRng(seed, 'shafts'), train),
  };
}

export const sortPegs = (pegs: readonly Peg[]): Peg[] =>
  [...pegs].sort((a, b) => a.step - b.step || a.lane - b.lane);

export const pegId = (peg: Peg): number => peg.lane * 64 + peg.step;
