/**
 * The marble cycle, as exact discrete events.
 *
 * tube -> (peg opens gate) -> fall -> bounce -> pan -> lift -> rail -> tube
 *
 * A marble on the rail turns back into the first tube whose mouth is clear.
 * A full tube is plugged by its own top marble, and a tube that has just taken
 * one is blocked until that marble has dropped, so the next one rolls on past. Nothing decides
 * where marbles go except that rule.
 *
 * Two kinds of time run side by side. Free marbles live in world time. The drum
 * and the lift live on their own clocks, which wind down when their drive is broken.
 */
import {
  FOOT_X,
  FORWARD_SPEED,
  GRAVITY,
  LEAD_US,
  LIFT,
  MARBLE_R,
  PAN_Y,
  RAIL_END_X,
  RAIL_Y,
  RELEASE_Y,
  ROLL_SPEED,
  SETBACK,
  TUBE_CAPACITY,
  bounceSpeed,
  fallUs,
  panY,
  railY,
  secondsToUs,
  stepTimeUs,
  type Machine,
} from './machine';

export type Phase = 'tube' | 'fall' | 'bounce' | 'miss' | 'pan' | 'lift' | 'rail' | 'chute';
const PHASE_CODE: Record<Phase, number> = {
  tube: 0,
  fall: 1,
  bounce: 2,
  miss: 3,
  pan: 4,
  lift: 5,
  rail: 6,
  chute: 7,
};

export interface Marble {
  id: number;
  phase: Phase;
  lane: number;
  /** Start of this phase, on the clock the phase uses. */
  since: number;
  /** End of this phase on the same clock. In a tube or the pan: when it comes to rest. */
  until: number;
  /** Where the phase started: height in a tube, x in the pan. */
  from: number;
  /** World time it left the rail for its tube. */
  entered: number;
  /** Downward speed when it last started falling inside a tube. */
  speed: number;
  /** Distance in front of the rail where it landed in the pan. */
  depth: number;
}

export interface Strike {
  lane: number;
  /** World time of impact, known a full fall ahead. */
  at: number;
}

export interface Breakage {
  /** Lanes whose bar has been taken out. */
  bars: ReadonlySet<number>;
  drive: boolean;
  lift: boolean;
}

export const INTACT: Breakage = { bars: new Set(), drive: false, lift: false };

const PAN_CENTRE = PAN_Y - MARBLE_R;
const RIDE = PAN_Y - RAIL_Y;
const CHUTE_US = fallUs(panY(RAIL_END_X) - railY(RAIL_END_X));
const PAN_GAP = 11;
/** Time for a marble to drop clear of a tube's mouth. */
const CLEAR_US = fallUs(2 * MARBLE_R);
const rollUs = (distance: number): number => secondsToUs(distance / ROLL_SPEED);
const slotY = (index: number): number => RELEASE_Y - index * 2 * MARBLE_R;

/** World time a wheel at full speed takes to coast to a stop, or to spin up again. */
export const COAST_US = 2_200_000;
export const SPIN_UP_US = 900_000;

/**
 * A clock that can wind down and up. Its rate runs from 0 to 1 and changes at a
 * steady pace, so its reading is a parabola during a change and a line after it.
 */
class Clock {
  private anchorWorld = 0;
  private anchorOwn = 0;
  private from = 1;
  private to = 1;
  /** World time the current change of rate takes. */
  private change = 0;

