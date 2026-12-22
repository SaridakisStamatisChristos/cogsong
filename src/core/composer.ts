/**
 * Four bars of music from a seed. Integer arithmetic only: the same seed has to
 * give the same tune in every browser, forever (see tests/golden.test.ts).
 */
import type { Rng } from './rng';

export type LaneKind = 'bar' | 'block' | 'drum';

export interface Lane {
  kind: LaneKind;
  /** MIDI note. Percussion lanes use it only to tune their body. */
  midi: number;
}

export interface Peg {
  lane: number;
  step: number;
}

export interface Song {
  lanes: Lane[];
  pegs: Peg[];
  steps: number;
  beats: number;
  stepsPerBar: number;
  /** How late every second sixteenth sits, in percent of a step. */
  swing: number;
  key: string;
  bpmWish: number;
}

type Chord = readonly [root: number, minor: 0 | 1];
interface Mode {
  name: string;
  scale: readonly number[];
  progressions: readonly (readonly Chord[])[];
}

const M = (root: number): Chord => [root, 0];
const m = (root: number): Chord => [root, 1];

const MAJOR_CHANGES = [
  [M(0), M(7), m(9), M(5)],
  [M(0), m(9), M(5), M(7)],
  [M(0), M(5), m(9), M(7)],
  [m(9), M(5), M(0), M(7)],
  [M(0), m(4), M(5), M(7)],
  [M(5), M(7), m(9), M(0)],
] as const;
const MINOR_CHANGES = [
  [m(0), M(8), M(3), M(10)],
  [m(0), M(10), M(8), M(10)],
  [m(0), m(5), M(8), M(10)],
  [m(0), M(3), M(10), m(5)],
  [M(8), M(10), m(0), m(0)],
] as const;

const MODES: readonly (readonly [Mode, number])[] = [
  [{ name: 'major', scale: [0, 2, 4, 5, 7, 9, 11], progressions: MAJOR_CHANGES }, 4],
  [{ name: 'major pentatonic', scale: [0, 2, 4, 7, 9], progressions: MAJOR_CHANGES }, 4],
  [{ name: 'minor', scale: [0, 2, 3, 5, 7, 8, 10], progressions: MINOR_CHANGES }, 3],
  [{ name: 'minor pentatonic', scale: [0, 3, 5, 7, 10], progressions: MINOR_CHANGES }, 3],
  [
    {
      name: 'dorian',
      scale: [0, 2, 3, 5, 7, 9, 10],
      progressions: [
        [m(0), M(5), m(0), M(10)],
        [m(0), M(10), M(5), m(0)],
        [m(0), m(2), M(5), m(0)],
      ],
    },
    3,
  ],
  [
    {
      name: 'mixolydian',
      scale: [0, 2, 4, 5, 7, 9, 10],
      progressions: [
        [M(0), M(10), M(5), M(0)],
        [M(0), M(5), M(10), M(5)],
      ],
    },
    2,
  ],
  [
    {
      name: 'lydian',
      scale: [0, 2, 4, 6, 7, 9, 11],
      progressions: [
        [M(0), M(2), M(0), M(7)],
        [M(0), M(2), m(9), M(7)],
      ],
    },
    2,
  ],
];

const NOTE_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
export const noteName = (midi: number): string =>
  `${NOTE_NAMES[((midi % 12) + 12) % 12]}${Math.floor(midi / 12) - 1}`;

/** Sixteenth-note onsets inside one beat. */
const CELLS: readonly (readonly [readonly number[], number])[] = [
  [[0], 6],
  [[0, 2], 7],
  [[2], 2],
  [[0, 3], 3],
  [[0, 2, 3], 3],
  [[0, 1, 2], 1],
  [[], 1],
];

const chordHas = (chord: Chord, pc: number): boolean => {
  const rel = (pc - chord[0] + 24) % 12;
  return rel === 0 || rel === 7 || rel === (chord[1] ? 3 : 4);
};

/** Spread `hits` onsets as evenly as possible over `steps`. */
export function euclid(hits: number, steps: number, rotate = 0): number[] {
  const out: number[] = [];
  for (let i = 0; i < steps; i++) {
    if ((i * hits) % steps < hits) out.push((i + rotate) % steps);
  }
  return out.sort((a, b) => a - b);
}

