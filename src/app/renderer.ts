/** Draws a machine and the state of its simulation. Owns no state of its own but caches. */
import { CHANGE_GEARS, GEAR_MODULE, gearOutline, meshAngle } from '../core/gears';
import {
  DRUM,
  FOOT_X,
  GATE_Y,
  LIFT,
  MARBLE_R,
  RAIL_END_X,
  WORLD,
  panY,
  railY,
  type LaneGeometry,
  type Machine,
  type Material,
} from '../core/machine';
import { releaseSchedule, type Sim } from '../core/sim';
import { displayName } from '../core/names';
import { LIVERIES, type Livery } from './livery';

const TAU = Math.PI * 2;
const FALL_SECONDS = 0.7;
const BAR_THICKNESS = 13;

const BAR_COLOURS: Record<Material, readonly [light: string, dark: string]> = {
  brass: ['#f0cd78', '#a87a2a'],
  rosewood: ['#a8583c', '#5e2a1a'],
  glass: ['#d9f5f2', '#7fb9bd'],
  steel: ['#eef2f4', '#8d9aa3'],
};

export type Part = { kind: 'bar'; lane: number } | { kind: 'drive' } | { kind: 'lift' };

/** Things only the eye needs: when parts were struck, pulled out or put in. */
export interface Stage {
  /** World time (us) of the last impact per lane. */
  struck: Float64Array;
  /** Seconds since each missing part came loose, by key. */
  loose: ReadonlyMap<string, number>;
  /** 0..1 progress of the assembly animation. */
  assembled: number;
  /** Seconds the crank has been spinning free since the drive came apart. */
  freewheel: number;
  hover: Part | null;
}

interface Sprite {
  image: HTMLCanvasElement;
  shadow: HTMLCanvasElement;
  half: number;
}

function sheet(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.max(1, Math.ceil(size));
  return [canvas, canvas.getContext('2d')!];
}

const easeOut = (t: number): number => 1 - (1 - t) ** 3;
const clamp01 = (t: number): number => Math.max(0, Math.min(1, t));

export class Renderer {
  private machine!: Machine;
  private livery!: Livery;
  private releases: { lane: number; at: number }[] = [];
  private scale = 0;
  private ox = 0;
  private oy = 0;
  private still: HTMLCanvasElement | null = null;
  private gears = new Map<string, Sprite>();
  private marble: { ball: HTMLCanvasElement; gloss: HTMLCanvasElement } | null = null;

  constructor(readonly canvas: HTMLCanvasElement) {}

  setMachine(machine: Machine): void {
    const repaint =
      !this.machine ||
      machine.seed !== this.machine.seed ||
      machine.material !== this.machine.material ||
      machine.loopUs !== this.machine.loopUs;
    this.machine = machine;
    this.livery = LIVERIES[machine.livery]!;
    this.releases = releaseSchedule(machine);
    if (repaint) this.forget();
  }

  /** Drop cached drawings, for example once the fonts have loaded. */
  forget(): void {
    this.still = null;
    this.gears.clear();
    this.marble = null;
  }

  resize(width: number, height: number, ratio: number): void {
    const w = Math.max(1, Math.round(width * ratio));
    const h = Math.max(1, Math.round(height * ratio));
    if (this.canvas.width === w && this.canvas.height === h) return;
    this.canvas.width = w;
    this.canvas.height = h;
    this.scale = Math.min(w / WORLD.width, h / WORLD.height);
    this.ox = (w - WORLD.width * this.scale) / 2 - WORLD.x * this.scale;
    this.oy = (h - WORLD.height * this.scale) / 2 - WORLD.y * this.scale;
    this.forget();
  }

  /** World position under a point given in canvas pixels. */
  toWorld(px: number, py: number): { x: number; y: number } {
    return { x: (px - this.ox) / this.scale, y: (py - this.oy) / this.scale };
  }

  partAt(x: number, y: number): Part | null {
    const reach = Math.max(6, 14 / this.scale);
    let best: Part | null = null;
    let nearest = Infinity;
    this.machine.lanes.forEach((lane, i) => {
      const dx = Math.max(0, Math.abs(x - lane.x) - lane.length / 2);
      const body = lane.kind === 'drum' ? 34 : lane.kind === 'block' ? 20 : BAR_THICKNESS;
      const dy = Math.max(0, lane.y - y, y - lane.y - body);
      const d = Math.hypot(dx, dy);
      if (d < reach && d < nearest) {
        nearest = d;
        best = { kind: 'bar', lane: i };
      }
    });
    if (best) return best;
    if (Math.abs(x - LIFT.x) < 36 && y > 215 && y < 915) return { kind: 'lift' };
    const { third } = this.machine.shafts;
    const reachGear = (this.machine.train.z4 * GEAR_MODULE) / 2 + GEAR_MODULE;
    if (Math.hypot(x - third.x, y - third.y) < reachGear) return { kind: 'drive' };
    return null;
  }

