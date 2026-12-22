/**
 * Links hold a seed, not a song. If any of these change, every link already
 * shared changes its tune, so bump LINK_VERSION instead of updating them.
 */
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { proven, SEEDS } from './helpers';

it.each(SEEDS)('%s still builds the same machine', (seed) => {
  const { machine, proof } = proven(seed);
  const { song, train, change, loopUs, material, livery, figure, buckets } = machine;
  const lanes = machine.lanes.map((l) => [l.kind, l.midi, l.y, l.fallUs]);
  const all = JSON.stringify([song, train, change, loopUs, material, livery, figure, buckets, lanes, proof.marbles]);
  expect({
    key: song.key,
    pegs: song.pegs.length,
    loopUs,
    hash: createHash('sha256').update(all).digest('hex').slice(0, 16),
  }).toMatchSnapshot();
});