interface Note {
  step: number;
  index: number;
}

export function compose(rng: Rng): Song {
  const mode = rng.weighted(MODES);
  const waltz = rng.chance(28);
  const beatsPerBar = waltz ? 3 : 4;
  const stepsPerBar = beatsPerBar * 4;
  const steps = stepsPerBar * 4;
  const tonic = rng.int(12);
  const progression = rng.pick(mode.progressions);
  const swing = rng.weighted([
    [0, 6],
    [16, 2],
    [30, 2],
  ]);

  // Lanes: drum, block, one long bar per chord root, then the melody bars.
  const withDrum = rng.chance(80);
  const withBlock = rng.chance(75);
  const lanes: Lane[] = [];
  if (withDrum) lanes.push({ kind: 'drum', midi: 45 });
  if (withBlock) lanes.push({ kind: 'block', midi: 84 });

  const rootMidi = (chord: Chord): number => 45 + ((tonic + chord[0] - 45 + 120) % 12);
  const roots = [...new Set(progression.map(rootMidi))].sort((a, b) => a - b);
  const bassLane = new Map<number, number>();
  for (const midi of roots) {
    bassLane.set(midi, lanes.length);
    lanes.push({ kind: 'bar', midi });
  }
  const melodyBase = lanes.length;
  const melody: number[] = [];
  for (let midi = 62; melody.length < 8; midi++) {
    if (mode.scale.includes((midi - tonic + 120) % 12)) melody.push(midi);
  }
  for (const midi of melody) lanes.push({ kind: 'bar', midi });
  const relPc = (index: number): number => (melody[index]! - tonic + 120) % 12;

  // Melody: a one-bar idea, its answer, a contrast, and a cadence.
  const tune = bestTune(rng, progression, relPc, melody.length, beatsPerBar);

  const taken = new Set<number>();
  const pegs: Peg[] = [];
  const put = (lane: number, step: number): void => {
    const id = lane * 1000 + step;
    if (step < 0 || step >= steps || taken.has(id)) return;
    // A tube needs a tenth of a second to bring its next marble to the gate.
    // Swing squeezes every second gap below that, so swung lanes never repeat.
    const beside = [step - 1, step + 1].map((s) => lane * 1000 + ((s + steps) % steps));
    if (swing > 0 && beside.some((other) => taken.has(other))) return;
    taken.add(id);
    pegs.push({ lane, step });
  };
  const sounding = new Map<number, number>();
  for (const note of tune) {
    put(melodyBase + note.index, note.step);
    sounding.set(note.step, note.index);
  }

  // Accompaniment stays below the tune and out of its way.
  const hits = rng.pick(waltz ? [3, 4, 5] : [3, 4, 5, 6]);
  const rotate = rng.int(4);
  const direction = rng.pick([1, -1, 2]);
  let turn = rng.int(3);
  for (let bar = 0; bar < 4; bar++) {
    const chord = progression[bar]!;
    const tones: number[] = [];
    for (let i = 0; i < 6; i++) if (chordHas(chord, relPc(i))) tones.push(i);
    if (tones.length === 0) continue;
    for (const at of euclid(hits, stepsPerBar, rotate)) {
      const step = bar * stepsPerBar + at;
      turn = (turn + direction + tones.length * 4) % tones.length;
      const lead = sounding.get(step);
      const index = tones[turn % tones.length]!;
      if (lead !== undefined && index >= lead - 1) continue;
      put(melodyBase + index, step);
    }
  }

  const bassPattern = rng.pick(
    waltz
      ? [[0], [0, 8], [0, 6]]
      : [[0, 8], [0, 6], [0, 10], [0, 6, 12], [0, 8, 14]],
  );
  progression.forEach((chord, bar) => {
    for (const at of bassPattern) put(bassLane.get(rootMidi(chord))!, bar * stepsPerBar + at);
  });

  const drumPattern = rng.pick(waltz ? [[0], [0, 10]] : [[0, 8], [0, 8, 10], [0, 6, 8], [0, 10]]);
  const blockPattern = rng.pick(
    waltz ? [[4, 8], [6], [2, 6, 10]] : [[4, 12], [2, 6, 10, 14], [4, 12, 14], [3, 6, 11, 14]],
  );
  for (let bar = 0; bar < 4; bar++) {
    if (withDrum) for (const at of drumPattern) put(0, bar * stepsPerBar + at);
    if (withBlock) for (const at of blockPattern) put(withDrum ? 1 : 0, bar * stepsPerBar + at);
  }

  pegs.sort((a, b) => a.step - b.step || a.lane - b.lane);
  return {
    lanes,
    pegs,
    steps,
    beats: beatsPerBar * 4,
    stepsPerBar,
    swing,
    key: `${NOTE_NAMES[tonic]} ${mode.name}`,
    bpmWish: 76 + rng.int(11) * 5,
  };
}