  private rate(world: number): number {
    const t = world - this.anchorWorld;
    return t >= this.change ? this.to : this.from + ((this.to - this.from) * t) / this.change;
  }
  at(world: number): number {
    const t = world - this.anchorWorld;
    const changing = Math.min(t, this.change);
    const mean = this.change > 0 ? (this.from + ((this.to - this.from) * changing) / (2 * this.change)) : 0;
    return this.anchorOwn + Math.floor(mean * changing) + this.to * Math.max(0, t - this.change);
  }
  /** First world microsecond at which this clock reads `own` or later. */
  toWorld(own: number): number {
    if (this.change === 0) {
      return this.to === 1 ? this.anchorWorld + (own - this.anchorOwn) : Infinity;
    }
    const settled = this.anchorWorld + this.change;
    const reading = this.at(settled);
    if (own > reading) return this.to === 1 ? settled + (own - reading) : Infinity;
    // Inside the change: the reading only ever grows, so bisect it.
    let low = this.anchorWorld;
    let high = settled;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (this.at(middle) >= own) high = middle;
      else low = middle + 1;
    }
    return low;
  }
  /** Head for full speed or for a stop, taking `full` microseconds for the whole range. */
  set(world: number, running: boolean, full: number): void {
    const to = running ? 1 : 0;
    if (to === this.to && !(full === 0 && this.rate(world) !== to)) return;
    const own = this.at(world);
    const from = this.rate(world);
    this.anchorOwn = own;
    this.anchorWorld = world;
    this.from = from;
    this.to = to;
    this.change = Math.round(Math.abs(to - from) * full);
  }
  /** Change the reading but not the speed. */
  jump(world: number, own: number): void {
    const from = this.rate(world);
    this.change = Math.max(0, this.anchorWorld + this.change - world);
    this.from = from;
    this.anchorOwn = own;
    this.anchorWorld = world;
  }
}

interface Release {
  lane: number;
  /** Drum time within one turn when the peg reaches its lever. */
  at: number;
  /** 1 when that happens in the turn after the one the note belongs to. */
  late: 0 | 1;
}

export function releaseSchedule(machine: Machine): Release[] {
  return machine.pegs
    .map(({ lane, step }): Release => {
      const raw =
        LEAD_US + stepTimeUs(machine.song, machine.loopUs, step) - machine.lanes[lane]!.fallUs;
      const late = raw >= machine.loopUs ? 1 : 0;
      return { lane, at: raw - late * machine.loopUs, late };
    })
    .sort((a, b) => a.at - b.at || a.lane - b.lane);
}

export class Sim {
  machine: Machine;
  now = 0;
  marbles: Marble[] = [];
  /** Gates that opened with no marble ready. Always 0 for a proven machine. */
  starved = 0;
  strikes = 0;
  overflowed = 0;
  longestQueue = 0;
  onStrike: ((strike: Strike) => void) | null = null;

  readonly drum = new Clock();
  readonly lift = new Clock();
  private broken: Breakage = INTACT;
  private releases: Release[];
  private cursor = 0;
  private turn = 0;
  private readonly tubes: Marble[][];
  /** World time each tube last took a marble. */
  private readonly taken: number[];
  /** Marbles in the pan in the order they reach the lift. */
  private queue: Marble[] = [];
  private nextBucket = 0;
  private lastPick = -1e9;

  constructor(machine: Machine, marbles: number) {
    this.machine = machine;
    this.releases = releaseSchedule(machine);
    this.tubes = machine.lanes.map(() => []);
    this.taken = machine.lanes.map(() => -1e9);
    this.addMarbles(marbles, true);
  }

  get breakage(): Breakage {
    return this.broken;
  }

  /**
   * At rest the tubes are filled evenly, then the lift's rising buckets are
   * loaded from the top down, and whatever is left waits in the pan. Marbles
   * added later by hand go straight to the pan.
   */
  private addMarbles(count: number, atRest: boolean): void {
    const lanes = this.tubes.length;
    const inTubes = atRest ? Math.min(count, lanes * TUBE_CAPACITY) : 0;
    const loaded = atRest ? Math.floor(RIDE / LIFT.spacing) : 0;
    for (let i = 0; i < count; i++) {
      const marble: Marble = {
        id: this.marbles.length,
        phase: 'pan',
        lane: 0,
        since: this.now,
        until: this.now,
        from: FOOT_X,
        entered: -1e9,
        speed: 0,
        depth: 0,
      };
      this.marbles.push(marble);
      if (i < inTubes) {
        const tube = this.tubes[i % lanes]!;
        marble.phase = 'tube';
        marble.lane = i % lanes;
        marble.from = slotY(tube.length);
        tube.push(marble);
      } else if (i - inTubes < loaded) {
        // Buckets that would have left the pan 1, 2, 3... intervals ago.
        marble.phase = 'lift';
        marble.since = -this.bucketTime(loaded - (i - inTubes));
        marble.until = marble.since + this.rideUs();
      } else {
        this.queue.push(marble);
      }
    }
  }

