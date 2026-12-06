/**
 * The VS / READY slam's particles on a 2D canvas: the table's Blender-rendered embers and electric arcs
 * (`fx-sheet.webp`, same atlas as render/particles.ts: 128 px cells, row 1 embers x 8, row 3 four 256 x 128 arcs)
 * tinted to the player's colour, burst where the token lands. Drawn circles stand in until the sheet decodes.
 * DOM only; the caller runs it for the ~1 s of the slam and skips it under reduced motion.
 */
import { art } from './assets';

// mirrors FX_ATLAS in render/particles.ts (that module imports Pixi, so the select screen can't)
const CELL = 128;
const ROW_EMBER = 1;
const ROW_ARC = 3;

interface P { x: number; y: number; vx: number; vy: number; life: number; age: number; size: number; cell: number; gold: boolean }
interface Arc { x: number; y: number; rot: number; age: number; life: number; frame: number; w: number }

export class SlamFx {
  private ctx: CanvasRenderingContext2D | null;
  private ps: P[] = [];
  private arcs: Arc[] = [];
  private tint: HTMLCanvasElement | null = null;
  private tintKey = '';
  private color = '#ffffff';
  private w = 1;
  private h = 1;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d');
  }

  get busy(): boolean { return this.ps.length > 0 || this.arcs.length > 0; }

  /** Size to the element and pick the colour. Call at the start of the slam. */
  begin(color: string): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = Math.max(1, Math.round(this.canvas.clientWidth * dpr));
    this.h = Math.max(1, Math.round(this.canvas.clientHeight * dpr));
    this.canvas.width = this.w;
    this.canvas.height = this.h;
    this.color = color;
    this.ps.length = 0;
    this.arcs.length = 0;
    this.prepTint();
  }

  /** The ember + arc rows of the sheet, coloured: white cells (alpha = brightness) take the tint, gold for a few. */
  private prepTint(): void {
    const sheet = art('fx-sheet');
    if (!sheet) { this.tint = null; return; }
    if (this.tint && this.tintKey === this.color) return;
    const c = this.tint ?? document.createElement('canvas');
    c.width = 1024;
    c.height = 3 * CELL;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, c.width, c.height);
    // band 0: embers in the player colour, band 1: embers in gold, band 2: arcs in the player colour
    g.drawImage(sheet, 0, ROW_EMBER * CELL, 1024, CELL, 0, 0, 1024, CELL);
    g.drawImage(sheet, 0, ROW_EMBER * CELL, 1024, CELL, 0, CELL, 1024, CELL);
    g.drawImage(sheet, 0, ROW_ARC * CELL, 1024, CELL, 0, 2 * CELL, 1024, CELL);
    g.globalCompositeOperation = 'source-atop';
    g.fillStyle = this.color;
    g.fillRect(0, 0, 1024, CELL);
    g.fillRect(0, 2 * CELL, 1024, CELL);
    g.fillStyle = '#ffc24a';
    g.fillRect(0, CELL, 1024, CELL);
    g.globalCompositeOperation = 'source-over';
    this.tint = c;
    this.tintKey = this.color;
  }

  /** A burst at (fx, fy) in 0..1 of the canvas. */
  burst(fx: number, fy: number, n: number, speed: number): void {
    const x = fx * this.w, y = fy * this.h, k = this.w / 400;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = speed * k * (0.35 + Math.random() * 0.9);
      this.ps.push({
        x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - speed * k * 0.35, life: 0.55 + Math.random() * 0.6, age: 0,
        size: (14 + Math.random() * 22) * k, cell: (Math.random() * 8) | 0, gold: Math.random() < 0.3,
      });
    }
  }

  /** Electric arcs around (fx, fy). */
  zap(fx: number, fy: number, n: number): void {
    const k = this.w / 400;
    for (let i = 0; i < n; i++) {
      this.arcs.push({
        x: fx * this.w + (Math.random() - 0.5) * 120 * k, y: fy * this.h + (Math.random() - 0.5) * 60 * k,
        rot: (Math.random() - 0.5) * 1.2, age: 0, life: 0.16 + Math.random() * 0.12, frame: (Math.random() * 4) | 0,
        w: (150 + Math.random() * 110) * k,
      });
    }
  }

  frame(dt: number): void {
    const g = this.ctx;
    if (!g) return;
    g.clearRect(0, 0, this.w, this.h);
    if (!this.busy) return;
    g.globalCompositeOperation = 'lighter';
    const grav = 900 * (this.w / 400);
    for (let i = this.ps.length - 1; i >= 0; i--) {
      const p = this.ps[i];
      p.age += dt;
      if (p.age >= p.life) { this.ps.splice(i, 1); continue; }
      p.vx *= Math.exp(-2.2 * dt);
      p.vy = p.vy * Math.exp(-2.2 * dt) + grav * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const f = 1 - p.age / p.life;
      g.globalAlpha = Math.min(1, f * 1.6);
      const s = p.size * (0.5 + 0.5 * f);
      if (this.tint) g.drawImage(this.tint, p.cell * CELL, p.gold ? CELL : 0, CELL, CELL, p.x - s / 2, p.y - s / 2, s, s);
      else {
        g.fillStyle = p.gold ? '#ffc24a' : this.color;
        g.beginPath();
        g.arc(p.x, p.y, s * 0.18, 0, Math.PI * 2);
        g.fill();
      }
    }
    for (let i = this.arcs.length - 1; i >= 0; i--) {
      const a = this.arcs[i];
      a.age += dt;
      if (a.age >= a.life) { this.arcs.splice(i, 1); continue; }
      if (((a.age / 0.03) | 0) !== (((a.age - dt) / 0.03) | 0)) a.frame = (a.frame + 1) & 3; // swap every 30 ms
      g.globalAlpha = 1 - a.age / a.life;
      g.save();
      g.translate(a.x, a.y);
      g.rotate(a.rot);
      if (this.tint) g.drawImage(this.tint, a.frame * 256, 2 * CELL, 256, CELL, -a.w / 2, -a.w / 4, a.w, a.w / 2);
      else {
        g.strokeStyle = this.color;
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(-a.w / 2, 0);
        for (let s = 1; s <= 6; s++) g.lineTo(-a.w / 2 + (a.w * s) / 6, (Math.random() - 0.5) * a.w * 0.12);
        g.stroke();
      }
      g.restore();
    }
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
  }

  clear(): void {
    this.ps.length = 0;
    this.arcs.length = 0;
    this.ctx?.clearRect(0, 0, this.w, this.h);
  }
}
