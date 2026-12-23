import { describe, expect, it } from 'vitest';
import {
  GRAVITY,
  LEAD_US,
  MARBLE_R,
  RELEASE_Y,
  buildMachine,
  maxPegs,
  stepTimeUs,
} from '../src/core/machine';
import { prove, tooClose, tryMarbles } from '../src/core/prove';
import { COAST_US, INTACT, SPIN_UP_US, Sim, type Marble } from '../src/core/sim';
import { proven, SEEDS } from './helpers';

const heard = (sim: Sim): string[] => {
  const out: string[] = [];
  sim.onStrike = ({ lane, at }) => out.push(`${at}:${lane}`);
  return out;
};

describe('every note is a marble', () => {
  it.each(SEEDS)('%s strikes exactly what is pegged, exactly on time', (seed) => {
    const { machine, proof } = proven(seed);
    const sim = new Sim(machine, proof.marbles);
    const got = heard(sim);
    const turns = 12;
    sim.advance(turns * machine.loopUs + LEAD_US - 1);
    const want: string[] = [];
    for (let turn = 0; turn < turns; turn++)
      for (const { lane, step } of machine.pegs)
        want.push(`${LEAD_US + turn * machine.loopUs + stepTimeUs(machine.song, machine.loopUs, step)}:${lane}`);
    const early = got.filter((s) => Number(s.split(':')[0]) < turns * machine.loopUs + LEAD_US);
    expect(early.sort()).toEqual(want.sort());
    expect(sim.starved).toBe(0);
  });

  it('fall times agree with stepping gravity numerically', () => {
    for (const lane of buildMachine('gravity').lanes) {
      const dt = 1e-5;
      let [y, v, t] = [RELEASE_Y, 0, 0];
      while (y < lane.y - MARBLE_R) {
        v += GRAVITY * dt;
        y += v * dt;
        t += dt;
      }
      expect(Math.abs(t * 1e6 - lane.fallUs)).toBeLessThan(60);
    }
  });
});

describe('marbles behave like marbles', () => {
  it.each(SEEDS)('%s: none appear, vanish, jump or pass through each other', (seed) => {
    const { machine, proof } = proven(seed);
    const sim = new Sim(machine, proof.marbles);
    const dt = 4000;
    let before = new Map<number, [number, number, number]>();
    let closest = Infinity;
    for (let t = dt; t < machine.loopUs * 3; t += dt) {
      sim.advance(t);
      const now = new Map<number, [number, number, number]>();
      const free: [Marble, number, number, number][] = [];
      sim.eachPosition((x, y, z, marble) => {
        now.set(marble.id, [x, y, z]);
        // The pan is several marbles deep, so there they may overlap in this view.
        if (marble.phase !== 'pan') free.push([marble, x, y, z]);
      });
      expect(now.size).toBe(proof.marbles);
      for (const [id, [x, y, z]] of now) {
        const old = before.get(id);
        if (!old) continue;
        const moved = Math.hypot(x - old[0], y - old[1], z - old[2]);
        // Nothing falls faster than from gate to pan (about 1800/s), plus settling onto a ramp.
        if (moved > 13) throw new Error(`${seed} t=${t} marble ${id} moved ${moved.toFixed(1)}`);
      }
      before = now;
      for (let i = 0; i < free.length; i++)
        for (let j = i + 1; j < free.length; j++) {
          const [, ax, ay, az] = free[i]!;
          const [, bx, by, bz] = free[j]!;
          if (Math.abs(ax - bx) > 16 || Math.abs(ay - by) > 16) continue;
          const d = Math.hypot(ax - bx, ay - by, az - bz);
          if (d < closest) closest = d;
          if (d < 2 * MARBLE_R - 2)
            throw new Error(
              `${seed} t=${t} ${free[i]![0].phase}/${free[j]![0].phase} ${d.toFixed(1)} apart at ${ax.toFixed(0)},${ay.toFixed(0)}`,
            );
        }
    }
    expect(closest).toBeGreaterThan(2 * MARBLE_R - 2);
  });
});