  /**
   * Swap in an edited version of the same machine without disturbing marbles
   * already on their way. The drum keeps its position in the bar.
   */
  retune(machine: Machine, marbles: number): void {
    const own = this.drum.at(this.now);
    const turns = Math.floor(own / this.machine.loopUs);
    const phase = own - turns * this.machine.loopUs;
    const position = Math.floor((phase * machine.loopUs) / this.machine.loopUs);
    // Marbles on the lift keep their height although the chain changes speed.
    const oldRide = this.rideUs();
    const liftNow = this.lift.at(this.now);
    this.machine = machine;
    const ride = this.rideUs();
    for (const marble of this.marbles) {
      if (marble.phase !== 'lift') continue;
      const done = (liftNow - marble.since) / oldRide;
      marble.since = liftNow - Math.floor(done * ride);
      marble.until = marble.since + ride;
    }
    this.releases = releaseSchedule(machine);
    this.turn = turns;
    this.drum.jump(this.now, turns * machine.loopUs + position);
    this.cursor = this.releases.findIndex((r) => r.at > position);
    if (this.cursor < 0) this.nextTurn();
    this.nextBucket = this.bucketAfter(liftNow);
    if (marbles > this.marbles.length) this.addMarbles(marbles - this.marbles.length, false);
  }

  breakParts(broken: Breakage): void {
    const { drive, lift } = this.broken;
    this.broken = broken;
    const pace = broken.drive ? COAST_US : SPIN_UP_US;
    this.drum.set(this.now, !broken.drive, pace);
    // The lift hangs off the end of the drum shaft, so it winds down with the
    // drum. Pulled out by itself, it stops at once.
    const alone = drive === broken.drive && lift !== broken.lift;
    this.lift.set(this.now, !broken.drive && !broken.lift, alone ? 0 : pace);
  }

  private nextTurn(): void {
    this.cursor = 0;
    this.turn++;
  }

  private rideUs(): number {
    return Math.round((RIDE * this.machine.loopUs) / (LIFT.spacing * this.machine.buckets));
  }
  private bucketTime(k: number): number {
    return Math.floor((k * this.machine.loopUs) / this.machine.buckets);
  }
  private bucketAfter(own: number): number {
    let k = Math.max(0, Math.floor((own * this.machine.buckets) / this.machine.loopUs) - 1);
    while (this.bucketTime(k) < own) k++;
    return k;
  }

  /** Run every event up to and including world time `target`. */
  advance(target: number): void {
    for (;;) {
      // Earliest free-marble event. A machine has under 200 marbles, so a scan is fine.
      let next: Marble | null = null;
      let when = Infinity;
      for (const marble of this.marbles) {
        if (marble.phase === 'tube' || marble.phase === 'pan') continue;
        const at = marble.phase === 'lift' ? this.lift.toWorld(marble.until) : marble.until;
        if (
          at < when ||
          (at === when && next && PHASE_CODE[marble.phase] < PHASE_CODE[next.phase])
        ) {
          when = at;
          next = marble;
        }
      }
      const release = this.releases[this.cursor];
      const releaseAt = release
        ? this.drum.toWorld(this.turn * this.machine.loopUs + release.at)
        : Infinity;
      const pickAt = this.pickTime();

      const first = Math.min(when, releaseAt, pickAt);
      if (first > target) break;
      this.now = Math.max(this.now, first);
      // Ties: arrivals settle first, then the lift, then the gates.
      if (when === first) this.step(next!);
      else if (pickAt === first) this.pick();
      else this.open(release!);
    }
    this.now = Math.max(this.now, target);
  }

  private pickTime(): number {
    const head = this.queue[0];
    if (!head) return Infinity;
    const ready = Math.max(this.now, head.until);
    this.nextBucket = Math.max(this.nextBucket, this.bucketAfter(this.lift.at(ready)));
    return this.lift.toWorld(this.bucketTime(this.nextBucket));
  }

  private pick(): void {
    const marble = this.queue.shift()!;
    this.lastPick = this.now;
    let waiting = 0;
    for (const other of this.queue) if (other.until <= this.now) waiting++;
    this.longestQueue = Math.max(this.longestQueue, waiting);
    const own = this.bucketTime(this.nextBucket++);
    marble.phase = 'lift';
    marble.since = own;
    marble.until = own + this.rideUs();
  }

