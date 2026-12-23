import '@fontsource/caprasimo/latin-400.css';
import '@fontsource-variable/albert-sans/wght.css';
import './style.css';

import type { Peg } from '../core/composer';
import { CHANGE_GEARS, bpmOf, loopMicros } from '../core/gears';
import {
  LEAD_US,
  MATERIALS,
  buildMachine,
  maxPegs,
  type Machine,
  type Material,
  type Tuning,
} from '../core/machine';
import { prove, tooClose, type Verdict } from '../core/prove';
import { Sim, type Breakage } from '../core/sim';
import { decodeLink, encodeLink } from '../core/codec';
import { displayName, randomSeed } from '../core/names';
import { normalizeSeed } from '../core/rng';
import { Player, renderWav } from './audio';
import { PegEditor } from './editor';
import { LIVERIES } from './livery';
import { Film, videoType } from './recorder';
import { Renderer, type Part, type Stage } from './renderer';

const $ = <T extends HTMLElement>(selector: string): T => document.querySelector<T>(selector)!;
const canvas = $<HTMLCanvasElement>('#machine');
const playButton = $<HTMLButtonElement>('#play');
const seedInput = $<HTMLInputElement>('#seed');
const videoButton = $<HTMLButtonElement>('#video');
const soundButton = $<HTMLButtonElement>('#sound');
const undoButton = $<HTMLButtonElement>('#undo');
const originalButton = $<HTMLButtonElement>('#original');
const notice = $('#notice');
const calm = matchMedia('(prefers-reduced-motion: reduce)');

const player = new Player();
const renderer = new Renderer(canvas);

let machine: Machine;
let original: Machine;
let sim: Sim;
let playing = false;
let undo: Peg[][] = [];
/** Rendering a film off the clock. */
let developing: AbortController | null = null;
/** Recording one live, where the browser cannot do better. */
let filming: { film: Film; renderer: Renderer; until: number; close: () => void } | null = null;

/** Parts pulled out, with the moment (page time, seconds) each came loose. */
const loose = new Map<string, number>();
let struck = new Float64Array(0);
let assembledAt = -Infinity;
/** When the middle gear came out: world time, and what the drum's clock read. */
let driveOut = { at: 0, drum: 0 };
let hover: Part | null = null;
let lastFrame = performance.now();
let dirty = true;

// ------------------------------------------------------------------ building

const REASONS: Record<Extract<Verdict, { ok: false }>['reason'], string> = {
  'too-many-pegs': 'The lift cannot carry that many marbles. Take a peg out first, or slow the gears.',
  'too-close': 'Those two pegs are too close for one tube. Leave a gap, or slow the gears.',
  starves: 'A tube would run dry with that peg. Try another place, or slow the gears.',
};

function build(seed: string, tuning: Partial<Tuning>): boolean {
  const verdict = prove(buildMachine(seed, tuning));
  if (!verdict.ok) return false;
  stopFilming();
  original = buildMachine(seed);
  machine = verdict.machine;
  sim = new Sim(machine, verdict.proof.marbles);
  struck = new Float64Array(machine.lanes.length).fill(-1e15);
  sim.onStrike = strikeAhead;
  loose.clear();
  strikes.length = 0;
  undo = [];
  hover = null;
  assembledAt = calm.matches ? -Infinity : performance.now() / 1000;
  seedInput.value = displayName(machine.seed);
  paintPage();
  refresh();
  if (playing) player.prepare(machine);
  return true;
}

/** Build a seed as it comes. Should its own tempo ever fail its proof, use another. */
function buildPlain(seed: string): void {
  if (build(seed, {})) return;
  CHANGE_GEARS.some((_, change) => build(seed, { change }));
}

/** Apply an edit to the running machine, or say why it cannot be made. */
function retune(change: Partial<Tuning>): boolean {
  const tuning = { change: machine.change, material: machine.material, pegs: machine.pegs, ...change };
  const verdict = prove(buildMachine(machine.seed, tuning));
  if (!verdict.ok) {
    say(REASONS[verdict.reason]);
    return false;
  }
  machine = verdict.machine;
  sim.retune(machine, verdict.proof.marbles);
  refresh();
  return true;
}