  draw(sim: Sim, stage: Stage, background: string | null = null): void {
    const c = this.canvas.getContext('2d')!;
    const { machine } = this;
    c.setTransform(1, 0, 0, 1, 0, 0);
    if (background) {
      c.fillStyle = background;
      c.fillRect(0, 0, this.canvas.width, this.canvas.height);
    } else {
      c.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.still ??= this.paintStill();
    c.drawImage(this.still, 0, 0);
    c.setTransform(this.scale, 0, 0, this.scale, this.ox, this.oy);

    // Parts drop into place left to right while the machine is assembled.
    const arrive = (order: number, paint: () => void): void => {
      const t = easeOut(clamp01(stage.assembled * 2.2 - order * 1.2));
      if (t <= 0) return;
      if (t >= 1) return paint();
      c.save();
      c.globalAlpha = t;
      c.translate(0, -70 * (1 - t));
      paint();
      c.restore();
    };

    const drumTime = sim.drum.at(sim.now);
    this.drawGears(c, sim, stage, drumTime, arrive);
    arrive(0.45, () => this.drawDrum(c, drumTime));
    arrive(1, () => this.drawLift(c, sim, stage));
    machine.lanes.forEach((lane, i) =>
      arrive(0.2 + (0.7 * i) / machine.lanes.length, () => this.drawBar(c, lane, i, sim, stage)),
    );
    arrive(0.6, () => {
      this.drawMarbles(c, sim);
      this.drawLevers(c, drumTime);
    });
    arrive(0.1, () => this.drawFigure(c, drumTime));
  }

  // ---------------------------------------------------------------- still parts

  private paintStill(): HTMLCanvasElement {
    const canvas = document.createElement('canvas');
    canvas.width = this.canvas.width;
    canvas.height = this.canvas.height;
    const c = canvas.getContext('2d')!;
    const { machine, livery } = this;
    c.setTransform(this.scale, 0, 0, this.scale, this.ox, this.oy);
    const crankY = machine.shafts.crank.y;

    const silhouette = (): void => {
      c.beginPath();
      c.roundRect(52, 62, 186, crankY - 20, 60);
      c.rect(120, crankY, 50, 900 - crankY);
      c.roundRect(4, 902, 988, 26, 8);
      c.roundRect(908, 140, 48, 770, 24);
      c.rect(DRUM.x0, DRUM.y - DRUM.r, DRUM.x1 - DRUM.x0, DRUM.r * 2);
      for (const lane of machine.lanes) {
        c.rect(lane.x - lane.length / 2, lane.y, lane.length, BAR_THICKNESS);
        c.rect(lane.x - 2, lane.y, 4, 900 - lane.y);
      }
    };
    // One soft shadow of the whole machine on the wall.
    c.save();
    c.shadowColor = `rgba(0,0,0,${livery.shade})`;
    c.shadowBlur = 16 * this.scale;
    c.shadowOffsetX = 5000 + 16 * this.scale;
    c.shadowOffsetY = 22 * this.scale;
    c.translate(-5000 / this.scale, 0);
    c.fillStyle = '#000';
    silhouette();
    c.fill();
    c.restore();

    // Gear board: a painted strap with a waist, bolted to the base.
    c.fillStyle = this.vertical(c, 40, 920, lighten(livery.paint, 0.08), darken(livery.paint, 0.12));
    c.beginPath();
    c.roundRect(52, 62, 186, crankY - 20, 60);
    c.fill();
    c.beginPath();
    c.rect(112, crankY - 10, 66, 902 - crankY + 10);
    c.fill();
    c.strokeStyle = withAlpha(livery.onPaint, 0.4);
    c.lineWidth = 1.6;
    c.beginPath();
    c.roundRect(62, 72, 166, crankY - 40, 51);
    c.stroke();

    // Base plank.
    c.fillStyle = this.vertical(c, 900, 930, livery.wood, livery.woodDark);
    c.beginPath();
    c.roundRect(4, 902, 988, 26, [8, 8, 5, 5]);
    c.fill();
    c.strokeStyle = withAlpha(livery.woodDark, 0.5);
    c.lineWidth = 1;
    c.beginPath();
    for (let i = 0; i < 4; i++) {
      const y = 907.5 + i * 4.6;
      c.moveTo(14, y);
      c.bezierCurveTo(300, y + 3 - i, 640, y - 3 + i, 982, y + 1);
    }
    c.stroke();
    c.fillStyle = darken(livery.woodDark, 0.25);
    for (const x of [40, 900]) {
      c.beginPath();
      c.roundRect(x, 928, 62, 12, [0, 0, 6, 6]);
      c.fill();
    }

    // Bar posts.
    for (const lane of machine.lanes) {
      c.fillStyle = livery.metalDark;
      c.fillRect(lane.x - 2, lane.y + 5, 4, 898 - lane.y);
      c.fillStyle = withAlpha(livery.metal, 0.8);
      c.fillRect(lane.x - 2, lane.y + 5, 1.5, 898 - lane.y);
    }

    // Resonators: a tube a quarter wavelength long under each bar, so its length
    // halves with every octave up.
    const lowest = Math.min(...machine.lanes.filter((l) => l.kind === 'bar').map((l) => l.midi));
    for (const lane of machine.lanes) {
      if (lane.kind !== 'bar') continue;
      const top = lane.y + BAR_THICKNESS + 7;
      const long = Math.min(210 * 2 ** (-(lane.midi - lowest) / 12), panY(lane.x) - 26 - top);
      const w = Math.max(13, lane.length * 0.62);
      const round = c.createLinearGradient(lane.x - w / 2, 0, lane.x + w / 2, 0);
      round.addColorStop(0, darken(livery.paint, 0.3));
      round.addColorStop(0.3, lighten(livery.paint, 0.35));
      round.addColorStop(0.6, livery.paint);
      round.addColorStop(1, darken(livery.paint, 0.4));
      c.fillStyle = round;
      c.beginPath();
      c.roundRect(lane.x - w / 2, top, w, long, [1, 1, w / 2, w / 2]);
      c.fill();
      c.fillStyle = livery.metal;
      c.fillRect(lane.x - w / 2 - 1, top, w + 2, 3.5);
    }

    // Pan and its supports.
    c.fillStyle = this.vertical(c, 868, 898, livery.metal, livery.metalDark);
    c.beginPath();
    c.moveTo(RAIL_END_X - 14, panY(RAIL_END_X) - 14);
    c.lineTo(RAIL_END_X - 8, panY(RAIL_END_X));
    c.lineTo(FOOT_X + 6, panY(FOOT_X + 6));
    c.lineTo(FOOT_X + 6, 902);
    c.lineTo(RAIL_END_X + 20, 902);
    c.lineTo(RAIL_END_X - 20, panY(RAIL_END_X) - 14);
    c.closePath();
    c.fill();

    // Drum bearings hang from a painted beam that also carries the rail.
    c.fillStyle = this.vertical(c, 60, 260, lighten(livery.paint, 0.06), darken(livery.paint, 0.14));
    for (const x of [DRUM.x0 - 16, DRUM.x1 + 4]) {
      c.beginPath();
      c.roundRect(x, DRUM.y - 62, 12, 190, 6);
      c.fill();
    }

    // Rail.
    c.lineCap = 'round';
    c.strokeStyle = livery.metalDark;
    c.lineWidth = 5;
    c.beginPath();
    c.moveTo(FOOT_X - 4, railY(FOOT_X) + 3);
    c.lineTo(RAIL_END_X + 8, railY(RAIL_END_X) + 3);
    c.stroke();
    c.strokeStyle = livery.metal;
    c.lineWidth = 2;
    c.beginPath();
    c.moveTo(FOOT_X - 4, railY(FOOT_X) + 1.8);
    c.lineTo(RAIL_END_X + 8, railY(RAIL_END_X) + 1.8);
    c.stroke();
    // Overflow wire, from the end of the rail back to the pan.
    c.strokeStyle = withAlpha(livery.metalDark, 0.75);
    c.lineWidth = 1.6;
    c.beginPath();
    for (const dx of [-10, 10]) {
      c.moveTo(RAIL_END_X + dx, railY(RAIL_END_X) + (dx < 0 ? -18 : 6));
      c.lineTo(RAIL_END_X + dx, panY(RAIL_END_X) - 16);
    }
    c.stroke();

    // Glass tubes.
    for (const lane of machine.lanes) {
      const top = railY(lane.x) + 4;
      c.fillStyle = 'rgba(255,255,255,0.22)';
      c.fillRect(lane.x - 10, top, 20, GATE_Y - top);
      c.strokeStyle = 'rgba(255,255,255,0.75)';
      c.lineWidth = 1.4;
      c.beginPath();
      c.moveTo(lane.x - 10, top);
      c.lineTo(lane.x - 10, GATE_Y);
      c.moveTo(lane.x + 10, top);
      c.lineTo(lane.x + 10, GATE_Y);
      c.stroke();
      // The mouth of the tube is open in the rail.
      c.strokeStyle = livery.metalDark;
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(lane.x - 11, GATE_Y - 20);
      c.lineTo(lane.x + 11, GATE_Y - 20);
      c.stroke();
    }

    this.paintPlate(c);
    return canvas;
  }

  private paintPlate(c: CanvasRenderingContext2D): void {
    const { machine, livery } = this;
    const [x, y, w, h] = [18, 782, 250, 92];
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.35)';
    c.shadowBlur = 8 * this.scale;
    c.shadowOffsetY = 4 * this.scale;
    c.fillStyle = this.vertical(c, y, y + h, lighten(livery.metal, 0.22), livery.metal);
    c.beginPath();
    c.roundRect(x, y, w, h, 10);
    c.fill();
    c.restore();
    const engraved = darken(livery.metalDark, 0.45);
    c.strokeStyle = withAlpha(engraved, 0.55);
    c.lineWidth = 1.4;
    c.beginPath();
    c.roundRect(x + 6, y + 6, w - 12, h - 12, 6);
    c.stroke();
    c.fillStyle = withAlpha(engraved, 0.7);
    for (const [sx, sy] of [
      [x + 14, y + 14],
      [x + w - 14, y + 14],
      [x + 14, y + h - 14],
      [x + w - 14, y + h - 14],
    ] as const) {
      c.beginPath();
      c.arc(sx, sy, 2.6, 0, TAU);
      c.fill();
    }
    c.fillStyle = engraved;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    const name = displayName(machine.seed);
    const lines = splitName(name);
    let size = lines.length === 1 ? 34 : 24;
    c.font = `${size}px ${DISPLAY_FONT}`;
    const widest = Math.max(...lines.map((line) => c.measureText(line).width));
    size = Math.min(size, (size * (w - 44)) / widest);
    c.font = `${size}px ${DISPLAY_FONT}`;
    const middle = y + 38;
    lines.forEach((line, i) =>
      c.fillText(line, x + w / 2, middle + (i - (lines.length - 1) / 2) * size * 1.02),
    );
    c.font = `600 13.5px ${TEXT_FONT}`;
    c.fillText(
      `${machine.song.key}, ${Math.round(machine.bpm)} beats a minute`,
      x + w / 2,
      y + h - 17,
      w - 44,
    );
  }