  private open(release: Release): void {
    const owed = this.turn - release.late >= 0;
    if (++this.cursor >= this.releases.length) this.nextTurn();
    if (!owed) return;
    const tube = this.tubes[release.lane]!;
    const marble = tube[0];
    if (!marble || marble.until > this.now) {
      this.starved++;
      return;
    }
    const heights = this.stack(tube, this.now);
    tube.shift();
    const lane = this.machine.lanes[release.lane]!;
    const missing = this.broken.bars.has(release.lane);
    marble.phase = missing ? 'miss' : 'fall';
    marble.since = this.now;
    marble.until = this.now + (missing ? lane.missUs : lane.fallUs);
    if (!missing) this.onStrike?.({ lane: release.lane, at: marble.until });
    tube.forEach((other, i) => {
      // Marbles already falling keep their speed; the rest start from still.
      const falling = other.until > this.now;
      const speed = falling ? other.speed + (GRAVITY * (this.now - other.since)) / 1e6 : 0;
      this.settle(other, heights[i + 1]!, i, speed);
      if (i > 0) other.until = Math.max(other.until, tube[i - 1]!.until);
    });
  }

  private settle(marble: Marble, y: number, index: number, speed: number): void {
    const drop = Math.max(0, slotY(index) - y);
    marble.from = y;
    marble.since = this.now;
    marble.speed = speed;
    marble.until =
      this.now + secondsToUs((Math.sqrt(speed * speed + 2 * GRAVITY * drop) - speed) / GRAVITY);
  }

  /** Heights of the marbles in a tube. None can fall through the one below it. */
  private stack(tube: readonly Marble[], at: number): number[] {
    const out: number[] = [];
    let limit = RELEASE_Y;
    for (const marble of tube) {
      const t = (at - marble.since) / 1e6;
      const y = Math.min(limit, marble.from + marble.speed * t + 0.5 * GRAVITY * t * t);
      out.push(y);
      limit = y - 2 * MARBLE_R;
    }
    return out;
  }

  private step(marble: Marble): void {
    const lane = this.machine.lanes[marble.lane]!;
    const go = (phase: Phase, duration: number): void => {
      marble.phase = phase;
      marble.since = this.now;
      marble.until = this.now + duration;
    };
    switch (marble.phase) {
      case 'fall':
        this.strikes++;
        go('bounce', lane.bounceUs);
        break;
      case 'bounce':
      case 'miss':
        this.toPan(
          marble,
          lane.x,
          marble.phase === 'miss' ? -SETBACK : (FORWARD_SPEED * lane.bounceUs) / 1e6 - SETBACK,
        );
        break;
      case 'chute':
        this.toPan(marble, RAIL_END_X, 0);
        break;
      case 'lift':
        marble.lane = this.tubes.length - 1;
        go('rail', rollUs(FOOT_X - this.machine.lanes[marble.lane]!.x));
        marble.from = FOOT_X;
        break;
      case 'rail': {
        if (marble.lane < 0) {
          this.overflowed++;
          go('chute', CHUTE_US);
          break;
        }
        const tube = this.tubes[marble.lane]!;
        if (tube.length < TUBE_CAPACITY && this.now - this.taken[marble.lane]! >= CLEAR_US) {
          marble.phase = 'tube';
          this.settle(marble, railY(lane.x) - MARBLE_R, tube.length, 0);
          const below = tube[tube.length - 1];
          if (below) marble.until = Math.max(marble.until, below.until);
          marble.entered = this.taken[marble.lane] = this.now;
          tube.push(marble);
          break;
        }
        const here = lane.x;
        marble.lane--;
        const there = marble.lane < 0 ? RAIL_END_X : this.machine.lanes[marble.lane]!.x;
        go('rail', rollUs(here - there));
        marble.from = here;
        break;
      }
      default:
        throw new Error(`no event for ${marble.phase}`);
    }
  }