function refresh(): void {
  renderer.setMachine(machine);
  filming?.renderer.setMachine(machine);
  editor.setMachine(machine);
  const link = `#${encodeLink(machine)}`;
  if (location.hash !== link) {
    try {
      history.replaceState(null, '', link);
    } catch {
      // Some frames do not allow it. The machine runs all the same.
    }
  }
  document.title = `${displayName(machine.seed)} | Cogsong`;
  canvas.setAttribute(
    'aria-label',
    `${displayName(machine.seed)}, a marble machine with ${machine.lanes.length} bars, playing in ${machine.song.key} at ${Math.round(machine.bpm)} beats a minute`,
  );
  for (const input of document.querySelectorAll<HTMLInputElement>('#tempo input')) {
    const change = Number(input.value);
    input.checked = change === machine.change;
    const loopUs = loopMicros(machine.train, change);
    const label = input.parentElement!;
    label.querySelector('b')!.textContent = String(Math.round(bpmOf(loopUs, machine.song.beats)));
    const [a, b] = CHANGE_GEARS[change]!;
    label.title = `${a} teeth driving ${b}`;
    input.disabled = machine.pegs.length > maxPegs(loopUs) || tooClose({ ...machine, loopUs });
  }
  for (const input of document.querySelectorAll<HTMLInputElement>('#material input'))
    input.checked = input.value === machine.material;
  undoButton.disabled = undo.length === 0;
  originalButton.disabled = samePegs(machine.pegs, original.pegs);
  refreshParts();
  dirty = true;
}

const samePegs = (a: readonly Peg[], b: readonly Peg[]): boolean =>
  a.length === b.length && a.every((p, i) => p.lane === b[i]!.lane && p.step === b[i]!.step);

function paintPage(): void {
  const livery = LIVERIES[machine.livery]!;
  const { style } = document.documentElement;
  style.setProperty('--wall', livery.wall);
  style.setProperty('--ink', livery.ink);
  style.setProperty('--paint', livery.paint);
  style.setProperty('--on-paint', livery.onPaint);
  style.setProperty('--marble', livery.marble);
  document.documentElement.toggleAttribute('data-dark', livery.shade > 0.3);
  $('meta[name=theme-color]').setAttribute('content', livery.wall);
}

function fromLink(code = location.hash): void {
  const link = decodeLink(code);
  if (link.ok && build(link.seed, link.tuning)) return;
  const { seed } = link;
  if (seed !== null) {
    buildPlain(seed);
    say('Part of that link was damaged, so this is the machine before it was changed.');
    return;
  }
  buildPlain(randomSeed(randomInt));
  if (!link.ok && link.reason === 'version')
    say('That link was made by a different version of Cogsong. Here is a new machine instead.');
  else if (!link.ok && link.reason === 'damaged')
    say('That link was incomplete. Here is a new machine instead.');
}

const randomInt = (n: number): number => {
  const box = new Uint32Array(1);
  crypto.getRandomValues(box);
  return box[0]! % n;
};

// ------------------------------------------------------------------- running

function strikeAhead({ lane, at }: { lane: number; at: number }): void {
  strikes.push({ lane, at });
  player.strike(lane, machine, lastFrame + (at - viewTime) / 1000);
}
/** Impacts already on their way, so the bar moves when the marble lands. */
const strikes: { lane: number; at: number }[] = [];
let viewTime = 0;

async function setPlaying(on: boolean): Promise<void> {
  if (on === playing) return;
  if (on) {
    playButton.disabled = true;
    const heard = await player.unlock();
    playButton.disabled = false;
    if (!heard) say('This browser would not start the sound, so the machine runs silently.');
    player.prepare(machine);
    lastFrame = performance.now();
  }
  playing = on;
  if (!on && filming) stopFilming();
  playButton.textContent = on ? 'Pause' : 'Play';
  dirty = true;
}