describe('running forever', () => {
  it('the repeating state really does repeat, long after the proof stopped looking', () => {
    for (const seed of SEEDS) {
      const { machine, proof } = proven(seed);
      const sim = new Sim(machine, proof.marbles);
      sim.advance(proof.settles * machine.loopUs);
      const key = sim.stateKey();
      sim.advance((proof.settles + proof.period * 60) * machine.loopUs);
      expect(sim.stateKey()).toBe(key);
      expect(sim.starved).toBe(0);
    }
  });
  it('gives the same result however the time is cut up', () => {
    const { machine, proof } = proven('steps');
    const one = new Sim(machine, proof.marbles);
    const many = new Sim(machine, proof.marbles);
    one.advance(machine.loopUs * 3);
    let t = 0;
    for (let i = 1; t < machine.loopUs * 3; i++) many.advance((t = Math.min(machine.loopUs * 3, t + 1 + ((i * 7919) % 40_000))));
    expect(many.stateKey()).toBe(one.stateKey());
    expect(many.strikes).toBe(one.strikes);
  });
  it('rejects a machine with too few marbles', () => {
    expect(tryMarbles(buildMachine('stamatis'), 6)).toBeNull();
  });
  it('refuses too many pegs and pegs closer than a tube can follow', () => {
    const base = buildMachine('limits', { change: 6 });
    const full = base.lanes.flatMap((_, lane) => Array.from({ length: base.steps / 2 }, (_, i) => ({ lane, step: i * 2 })));
    expect(prove(buildMachine('limits', { pegs: full }))).toEqual({ ok: false, reason: 'too-many-pegs' });
    let swung = 0;
    for (let i = 0; swung === 0; i++) {
      const m = buildMachine(`swing ${i}`);
      if (m.song.swing !== 30) continue;
      swung++;
      const pegs = [{ lane: 3, step: 1 }, { lane: 3, step: 2 }];
      expect(tooClose(buildMachine(m.seed, { change: 6, pegs }))).toBe(true);
      // The end of the drum is next to its start.
      const wrap = [{ lane: 3, step: 0 }, { lane: 3, step: m.steps - 1 }];
      expect(tooClose(buildMachine(m.seed, { change: 6, pegs: wrap }))).toBe(true);
      expect(tooClose(buildMachine(m.seed, { change: 0, pegs }))).toBe(false);
    }
  });
  it('runs with no pegs and with one', () => {
    expect(prove(buildMachine('bare', { pegs: [] })).ok).toBe(true);
    expect(prove(buildMachine('bare', { pegs: [{ lane: 0, step: 0 }] })).ok).toBe(true);
  });
});

