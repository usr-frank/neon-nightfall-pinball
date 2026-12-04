import { BUMPER, FLIPPER, H, PLUNGER, SLING, W, WALLS } from './constants';
import type { Table } from './table';

const MAGENTA = '#ff2bd6';
const CYAN = '#19f0ff';
const VIOLET = '#9b4dff';

interface Drop { x: number; y: number; v: number; len: number }

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private stat = document.createElement('canvas');
  private px = 1; // device px per world unit
  private drops: Drop[] = [];
  private time = 0;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    for (let i = 0; i < 70; i++) this.drops.push(this.newDrop(true));
    this.resize();
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 100));
  }

  private newDrop(anywhere: boolean): Drop {
    return { x: Math.random() * (W + 20), y: anywhere ? Math.random() * H : -10, v: 90 + Math.random() * 120, len: 4 + Math.random() * 8 };
  }

  resize(): void {
    const vw = window.visualViewport?.width ?? window.innerWidth;
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const s = Math.min(vw / W, vh / H);
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    this.px = s * dpr;
    this.canvas.style.width = `${W * s}px`;
    this.canvas.style.height = `${H * s}px`;
    this.canvas.width = Math.round(W * this.px);
    this.canvas.height = Math.round(H * this.px);
    this.buildStatic();
    const ov = document.getElementById('overlay');
    if (ov) {
      ov.style.width = `${W * s}px`;
      ov.style.height = `${H * s}px`;
      ov.style.fontSize = `${s * 4}px`;
    }
  }

  // Layered neon stroke: wide soft glow + colored line + white-hot core
  private neon(c: CanvasRenderingContext2D, color: string, width: number, glow = 6): void {
    c.save();
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.strokeStyle = color;
    c.shadowColor = color;
    c.shadowBlur = glow * 2 * this.px;
    c.globalAlpha = 0.45;
    c.lineWidth = width * 2.2;
    c.stroke();
    c.globalAlpha = 1;
    c.shadowBlur = glow * this.px;
    c.lineWidth = width;
    c.stroke();
    c.shadowBlur = 0;
    c.strokeStyle = '#ffffff';
    c.globalAlpha = 0.8;
    c.lineWidth = width * 0.3;
    c.stroke();
    c.restore();
  }

  private buildStatic(): void {
    const c = this.stat.getContext('2d')!;
    this.stat.width = this.canvas.width;
    this.stat.height = this.canvas.height;
    c.setTransform(this.px, 0, 0, this.px, 0, 0);
    c.clearRect(0, 0, W, H);

    // Wet street reflections near the bottom
    const g = c.createLinearGradient(0, H * 0.6, 0, H);
    g.addColorStop(0, 'rgba(25,240,255,0)');
    g.addColorStop(1, 'rgba(155,77,255,0.12)');
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);

    // Playfield rim
    const walls = (color: string, w: number, glow: number) => {
      for (const line of WALLS) {
        c.beginPath();
        line.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
        this.neon(c, color, w, glow);
      }
    };
    walls(CYAN, 0.9, 5);

    // Inner violet arch echo
    c.beginPath();
    c.arc(45, 45, 41.5, Math.PI * 1.02, Math.PI * 1.98);
    c.globalAlpha = 0.5;
    this.neon(c, VIOLET, 0.5, 4);
    c.globalAlpha = 1;

    // Guide rails above inlanes
    const rail = (pts: [number, number][], color: string) => {
      c.beginPath();
      pts.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
      this.neon(c, color, 0.7, 4);
    };
    rail([[4, 90], [4, 60], [12, 42]], MAGENTA);
    rail([[76, 90], [76, 70]], MAGENTA);

    // Drain warning
    c.beginPath();
    c.moveTo(34, 156); c.lineTo(46, 156);
    this.neon(c, '#ff3b5c', 0.6, 4);

    // Lane label arrows
    c.fillStyle = CYAN;
    c.globalAlpha = 0.6;
    c.shadowColor = CYAN;
    c.shadowBlur = 4 * this.px;
    c.font = '3px monospace';
    c.textAlign = 'center';
    c.fillText('▲', 85, 135);
    c.fillText('▲', 85, 128);
  }

  draw(t: Table, dt: number, uiPhaseText: string): void {
    const c = this.ctx;
    this.time += dt;
    c.setTransform(this.px, 0, 0, this.px, 0, 0);
    c.fillStyle = '#070812';
    c.fillRect(0, 0, W, H);

    // Rain
    c.save();
    c.strokeStyle = 'rgba(120,200,255,0.16)';
    c.lineWidth = 0.18;
    c.beginPath();
    for (const d of this.drops) {
      d.y += d.v * dt;
      d.x -= d.v * 0.18 * dt;
      if (d.y > H || d.x < -10) Object.assign(d, this.newDrop(false));
      c.moveTo(d.x, d.y);
      c.lineTo(d.x + d.len * 0.18, d.y - d.len);
    }
    c.stroke();
    c.restore();

    c.drawImage(this.stat, 0, 0, W, H);

    this.drawSlings(t);
    this.drawBumpers(t);
    this.drawPlunger(t);
    this.drawFlippers(t);
    this.drawBall(t);
    this.drawHud(t, uiPhaseText);
    this.drawPopups(t);
  }

  private drawSlings(t: Table): void {
    const c = this.ctx;
    for (const s of t.slings) {
      c.beginPath();
      s.pts.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
      c.closePath();
      c.save();
      c.fillStyle = `rgba(255,43,214,${0.08 + s.flash * 0.5})`;
      c.fill();
      c.restore();
      this.neon(c, s.flash > 0.1 ? '#ffffff' : MAGENTA, 0.9, 5 + s.flash * 8);
    }
  }

  private drawBumpers(t: Table): void {
    const c = this.ctx;
    for (const b of t.bumpers) {
      const f = b.flash;
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 3 + b.x);
      c.save();
      c.shadowColor = b.color;
      c.shadowBlur = (6 + f * 18) * this.px;
      c.fillStyle = b.color;
      c.globalAlpha = 0.12 + f * 0.6 + pulse * 0.05;
      c.beginPath();
      c.arc(b.x, b.y, b.r * (1 + f * 0.25), 0, Math.PI * 2);
      c.fill();
      c.restore();
      c.beginPath();
      c.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      this.neon(c, f > 0.2 ? '#ffffff' : b.color, 1, 6 + f * 14);
      c.beginPath();
      c.arc(b.x, b.y, b.r * 0.55, 0, Math.PI * 2);
      c.save();
      c.globalAlpha = 0.7;
      this.neon(c, b.color, 0.5, 4);
      c.restore();
      if (f > 0) {
        c.beginPath();
        c.arc(b.x, b.y, b.r * (1.2 + (1 - f) * 1.2), 0, Math.PI * 2);
        c.save();
        c.globalAlpha = f;
        c.strokeStyle = b.color;
        c.lineWidth = 0.5;
        c.stroke();
        c.restore();
      }
    }
    void BUMPER;
  }

  private drawFlippers(t: Table): void {
    const c = this.ctx;
    const one = (px: number, py: number, ang: number, color: string) => {
      c.save();
      c.translate(px, py);
      c.rotate(ang);
      const r = FLIPPER.radius;
      c.beginPath();
      c.moveTo(0, -r);
      c.lineTo(FLIPPER.length, -r * 0.6);
      c.arc(FLIPPER.length, 0, r * 0.6, -Math.PI / 2, Math.PI / 2);
      c.lineTo(0, r);
      c.arc(0, 0, r, Math.PI / 2, -Math.PI / 2);
      c.closePath();
      c.fillStyle = 'rgba(25,240,255,0.15)';
      c.fill();
      this.neon(c, color, 0.8, 6);
      c.restore();
    };
    one(FLIPPER.leftPivot.x, FLIPPER.leftPivot.y, t.leftAngle, CYAN);
    one(FLIPPER.rightPivot.x, FLIPPER.rightPivot.y, t.rightAngle, CYAN);
  }

  private drawPlunger(t: Table): void {
    const c = this.ctx;
    const top = PLUNGER.restTop + t.plungerPull;
    // spring
    c.beginPath();
    const n = 8;
    for (let i = 0; i <= n; i++) {
      const y = top + PLUNGER.halfH * 2 + (i / n) * (PLUNGER.floorY - top - PLUNGER.halfH * 2);
      const x = PLUNGER.x + (i % 2 ? 3 : -3);
      i ? c.lineTo(x, y) : c.moveTo(PLUNGER.x, y);
      c.lineTo(x, y);
    }
    c.save();
    c.globalAlpha = 0.8;
    this.neon(c, VIOLET, 0.5, 3);
    c.restore();
    c.beginPath();
    c.moveTo(PLUNGER.x - PLUNGER.halfW, top + 1);
    c.lineTo(PLUNGER.x + PLUNGER.halfW, top + 1);
    this.neon(c, MAGENTA, 1.6, 6 + t.charge * 8);
  }

  private drawBall(t: Table): void {
    const c = this.ctx;
    const tr = t.trail;
    for (let i = 0; i < tr.length; i++) {
      const a = (i / tr.length) * 0.35;
      c.fillStyle = `rgba(25,240,255,${a})`;
      c.beginPath();
      c.arc(tr[i].x, tr[i].y, 2.2 * (0.4 + 0.6 * (i / tr.length)), 0, Math.PI * 2);
      c.fill();
    }
    const p = t.ballPos;
    if (t.phase === 'drained' || t.phase === 'over' || t.phase === 'menu') {
      if (p.y > 158 && p.x < 80) return;
    }
    c.save();
    c.shadowColor = '#ffffff';
    c.shadowBlur = 8 * this.px;
    const g = c.createRadialGradient(p.x - 0.7, p.y - 0.7, 0.2, p.x, p.y, 2.3);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.5, '#bff9ff');
    g.addColorStop(1, '#19b8d6');
    c.fillStyle = g;
    c.beginPath();
    c.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
    c.fill();
    c.restore();
  }

  private text(s: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign = 'center'): void {
    const c = this.ctx;
    c.save();
    c.font = `bold ${size}px "Courier New", monospace`;
    c.textAlign = align;
    c.textBaseline = 'middle';
    c.shadowColor = color;
    c.shadowBlur = 6 * this.px;
    c.fillStyle = color;
    c.fillText(s, x, y);
    c.shadowBlur = 0;
    c.globalAlpha = 0.7;
    c.fillStyle = '#fff';
    c.fillText(s, x, y);
    c.restore();
  }

  private drawHud(t: Table, hint: string): void {
    this.text(String(t.score).padStart(7, '0'), 45, 14, 7, CYAN);
    this.text(`BALL ${Math.max(1, Math.min(3, 4 - t.ballsLeft))}/3  x${t.multiplier}`, 45, 22, 3.6, MAGENTA);
    if (hint) this.text(hint, 40, 100, 3.4, '#ffe95c');
  }

  private drawPopups(t: Table): void {
    const c = this.ctx;
    for (const p of t.popups) {
      const k = p.t / 1.2;
      c.save();
      c.globalAlpha = 1 - k;
      this.text(p.text, p.x, p.y - k * 10, 4, p.color);
      c.restore();
    }
    void SLING;
  }
}