function frame(now: number): void {
  requestAnimationFrame(frame);
  // Strikes are known a quarter of a second ahead, so gaps up to that lose nothing.
  // A longer gap means the page was asleep: pick up where it stopped.
  const step = Math.max(0, Math.min(now - lastFrame, 250));
  lastFrame = now;
  if (playing) {
    player.tick();
    viewTime = sim.now + Math.round(step * 1000);
    sim.advance(viewTime);
    for (let i = strikes.length - 1; i >= 0; i--) {
      if (strikes[i]!.at <= sim.now) {
        struck[strikes[i]!.lane] = strikes[i]!.at;
        strikes.splice(i, 1);
      }
    }
  }
  const seconds = now / 1000;
  const assembled = Math.min(1, (seconds - assembledAt) / 1.1);
  const falling = [...loose.values()].some((since) => seconds - since < 1);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const before = canvas.width;
  renderer.resize(width, height, Math.min(2, window.devicePixelRatio || 1));
  if (!playing && !dirty && assembled >= 1 && !falling && !settling && canvas.width === before) return;
  settling = assembled < 1 || falling;
  dirty = false;

  const stage: Stage = {
    struck,
    loose: new Map([...loose].map(([key, since]) => [key, calm.matches ? 9 : seconds - since])),
    assembled,
    // How far the crank, still at full speed, has run ahead of the coasting drum.
    freewheel: loose.has('drive')
      ? (sim.now - driveOut.at - (sim.drum.at(sim.now) - driveOut.drum)) / 1e6
      : 0,
    hover,
  };
  renderer.draw(sim, stage);
  if (filming) {
    filming.renderer.draw(sim, { ...stage, hover: null }, LIVERIES[machine.livery]!.wall);
    const left = Math.ceil((filming.until - sim.now) / 1e6);
    videoButton.textContent = `Stop (${Math.max(0, left)} s)`;
    if (sim.now >= filming.until) void saveFilm();
  }
  const song = sim.drum.at(sim.now) - LEAD_US;
  const turn = ((song % machine.loopUs) + machine.loopUs) % machine.loopUs;
  editor.setPlayhead(song < 0 ? -1 : (turn / machine.loopUs) * machine.steps);
}
let settling = false;

// ------------------------------------------------------------------- editing

const editor = new PegEditor($<HTMLCanvasElement>('#pegs'), $('#labels'), {
  change(pegs) {
    const before = machine.pegs;
    if (!retune({ pegs })) return false;
    undo.push(before);
    if (undo.length > 200) undo.shift();
    undoButton.disabled = false;
    return true;
  },
  audition(lane) {
    if (!playing) void player.unlock().then(() => player.strike(lane, machine, performance.now() + 20));
  },
  announce(text) {
    $('#spoken').textContent = text;
  },
});

undoButton.addEventListener('click', () => {
  const pegs = undo.at(-1);
  if (!pegs) return;
  if (!retune({ pegs })) return;
  undo.pop();
  undoButton.disabled = undo.length === 0;
});
originalButton.addEventListener('click', () => {
  const before = machine.pegs;
  if (retune({ pegs: original.pegs })) {
    undo.push(before);
    undoButton.disabled = false;
  }
});

function choices<T extends string | number>(
  host: string,
  items: readonly T[],
  paint: (item: T, label: HTMLLabelElement) => void,
  pick: (item: T) => boolean,
): void {
  const box = $(`${host} .choices`);
  for (const item of items) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = host.slice(1);
    input.value = String(item);
    input.addEventListener('change', () => {
      if (!pick(item)) refresh();
    });
    label.append(input);
    paint(item, label);
    box.append(label);
  }
}

choices(
  '#tempo',
  CHANGE_GEARS.map((_, i) => i),
  (_, label) => {
    const unit = document.createElement('small');
    unit.textContent = 'bpm';
    label.append(document.createElement('b'), unit);
  },
  (change) => retune({ change }),
);
choices(
  '#material',
  MATERIALS,
  (material, label) => label.append(material[0]!.toUpperCase() + material.slice(1)),
  (material: Material) => {
    const ok = retune({ material });
    if (ok && playing) player.prepare(machine);
    return ok;
  },
);

// ------------------------------------------------------------- pulling apart

const keyOf = (part: Part): string => (part.kind === 'bar' ? `bar${part.lane}` : part.kind);

