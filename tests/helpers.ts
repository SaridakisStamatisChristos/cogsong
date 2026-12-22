import { buildMachine, type Machine, type Tuning } from '../src/core/machine';
import { prove, type Proof } from '../src/core/prove';

export function proven(seed: string, tuning?: Partial<Tuning>): { machine: Machine; proof: Proof } {
  const verdict = prove(buildMachine(seed, tuning));
  if (!verdict.ok) throw new Error(`${seed}: ${verdict.reason}`);
  return verdict;
}
export const SEEDS = ['copper heron 412', 'stamatis', 'σταμάτης', 'velvet otter 7', 'a', '東京', '🙂', 'x'.repeat(48)];
