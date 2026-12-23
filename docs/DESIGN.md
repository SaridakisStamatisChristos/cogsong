# Design and evidence

## Rules the code keeps

| | Rule | Where it is checked |
|---|---|---|
| R1 | A seed gives the same machine everywhere, forever | `tests/golden.test.ts`; the core draws and composes with integers |
| R2 | Every peg sounds exactly once per turn, on its beat | `tests/sim.test.ts`, compared to the microsecond |
| R3 | Every note is a marble; none appear, vanish, jump or overlap | `tests/sim.test.ts`, every marble every 4 ms |
| R4 | A machine that is shown runs forever | `src/core/prove.ts`; `npm run sweep` |
| R5 | Meshed teeth never cut into each other | `tests/gears.test.ts`, on the drawn outlines |
| R6 | A link restores the exact machine, and bad links never crash | `tests/codec.test.ts`, `e2e/app.spec.ts` |
| R7 | Bars are in tune | `tests/synth.test.ts`, within 8 cents |

## Layout

- `src/core` has no browser code: seeds, composer, gears, geometry, simulation, proof, links, synthesis.
- `src/app` draws, plays, edits and exports.

One unit is 3 mm, so the machine is about 3 m tall and gravity is 3270 units/s². Core time is whole microseconds.

## The marble cycle

Motion is never integrated in small steps. Each phase has a closed-form path, and the simulation jumps from event to event. Two kinds of clock run side by side: free marbles follow world time, while the drum and the lift follow their own clocks. When the middle gear comes out those clocks slow evenly to a stop over 2.2 s, and take 0.9 s to regain speed. Gravity does not slow with them, so notes land off the beat on the way, as they would on a real machine.

**Proof of running forever.** The state at the start of a drum turn is the content of every tube, how long each mouth stays blocked, and every moving marble's phase, lane and time left. It is finite and the rules are deterministic. If a state comes back with no starved gate in between, the stretch between repeats for ever. If a machine starves, the search tries more marbles and then a faster lift.

**Limits that come from the physics.** A tube needs 99 ms to bring up its next marble, so swung songs never repeat a bar on neighbouring sixteenths. The lift can carry only so many marbles before they would touch on the rail, which caps the peg count at each tempo.

## Sound

Bars are sums of decaying partials. Brass uses the free-bar ratios 1 : 2.756 : 5.404 : 8.933; rosewood and steel are tuned like a marimba and a vibraphone; the drum uses membrane modes. Each strike is known a full fall (0.25 s or more) ahead, so it is scheduled on the audio clock rather than fired from a frame.

## Links

`#1.copper-heron-412` is a seed. An edited machine adds a payload with only the differences and a checksum. The leading `1` is the format version: if the composer, gears or physics change, raise it, because old links would change their tune.

## Measured on 22 December 2026

Two-core Linux container, Node 22, Chrome.

| Check | Result |
|---|---|
| Unit tests | 75 passed |
| Browser tests, desktop and phone sizes | 21 passed, 3 skipped (desktop only) |
| Sweep: 2500 seeds, each at its own tempo and all 7 gears | 20,000 machines, 0 failed |
| Cycle length | 1 turn for 87%, at most 7 |
| Slowest proof in that sweep | 49 ms |
| Live strikes against the score, 20 s | within 3 ms, 0.7 ms standard deviation |
| Sound in a saved film against the exact rendering | constant offset in all 8 windows, no drift |
| Frame time while playing | 16.7 ms median |

### Found by the tests and fixed

- Marbles on the rail clipped the top marble of a full tube. The tubes now hang behind the rail.
- A second marble could enter a tube before the first had dropped clear. A tube now blocks until it has.
- Marbles in a tube lost their speed when the gate opened again, so later ones caught up. They now keep it.
- Real-time recording let the film's sound wander by up to 60 ms. Films are now rendered frame by frame.

## Not verified

- Safari and Firefox. Everything above ran in Chrome only.
- Real phones. The phone tests use Chrome with a phone's size and touch.
- Browsers without `AudioEncoder` fall back to live recording, where sound can wander by tens of milliseconds.
- Musical quality is a matter of taste. The tests cover harmony and playability, not whether a tune is good.
