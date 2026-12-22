/**
 * Renders a film of the machine frame by frame, off the clock: every frame is
 * the simulation at an exact time and the sound is rendered, not recorded, so
 * picture and sound cannot drift however slow the device is.
 */
import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  WebMOutputFormat,
  getFirstEncodableAudioCodec,
  getFirstEncodableVideoCodec,
  type AudioCodec,
  type VideoCodec,
} from 'mediabunny';
import { LEAD_US, type Machine } from '../core/machine';
import { Sim } from '../core/sim';
import { renderAudio } from './audio';
import { LIVERIES } from './livery';
import { Renderer } from './renderer';

const FILM_SIZE = 1080;
const FPS = 60;
const TAIL = 0.6;

export interface FilmFile {
  blob: Blob;
  extension: 'mp4' | 'webm';
}

interface Plan {
  extension: 'mp4' | 'webm';
  video: VideoCodec;
  audio: AudioCodec;
}

/** The most widely playable format this browser can encode, or null. */
async function plan(): Promise<Plan | null> {
  if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') return null;
  const picture = { width: FILM_SIZE, height: FILM_SIZE, bitrate: 9_000_000 };
  const sound = { numberOfChannels: 2, sampleRate: 48000, bitrate: 192_000 };
  const h264 = await getFirstEncodableVideoCodec(['avc'], picture);
  const aac = await getFirstEncodableAudioCodec(['aac'], sound);
  if (h264 && aac) return { extension: 'mp4', video: h264, audio: aac };
  const vp = await getFirstEncodableVideoCodec(['vp9', 'vp8'], picture);
  const opus = await getFirstEncodableAudioCodec(['opus'], sound);
  if (vp && opus) return { extension: 'webm', video: vp, audio: opus };
  return null;
}

/** Whole drum turns that come closest to 15 seconds. */
const filmTurns = (machine: Machine): number =>
  Math.max(1, Math.round(15e6 / machine.loopUs));

export async function renderFilm(
  machine: Machine,
  marbles: number,
  progress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<FilmFile | null> {
  const format = await plan();
  if (!format) return null;
  const turns = filmTurns(machine);
  const lead = LEAD_US / 1e6;
  const seconds = lead + (turns * machine.loopUs) / 1e6 + TAIL;
  const audio = await renderAudio(machine, { turns, lead, tail: TAIL, rate: 48000 });

  const canvas = document.createElement('canvas');
  const renderer = new Renderer(canvas);
  renderer.setMachine(machine);
  renderer.resize(FILM_SIZE, FILM_SIZE, 1);
  const output = new Output({
    format: format.extension === 'mp4' ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
    target: new BufferTarget(),
  });
  const picture = new CanvasSource(canvas, { codec: format.video, bitrate: 9_000_000, keyFrameInterval: 2 });
  const sound = new AudioBufferSource({ codec: format.audio, bitrate: 192_000 });
  output.addVideoTrack(picture, { frameRate: FPS });
  output.addAudioTrack(sound);
  try {
    await output.start();
    await sound.add(audio);
    sound.close();

    const sim = new Sim(machine, marbles);
    const struck = new Float64Array(machine.lanes.length).fill(-1e15);
    const coming: { lane: number; at: number }[] = [];
    sim.onStrike = (strike) => coming.push(strike);
    const stage = { struck, loose: new Map<string, number>(), assembled: 1, freewheel: 0, hover: null };
    const wall = LIVERIES[machine.livery]!.wall;
    const frames = Math.round(seconds * FPS);
    for (let i = 0; i < frames; i++) {
      signal.throwIfAborted();
      sim.advance(Math.round((i * 1e6) / FPS));
      while (coming.length > 0) {
        const due = coming.findIndex((s) => s.at <= sim.now);
        if (due < 0) break;
        const [strike] = coming.splice(due, 1);
        struck[strike!.lane] = strike!.at;
      }
      renderer.draw(sim, stage, wall);
      await picture.add(i / FPS, 1 / FPS);
      if (i % 12 === 0) {
        progress(i / frames);
        // Let the page draw and hear a Stop press.
        await new Promise((resolve) => setTimeout(resolve));
      }
    }
    picture.close();
    await output.finalize();
  } catch (error) {
    if (output.state !== 'finalized') await output.cancel();
    throw error;
  }
  const { buffer } = output.target;
  if (!buffer) return null;
  return { blob: new Blob([buffer], { type: `video/${format.extension}` }), extension: format.extension };
}