  private toPan(marble: Marble, x: number, depth: number): void {
    marble.depth = depth;
    marble.phase = 'pan';
    marble.since = this.now;
    marble.from = x;
    marble.until = this.now + rollUs(FOOT_X - x);
    let i = this.queue.length;
    while (i > 0 && this.queue[i - 1]!.until > marble.until) i--;
    this.queue.splice(i, 0, marble);
  }

  /** Everything that decides the future, relative to `now`. Marble ids do not matter. */
  stateKey(): string {
    const parts: string[] = [];
    this.tubes.forEach((tube, lane) => {
      const blocked = Math.max(0, this.taken[lane]! + CLEAR_US - this.now);
      parts.push([blocked, ...tube.map((marble) => Math.max(0, marble.until - this.now))].join(','));
    });
    const moving: string[] = [];
    for (const marble of this.marbles) {
      if (marble.phase === 'tube') continue;
      const clock = marble.phase === 'lift' ? this.lift.at(this.now) : this.now;
      const left = Math.max(0, marble.until - clock);
      moving.push(`${PHASE_CODE[marble.phase]}:${marble.phase === 'pan' ? 0 : marble.lane}:${left}`);
    }
    moving.sort();
    return `${parts.join('|')}/${moving.join(' ')}`;
  }

  /** Heights of the rising buckets, nearest the pan first. */
  bucketHeights(top: number, bottom: number): number[] {
    const own = this.lift.at(this.now);
    const ride = this.rideUs();
    const out: number[] = [];
    let k = this.bucketAfter(own) + 3;
    for (; out.length < 60; k--) {
      const y = PAN_CENTRE - (RIDE * (own - Math.floor((k * this.machine.loopUs) / this.machine.buckets))) / ride;
      if (y < top) break;
      if (y <= bottom) out.push(y);
    }
    return out;
  }

  tubeCounts(): number[] {
    return this.tubes.map((tube) => tube.length);
  }

  /** Visit every marble with its position now. `z` is how far it is in front of the rail. */
  eachPosition(visit: (x: number, y: number, z: number, marble: Marble) => void): void {
    const t = this.now;
    this.tubes.forEach((tube, lane) => {
      const x = this.machine.lanes[lane]!.x;
      const heights = this.stack(tube, t);
      tube.forEach((marble, i) => {
        const back = Math.min(SETBACK, (ROLL_SPEED * (t - marble.entered)) / 1e6);
        visit(x, heights[i]!, -back, marble);
      });
    });
    // After each pick the waiting marbles roll up by one place.
    const slack = Math.max(0, PAN_GAP - (ROLL_SPEED * (t - this.lastPick)) / 1e6);
    this.queue.forEach((marble, i) => {
      const rolled = marble.from + (ROLL_SPEED * (t - marble.since)) / 1e6;
      const x = Math.min(rolled, Math.max(marble.from, FOOT_X - i * PAN_GAP - slack));
      // The pan narrows towards the lift.
      const left = FOOT_X > marble.from ? (FOOT_X - x) / (FOOT_X - marble.from) : 0;
      visit(x, panY(x) - MARBLE_R, marble.depth * left, marble);
    });
    for (const marble of this.marbles) {
      const lane = this.machine.lanes[marble.lane];
      const s = (t - marble.since) / 1e6;
      switch (marble.phase) {
        case 'fall':
        case 'miss':
          visit(lane!.x, RELEASE_Y + 0.5 * GRAVITY * s * s, -SETBACK, marble);
          break;
        case 'bounce': {
          const top = lane!.y - MARBLE_R;
          const v = bounceSpeed(top - RELEASE_Y);
          const z = FORWARD_SPEED * s - SETBACK;
          visit(lane!.x, top - v * s + 0.5 * GRAVITY * s * s, z, marble);
          break;
        }
        case 'lift': {
          const ride = (this.lift.at(t) - marble.since) / (marble.until - marble.since);
          visit(FOOT_X, PAN_CENTRE - RIDE * ride, 0, marble);
          break;
        }
        case 'rail': {
          const x = marble.from - ROLL_SPEED * s;
          visit(x, railY(x) - MARBLE_R, 0, marble);
          break;
        }
        case 'chute':
          visit(RAIL_END_X, railY(RAIL_END_X) - MARBLE_R + 0.5 * GRAVITY * s * s, 0, marble);
          break;
        default:
      }
    }
  }
}