describe('pulling it apart', () => {
  it('without the lift the song runs dry, and comes back with it', () => {
    const { machine, proof } = proven('take apart');
    const sim = new Sim(machine, proof.marbles);
    sim.advance(3e6);
    sim.breakParts({ ...INTACT, lift: true });
    sim.advance(sim.now + machine.loopUs * 40);
    const dry = sim.strikes;
    sim.advance(sim.now + machine.loopUs);
    const missed = sim.starved;
    expect(sim.strikes - dry).toBeLessThan(machine.pegs.length / 2);
    expect(missed).toBeGreaterThan(0);
    sim.breakParts(INTACT);
    sim.advance(sim.now + machine.loopUs * 6);
    const starved = sim.starved;
    const back = sim.strikes;
    sim.advance(sim.now + machine.loopUs * 4);
    expect(sim.starved).toBe(starved);
    expect(sim.strikes - back).toBe(machine.pegs.length * 4);
    expect(sim.marbles).toHaveLength(proof.marbles);
  });
  it('without the middle gear the drum coasts to a stop, then picks up where it was', () => {
    const { machine, proof } = proven('stalled');
    const sim = new Sim(machine, proof.marbles);
    const got = heard(sim);
    sim.advance(5e6);
    const pulled = sim.now;
    const from = sim.drum.at(pulled);
    sim.breakParts({ ...INTACT, drive: true });
    let last = from;
    let speed = Infinity;
    for (let t = 1e5; t <= COAST_US; t += 1e5) {
      sim.advance(pulled + t);
      const reading = sim.drum.at(sim.now);
      expect(reading - last).toBeGreaterThanOrEqual(0);
      expect(reading - last).toBeLessThanOrEqual(speed);
      speed = reading - last;
      last = reading;
    }
    // Slowing evenly from full speed covers half the distance.
    expect(Math.abs(last - from - COAST_US / 2)).toBeLessThan(2);
    expect(got.some((s) => Number(s.split(':')[0]) > pulled + 600_000)).toBe(true);
    sim.advance(sim.now + 1e6);
    const strikes = sim.strikes;
    sim.advance(sim.now + 30e6);
    expect(sim.strikes).toBe(strikes);
    expect(sim.drum.at(sim.now)).toBe(last);

    const back = sim.now;
    sim.breakParts(INTACT);
    sim.advance(back + SPIN_UP_US);
    expect(Math.abs(sim.drum.at(sim.now) - last - SPIN_UP_US / 2)).toBeLessThan(2);
    sim.advance(sim.now + machine.loopUs * 6);
    const [starved, before] = [sim.starved, sim.strikes];
    sim.advance(sim.now + machine.loopUs * 4);
    expect(sim.starved).toBe(starved);
    expect(sim.strikes - before).toBe(machine.pegs.length * 4);
  });
  it('survives the gear and lift going in and out at any moment, cut up any way', () => {
    const { machine, proof } = proven('fidget');
    const run = (chop: number): string => {
      let state = 99;
      const random = (n: number): number => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) % n;
      const sim = new Sim(machine, proof.marbles);
      let end = 0;
      for (let i = 0; i < 80; i++) {
        end += random(1_500_000);
        while (sim.now < end) {
          const before = sim.drum.at(sim.now);
          sim.advance(Math.min(end, sim.now + chop));
          expect(sim.drum.at(sim.now)).toBeGreaterThanOrEqual(before);
        }
        sim.breakParts({ ...INTACT, drive: random(2) === 1, lift: random(4) === 1 });
        if (i % 10 === 5) sim.retune(machine, proof.marbles);
      }
      sim.breakParts(INTACT);
      sim.advance(sim.now + machine.loopUs * 12);
      const [starved, strikes] = [sim.starved, sim.strikes];
      sim.advance(sim.now + machine.loopUs * 3);
      expect(sim.starved).toBe(starved);
      expect(sim.strikes - strikes).toBe(machine.pegs.length * 3);
      expect(sim.marbles).toHaveLength(proof.marbles);
      return `${sim.strikes} ${sim.stateKey()}`;
    };
    expect(run(16_667)).toBe(run(1e9));
  });
  it('without a bar its marbles fall through unheard and still come round', () => {
    const { machine, proof } = proven('gap tooth');
    const lane = machine.pegs[0]!.lane;
    const sim = new Sim(machine, proof.marbles);
    sim.breakParts({ ...INTACT, bars: new Set([lane]) });
    const got = heard(sim);
    sim.advance(machine.loopUs * 8);
    expect(got.length).toBeGreaterThan(100);
    expect(got.some((s) => s.endsWith(`:${lane}`))).toBe(false);
    expect(sim.starved).toBe(0);
  });
});

describe('editing while it runs', () => {
  it('survives 60 random edits and still plays exactly what is pegged', () => {
    let state = 12345;
    const random = (n: number): number => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) % n;
    let { machine, proof } = proven('live edits');
    const sim = new Sim(machine, proof.marbles);
    let applied = 0;
    for (let i = 0; i < 60; i++) {
      sim.advance(sim.now + random(900_000));
      const lane = random(machine.lanes.length);
      const step = random(machine.steps);
      const without = machine.pegs.filter((p) => p.lane !== lane || p.step !== step);
      const pegs = without.length < machine.pegs.length ? without : [...machine.pegs, { lane, step }];
      const change = i % 9 === 0 ? random(7) : machine.change;
      if (pegs.length > maxPegs(machine.loopUs)) continue;
      const verdict = prove(buildMachine(machine.seed, { pegs, change, material: machine.material }));
      if (!verdict.ok) continue;
      applied++;
      ({ machine, proof } = verdict);
      sim.retune(machine, proof.marbles);
    }
    expect(applied).toBeGreaterThan(40);
    sim.advance(sim.now + machine.loopUs * 8);
    const starved = sim.starved;
    const before = sim.strikes;
    sim.advance(sim.now + machine.loopUs * 5);
    expect(sim.starved).toBe(starved);
    expect(sim.strikes - before).toBe(machine.pegs.length * 5);
    expect(sim.marbles.length).toBeGreaterThanOrEqual(proof.marbles);
    expect(new Set(sim.marbles.map((m) => m.id)).size).toBe(sim.marbles.length);
  });
});