function togglePart(part: Part): void {
  const key = keyOf(part);
  if (loose.has(key)) loose.delete(key);
  else {
    loose.set(key, performance.now() / 1000);
    if (key === 'drive') driveOut = { at: sim.now, drum: sim.drum.at(sim.now) };
  }
  const bars = new Set<number>();
  for (const name of loose.keys()) if (name.startsWith('bar')) bars.add(Number(name.slice(3)));
  const broken: Breakage = { bars, drive: loose.has('drive'), lift: loose.has('lift') };
  sim.breakParts(broken);
  refreshParts();
  dirty = true;
}

const busiest = (): number => {
  const count = machine.lanes.map((_, i) => machine.pegs.filter((p) => p.lane === i).length);
  return count.indexOf(Math.max(...count));
};
const partFor = (name: string): Part =>
  name === 'bar' ? { kind: 'bar', lane: busiest() } : name === 'lift' ? { kind: 'lift' } : { kind: 'drive' };

function refreshParts(): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('#parts button'))
    button.setAttribute('aria-pressed', String(loose.has(keyOf(partFor(button.dataset.part!)))));
}
for (const button of document.querySelectorAll<HTMLButtonElement>('#parts button'))
  button.addEventListener('click', () => togglePart(partFor(button.dataset.part!)));

const partUnder = (event: PointerEvent | MouseEvent): Part | null => {
  const box = canvas.getBoundingClientRect();
  const k = canvas.width / box.width;
  const { x, y } = renderer.toWorld((event.clientX - box.left) * k, (event.clientY - box.top) * k);
  return renderer.partAt(x, y);
};
canvas.addEventListener('click', (event) => {
  const part = partUnder(event);
  if (part) togglePart(part);
});
canvas.addEventListener('pointermove', (event) => {
  if (event.pointerType === 'touch') return;
  const part = partUnder(event);
  if ((part && keyOf(part)) !== (hover && keyOf(hover))) {
    hover = part;
    canvas.style.cursor = part ? 'pointer' : '';
    dirty = true;
  }
});
canvas.addEventListener('pointerleave', () => {
  hover = null;
  dirty = true;
});

// ------------------------------------------------------------------- keeping

let noticeTimer = 0;
function say(text: string): void {
  notice.textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => (notice.textContent = ''), 5000);
}

const fileName = (extension: string): string => {
  const base = machine.seed.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
  return `cogsong-${base || 'machine'}.${extension}`;
};

/**
 * A page that frames Cogsong can take over saving, since frames may not start
 * downloads. It says which file types it accepts.
 */
interface Host {
  accepts: readonly string[];
  save(blob: Blob, name: string): Promise<boolean>;
}
const host = (window as { cogsongHost?: Host }).cogsongHost;

