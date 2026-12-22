/**
 * Links. `#1.copper-heron-412` is a machine as its seed made it. An edited one
 * adds a payload: `#1.copper-heron-412.Kx9...`, holding only the differences.
 *
 * payload = change + 8 * material, then the toggled pegs as varint gaps, then a
 * 16-bit checksum over the seed and those bytes; base64url.
 */
import { buildMachine, MATERIALS, maxPegs, pegId, type Machine, type Tuning } from './machine';
import { CHANGE_GEARS } from './gears';
import { normalizeSeed } from './rng';

export const LINK_VERSION = '1';
const MAX_PAYLOAD = 1200;

export type Decoded =
  | { ok: true; seed: string; tuning: Partial<Tuning> }
  | { ok: false; seed: string | null; reason: 'empty' | 'version' | 'damaged' };

function checksum(seed: string, bytes: readonly number[]): number {
  let a = 1;
  let b = 0;
  const eat = (n: number): void => {
    a = (a + n) % 251;
    b = (b + a) % 241;
  };
  for (const byte of new TextEncoder().encode(seed)) eat(byte);
  for (const byte of bytes) eat(byte);
  return b * 256 + a;
}

const toBase64Url = (bytes: readonly number[]): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

function fromBase64Url(text: string): number[] | null {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
  try {
    return Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

const encodeSeed = (seed: string): string =>
  encodeURIComponent(seed.replace(/ /g, '-')).replace(/\./g, '%2E');

export function encodeLink(machine: Machine): string {
  const original = buildMachine(machine.seed);
  const base = `${LINK_VERSION}.${encodeSeed(machine.seed)}`;
  const before = new Set(original.pegs.map(pegId));
  const after = new Set(machine.pegs.map(pegId));
  const toggled = [...before, ...after]
    .filter((id) => before.has(id) !== after.has(id))
    .sort((a, b) => a - b);
  if (
    toggled.length === 0 &&
    machine.change === original.change &&
    machine.material === original.material
  )
    return base;
  const bytes = [machine.change + 8 * MATERIALS.indexOf(machine.material)];
  let last = -1;
  for (const id of toggled) {
    let gap = id - last - 1;
    last = id;
    while (gap >= 128) {
      bytes.push((gap & 127) | 128);
      gap >>= 7;
    }
    bytes.push(gap);
  }
  const sum = checksum(machine.seed, bytes);
  return `${base}.${toBase64Url([...bytes, sum >> 8, sum & 255])}`;
}

export function decodeLink(hash: string): Decoded {
  const text = hash.replace(/^#/, '');
  if (text === '') return { ok: false, seed: null, reason: 'empty' };
  const [version, rawSeed, payload, ...rest] = text.split('.');
  if (version !== LINK_VERSION) return { ok: false, seed: null, reason: 'version' };
  let seed: string;
  try {
    seed = normalizeSeed(decodeURIComponent(rawSeed ?? ''));
  } catch {
    return { ok: false, seed: null, reason: 'damaged' };
  }
  if (seed === '') return { ok: false, seed: null, reason: 'damaged' };
  if (payload === undefined) return { ok: true, seed, tuning: {} };
  const damaged: Decoded = { ok: false, seed, reason: 'damaged' };
  if (rest.length > 0 || payload.length > MAX_PAYLOAD) return damaged;
  const bytes = fromBase64Url(payload);
  if (!bytes || bytes.length < 3) return damaged;
  const low = bytes.pop()!;
  const high = bytes.pop()!;
  if (checksum(seed, bytes) !== high * 256 + low) return damaged;

  const change = bytes[0]! & 7;
  const material = MATERIALS[bytes[0]! >> 3];
  if (change >= CHANGE_GEARS.length || !material) return damaged;
  const original = buildMachine(seed);
  const cells = original.lanes.length * 64;
  const pegs = new Set(original.pegs.map(pegId));
  let id = -1;
  for (let i = 1; i < bytes.length; ) {
    let gap = 0;
    let shift = 0;
    let byte: number;
    do {
      if (i >= bytes.length || shift > 14) return damaged;
      byte = bytes[i++]!;
      gap |= (byte & 127) << shift;
      shift += 7;
    } while (byte & 128);
    id += gap + 1;
    if (id >= cells || id % 64 >= original.steps) return damaged;
    if (!pegs.delete(id)) pegs.add(id);
  }
  const list = [...pegs].map((n) => ({ lane: Math.floor(n / 64), step: n % 64 }));
  const machine = buildMachine(seed, { change, material, pegs: list });
  if (list.length > maxPegs(machine.loopUs)) return damaged;
  return { ok: true, seed, tuning: { change, material, pegs: machine.pegs } };
}
