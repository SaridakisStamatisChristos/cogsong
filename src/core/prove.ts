/**
 * Does this machine run forever?
 *
 * The cycle is deterministic and its state is finite once written down relative
 * to the start of a drum turn. So: run turn after turn and write the state down.
 * If a state comes back and no gate opened on an empty tube on the way, the
 * machine repeats that stretch forever and never misses a note.
 */
import {
  FOOT_X,
  LIFT,
  MARBLE_R,
  PAN_Y,
  RAIL_Y,
  ROLL_SPEED,
  TUBE_CAPACITY,
  fallUs,
  liftOptions,
  maxPegs,
  stepTimeUs,
  type Machine,
} from './machine';
import { Sim } from './sim';

const MAX_TURNS = 48;

export interface Proof {
  marbles: number;
  /** Turns before the cycle settles. */
  settles: number;
  /** Turns in the repeating cycle. */
  period: number;
}

export type Verdict =
  | { ok: true; machine: Machine; proof: Proof }
  | { ok: false; reason: 'too-many-pegs' | 'too-close' | 'starves' };

export function tryMarbles(machine: Machine, marbles: number): Proof | null {
  const sim = new Sim(machine, marbles);
  const seen = new Map<string, number>();
  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    sim.advance(turn * machine.loopUs);
    if (sim.starved > 0) return null;
    const key = sim.stateKey();
    const before = seen.get(key);
    if (before !== undefined) return { marbles, settles: before, period: turn - before };
    seen.set(key, turn);
  }
  return null;
}

/** Marbles that must be out of the tubes at any moment, by Little's law. */
function inFlight(machine: Machine): number {
  const ride = ((PAN_Y - RAIL_Y) * machine.loopUs) / (LIFT.spacing * machine.buckets);
  let total = 0;
  for (const { lane } of machine.pegs) {
    const g = machine.lanes[lane]!;
    total += g.fallUs + g.bounceUs + ride + ((2 * (FOOT_X - g.x)) / ROLL_SPEED) * 1e6;
  }
  return Math.ceil(total / machine.loopUs);
}

/** Time for the marbles in a tube to drop one place after the gate opens. */
const REFILL_US = fallUs(2 * MARBLE_R);

/** Are two pegs in one lane closer than a tube can follow? */
export function tooClose(machine: Machine): boolean {
  const last = new Map<number, number>();
  const first = new Map<number, number>();
  for (const { lane, step } of machine.pegs) {
    const at = stepTimeUs(machine.song, machine.loopUs, step);
    const before = last.get(lane);
    if (before !== undefined && at - before < REFILL_US) return true;
    if (before === undefined) first.set(lane, at);
    last.set(lane, at);
  }
  for (const [lane, at] of first) {
    if (at + machine.loopUs - last.get(lane)! < REFILL_US) return true;
  }
  return false;
}

/**
 * Choose the slowest lift gearing, and then a small number of marbles, that
 * provably keep the machine running. The returned machine has that gearing.
 */
export function prove(machine: Machine): Verdict {
  if (machine.pegs.length > maxPegs(machine.loopUs)) return { ok: false, reason: 'too-many-pegs' };
  if (tooClose(machine)) return { ok: false, reason: 'too-close' };
  const lanes = machine.lanes.length;
  for (const buckets of liftOptions(machine.pegs.length, machine.loopUs)) {
    const geared = { ...machine, buckets };
    const start = Math.max(lanes * 2, Math.min(lanes * TUBE_CAPACITY, inFlight(geared) + lanes));
    // Past full tubes and a full lift, more marbles only wait in the pan.
    const enough = lanes * TUBE_CAPACITY + Math.ceil((PAN_Y - RAIL_Y) / LIFT.spacing) + 60;
    for (let marbles = start; marbles <= enough; marbles += 4) {
      const proof = tryMarbles(geared, marbles);
      if (proof) return { ok: true, machine: geared, proof };
    }
  }
  return { ok: false, reason: 'starves' };
}
