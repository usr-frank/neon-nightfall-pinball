import type { FxEvent } from './table';
import type { Palette } from './constants';

type Kind = 'spark' | 'confetti' | 'ripple';
interface P {
  kind: Kind;
  x: number; y: number; vx: number; vy: number;
  life: number; max: number;
  size: number; color: string;
  rot: number; vr: number;
  r0: number; r1: number; // ripple radii
}

const MAX = 260;

/** Visual-only particles: directional neon sparks, pixel confetti and shockwave ripples. */
export class Fx {
  private list: P[] = [];

  private add(p: P): void {
    if (this.list.length >= MAX) this.list.shift();
    this.list.push(p);
  }

  private spark(x: number, y: number, ang: number, spread: number, color: string, sp0 = 28, sp1 = 90): void {
    const a = ang + (Math.random() + Math.random() - 1) * spread;
    const sp = sp0 + Math.random() * (sp1 - sp0);
    const max = 0.22 + Math.random() * 0.3;
    this.add({ kind: 'spark', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: max, max, size: 0.3 + Math.random() * 0.25, color, rot: 0, vr: 0, r0: 0, r1: 0 });
  }

  private confetti(x: number, y: number, ang: number, spread: number, colors: string[]): void {
    const a = ang + (Math.random() - 0.5) * spread;
    const sp = 14 + Math.random() * 46;
    const max = 0.6 + Math.random() * 0.5;
    this.add({
      kind: 'confetti', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: max, max,
      size: 0.4 + Math.random() * 0.5, color: colors[Math.floor(Math.random() * colors.length)],
      rot: Math.random() * 6, vr: (Math.random() - 0.5) * 14, r0: 0, r1: 0,
    });
  }

  private ripple(x: number, y: number, r0: number, r1: number, color: string, max = 0.45): void {
    this.add({ kind: 'ripple', x, y, vx: 0, vy: 0, life: max, max, size: 0.5, color, rot: 0, vr: 0, r0, r1 });
  }

  spawn(e: FxEvent, pal: Palette): void {
    const ang = Math.atan2(e.ny, e.nx);
    const mix = [e.color, pal.primary, pal.secondary, pal.accent, '#ffffff'];
    switch (e.kind) {
      case 'bumper':
        for (let i = 0; i < 16; i++) this.spark(e.x, e.y, ang, 1.1, i % 3 ? e.color : '#ffffff');
        for (let i = 0; i < 8; i++) this.confetti(e.x, e.y, ang, 2.4, mix);
        this.ripple(e.cx ?? e.x, e.cy ?? e.y, 5.5, 14, e.color);
        this.ripple(e.cx ?? e.x, e.cy ?? e.y, 5.5, 10, '#ffffff', 0.3);
        break;
      case 'sling':
        for (let i = 0; i < 12; i++) this.spark(e.x, e.y, ang, 0.9, i % 3 ? e.color : '#ffffff', 30, 80);
        for (let i = 0; i < 5; i++) this.confetti(e.x, e.y, ang, 2, mix);
        this.ripple(e.x, e.y, 1, 6, e.color, 0.3);
        break;
      case 'orbit':
        for (let i = 0; i < 10; i++) this.spark(e.x, e.y, Math.random() * 6.28, 3.2, e.color, 15, 45);
        this.ripple(e.x, e.y, 2, 9, e.color, 0.5);
        break;
      case 'warp':
        for (let i = 0; i < 34; i++) this.spark(e.x, e.y, (i / 34) * 6.28, 0.25, i % 2 ? pal.accent : '#ffffff', 40, 120);
        for (let i = 0; i < 18; i++) this.confetti(e.x, e.y, Math.random() * 6.28, 6.28, mix);
        this.ripple(e.x, e.y, 3, 22, pal.accent, 0.7);
        this.ripple(e.x, e.y, 3, 14, '#ffffff', 0.5);
        break;
      case 'jackpot':
        for (let i = 0; i < 40; i++) this.spark(e.x, e.y, (i / 40) * 6.28, 0.2, i % 2 ? pal.accent : pal.secondary, 35, 110);
        for (let i = 0; i < 30; i++) this.confetti(e.x, e.y, -1.57, 3.8, mix);
        this.ripple(e.x, e.y, 4, 26, pal.accent, 0.7);
        break;
      case 'core': // metal sparks fly off the tower, shock ring around it
        for (let i = 0; i < 14; i++) this.spark(e.x, e.y, ang, 1.0, i % 2 ? e.color : '#ffffff', 30, 100);
        for (let i = 0; i < 6; i++) this.confetti(e.x, e.y, ang, 2.2, mix);
        this.ripple(e.cx ?? e.x, e.cy ?? e.y, 4, 13, e.color, 0.4);
        break;
      case 'breach': // the core bursts open
        for (let i = 0; i < 44; i++) this.spark(e.x, e.y, (i / 44) * 6.28, 0.2, i % 2 ? e.color : '#ffffff', 40, 130);
        for (let i = 0; i < 24; i++) this.confetti(e.x, e.y, -1.57, 5, mix);
        this.ripple(e.x, e.y, 3, 24, e.color, 0.6);
        this.ripple(e.x, e.y, 3, 16, '#ffffff', 0.4);
        break;
      case 'lock': // ball swallowed by the scoop: sparks implode, rings
        for (let i = 0; i < 20; i++) this.spark(e.x + Math.cos(i) * 5, e.y + Math.sin(i) * 5, Math.atan2(-Math.sin(i), -Math.cos(i)), 0.2, i % 2 ? e.color : '#ffffff', 25, 70);
        this.ripple(e.x, e.y, 10, 2, e.color, 0.6);
        this.ripple(e.x, e.y, 6, 14, '#ffffff', 0.4);
        break;
      case 'release': // ball pops out of the scoop
        for (let i = 0; i < 16; i++) this.spark(e.x, e.y, Math.PI + (Math.random() - 0.5) * 1.6, 0.4, i % 2 ? pal.accent : '#ffffff', 30, 90);
        for (let i = 0; i < 6; i++) this.confetti(e.x, e.y, Math.PI, 1.8, mix);
        this.ripple(e.x, e.y, 2, 11, pal.accent, 0.4);
        break;
      case 'skill':
      case 'knock':
        for (let i = 0; i < 46; i++) this.spark(e.x + (Math.random() - 0.5) * 26, e.y, (i / 46) * 6.28, 0.25, i % 2 ? e.color : pal.accent, 30, 120);
        for (let i = 0; i < 34; i++) this.confetti(e.x + (Math.random() - 0.5) * 30, e.y, 1.57, 4.5, ['#ffe95c', ...mix]);
        this.ripple(e.x, e.y, 4, 30, e.color, 0.7);
        break;
    }
  }