async function hand(blob: Blob, name: string): Promise<void> {
  if (host) {
    if (await host.save(blob, name)) say(`Saved ${name}.`);
    return;
  }
  const file = new File([blob], name, { type: blob.type });
  // On phones the share sheet is the way to keep a file.
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (error) {
      if ((error as Error).name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  say(`Saved ${name}.`);
}

// Inside someone else's frame the address bar is not ours, so hand out the code.
const framed = window.self !== window.top;
const linkButton = $('#link');
if (framed) linkButton.textContent = 'Copy code';
if (host && !host.accepts.includes('wav')) soundButton.hidden = true;

linkButton.addEventListener('click', async () => {
  const text = framed ? encodeLink(machine) : location.href;
  try {
    await navigator.clipboard.writeText(text);
    say(
      framed
        ? 'Code copied. Paste it into the name box to get this exact machine.'
        : 'Link copied. Whoever opens it gets this exact machine.',
    );
  } catch {
    say(`Copy this: ${text}`);
  }
});

soundButton.addEventListener('click', async () => {
  soundButton.disabled = true;
  soundButton.textContent = 'Rendering…';
  try {
    await hand(await renderWav(machine), fileName('wav'));
  } catch {
    say('This browser could not render the sound file.');
  } finally {
    soundButton.disabled = false;
    soundButton.textContent = 'Save sound';
  }
});

const mime = videoType();
if (!mime && typeof VideoEncoder === 'undefined') {
  videoButton.disabled = true;
  videoButton.title = 'This browser cannot make videos';
}

videoButton.addEventListener('click', async () => {
  if (filming || developing) {
    stopFilming();
    say('Video stopped. Nothing was saved.');
    return;
  }
  const verdict = prove(machine);
  if (!verdict.ok) return;
  const job = (developing = new AbortController());
  const name = fileName('');
  videoButton.textContent = 'Stop (0%)';
  try {
    await document.fonts.ready;
    const { renderFilm } = await import('./film');
    const file = await renderFilm(
      verdict.machine,
      verdict.proof.marbles,
      (done) => {
        if (developing === job) videoButton.textContent = `Stop (${Math.round(done * 100)}%)`;
      },
      job.signal,
    );
    if (developing !== job) return;
    developing = null;
    videoButton.textContent = 'Save video';
    if (file) await hand(file.blob, name + file.extension);
    else await filmLive();
  } catch {
    if (developing !== job) return;
    developing = null;
    videoButton.textContent = 'Save video';
    await filmLive();
  }
});

async function filmLive(): Promise<void> {
  if (!mime) {
    say('This browser could not make a video.');
    return;
  }
  await setPlaying(true);
  // Start from the first beat with the machine whole.
  loose.clear();
  const verdict = prove(machine);
  if (!verdict.ok) return;
  sim = new Sim(machine, verdict.proof.marbles);
  sim.onStrike = strikeAhead;
  strikes.length = 0;
  struck.fill(-1e15);
  refreshParts();
  const square = document.createElement('canvas');
  const filmed = new Renderer(square);
  filmed.setMachine(machine);
  filmed.resize(1080, 1080, 1);
  const sound = player.tap();
  try {
    filming = {
      film: new Film(square, sound?.stream ?? null, mime),
      renderer: filmed,
      until: LEAD_US + Math.max(1, Math.round(15e6 / machine.loopUs)) * machine.loopUs + 400_000,
      close: () => sound?.close(),
    };
  } catch {
    sound?.close();
    say('This browser could not start recording.');
  }
}

function endFilming(): Film | null {
  if (!filming) return null;
  const { film, close } = filming;
  filming = null;
  videoButton.textContent = 'Save video';
  queueMicrotask(close);
  return film;
}
function stopFilming(): void {
  if (developing) {
    developing.abort();
    developing = null;
    videoButton.textContent = 'Save video';
  }
  void endFilming()?.finish();
}
async function saveFilm(): Promise<void> {
  const name = fileName('');
  const result = await endFilming()?.finish();
  if (result) await hand(result.blob, name + result.extension);
  else say('The recording came out empty. Try again with this page in front.');
}

// ------------------------------------------------------------------- startup

playButton.addEventListener('click', () => void setPlaying(!playing));
$('#shuffle').addEventListener('click', () => buildPlain(randomSeed(randomInt)));
$<HTMLFormElement>('#name').addEventListener('submit', (event) => {
  event.preventDefault();
  // The box also takes a whole link, or the code at the end of one.
  const code = /(?:^|#)(1\.\S+)$/.exec(seedInput.value.trim())?.[1];
  if (code) {
    seedInput.blur();
    fromLink(code);
    return;
  }
  const seed = normalizeSeed(seedInput.value);
  if (seed === '') {
    say('Type a name first. Any word will do.');
    seedInput.focus();
    return;
  }
  buildPlain(seed);
  seedInput.blur();
});
document.addEventListener('keydown', (event) => {
  if (event.key !== ' ' || event.target !== document.body) return;
  event.preventDefault();
  void setPlaying(!playing);
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) void setPlaying(false);
});
window.addEventListener('hashchange', () => fromLink());
window.addEventListener('resize', () => (dirty = true));

fromLink();
void document.fonts.ready.then(async () => {
  await Promise.all([document.fonts.load('20px Caprasimo'), document.fonts.load('600 14px "Albert Sans Variable"')]);
  renderer.forget();
  dirty = true;
});
requestAnimationFrame(frame);