function bestTune(
  rng: Rng,
  progression: readonly Chord[],
  relPc: (index: number) => number,
  size: number,
  beatsPerBar: number,
): Note[] {
  let best: Note[] = [];
  let bestScore = -Infinity;
  for (let attempt = 0; attempt < 40; attempt++) {
    const tune = draftTune(rng, progression, relPc, size, beatsPerBar);
    const score = scoreTune(tune, progression, relPc, beatsPerBar);
    if (score > bestScore) {
      best = tune;
      bestScore = score;
    }
  }
  return best;
}

interface Idea {
  onsets: number[];
  moves: number[];
}

function draftIdea(rng: Rng, beatsPerBar: number): Idea {
  const onsets: number[] = [];
  for (let beat = 0; beat < beatsPerBar; beat++) {
    for (const at of rng.weighted(CELLS)) onsets.push(beat * 4 + at);
  }
  if (onsets.length < 2) onsets.splice(0, onsets.length, 0, 4, 6);
  const moves = onsets.map(() =>
    rng.weighted([
      [1, 5],
      [-1, 5],
      [2, 3],
      [-2, 3],
      [0, 2],
      [3, 1],
      [-3, 1],
    ]),
  );
  return { onsets, moves };
}

function draftTune(
  rng: Rng,
  progression: readonly Chord[],
  relPc: (index: number) => number,
  size: number,
  beatsPerBar: number,
): Note[] {
  const a = draftIdea(rng, beatsPerBar);
  const b = draftIdea(rng, beatsPerBar);
  const form = rng.pick([
    [a, a, b, a],
    [a, b, a, b],
    [a, a, a, b],
  ]);
  const start = 2 + rng.int(size - 3);
  const notes: Note[] = [];
  let at = start;
  form.forEach((idea, bar) => {
    const chord = progression[bar]!;
    const last = bar === 3;
    idea.onsets.forEach((onset, i) => {
      if (last && onset > (beatsPerBar - 2) * 4) return;
      let next = at + idea.moves[i]!;
      if (next < 0) next = -next;
      if (next >= size) next = 2 * (size - 1) - next;
      if (onset % 4 === 0) next = nearestChordTone(chord, relPc, size, next);
      at = next;
      notes.push({ step: bar * beatsPerBar * 4 + onset, index: next });
    });
  });
  return notes;
}

function nearestChordTone(
  chord: Chord,
  relPc: (index: number) => number,
  size: number,
  want: number,
): number {
  for (let d = 0; d < size; d++) {
    if (want - d >= 0 && chordHas(chord, relPc(want - d))) return want - d;
    if (want + d < size && chordHas(chord, relPc(want + d))) return want + d;
  }
  return want;
}

function scoreTune(
  tune: readonly Note[],
  progression: readonly Chord[],
  relPc: (index: number) => number,
  beatsPerBar: number,
): number {
  if (tune.length < 8) return -1000;
  let score = 0;
  let run = 1;
  const used = new Set<number>();
  tune.forEach((note, i) => {
    used.add(note.index);
    const chord = progression[Math.floor(note.step / (beatsPerBar * 4))]!;
    if (chordHas(chord, relPc(note.index))) score += 2;
    const prev = tune[i - 1];
    if (!prev) return;
    const leap = Math.abs(note.index - prev.index);
    if (leap === 1 || leap === 2) score += 2;
    if (leap > 3) score -= 3 * (leap - 3);
    run = leap === 0 ? run + 1 : 1;
    if (run > 2) score -= 4;
  });
  score += 3 * Math.min(used.size, 6);
  score -= 2 * Math.abs(tune.length - 22);
  const final = relPc(tune[tune.length - 1]!.index);
  if (final === 0) score += 8;
  else if (final === 7) score += 4;
  return score;
}