  update(dt: number): void {
    if (dt <= 0) return;
    for (const p of this.list) {
      p.life -= dt;
      if (p.kind === 'ripple') continue;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      if (p.kind === 'confetti') {
        p.vy += 70 * dt;
        p.vx *= 1 - 1.5 * dt;
      } else {
        p.vy += 30 * dt;
        p.vx *= 1 - 2.5 * dt;
        p.vy *= 1 - 2.5 * dt;
      }
    }
    this.list = this.list.filter((p) => p.life > 0);
  }

  get count(): number {
    return this.list.length;
  }

  draw(c: CanvasRenderingContext2D): void {
    if (!this.list.length) return;
    c.save();
    c.globalCompositeOperation = 'lighter';
    c.lineCap = 'round';
    for (const p of this.list) {
      const k = Math.max(0, p.life / p.max); // 1 -> 0
      if (p.kind === 'spark') {
        c.globalAlpha = Math.min(1, k * 1.6);
        c.strokeStyle = p.color;
        c.lineWidth = p.size;
        c.beginPath();
        c.moveTo(p.x, p.y);
        c.lineTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035);
        c.stroke();
      } else if (p.kind === 'confetti') {
        c.globalAlpha = Math.min(1, k * 1.4);
        c.fillStyle = p.color;
        c.save();
        c.translate(p.x, p.y);
        c.rotate(p.rot);
        const s = p.size * (0.6 + 0.4 * Math.abs(Math.cos(p.rot * 2))); // tumbling pixel
        c.fillRect(-s / 2, -s / 2, s, s);
        c.restore();
      } else {
        const e = 1 - k;
        const r = p.r0 + (p.r1 - p.r0) * (1 - (1 - e) * (1 - e)); // ease-out
        c.globalAlpha = k * 0.85;
        c.strokeStyle = p.color;
        c.lineWidth = p.size * (0.5 + k);
        c.beginPath();
        c.arc(p.x, p.y, r, 0, Math.PI * 2);
        c.stroke();
      }
    }
    c.restore();
  }
}