  // --------------------------------------------------------------- moving parts

  private gearSprite(teeth: number, light: string, dark: string, spokes: number): Sprite {
    const key = `${teeth}/${light}`;
    const found = this.gears.get(key);
    if (found) return found;
    const pitch = (teeth * GEAR_MODULE) / 2;
    const half = pitch + GEAR_MODULE + 3;
    const px = half * 2 * this.scale;
    const [image, c] = sheet(px);
    const outline = gearOutline(teeth);
    const trace = (g: CanvasRenderingContext2D): void => {
      g.setTransform(this.scale, 0, 0, this.scale, px / 2, px / 2);
      g.beginPath();
      for (let i = 0; i < outline.length; i += 2) g.lineTo(outline[i]!, outline[i + 1]!);
      g.closePath();
      if (spokes > 0) {
        const outer = pitch - GEAR_MODULE * 2.6;
        const inner = Math.max(15, pitch * 0.24);
        const web = 5.5;
        for (let s = 0; s < spokes; s++) {
          const a0 = (TAU * s) / spokes;
          const a1 = (TAU * (s + 1)) / spokes;
          g.moveTo(...polar(outer, a0 + web / outer));
          g.arc(0, 0, outer, a0 + web / outer, a1 - web / outer);
          g.lineTo(...polar(inner, a1 - web / inner));
          g.arc(0, 0, inner, a1 - web / inner, a0 + web / inner, true);
          g.closePath();
        }
      }
    };
    trace(c);
    const fill = c.createRadialGradient(0, 0, 4, 0, 0, pitch + GEAR_MODULE);
    fill.addColorStop(0, light);
    fill.addColorStop(0.8, light);
    fill.addColorStop(1, dark);
    c.fillStyle = fill;
    c.fill('evenodd');
    c.strokeStyle = withAlpha(darken(dark, 0.35), 0.75);
    c.lineWidth = 1;
    c.stroke();
    c.beginPath();
    c.arc(0, 0, pitch - GEAR_MODULE * 1.9, 0, TAU);
    c.strokeStyle = withAlpha(dark, 0.55);
    c.stroke();
    const [shadow, s] = sheet(px);
    trace(s);
    s.fillStyle = 'rgba(0,0,0,0.26)';
    s.fill('evenodd');
    const sprite = { image, shadow, half };
    this.gears.set(key, sprite);
    return sprite;
  }

