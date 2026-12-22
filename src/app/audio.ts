/** Plays strikes at exact times. Buffers are synthesised once per bar and kept. */
import { renderStrike } from '../core/synth';
import { stepTimeUs, type LaneGeometry, type Machine, type Material } from '../core/machine';

type AnyContext = AudioContext | OfflineAudioContext;

function impulse(ctx: AnyContext): AudioBuffer {
  const seconds = 1.5;
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let state = 0x9e3779b9 ^ (ch * 0x51ed27);
    let low = 0;
    for (let n = 0; n < length; n++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      const t = n / length;
      // The room loses its high end as it fades.
      low += (0.75 - 0.6 * t) * ((state | 0) / 2147483648 - low);
      data[n] = low * (1 - t) ** 3.2 * (n < 200 ? n / 200 : 1);
    }
  }
  return buffer;
}

interface Bench {
  input: AudioNode;
  output: AudioNode;
}

/** Shared by live playback and the sound file, so both sound the same. */
function buildBench(ctx: AnyContext): Bench {
  const input = ctx.createGain();
  input.gain.value = 0.36;
  const room = ctx.createConvolver();
  room.buffer = impulse(ctx);
  const wet = ctx.createGain();
  wet.gain.value = 0.5;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -9;
  limiter.knee.value = 9;
  limiter.ratio.value = 6;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.2;
  input.connect(limiter);
  input.connect(room).connect(wet).connect(limiter);
  return { input, output: limiter };
}

const panFor = (lane: LaneGeometry): number => ((lane.x - 594) / 294) * 0.45;

class Voices {
  private buffers = new Map<string, AudioBuffer>();
  private ringing = new Map<number, GainNode>();
  constructor(
    private readonly ctx: AnyContext,
    private readonly input: AudioNode,
  ) {}

  prepare(lane: LaneGeometry, material: Material): AudioBuffer {
    const key = `${lane.kind}/${lane.midi}/${lane.kind === 'bar' ? material : ''}`;
    let buffer = this.buffers.get(key);
    if (!buffer) {
      const samples = renderStrike(lane, material, this.ctx.sampleRate);
      buffer = this.ctx.createBuffer(1, samples.length, this.ctx.sampleRate);
      buffer.copyToChannel(samples, 0);
      this.buffers.set(key, buffer);
    }
    return buffer;
  }

  strike(index: number, lane: LaneGeometry, material: Material, when: number): void {
    const { ctx } = this;
    // The marble damps a bar that is still ringing before it strikes it again.
    const before = this.ringing.get(index);
    if (before) {
      before.gain.setValueAtTime(1, when);
      before.gain.linearRampToValueAtTime(0, when + 0.045);
    }
    const source = ctx.createBufferSource();
    source.buffer = this.prepare(lane, material);
    const gain = ctx.createGain();
    const pan = ctx.createStereoPanner();
    pan.pan.value = panFor(lane);
    source.connect(gain).connect(pan).connect(this.input);
    source.start(when);
    if (before) source.onended = null;
    this.ringing.set(index, gain);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      pan.disconnect();
      if (this.ringing.get(index) === gain) this.ringing.delete(index);
    };
  }
}

export class Player {
  private ctx: AudioContext | null = null;
  private voices: Voices | null = null;
  private bench: Bench | null = null;

  /** Call from a tap or key press: browsers only allow sound after one. */
  async unlock(): Promise<boolean> {
    try {
      if (!this.ctx) {
        // Lets the machine be heard on phones with the ring switch off.
        const session = (navigator as { audioSession?: { type: string } }).audioSession;
        if (session) session.type = 'playback';
        this.ctx = new AudioContext({ latencyHint: 'interactive' });
        this.bench = buildBench(this.ctx);
        this.bench.output.connect(this.ctx.destination);
        this.voices = new Voices(this.ctx, this.bench.input);
      }
      if (this.ctx.state !== 'running') await this.ctx.resume();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Seconds between the page clock and the audio clock. The audio clock moves in
   * small jumps, so one reading is off by a few milliseconds; the average is not.
   */
  private offset = NaN;
  private trackClock(ctx: AudioContext): number {
    const reading = ctx.currentTime - performance.now() / 1000;
    if (Number.isNaN(this.offset) || Math.abs(reading - this.offset) > 0.06) this.offset = reading;
    else this.offset += (reading - this.offset) * 0.04;
    return this.offset;
  }

  /** Call once per frame while playing. */
  tick(): void {
    if (this.ctx?.state === 'running') this.trackClock(this.ctx);
  }

  /** Strike so that it is heard at page time `at`, in milliseconds. */
  strike(index: number, machine: Machine, at: number): void {
    const { ctx, voices } = this;
    if (!ctx || !voices || ctx.state !== 'running') return;
    const latency = Math.min(0.2, ctx.outputLatency || ctx.baseLatency || 0);
    const when = at / 1000 + this.trackClock(ctx) - latency;
    if (when < ctx.currentTime - 0.08) return;
    voices.strike(index, machine.lanes[index]!, machine.material, Math.max(ctx.currentTime, when));
  }

  prepare(machine: Machine): void {
    for (const lane of machine.lanes) this.voices?.prepare(lane, machine.material);
  }

  /** A live copy of the sound, for recording. */
  tap(): { stream: MediaStream; close: () => void } | null {
    if (!this.ctx || !this.bench) return null;
    const node = this.ctx.createMediaStreamDestination();
    const { output } = this.bench;
    output.connect(node);
    return { stream: node.stream, close: () => output.disconnect(node) };
  }
}

/** `turns` turns of the drum, rendered exactly. `lead` seconds of quiet come first. */
export async function renderAudio(
  machine: Machine,
  { turns, lead, tail, rate }: { turns: number; lead: number; tail: number; rate: number },
): Promise<AudioBuffer> {
  const end = lead + (machine.loopUs * turns) / 1e6;
  const ctx = new OfflineAudioContext(2, Math.ceil((end + tail) * rate), rate);
  const bench = buildBench(ctx);
  const fade = ctx.createGain();
  fade.gain.setValueAtTime(1, end);
  fade.gain.linearRampToValueAtTime(0, end + tail);
  bench.output.connect(fade).connect(ctx.destination);
  const voices = new Voices(ctx, bench.input);
  for (let turn = 0; turn < turns; turn++) {
    for (const { lane, step } of machine.pegs) {
      const at = turn * machine.loopUs + stepTimeUs(machine.song, machine.loopUs, step);
      voices.strike(lane, machine.lanes[lane]!, machine.material, lead + at / 1e6);
    }
  }
  return ctx.startRendering();
}

/** Two turns of the drum and the ring-out, as a 16-bit stereo WAV file. */
export async function renderWav(machine: Machine): Promise<Blob> {
  const rate = 44100;
  const audio = await renderAudio(machine, { turns: 2, lead: 0.05, tail: 3.5, rate });
  return encodeWav([audio.getChannelData(0), audio.getChannelData(1)], rate);
}

export function encodeWav(channels: readonly Float32Array[], rate: number): Blob {
  const frames = channels[0]!.length;
  const width = channels.length * 2;
  const view = new DataView(new ArrayBuffer(44 + frames * width));
  const text = (at: number, s: string): void => {
    for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + frames * width, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels.length, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * width, true);
  view.setUint16(32, width, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, frames * width, true);
  let at = 44;
  for (let n = 0; n < frames; n++) {
    for (const channel of channels) {
      view.setInt16(at, Math.round(Math.max(-1, Math.min(1, channel[n]!)) * 32767), true);
      at += 2;
    }
  }
  return new Blob([view.buffer], { type: 'audio/wav' });
}
