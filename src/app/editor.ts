/** The drum unrolled flat: one row per bar, one column per sixteenth. */
import { noteName, type Peg } from '../core/composer';
import type { Machine } from '../core/machine';
import { LIVERIES } from './livery';

const CELL_W = 24;
const CELL_H = 28;
const HEAD = 22;

export interface EditorEvents {
  /** Return false to refuse the change. */
  change(pegs: Peg[]): boolean;
  /** A peg was added or moved here; let it be heard. */
  audition(lane: number): void;
  announce(text: string): void;
}

export class PegEditor {
  private machine!: Machine;
  private rows: number[] = [];
  private cursor = { lane: 0, step: 0 };
  private focused = false;
  private drag: { peg: Peg; to: Peg; moved: boolean } | null = null;
  private down: { x: number; y: number; cell: Peg | null; touch: boolean } | null = null;
  private playhead = -1;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly labels: HTMLElement,
    private readonly events: EditorEvents,
  ) {
    canvas.addEventListener('pointerdown', this.onDown);
    canvas.addEventListener('pointermove', this.onMove);
    canvas.addEventListener('pointerup', this.onUp);
    canvas.addEventListener('pointercancel', () => {
      this.down = this.drag = null;
      this.draw();
    });
    canvas.addEventListener('keydown', this.onKey);
    canvas.addEventListener('focus', () => {
      this.focused = canvas.matches(':focus-visible');
      this.draw();
    });
    canvas.addEventListener('blur', () => {
      this.focused = false;
      this.draw();
    });
  }

  setMachine(machine: Machine): void {
    const fresh = !this.machine || machine.seed !== this.machine.seed;
    this.machine = machine;
    if (fresh) {
      // Highest bar on top, percussion at the bottom.
      this.rows = machine.lanes
        .map((_, i) => i)
        .sort((a, b) => this.rank(b) - this.rank(a));
      this.cursor = { lane: this.rows[0]!, step: 0 };
      this.labels.replaceChildren(
        ...this.rows.map((lane) => {
          const label = document.createElement('span');
          label.textContent = this.laneName(lane);
          return label;
        }),
      );
    }
    this.draw();
  }

  private rank(lane: number): number {
    const { kind, midi } = this.machine.lanes[lane]!;
    return kind === 'bar' ? midi : kind === 'block' ? 1 : 0;
  }

  private laneName(lane: number): string {
    const { kind, midi } = this.machine.lanes[lane]!;
    return kind === 'bar' ? noteName(midi) : kind === 'block' ? 'Block' : 'Drum';
  }

  /** Song position in steps, for the playhead. */
  setPlayhead(step: number): void {
    const x = Math.round(step * CELL_W);
    if (x === this.playhead) return;
    this.playhead = x;
    this.draw();
  }

  draw(): void {
    const { machine, canvas } = this;
    if (!machine || canvas.offsetParent === null) return;
    const ratio = Math.min(3, window.devicePixelRatio || 1);
    const w = machine.steps * CELL_W;
    const h = HEAD + this.rows.length * CELL_H;
    const [pw, ph] = [Math.round(w * ratio), Math.round(h * ratio)];
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    const c = canvas.getContext('2d')!;
    const livery = LIVERIES[machine.livery]!;
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.clearRect(0, 0, w, h);
    const { stepsPerBar } = machine.song;
    // Alternate beats are tinted, bars are ruled: enough to find your place.
    c.fillStyle = livery.ink;
    for (let beat = 0; beat * 4 < machine.steps; beat++) {
      c.globalAlpha = beat % 2 ? 0.05 : 0.1;
      c.fillRect(beat * 4 * CELL_W, HEAD, 4 * CELL_W, h - HEAD);
    }
    c.globalAlpha = 0.22;
    for (let r = 1; r < this.rows.length; r++) c.fillRect(0, HEAD + r * CELL_H - 0.5, w, 1);
    c.globalAlpha = 1;
    c.font = '600 13px "Albert Sans Variable", system-ui, sans-serif';
    c.textBaseline = 'middle';
    for (let bar = 0; bar * stepsPerBar < machine.steps; bar++) {
      const x = bar * stepsPerBar * CELL_W;
      c.fillRect(x, 0, 2, h);
      c.fillText(`Bar ${bar + 1}`, x + 8, HEAD / 2);
    }
    if (this.playhead >= 0) {
      c.fillStyle = livery.marble;
      c.globalAlpha = 0.9;
      c.fillRect(this.playhead, HEAD, 3, h - HEAD);
      c.globalAlpha = 1;
    }
    const lead = this.playhead / CELL_W;
    const rowOf = new Map(this.rows.map((lane, r) => [lane, r]));
    const peg = (p: Peg, ghost: boolean): void => {
      const x = (p.step + 0.5) * CELL_W;
      const y = HEAD + (rowOf.get(p.lane)! + 0.5) * CELL_H;
      const ringing = this.playhead >= 0 && lead >= p.step && lead < p.step + 1.4;
      c.globalAlpha = ghost ? 0.35 : 1;
      c.fillStyle = ringing ? livery.marble : livery.ink;
      c.beginPath();
      c.arc(x, y, ringing ? 10 : 8.5, 0, Math.PI * 2);
      c.fill();
      c.fillStyle = livery.wall;
      c.beginPath();
      c.arc(x, y, 3, 0, Math.PI * 2);
      c.fill();
      c.globalAlpha = 1;
    };
    for (const p of machine.pegs) {
      const lifted = this.drag?.moved && same(p, this.drag.peg);
      peg(p, Boolean(lifted));
    }
    if (this.drag?.moved) peg(this.drag.to, false);
    if (this.focused) {
      c.strokeStyle = livery.marble;
      c.lineWidth = 3;
      c.strokeRect(
        this.cursor.step * CELL_W + 1.5,
        HEAD + rowOf.get(this.cursor.lane)! * CELL_H + 1.5,
        CELL_W - 3,
        CELL_H - 3,
      );
    }
  }

  private cellAt(event: PointerEvent): Peg | null {
    const box = this.canvas.getBoundingClientRect();
    const step = Math.floor((event.clientX - box.left) / CELL_W);
    const row = Math.floor((event.clientY - box.top - HEAD) / CELL_H);
    const lane = this.rows[row];
    if (lane === undefined || step < 0 || step >= this.machine.steps) return null;
    return { lane, step };
  }

  private has(cell: Peg): boolean {
    return this.machine.pegs.some((p) => same(p, cell));
  }

  private onDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const cell = this.cellAt(event);
    const touch = event.pointerType === 'touch';
    this.down = { x: event.clientX, y: event.clientY, cell, touch };
    this.focused = false;
    if (cell) this.cursor = cell;
    // A finger scrolls the sheet; a mouse or pen can also carry a peg along.
    if (cell && !touch && this.has(cell)) {
      this.drag = { peg: cell, to: cell, moved: false };
      this.canvas.setPointerCapture(event.pointerId);
    }
  };

  private onMove = (event: PointerEvent): void => {
    const cell = this.cellAt(event);
    if (this.drag) {
      if (cell && !same(cell, this.drag.to)) {
        this.drag.to = cell;
        this.drag.moved = true;
        this.draw();
      }
    } else if (event.pointerType !== 'touch') {
      this.canvas.style.cursor = cell && this.has(cell) ? 'grab' : 'pointer';
    }
  };

  private onUp = (event: PointerEvent): void => {
    const { down, drag } = this;
    this.down = this.drag = null;
    if (!down?.cell) return;
    if (drag?.moved) {
      if (!same(drag.to, drag.peg) && !this.has(drag.to)) {
        const pegs = this.machine.pegs.filter((p) => !same(p, drag.peg));
        this.apply([...pegs, drag.to], drag.to, `Moved to ${this.describe(drag.to)}`);
      }
      this.draw();
      return;
    }
    if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > 8) return;
    this.toggle(down.cell);
  };

  private toggle(cell: Peg): void {
    if (this.has(cell)) {
      const pegs = this.machine.pegs.filter((p) => !same(p, cell));
      this.apply(pegs, null, `Peg removed, ${this.describe(cell)}`);
    } else {
      this.apply([...this.machine.pegs, cell], cell, `Peg added, ${this.describe(cell)}`);
    }
  }

  private apply(pegs: Peg[], heard: Peg | null, said: string): void {
    if (!this.events.change(pegs)) return;
    if (heard) this.events.audition(heard.lane);
    this.events.announce(said);
  }

  private describe({ lane, step }: Peg): string {
    const { stepsPerBar } = this.machine.song;
    const bar = Math.floor(step / stepsPerBar) + 1;
    const beat = Math.floor((step % stepsPerBar) / 4) + 1;
    return `${this.laneName(lane)}, bar ${bar}, beat ${beat}, sixteenth ${(step % 4) + 1}`;
  }

  private onKey = (event: KeyboardEvent): void => {
    const row = this.rows.indexOf(this.cursor.lane);
    const { steps, song } = this.machine;
    let { step } = this.cursor;
    let next = row;
    switch (event.key) {
      case 'ArrowLeft':
        step = Math.max(0, step - 1);
        break;
      case 'ArrowRight':
        step = Math.min(steps - 1, step + 1);
        break;
      case 'ArrowUp':
        next = Math.max(0, row - 1);
        break;
      case 'ArrowDown':
        next = Math.min(this.rows.length - 1, row + 1);
        break;
      case 'PageUp':
        step = Math.max(0, step - song.stepsPerBar);
        break;
      case 'PageDown':
        step = Math.min(steps - 1, step + song.stepsPerBar);
        break;
      case 'Home':
        step = 0;
        break;
      case 'End':
        step = steps - 1;
        break;
      case ' ':
      case 'Enter':
        event.preventDefault();
        this.toggle(this.cursor);
        return;
      default:
        return;
    }
    event.preventDefault();
    this.focused = true;
    this.cursor = { lane: this.rows[next]!, step };
    const scroller = this.canvas.parentElement!;
    const x = step * CELL_W;
    if (x < scroller.scrollLeft + 80) scroller.scrollLeft = x - 80;
    if (x + CELL_W > scroller.scrollLeft + scroller.clientWidth)
      scroller.scrollLeft = x + CELL_W - scroller.clientWidth + 40;
    this.events.announce(
      `${this.describe(this.cursor)}, ${this.has(this.cursor) ? 'peg' : 'empty'}`,
    );
    this.draw();
  };
}

const same = (a: Peg, b: Peg): boolean => a.lane === b.lane && a.step === b.step;