  private drawGears(
    c: CanvasRenderingContext2D,
    sim: Sim,
    stage: Stage,
    drumTime: number,
    arrive: (order: number, paint: () => void) => void,
  ): void {
    const { machine, livery } = this;
    const { crank, second, third, drum } = machine.shafts;
    const { z1, z2, z3, z4 } = machine.train;
    const [z5, z6] = CHANGE_GEARS[machine.change]!;
    const towards = (a: { x: number; y: number }, b: { x: number; y: number }): number =>
      Math.atan2(b.y - a.y, b.x - a.x);
    // The crank turns once a second. With the drive out it spins free.
    const turns = drumTime / 1e6 + stage.freewheel;
    const aCrank = -TAU * (turns % (z2 * z4 * z6));
    const aSecond = meshAngle(aCrank, z1, z2, towards(crank, second));
    const aThird = meshAngle(aSecond, z3, z4, towards(second, third));
    const driven = sim.breakage.drive
      ? meshAngle(
          meshAngle(
            -TAU * ((drumTime / 1e6) % (z2 * z4 * z6)),
            z1,
            z2,
            towards(crank, second),
          ),
          z3,
          z4,
          towards(second, third),
        )
      : aThird;
    const aDrum = meshAngle(driven, z5, z6, towards(third, drum));

    const metal: [string, string] = [livery.metal, livery.metalDark];
    const steel: [string, string] = [lighten(livery.metalDark, 0.42), darken(livery.metalDark, 0.1)];
    const wheel = (
      at: { x: number; y: number },
      teeth: number,
      angle: number,
      [light, dark]: [string, string],
      spokes: number,
      lift: number,
    ): void => {
      const sprite = this.gearSprite(teeth, light, dark, spokes);
      for (const [image, dx, dy] of [
        [sprite.shadow, lift, lift * 1.4],
        [sprite.image, 0, 0],
      ] as const) {
        c.save();
        c.translate(at.x + dx, at.y + dy);
        c.rotate(angle);
        c.drawImage(image, -sprite.half, -sprite.half, sprite.half * 2, sprite.half * 2);
        c.restore();
      }
      // Light stays where it is while the wheel turns under it.
      const r = (teeth * GEAR_MODULE) / 2;
      const sheen = c.createLinearGradient(at.x - r, at.y - r, at.x + r, at.y + r);
      sheen.addColorStop(0.1, 'rgba(255,255,255,0.34)');
      sheen.addColorStop(0.45, 'rgba(255,255,255,0)');
      sheen.addColorStop(0.95, 'rgba(0,0,0,0.2)');
      c.fillStyle = sheen;
      c.beginPath();
      c.arc(at.x, at.y, r - GEAR_MODULE * 1.2, 0, TAU);
      if (spokes > 0) c.arc(at.x, at.y, r - GEAR_MODULE * 2.6, 0, TAU, true);
      c.fill();
    };
    const boss = (at: { x: number; y: number }, r: number): void => {
      c.fillStyle = darken(livery.metalDark, 0.3);
      c.beginPath();
      c.arc(at.x, at.y, r, 0, TAU);
      c.fill();
      c.fillStyle = lighten(livery.metal, 0.3);
      c.beginPath();
      c.arc(at.x - r * 0.15, at.y - r * 0.2, r * 0.66, 0, TAU);
      c.fill();
    };

    arrive(0.1, () => {
      wheel(drum, z6, aDrum, metal, 6, 5);
      this.drawCrown(c, drum, aDrum);
    });
    const loose = stage.loose.get('drive');
    const compound = (): void => {
      wheel(third, z5, aThird, steel, 0, 3);
      wheel(third, z4, aThird, [livery.paint, darken(livery.paint, 0.3)].map(pop) as [string, string], 5, 6);
      boss(third, 9);
    };
    if (loose === undefined) {
      arrive(0.2, compound);
    } else {
      this.ghost(c, () => c.arc(third.x, third.y, (z4 * GEAR_MODULE) / 2, 0, TAU));
      this.tumble(c, loose, third.x, third.y, 0.5, compound);
    }
    arrive(0.3, () => {
      wheel(second, z3, aSecond, steel, 0, 3);
      wheel(second, z2, aSecond, metal, 5, 7);
      boss(second, 9);
    });
    arrive(0.4, () => {
      wheel(crank, z1, aCrank, steel, 0, 4);
      const [hx, hy] = polar(54, aCrank + 0.4);
      c.lineCap = 'round';
      c.strokeStyle = 'rgba(0,0,0,0.24)';
      c.lineWidth = 13;
      line(c, crank.x + 6, crank.y + 9, crank.x + hx + 6, crank.y + hy + 9);
      c.strokeStyle = livery.metalDark;
      c.lineWidth = 13;
      line(c, crank.x, crank.y, crank.x + hx, crank.y + hy);
      c.strokeStyle = lighten(livery.metal, 0.12);
      c.lineWidth = 9;
      line(c, crank.x, crank.y, crank.x + hx, crank.y + hy);
      boss(crank, 9);
      const knob = c.createRadialGradient(
        crank.x + hx - 5,
        crank.y + hy - 6,
        1,
        crank.x + hx,
        crank.y + hy,
        15,
      );
      knob.addColorStop(0, lighten(livery.marble, 0.55));
      knob.addColorStop(0.5, livery.marble);
      knob.addColorStop(1, darken(livery.marble, 0.35));
      c.fillStyle = knob;
      c.beginPath();
      c.arc(crank.x + hx, crank.y + hy, 14, 0, TAU);
      c.fill();
    });
  }

