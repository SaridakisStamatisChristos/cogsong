/**
 * Fallback for browsers that cannot encode a film frame by frame (see film.ts):
 * records a square canvas and the live sound in real time. The browser stamps
 * the sound as it arrives, so timing can wander by some tens of milliseconds.
 */
const TYPES = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

export function videoType(): string | null {
  if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) return null;
  return TYPES.find((type) => MediaRecorder.isTypeSupported(type)) ?? null;
}

export class Film {
  private readonly recorder: MediaRecorder;
  private readonly chunks: Blob[] = [];
  private readonly stream: MediaStream;
  private failed = false;

  constructor(
    canvas: HTMLCanvasElement,
    sound: MediaStream | null,
    private readonly type: string,
  ) {
    this.stream = canvas.captureStream(30);
    for (const track of sound?.getAudioTracks() ?? []) this.stream.addTrack(track);
    this.recorder = new MediaRecorder(this.stream, {
      mimeType: type,
      videoBitsPerSecond: 8_000_000,
      audioBitsPerSecond: 192_000,
    });
    this.recorder.ondataavailable = (event) => {
      if (event.data.size > 0) this.chunks.push(event.data);
    };
    this.recorder.onerror = () => {
      this.failed = true;
    };
    this.recorder.start(500);
  }

  /** Resolves to null when the browser could not produce a film. */
  finish(): Promise<{ blob: Blob; extension: string } | null> {
    return new Promise((resolve) => {
      this.recorder.onstop = () => {
        for (const track of this.stream.getTracks()) track.stop();
        const blob = new Blob(this.chunks, { type: this.type.split(';')[0]! });
        const extension = this.type.startsWith('video/mp4') ? 'mp4' : 'webm';
        resolve(this.failed || blob.size === 0 ? null : { blob, extension });
      };
      if (this.recorder.state === 'inactive') this.recorder.onstop(new Event('stop'));
      else this.recorder.stop();
    });
  }
}