  /** A ring of pins on the drum wheel turns a pinion on the drum's own shaft. */
  private drawCrown(c: CanvasRenderingContext2D, at: { x: number; y: number }, angle: number): void {
    const { livery } = this;
    const pins = 24;
    const r = 46;
    c.fillStyle = livery.metalDark;
    c.beginPath();
    c.arc(at.x, at.y, r + 6, 0, TAU);
    c.arc(at.x, at.y, r - 7, 0, TAU, true);
    c.fill();
    c.fillStyle = lighten(livery.metal, 0.35);
    for (let i = 0; i < pins; i++) {
      const [x, y] = polar(r, angle + (TAU * i) / pins);
      c.beginPath();
      c.arc(at.x + x, at.y + y, 3.4, 0, TAU);
      c.fill();
    }
    // Shaft across to the drum, then the pinion, seen from the side.
    c.fillStyle = this.vertical(c, at.y - 7, at.y + 7, lighten(livery.metal, 0.3), livery.metalDark);
    c.fillRect(at.x + r - 10, at.y - 6, DRUM.x0 - at.x - r + 14, 12);
    c.fillStyle = this.vertical(c, at.y - 40, at.y + 40, livery.metal, darken(livery.metalDark, 0.2));
    c.beginPath();
    c.roundRect(at.x + r + 4, at.y - 40, 15, 80, 3);
    c.fill();
    c.strokeStyle = withAlpha(darken(livery.metalDark, 0.5), 0.8);
    c.lineWidth = 1.8;
    c.beginPath();
    for (let i = 0; i < pins; i++) {
      const a = angle + (TAU * i) / pins;
      if (Math.cos(a) < 0) continue;
      const y = at.y + 40 * Math.sin(a);
      c.moveTo(at.x + r + 4, y);
      c.lineTo(at.x + r + 19, y);
    }
    c.stroke();
  }

  private drawDrum(c: CanvasRenderingContext2D, drumTime: number): void {
    const { machine, livery } = this;
    const { x0, x1, y, r } = DRUM;
    const { loopUs } = machine;
    const body = c.createLinearGradient(0, y - r, 0, y + r);
    body.addColorStop(0, darken(livery.wood, 0.42));
    body.addColorStop(0.28, lighten(livery.wood, 0.24));
    body.addColorStop(0.55, livery.wood);
    body.addColorStop(1, darken(livery.wood, 0.55));
    c.fillStyle = body;
    c.fillRect(x0, y - r, x1 - x0, r * 2);

    // Bar lines engraved around the drum, turning with it.
    const phase = drumTime % loopUs;
    const angleOf = (at: number): number => Math.PI - (TAU * (at - phase)) / loopUs;
    c.strokeStyle = withAlpha(darken(livery.woodDark, 0.3), 0.55);
    c.lineWidth = 1.3;
    const bars = machine.steps / machine.song.stepsPerBar;
    for (let b = 0; b < bars; b++) {
      const a = angleOf((b * loopUs) / bars);
      if (Math.sin(a) <= 0.05) continue;
      line(c, x0, y - r * Math.cos(a), x1, y - r * Math.cos(a));
    }
    c.strokeStyle = withAlpha(livery.woodDark, 0.28);
    c.lineWidth = 1;
    const pitch = (x1 - x0) / machine.lanes.length;
    for (let i = 1; i < machine.lanes.length; i++) line(c, x0 + i * pitch, y - r, x0 + i * pitch, y + r);

    c.lineCap = 'round';
    for (const { lane, at } of this.releases) {
      const a = angleOf(at);
      const facing = Math.sin(a);
      if (facing < -0.12) continue;
      const x = machine.lanes[lane]!.x;
      const foot = y - r * Math.cos(a);
      const tip = y - (r + 8) * Math.cos(a) - facing * 1.5;
      c.strokeStyle = 'rgba(0,0,0,0.3)';
      c.lineWidth = 6;
      line(c, x + 2.5, foot + 2.5, x + 2.5, tip + 3);
      c.strokeStyle = livery.metalDark;
      c.lineWidth = 6.5;
      line(c, x, foot, x, tip);
      c.fillStyle = lighten(livery.metal, 0.4);
      c.beginPath();
      c.arc(x - 0.4, tip - 0.4, 2.7, 0, TAU);
      c.fill();
    }

    for (const [x, w] of [
      [x0 - 5, 11],
      [x1 - 6, 11],
    ] as const) {
      c.fillStyle = this.vertical(c, y - r, y + r, lighten(livery.metal, 0.2), darken(livery.metalDark, 0.25));
      c.beginPath();
      c.roundRect(x, y - r - 4, w, r * 2 + 8, 4);
      c.fill();
    }
    c.fillStyle = this.vertical(c, y - 7, y + 7, lighten(livery.metal, 0.3), livery.metalDark);
    c.fillRect(x1 + 4, y - 6, LIFT.x - x1 - 14, 12);
  }

  /** How far a lane's lever is pressed, 0..1, from the pegs alone. */
  private pressed(drumTime: number): Float32Array {
    const { machine } = this;
    const out = new Float32Array(machine.lanes.length);
    const phase = drumTime % machine.loopUs;
    for (const { lane, at } of this.releases) {
      let d = phase - at;
      if (d > machine.loopUs / 2) d -= machine.loopUs;
      if (d < -machine.loopUs / 2) d += machine.loopUs;
      const ms = d / 1000;
      const push = ms < -28 || ms > 75 ? 0 : ms < 0 ? 1 + ms / 28 : ms < 30 ? 1 : 1 - (ms - 30) / 45;
      out[lane] = Math.max(out[lane]!, push);
    }
    return out;
  }

  private drawLevers(c: CanvasRenderingContext2D, drumTime: number): void {
    const { machine, livery } = this;
    const pressed = this.pressed(drumTime);
    machine.lanes.forEach((lane, i) => {
      const push = pressed[i]!;
      const y = DRUM.y + DRUM.r + 11 + push * 7;
      const rod = lane.x + 15;
      c.lineCap = 'round';
      c.strokeStyle = darken(livery.metalDark, 0.15);
      c.lineWidth = 2.6;
      line(c, rod, y + 2, rod, GATE_Y + push * 7 - 2);
      c.fillStyle = push > 0.5 ? livery.marble : livery.metal;
      c.beginPath();
      c.roundRect(lane.x - 8, y - 2.5, 26, 6, 3);
      c.fill();
      // The gate hinges on the rod side and swings down.
      c.save();
      c.translate(lane.x + 12, GATE_Y + 2);
      c.rotate(-push * 1.15);
      c.fillStyle = push > 0.5 ? livery.marble : livery.metalDark;
      c.beginPath();
      c.roundRect(-24, -1.5, 27, 4.5, 2);
      c.fill();
      c.restore();
    });
  }

  private drawBar(
    c: CanvasRenderingContext2D,
    lane: LaneGeometry,
    index: number,
    sim: Sim,
    stage: Stage,
  ): void {
    const { livery, machine } = this;
    const loose = stage.loose.get(`bar${index}`);
    const since = (sim.now - stage.struck[index]!) / 1e6;
    const ring = since >= 0 && since < 1.2 ? Math.exp(-since * 5) : 0;
    const left = lane.x - lane.length / 2;
    const paint = (): void => {
      const y = lane.y + ring * 3 * Math.sin(since * 95);
      const w = lane.length;
      if (lane.kind === 'drum') {
        c.fillStyle = this.vertical(c, y + 4, y + 36, livery.paint, darken(livery.paint, 0.35));
        c.beginPath();
        c.roundRect(left + 2, lane.y + 3, w - 4, 32, [2, 2, 9, 9]);
        c.fill();
        c.fillStyle = '#fbf4e4';
        c.beginPath();
        c.roundRect(left, y - 0.5 + ring * 2, w, 7, 3.5);
        c.fill();
        c.fillStyle = livery.metal;
        c.fillRect(left, lane.y + 7, w, 3);
      } else if (lane.kind === 'block') {
        c.fillStyle = this.vertical(c, y, y + 20, lighten(livery.wood, 0.15), livery.woodDark);
        c.beginPath();
        c.roundRect(left, y, w, 20, 5);
        c.fill();
        c.fillStyle = darken(livery.woodDark, 0.4);
        c.beginPath();
        c.roundRect(left + 5, y + 9, w - 10, 3.4, 1.7);
        c.fill();
      } else {
        const [light, dark] = BAR_COLOURS[machine.material];
        c.globalAlpha *= machine.material === 'glass' ? 0.9 : 1;
        c.fillStyle = this.vertical(c, y, y + BAR_THICKNESS, light, dark);
        c.beginPath();
        c.roundRect(left, y, w, BAR_THICKNESS, 2.5);
        c.fill();
        c.globalAlpha = 1;
        c.fillStyle = 'rgba(255,255,255,0.6)';
        c.fillRect(left + 3, y + 1.4, w - 6, 1.4);
        // Felt washers sit at the still points of the bar, 22.4% in from each end.
        c.fillStyle = livery.paint;
        for (const n of [0.224, 0.776]) c.fillRect(left + w * n - 1.6, y + BAR_THICKNESS - 1, 3.2, 4.5);
      }
    };
    if (loose === undefined) {
      if (stage.hover?.kind === 'bar' && stage.hover.lane === index) {
        c.strokeStyle = livery.ink;
        c.lineWidth = 2;
        c.beginPath();
        c.roundRect(left - 5, lane.y - 5, lane.length + 10, BAR_THICKNESS + 10 + (lane.kind === 'drum' ? 22 : lane.kind === 'block' ? 8 : 0), 6);
        c.stroke();
      }
      const alpha = c.globalAlpha;
      paint();
      c.globalAlpha = alpha;
      if (ring > 0.04) {
        c.strokeStyle = livery.marble;
        c.lineWidth = 3 * ring;
        const r = 12 + (1 - ring) * 24;
        c.beginPath();
        c.arc(lane.x, lane.y, r, -Math.PI * 0.86, -Math.PI * 0.62);
        c.stroke();
        c.beginPath();
        c.arc(lane.x, lane.y, r, -Math.PI * 0.38, -Math.PI * 0.14);
        c.stroke();
      }
    } else {
      this.ghost(c, () => c.roundRect(left, lane.y, lane.length, BAR_THICKNESS, 3));
      this.tumble(c, loose, lane.x, lane.y, index % 2 ? 2.4 : -2.4, paint);
    }
  }

  private drawLift(c: CanvasRenderingContext2D, sim: Sim, stage: Stage): void {
    const { livery } = this;
    const { x, half, topY, bottomY, spacing } = LIFT;
    const loose = stage.loose.get('lift');
    const paint = (): void => {
      c.strokeStyle = darken(livery.metalDark, 0.2);
      c.lineWidth = 3;
      line(c, x - half + 9, topY, x - half + 9, bottomY);
      line(c, x + half - 2, topY, x + half - 2, bottomY);
      const heights = sim.bucketHeights(topY - 6, bottomY + 6);
      for (const y of heights) {
        c.fillStyle = livery.metalDark;
        c.beginPath();
        c.moveTo(x - half - 9, y + 1);
        c.quadraticCurveTo(x - half - 8, y + MARBLE_R + 4, x - half + 1, y + MARBLE_R + 3.5);
        c.lineTo(x - half + 11, y + MARBLE_R - 1);
        c.lineTo(x - half + 11, y + 1);
        c.closePath();
        c.fill();
      }
      const shift = heights.length ? heights[0]! % spacing : 0;
      c.fillStyle = darken(livery.metalDark, 0.12);
      for (let y = topY + spacing - shift; y < bottomY; y += spacing) {
        c.beginPath();
        c.moveTo(x + half - 3, y + 6);
        c.lineTo(x + half + 9, y + 7);
        c.quadraticCurveTo(x + half + 8, y - 6, x + half - 3, y - 6);
        c.fill();
      }
      for (const y of [topY, bottomY]) {
        c.fillStyle = livery.metalDark;
        c.beginPath();
        c.arc(x + 4, y, 17, 0, TAU);
        c.fill();
        c.fillStyle = livery.metal;
        c.beginPath();
        c.arc(x + 4, y, 12, 0, TAU);
        c.fill();
        c.strokeStyle = livery.metalDark;
        c.lineWidth = 3;
        const a = (sim.lift.at(sim.now) / this.machine.loopUs) * (this.machine.buckets / 4) * TAU;
        for (let i = 0; i < 3; i++) {
          const [dx, dy] = polar(12, a + (i * TAU) / 6);
          line(c, x + 4 - dx, y - dy, x + 4 + dx, y + dy);
        }
      }
    };
    if (stage.hover?.kind === 'lift' && loose === undefined) {
      c.strokeStyle = livery.ink;
      c.lineWidth = 2;
      c.beginPath();
      c.roundRect(x - 34, topY - 26, 72, bottomY - topY + 52, 24);
      c.stroke();
    }
    if (loose === undefined) return paint();
    this.ghost(c, () => c.roundRect(x - 24, topY - 16, 52, bottomY - topY + 32, 20));
    this.tumble(c, loose, x, 540, 0.2, paint);
  }

  private drawMarbles(c: CanvasRenderingContext2D, sim: Sim): void {
    this.marble ??= this.paintMarble();
    const { ball, gloss } = this.marble;
    const front: [number, number, number, number][] = [];
    const put = (x: number, y: number, z: number, id: number): void => {
      const r = MARBLE_R * (1 + z * 0.0011);
      const size = r * 2.25;
      c.save();
      c.translate(x, y);
      c.save();
      c.rotate(x / MARBLE_R + id * 1.7 + z * 0.02);
      c.drawImage(ball, -size / 2, -size / 2, size, size);
      c.restore();
      c.drawImage(gloss, -size / 2, -size / 2, size, size);
      c.restore();
    };
    sim.eachPosition((x, y, z, marble) => {
      if (marble.phase === 'bounce') front.push([x, y, z, marble.id]);
      else put(x, y, z, marble.id);
    });
    front.sort((a, b) => a[2] - b[2]);
    for (const [x, y, z, id] of front) put(x, y, z, id);
  }

  private paintMarble(): { ball: HTMLCanvasElement; gloss: HTMLCanvasElement } {
    const { livery } = this;
    const px = Math.max(8, MARBLE_R * 2.25 * this.scale * 1.3);
    const k = px / (MARBLE_R * 2.25);
    const [ball, b] = sheet(px);
    b.setTransform(k, 0, 0, k, px / 2, px / 2);
    b.beginPath();
    b.arc(0, 0, MARBLE_R, 0, TAU);
    b.fillStyle = livery.marble;
    b.fill();
    b.clip();
    b.strokeStyle = withAlpha(livery.swirl, 0.75);
    b.lineWidth = 2.6;
    b.beginPath();
    b.moveTo(-MARBLE_R, 2);
    b.bezierCurveTo(-3, -7, 3, 7, MARBLE_R, -2);
    b.stroke();
    const [gloss, g] = sheet(px);
    g.setTransform(k, 0, 0, k, px / 2, px / 2);
    const shade = g.createRadialGradient(-2.6, -3.2, 0.5, 0, 0, MARBLE_R);
    shade.addColorStop(0, 'rgba(255,255,255,0.95)');
    shade.addColorStop(0.2, 'rgba(255,255,255,0.28)');
    shade.addColorStop(0.55, 'rgba(255,255,255,0)');
    shade.addColorStop(1, 'rgba(0,0,0,0.5)');
    g.fillStyle = shade;
    g.beginPath();
    g.arc(0, 0, MARBLE_R, 0, TAU);
    g.fill();
    return { ball, gloss };
  }

  /** A wavy cam on the drum wheel lifts the little figure once per beat. */
  private drawFigure(c: CanvasRenderingContext2D, drumTime: number): void {
    const { machine, livery } = this;
    const { drum } = machine.shafts;
    const lobes = machine.song.beats;
    const beat = ((drumTime % machine.loopUs) / machine.loopUs) * lobes;
    const turn = (TAU * beat) / lobes;
    const edge = (a: number): number => 26 + 4 * Math.cos(lobes * a);
    c.fillStyle = livery.marble;
    c.beginPath();
    for (let i = 0; i <= 192; i++) {
      const a = (TAU * i) / 192;
      c.lineTo(...offset(drum, polar(edge(a), a - Math.PI / 2 + turn)));
    }
    c.fill();
    c.fillStyle = lighten(livery.metal, 0.3);
    c.beginPath();
    c.arc(drum.x, drum.y, 8, 0, TAU);
    c.fill();
    const lift = edge(-turn) - 26;
    const top = 26 - lift * 2.2;
    c.strokeStyle = darken(livery.metalDark, 0.1);
    c.lineWidth = 5;
    c.lineCap = 'round';
    line(c, drum.x, drum.y - 28 - lift, drum.x, top);
    c.strokeStyle = livery.metal;
    c.lineWidth = 2;
    line(c, drum.x - 0.8, drum.y - 28 - lift, drum.x - 0.8, top);
    c.save();
    c.translate(drum.x, top);
    c.rotate((lift / 4) * 0.13 * (Math.floor(beat + 0.5) % 2 ? 1 : -1));
    this.paintFigure(c, lift / 4);
    c.restore();
  }

  private paintFigure(c: CanvasRenderingContext2D, lift: number): void {
    const { machine, livery } = this;
    const main = livery.marble;
    const trim = livery.metal;
    const dark = darken(livery.marble, 0.45);
    const fill = (colour: string, path: () => void): void => {
      c.fillStyle = colour;
      c.beginPath();
      path();
      c.fill();
    };
    if (machine.figure === 'bird') {
      fill(dark, () => {
        c.moveTo(-26, -24);
        c.lineTo(-62, -40 - lift * 8);
        c.lineTo(-58, -22 - lift * 8);
        c.lineTo(-24, -10);
      });
      fill(main, () => {
        c.moveTo(-34, -18);
        c.bezierCurveTo(-28, 8, 22, 8, 30, -22);
        c.bezierCurveTo(34, -40, 30, -58, 12, -58);
        c.bezierCurveTo(-6, -58, -4, -36, -34, -18);
      });
      fill(trim, () => {
        c.moveTo(28, -50);
        c.lineTo(50, -42);
        c.lineTo(29, -37);
      });
      fill(dark, () => {
        c.moveTo(-20, -20);
        c.quadraticCurveTo(0, -36 - lift * 6, 14, -20);
        c.quadraticCurveTo(-2, -2, -20, -20);
      });
      fill('#fff', () => c.arc(17, -46, 4.6, 0, TAU));
      fill('#111827', () => c.arc(18.2, -46, 2.3, 0, TAU));
    } else if (machine.figure === 'moon') {
      fill(main, () => {
        // The part of a disc that a second, shifted disc leaves uncovered.
        const [R, r, d, tilt] = [34, 27, 17, -0.35];
        const across = (R * R - r * r + d * d) / (2 * d);
        const a = Math.acos(across / R);
        const b = Math.acos((across - d) / r);
        c.arc(0, -36, R, tilt + a, tilt - a + TAU);
        c.arc(d * Math.cos(tilt), -36 + d * Math.sin(tilt), r, tilt - b + TAU, tilt + b, true);
      });
      fill(dark, () => c.arc(-19, -38, 3, 0, TAU));
      fill(trim, () => star(c, 17, -42 - lift * 5, 12, 5));
    } else {
      fill(dark, () => {
        c.moveTo(-28, -24);
        c.lineTo(-54, -42 + lift * 6);
        c.lineTo(-48, -24);
        c.lineTo(-54, -6 - lift * 6);
      });
      fill(main, () => c.ellipse(0, -24, 36, 21, 0, 0, TAU));
      fill(trim, () => {
        c.moveTo(-14, -42);
        c.quadraticCurveTo(0, -62, 14, -42);
      });
      c.strokeStyle = dark;
      c.lineWidth = 2;
      for (const x of [-10, 0]) {
        c.beginPath();
        c.arc(x, -24, 12, -0.9, 0.9);
        c.stroke();
      }
      fill('#fff', () => c.arc(22, -29, 4.8, 0, TAU));
      fill('#111827', () => c.arc(23, -29, 2.4, 0, TAU));
    }
  }

  // -------------------------------------------------------------------- helpers

  private ghost(c: CanvasRenderingContext2D, path: () => void): void {
    c.save();
    c.setLineDash([6, 6]);
    c.strokeStyle = withAlpha(this.livery.ink, 0.6);
    c.lineWidth = 2;
    c.beginPath();
    path();
    c.stroke();
    c.restore();
  }

  /** A part that came loose falls away in front of the machine. */
  private tumble(
    c: CanvasRenderingContext2D,
    seconds: number,
    x: number,
    y: number,
    spin: number,
    paint: () => void,
  ): void {
    if (seconds >= FALL_SECONDS) return;
    c.save();
    c.globalAlpha = 1 - (seconds / FALL_SECONDS) ** 3;
    c.translate(x, y + 1100 * seconds * seconds);
    c.rotate(spin * seconds);
    c.translate(-x, -y);
    paint();
    c.restore();
  }

  private vertical(
    c: CanvasRenderingContext2D,
    y0: number,
    y1: number,
    top: string,
    bottom: string,
  ): CanvasGradient {
    const g = c.createLinearGradient(0, y0, 0, y1);
    g.addColorStop(0, top);
    g.addColorStop(1, bottom);
    return g;
  }
}

export const DISPLAY_FONT = 'Caprasimo, "Cooper Black", Georgia, serif';
export const TEXT_FONT = '"Albert Sans Variable", "Segoe UI", system-ui, sans-serif';

/** Two lines when one would be too small to read. */
function splitName(name: string): string[] {
  if (Array.from(name).length <= 14) return [name];
  const words = name.split(' ');
  if (words.length < 2) return [name];
  let best = [name];
  let widest = Infinity;
  for (let i = 1; i < words.length; i++) {
    const lines = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
    const w = Math.max(...lines.map((l) => l.length));
    if (w < widest) {
      widest = w;
      best = lines;
    }
  }
  return best;
}

const polar = (r: number, a: number): [number, number] => [r * Math.cos(a), r * Math.sin(a)];
const offset = (at: { x: number; y: number }, [x, y]: [number, number]): [number, number] => [
  at.x + x,
  at.y + y,
];
function line(c: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number): void {
  c.beginPath();
  c.moveTo(x0, y0);
  c.lineTo(x1, y1);
  c.stroke();
}
function star(c: CanvasRenderingContext2D, x: number, y: number, outer: number, inner: number): void {
  for (let i = 0; i < 10; i++) {
    const [dx, dy] = polar(i % 2 ? inner : outer, (TAU * i) / 10 - Math.PI / 2);
    c.lineTo(x + dx, y + dy);
  }
  c.closePath();
}

function channels(hex: string): [number, number, number] {
  if (hex.startsWith('rgb')) return hex.match(/\d+/g)!.slice(0, 3).map(Number) as [number, number, number];
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}
const mix = (hex: string, to: number, t: number): string =>
  `rgb(${channels(hex)
    .map((v) => Math.round(v + (to - v) * t))
    .join(',')})`;
const lighten = (hex: string, t: number): string => mix(hex, 255, t);
const darken = (hex: string, t: number): string => mix(hex, 0, t);
const withAlpha = (hex: string, a: number): string => `rgba(${channels(hex).join(',')},${a})`;
/** Painted gears sit on a painted board, so lift them off it. */
const pop = (hex: string): string => lighten(hex, 0.3);
