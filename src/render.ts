import { FLIPPER, GATE, H, HAZARD, JACKPOT, NUDGE, PLUNGER, W, WALLS, WARP, ZONES, type Palette } from './constants';
import { dmdColumns } from './dmdfont';
import type { AlertKind, Table, TableInput } from './table';

const LINK_BLUE = '#5b8cff';
const DMD_COLS = 80;
const DMD_ROWS = 9;
const DMD_PITCH = 0.56;

interface Drop { x: number; y: number; v: number; len: number; ch: string }
interface Streak { a: number; s: number; o: number; l: number }

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private statics = new Map<number, HTMLCanvasElement>(); // cached static layer per zone
  private crt = document.createElement('canvas');
  private dmdCache = { text: '', cols: [] as number[] };
  private px = 1; // device px per world unit
  private blurCap = 40; // max per-frame shadowBlur in device px (big blurs are the main mobile cost)
  private drops: Drop[] = [];
  private streaks: Streak[] = [];
  private stars: { x: number; y: number; p: number }[] = [];
  private time = 0;
  private glow = { l: 0, r: 0, p: 0 };
  private frozen = false; // paused: dt == 0

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    for (let i = 0; i < 70; i++) this.drops.push(this.newDrop(true));
    for (let i = 0; i < 70; i++) this.streaks.push({ a: Math.random() * Math.PI * 2, s: 0.5 + Math.random() * 1.2, o: Math.random(), l: 6 + Math.random() * 22 });
    for (let i = 0; i < 40; i++) this.stars.push({ x: Math.random() * W, y: Math.random() * H, p: Math.random() * 6 });
    this.resize();
    window.addEventListener('resize', () => this.resize());
    window.visualViewport?.addEventListener('resize', () => this.resize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 100));
  }

  private newDrop(anywhere: boolean): Drop {
    return {
      x: Math.random() * (W + 20), y: anywhere ? Math.random() * H : -10,
      v: 90 + Math.random() * 120, len: 4 + Math.random() * 8, ch: Math.random() < 0.5 ? '0' : '1',
    };
  }

  resize(): void {
    // #stage is inset by the safe-area (notch / home indicator), so measure it rather than the window
    const stage = this.canvas.parentElement;
    const vw = stage?.clientWidth || window.innerWidth;
    const vh = stage?.clientHeight || window.innerHeight;
    const s = Math.min(vw / W, vh / H);
    // 2x is visually indistinguishable from 3x for glowing lines but ~2.25x cheaper to fill
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.px = s * dpr;
    this.blurCap = 18 * dpr;
    this.canvas.style.width = `${W * s}px`;
    this.canvas.style.height = `${H * s}px`;
    this.canvas.width = Math.round(W * this.px);
    this.canvas.height = Math.round(H * this.px);
    this.statics.clear();
    this.buildCrt();
    const ov = document.getElementById('overlay');
    if (ov) {
      ov.style.width = `${W * s}px`;
      ov.style.height = `${H * s}px`;
      ov.style.fontSize = `${s * 4}px`;
    }
  }

  // ---------- helpers ----------
  /** shadowBlur for `units` world units, capped on the live canvas (the cached static layers can afford more). */
  private blur(c: CanvasRenderingContext2D, units: number): number {
    const b = units * this.px;
    return c === this.ctx ? Math.min(b, this.blurCap) : b;
  }

  /** Layered neon stroke: wide soft glow + colored line + white-hot core. */
  private neon(c: CanvasRenderingContext2D, color: string, width: number, glow = 6): void {
    c.save();
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.strokeStyle = color;
    c.shadowColor = color;
    c.shadowBlur = this.blur(c, glow * 2);
    c.globalAlpha = 0.45;
    c.lineWidth = width * 2.2;
    c.stroke();
    c.globalAlpha = 1;
    c.shadowBlur = this.blur(c, glow);
    c.lineWidth = width;
    c.stroke();
    c.shadowBlur = 0;
    c.strokeStyle = '#ffffff';
    c.globalAlpha = 0.8;
    c.lineWidth = width * 0.3;
    c.stroke();
    c.restore();
  }

  private text(
    s: string, x: number, y: number, size: number, color: string, align: CanvasTextAlign = 'center', glow = true,
  ): void {
    const c = this.ctx;
    c.save();
    c.font = `bold ${size}px "Courier New", monospace`;
    c.textAlign = align;
    c.textBaseline = 'middle';
    if (glow) {
      c.shadowColor = color;
      c.shadowBlur = this.blur(c, 6);
    }
    c.fillStyle = color;
    c.fillText(s, x, y);
    c.shadowBlur = 0;
    if (glow) {
      c.globalAlpha = 0.7;
      c.fillStyle = '#fff';
      c.fillText(s, x, y);
    }
    c.restore();
  }

  /** Windows-95 style bevel: raised (light top-left) or sunken. */
  private bevel(x: number, y: number, w: number, h: number, fill: string, raised = true): void {
    const c = this.ctx;
    c.fillStyle = fill;
    c.fillRect(x, y, w, h);
    const t = 0.35;
    c.fillStyle = raised ? '#ffffff' : '#404040';
    c.fillRect(x, y, w, t);
    c.fillRect(x, y, t, h);
    c.fillStyle = raised ? '#404040' : '#ffffff';
    c.fillRect(x, y + h - t, w, t);
    c.fillRect(x + w - t, y, t, h);
  }

  private buildCrt(): void {
    const w = this.canvas.width, h = this.canvas.height;
    this.crt.width = w;
    this.crt.height = h;
    const c = this.crt.getContext('2d')!;
    c.clearRect(0, 0, w, h);
    // scanlines: ~1 dark line every ~0.9 world units
    const pitch = Math.max(2, Math.round(this.px * 0.7));
    c.fillStyle = 'rgba(0,0,0,0.2)';
    for (let y = 0; y < h; y += pitch) c.fillRect(0, y, w, Math.max(1, Math.round(pitch / 2)));
    // vignette
    const g = c.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.72);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.6)');
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
  }

  private staticFor(zone: number): HTMLCanvasElement {
    let cv = this.statics.get(zone);
    if (!cv) {
      cv = document.createElement('canvas');
      this.buildStatic(cv, ZONES[zone].palette, zone);
      this.statics.set(zone, cv);
    }
    return cv;
  }

  private buildStatic(cv: HTMLCanvasElement, pal: Palette, zone: number): void {
    const c = cv.getContext('2d')!;
    cv.width = this.canvas.width;
    cv.height = this.canvas.height;
    c.setTransform(this.px, 0, 0, this.px, 0, 0);
    c.clearRect(0, 0, W, H);

    const g = c.createLinearGradient(0, H * 0.6, 0, H);
    g.addColorStop(0, 'rgba(25,240,255,0)');
    g.addColorStop(1, zone === 0 ? 'rgba(155,77,255,0.12)' : 'rgba(182,255,0,0.1)');
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);

    for (const line of WALLS) {
      c.beginPath();
      line.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
      this.neon(c, pal.wall, 0.9, 5);
    }
    // Inner arch echo
    c.beginPath();
    c.arc(45, 45, 41.5, Math.PI * 1.02, Math.PI * 1.98);
    c.globalAlpha = 0.5;
    this.neon(c, pal.violet, 0.5, 4);
    c.globalAlpha = 1;

    // Painted chevron inserts (playfield art, not walls): left orbit -> portal, right side lane
    const chevrons = (x: number, y0: number, n: number, color: string) => {
      c.save();
      c.globalAlpha = 0.55;
      for (let i = 0; i < n; i++) {
        const y = y0 - i * 5;
        c.beginPath();
        c.moveTo(x - 1.6, y + 1.2);
        c.lineTo(x, y);
        c.lineTo(x + 1.6, y + 1.2);
        this.neon(c, color, 0.45, 3);
      }
      c.restore();
    };
    chevrons(4, 92, 6, pal.secondary);
    chevrons(76, 92, 4, pal.secondary);

    c.beginPath();
    c.moveTo(34, 156); c.lineTo(46, 156);
    this.neon(c, '#ff3b5c', 0.6, 4);

    c.fillStyle = pal.primary;
    c.globalAlpha = 0.6;
    c.shadowColor = pal.primary;
    c.shadowBlur = 4 * this.px;
    c.font = '3px monospace';
    c.textAlign = 'center';
    c.fillText('▲', 85, 135);
    c.fillText('▲', 85, 128);
    c.globalAlpha = 0.9;
    c.shadowBlur = 0;
    c.font = 'bold 2px "Courier New", monospace';
    c.fillStyle = pal.accent;
    c.fillText('56K', 85, 142);
    // ball-save insert (lit dynamically; ball save only exists on the main table)
    if (zone !== 0) return;
    c.font = 'bold 1.8px "Courier New", monospace';
    c.fillStyle = 'rgba(255,255,255,0.18)';
    c.fillText('SAVE', 40, 153.5);
  }

  // ---------- frame ----------
  draw(t: Table, dt: number, input: TableInput, hint: string): void {
    const c = this.ctx;
    const pal = ZONES[t.zone].palette;
    this.time += dt;
    this.frozen = dt === 0;

    // touch zone glow easing
    const ease = 1 - Math.exp(-dt * 18);
    this.glow.l += ((input.left ? 1 : 0) - this.glow.l) * ease;
    this.glow.r += ((input.right ? 1 : 0) - this.glow.r) * ease;
    this.glow.p += ((input.plunger ? 1 : 0) - this.glow.p) * ease;

    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = pal.bg;
    c.fillRect(0, 0, this.canvas.width, this.canvas.height);

    // directional camera micro-shake
    const osc = Math.cos(this.time * 75);
    const sx = t.shakeDx * t.shakeAmp * osc;
    const sy = t.shakeDy * t.shakeAmp * osc;
    c.setTransform(this.px, 0, 0, this.px, sx * this.px, sy * this.px);

    this.drawBackdrop(t, dt, pal);
    c.drawImage(this.staticFor(t.zone), 0, 0, W, H);
    this.drawGate(t, pal);

    this.drawSlings(t, pal);
    this.drawBumpers(t);
    if (t.zone === 0) this.drawPortal(t, pal);
    else {
      this.drawJackpot(t, pal);
      this.drawHazard(t, pal);
    }
    this.drawPlunger(t, pal);
    this.drawFlippers(t, pal);
    this.drawSave(t);
    this.drawDmd(t, pal);
    this.drawHud(t, pal);
    this.drawBall(t, pal); // after the HUD so the ball is never hidden behind it
    this.drawPopups(t, pal);
    if (hint) hint.split('\n').forEach((line, i) => this.text(line, 40, 89 + i * 4, 2.6, '#ffe95c'));
    this.drawTouchGlow(pal);
    if (t.phase === 'warp') this.drawWarp(t, pal);

    // CRT overlay is screen-space (no shake)
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.save();
    c.globalAlpha = 0.92 + 0.08 * Math.sin(this.time * 47);
    c.drawImage(this.crt, 0, 0);
    c.restore();
  }

  private drawBackdrop(t: Table, dt: number, pal: Palette): void {
    const c = this.ctx;
    // Rain (zone 1: green matrix glyphs, zone 2 uses same system)
    c.save();
    if (t.zone === 0) {
      c.strokeStyle = pal.rain;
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
    } else {
      c.fillStyle = pal.rain;
      c.font = '2.4px "Courier New", monospace';
      c.textAlign = 'center';
      for (const d of this.drops) {
        d.y += d.v * 0.5 * dt;
        if (d.y > H) Object.assign(d, this.newDrop(false));
        c.globalAlpha = 0.25 + 0.5 * ((d.x * 7) % 1);
        c.fillText(d.ch, d.x % W, d.y);
      }
      // starfield blink
      c.fillStyle = '#fff';
      for (const s of this.stars) {
        c.globalAlpha = 0.15 + 0.35 * Math.abs(Math.sin(this.time * 2 + s.p));
        c.fillRect(s.x, s.y, 0.5, 0.5);
      }
    }
    c.restore();

    // Wireframe perspective grid floor
    const yh = 86;
    c.save();
    c.strokeStyle = pal.grid;
    c.lineWidth = 0.14;
    c.beginPath();
    for (let i = -9; i <= 9; i++) {
      c.moveTo(40, yh);
      c.lineTo(40 + i * 13, H + 4);
    }
    c.globalAlpha = 0.16;
    c.stroke();
    const N = 9;
    for (let k = 0; k < N; k++) {
      const z = ((k + (this.time * 0.5) % 1) / N);
      const y = yh + (H + 4 - yh) * z * z;
      c.globalAlpha = 0.06 + 0.2 * z;
      c.beginPath();
      c.moveTo(0, y);
      c.lineTo(W, y);
      c.stroke();
    }
    c.restore();
  }

  private drawSlings(t: Table, pal: Palette): void {
    const c = this.ctx;
    for (const s of t.slings) {
      c.beginPath();
      s.pts.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
      c.closePath();
      c.save();
      c.fillStyle = `rgba(255,255,255,${0.04 + s.flash * 0.5})`;
      c.fill();
      c.globalAlpha = 0.12;
      c.fillStyle = pal.secondary;
      c.fill();
      c.restore();
      this.neon(c, s.flash > 0.1 ? '#ffffff' : pal.secondary, 0.9, 5 + s.flash * 8);
    }
  }

  /** 56k modem booster bumpers: neon ring, status-LED core, "56K" label. */
  private drawBumpers(t: Table): void {
    const c = this.ctx;
    for (const b of t.bumpers) {
      const f = b.flash;
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 3 + b.x);
      c.save();
      c.shadowColor = b.color;
      c.shadowBlur = this.blur(c, 6 + f * 18);
      c.fillStyle = b.color;
      c.globalAlpha = 0.12 + f * 0.6 + pulse * 0.05;
      c.beginPath();
      c.arc(b.x, b.y, b.r * (1 + f * 0.25), 0, Math.PI * 2);
      c.fill();
      c.restore();
      c.beginPath();
      c.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      this.neon(c, f > 0.2 ? '#ffffff' : b.color, 1, 6 + f * 14);
      // blinking modem LEDs around the core
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        const on = (Math.floor(this.time * 6 + i * 1.7 + b.x) % 3) !== 0 || f > 0.3;
        c.fillStyle = on ? '#b6ff00' : 'rgba(255,255,255,0.15)';
        c.fillRect(b.x + Math.cos(a) * b.r * 0.78 - 0.25, b.y + Math.sin(a) * b.r * 0.78 - 0.25, 0.5, 0.5);
      }
      this.text('56K', b.x, b.y + 0.2, 2.6, f > 0.2 ? '#ffffff' : b.color);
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
  }

  /** Hyperlink warp portal (zone 1): dim "dead link" until charged, then lit acid-green. */
  private drawPortal(t: Table, pal: Palette): void {
    const c = this.ctx;
    const { x, y, r } = WARP.hole;
    const lit = t.warpLit;
    const col = lit ? pal.accent : '#3a4468';
    c.save();
    c.translate(x, y);
    for (let i = 0; i < 3; i++) {
      const rr = r * (1 - i * 0.27);
      c.beginPath();
      c.arc(0, 0, rr, this.time * (i % 2 ? -1.6 : 1.6), this.time * (i % 2 ? -1.6 : 1.6) + Math.PI * 1.5);
      this.neon(c, col, 0.55, lit ? 7 : 1);
    }
    c.fillStyle = lit ? 'rgba(182,255,0,0.25)' : 'rgba(0,0,0,0.5)';
    c.beginPath();
    c.arc(0, 0, r * 0.4, 0, Math.PI * 2);
    c.fill();
    c.restore();
    // underlined hyperlink label, to the right of the portal
    const label = lit ? 'ENTER LINK' : 'LINK DEAD';
    const lc = lit ? LINK_BLUE : '#4a5275';
    const lx = x + r + 1.2;
    this.text(label, lx, y + 0.2, 1.8, lc, 'left', lit);
    c.fillStyle = lc;
    c.fillRect(lx, y + 1.4, label.length * 1.08, 0.22);
    // charge LEDs: 3 segments, each worth warpNeed/3 bumper hits
    const segs = 3;
    const on = lit ? segs : Math.floor((t.warpCharge / t.warpNeed) * segs);
    for (let i = 0; i < segs; i++) {
      c.fillStyle = i < on ? pal.accent : 'rgba(255,255,255,0.15)';
      c.fillRect(lx + i * 2.6, y - 2.8, 1.6, 1);
    }
  }

  private drawGate(t: Table, pal: Palette): void {
    const c = this.ctx;
    c.beginPath();
    c.moveTo(GATE.a.x, GATE.a.y);
    c.lineTo(GATE.b.x, GATE.b.y);
    if (t.gateClosed) this.neon(c, pal.wall, 0.7, 4);
    else {
      c.save();
      c.setLineDash([1, 1.2]);
      c.globalAlpha = 0.35;
      c.strokeStyle = pal.wall;
      c.lineWidth = 0.35;
      c.stroke();
      c.restore();
    }
  }

  private drawSave(t: Table): void {
    const left = t.ballSaveUntil - t.clock;
    if (left <= 0 || t.zone !== 0) return;
    // blinks faster as the save is about to expire
    const rate = left < 2 ? 10 : 4;
    if (Math.floor(this.time * rate) % 2) return;
    this.text('SAVE', 40, 153.5, 1.8, '#ffe95c');
  }

  private drawJackpot(t: Table, pal: Palette): void {
    const c = this.ctx;
    const lit = t.jackpotLit;
    const col = lit ? '#ffffff' : '#34543a';
    c.save();
    c.translate(JACKPOT.x, JACKPOT.y);
    c.beginPath();
    c.arc(0, 0, JACKPOT.r, 0, Math.PI * 2);
    c.setLineDash([1.2, 0.9]);
    c.lineDashOffset = -this.time * 3;
    this.neon(c, lit ? pal.accent : col, 0.5, lit ? 8 : 1);
    c.restore();
    this.text(lit ? 'JACKPOT' : 'DATA', JACKPOT.x, JACKPOT.y, lit ? 1.9 : 1.8, lit ? pal.accent : '#4c7a56', 'center', lit);
  }

  private drawHazard(t: Table, pal: Palette): void {
    const c = this.ctx;
    const x = t.hazardX;
    c.save();
    c.translate(x, HAZARD.y);
    c.fillStyle = 'rgba(255,157,0,0.2)';
    c.fillRect(-HAZARD.halfW, -HAZARD.halfH, HAZARD.halfW * 2, HAZARD.halfH * 2);
    c.beginPath();
    c.roundRect(-HAZARD.halfW, -HAZARD.halfH, HAZARD.halfW * 2, HAZARD.halfH * 2, 0.8);
    this.neon(c, pal.secondary, 0.5, 5);
    c.restore();
    this.text('FIREWALL', x, HAZARD.y + 0.1, 1.5, '#fff', 'center', false);
  }

  private drawFlippers(t: Table, pal: Palette): void {
    const c = this.ctx;
    const one = (px: number, py: number, ang: number, held: boolean) => {
      c.save();
      c.translate(px, py);
      c.rotate(ang);
      const r = FLIPPER.radius;
      c.beginPath();
      const tip = FLIPPER.length - r * 0.6; // tip cap centre: the tapered tip ends exactly at FLIPPER.length
      c.moveTo(0, -r);
      c.lineTo(tip, -r * 0.6);
      c.arc(tip, 0, r * 0.6, -Math.PI / 2, Math.PI / 2);
      c.lineTo(0, r);
      c.arc(0, 0, r, Math.PI / 2, -Math.PI / 2);
      c.closePath();
      c.fillStyle = held ? 'rgba(255,255,255,0.3)' : 'rgba(25,240,255,0.15)';
      c.fill();
      this.neon(c, held ? '#ffffff' : pal.primary, 0.8, held ? 10 : 6);
      c.restore();
    };
    one(FLIPPER.leftPivot.x, FLIPPER.leftPivot.y, t.leftAngle, t.leftHeld);
    one(FLIPPER.rightPivot.x, FLIPPER.rightPivot.y, t.rightAngle, t.rightHeld);
  }

  private drawPlunger(t: Table, pal: Palette): void {
    const c = this.ctx;
    const top = PLUNGER.restTop + t.plungerPull;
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
    this.neon(c, pal.violet, 0.5, 3);
    c.restore();
    c.beginPath();
    c.moveTo(PLUNGER.x - PLUNGER.halfW, top + 1);
    c.lineTo(PLUNGER.x + PLUNGER.halfW, top + 1);
    this.neon(c, pal.secondary, 1.6, 6 + t.charge * 8);
  }

  /** Chrome ball with a velocity-reactive additive neon trail. */
  private drawBall(t: Table, pal: Palette): void {
    const c = this.ctx;
    const tr = t.trail;
    c.save();
    c.globalCompositeOperation = 'lighter';
    c.lineCap = 'round';
    for (let i = 1; i < tr.length; i++) {
      const f = i / tr.length;
      const sp = Math.min(1, tr[i].speed / 170);
      const col = sp < 0.4 ? pal.primary : sp < 0.75 ? pal.secondary : '#ffffff';
      c.strokeStyle = col;
      c.globalAlpha = f * (0.15 + sp * 0.55);
      c.lineWidth = 4.4 * f * (0.35 + sp * 0.75);
      c.beginPath();
      c.moveTo(tr[i - 1].x, tr[i - 1].y);
      c.lineTo(tr[i].x, tr[i].y);
      c.stroke();
    }
    c.restore();

    const p = t.ballPos;
    if (p.y > 158 && p.x < 80) return;
    let br = 2.2;
    if (t.phase === 'warp') {
      if (t.warpTarget !== 1 || t.warpSwapped) return; // hidden behind the tunnel / still draining
      br *= Math.max(0, 1 - t.warpProgress * 2.5); // sucked into the portal
      if (br < 0.05) return;
    }
    c.save();
    c.shadowColor = pal.primary;
    c.shadowBlur = this.blur(c, 9);
    const g = c.createRadialGradient(p.x - br * 0.36, p.y - br * 0.4, 0.1, p.x, p.y, br * 1.05);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.3, '#dfe7f5');
    g.addColorStop(0.65, '#7b88a8');
    g.addColorStop(1, '#1d2236');
    c.fillStyle = g;
    c.beginPath();
    c.arc(p.x, p.y, br, 0, Math.PI * 2);
    c.fill();
    c.shadowBlur = 0;
    // chrome horizon reflection
    c.beginPath();
    c.arc(p.x, p.y, br, 0, Math.PI * 2);
    c.clip();
    c.fillStyle = 'rgba(25,240,255,0.35)';
    c.fillRect(p.x - br, p.y + br * 0.23, br * 2, br * 0.23);
    c.restore();
  }

  private drawPopups(t: Table, _pal: Palette): void {
    const c = this.ctx;
    for (const p of t.popups) {
      const k = p.t / 1.2;
      c.save();
      c.globalAlpha = 1 - k;
      this.text(p.text, p.x, p.y - k * 10, 3.6, p.color);
      c.restore();
    }
  }

  // ---------- DMD banner ----------
  private dmdText(t: Table): { text: string; kind: AlertKind | 'idle'; flash: boolean } {
    if (t.alert) {
      const flash = t.alert.kind !== 'info' && t.alert.t < Math.min(1.6, t.alert.dur);
      return { text: t.alert.text, kind: t.alert.kind, flash };
    }
    if (t.phase === 'menu') return { text: 'NET-LINK 56K  INSERT COIN', kind: 'idle', flash: false };
    if (t.phase === 'serve') return { text: 'PULL PLUNGER', kind: 'idle', flash: true };
    if (t.tilted) return { text: 'SYSTEM TILT', kind: 'warn', flash: true };
    if (t.zone === 0 && t.warpLit) return { text: '<< SHOOT LEFT ORBIT', kind: 'warp', flash: false };
    if (t.overclock) return { text: 'OVERCLOCK X2', kind: 'good', flash: false };
    if (t.zone === 1) return { text: `GEOCITIES VOID X${t.zoneMult}  BANK ${t.bank}`, kind: 'idle', flash: false };
    if (t.zone === 0) return { text: `LINK ${t.warpCharge}/${t.warpNeed}  *  NET-LINK 56K`, kind: 'idle', flash: false };
    return { text: 'NET-LINK 56K', kind: 'idle', flash: false };
  }

  private drawDmd(t: Table, pal: Palette): void {
    const c = this.ctx;
    const hx = 21.4, hy = 9.5, hw = 47.2, hh = 8.5;
    this.bevel(hx, hy, hw, hh, '#07090f', false);
    const { text, kind, flash } = this.dmdText(t);
    const color: Record<string, string> = {
      idle: pal.secondary, info: pal.primary, good: pal.primary, jackpot: pal.accent, warn: '#ff3b5c', warp: pal.accent,
    };
    const col = color[kind];
    if (this.dmdCache.text !== text) this.dmdCache = { text, cols: dmdColumns(text) };
    const cols = this.dmdCache.cols;
    const visible = !flash || this.frozen || Math.floor(this.time * 7) % 2 === 0;
    // static if it fits, otherwise a marquee scrolling right-to-left
    const off = cols.length <= DMD_COLS
      ? Math.floor((DMD_COLS - cols.length) / 2)
      : DMD_COLS - (Math.floor(this.time * 30) % (cols.length + DMD_COLS));
    const x0 = hx + (hw - DMD_COLS * DMD_PITCH) / 2, y0 = hy + (hh - DMD_ROWS * DMD_PITCH) / 2, sz = DMD_PITCH * 0.78;
    c.fillStyle = 'rgba(255,255,255,0.06)';
    c.beginPath();
    for (let j = 0; j < DMD_ROWS; j++) for (let i = 0; i < DMD_COLS; i++) c.rect(x0 + i * DMD_PITCH, y0 + j * DMD_PITCH, sz, sz);
    c.fill();
    if (!visible) return;
    c.save();
    c.fillStyle = col;
    c.shadowColor = col;
    c.shadowBlur = this.blur(c, 3);
    c.beginPath();
    for (let i = 0; i < DMD_COLS; i++) {
      const m = cols[i - off];
      if (!m) continue;
      for (let j = 0; j < 7; j++) if (m & (1 << j)) c.rect(x0 + i * DMD_PITCH, y0 + (j + 1) * DMD_PITCH, sz, sz);
    }
    c.fill();
    c.restore();
  }

  // ---------- Win95 HUD window ----------
  private drawHud(t: Table, pal: Palette): void {
    const c = this.ctx;
    const x = 24, y = 19.8, w = 42, h = 12.6;
    this.bevel(x, y, w, h, '#c0c0c0', true);
    // title bar
    const g = c.createLinearGradient(x, 0, x + w, 0);
    g.addColorStop(0, '#000080');
    g.addColorStop(1, '#1084d0');
    c.fillStyle = g;
    c.fillRect(x + 0.5, y + 0.5, w - 1, 2.6);
    this.text('NET-LINK.EXE', x + 1.2, y + 1.85, 1.7, '#fff', 'left', false);
    // title-bar buttons double as the pause button (see PAUSE_HOTSPOT in main.ts)
    this.bevel(x + w - 2.2, y + 0.75, 1.5, 1.5, '#c0c0c0', true);
    this.bevel(x + w - 4, y + 0.75, 1.5, 1.5, '#c0c0c0', true);
    c.fillStyle = '#000';
    c.fillRect(x + w - 1.85, y + 1.05, 0.3, 0.9);
    c.fillRect(x + w - 1.35, y + 1.05, 0.3, 0.9);
    c.fillRect(x + w - 3.65, y + 1.75, 0.8, 0.22);
    // body (sunken black LCD)
    this.bevel(x + 0.9, y + 3.5, w - 1.8, h - 4.4, '#050805', false);
    this.text(String(t.score).padStart(8, '0'), x + w / 2, y + 6.1, 4.2, pal.primary);
    const ball = Math.max(1, Math.min(3, 4 - t.ballsLeft));
    this.text(`BALL ${ball}/3`, x + 2, y + 9.4, 1.9, pal.secondary, 'left', false);
    this.text(`x${t.totalMult}`, x + w - 2, y + 9.4, 2.4, t.overclock ? '#ffffff' : pal.accent, 'right');
    // zone / warp LEDs
    this.text(ZONES[t.zone].tag, x + w / 2 + 1, y + 9.4, 1.9, pal.primary, 'center', false);
    // tilt meter (thin segmented bar along bottom of the LCD)
    const segs = 10;
    const filled = Math.round(Math.min(1, t.tilt) * segs);
    for (let i = 0; i < segs; i++) {
      c.fillStyle = i < filled ? (i >= 7 ? '#ff3b5c' : '#ffb000') : 'rgba(255,255,255,0.12)';
      c.fillRect(x + 1.6 + i * 3.7, y + h - 1.3, 3, 0.55);
    }
    if (t.tilt > 0.05) this.text('TILT', x + w - 1.2, y + h + 1.4, 1.5, t.tilt >= NUDGE.warnAt ? '#ff3b5c' : '#ffb000', 'right', false);
  }

  private drawTouchGlow(pal: Palette): void {
    const c = this.ctx;
    const strip = (x0: number, x1: number, a: number, color: string) => {
      if (a < 0.01) return;
      const g = c.createLinearGradient(x0, 0, x1, 0);
      g.addColorStop(0, color);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.save();
      c.globalAlpha = a * 0.45;
      c.fillStyle = g;
      c.fillRect(Math.min(x0, x1), 40, Math.abs(x1 - x0), H - 40);
      c.restore();
    };
    strip(0, 14, this.glow.l, pal.primary);
    strip(79, 65, this.glow.r, pal.secondary);
    if (this.glow.p > 0.01) {
      c.save();
      c.globalAlpha = this.glow.p * 0.5;
      c.fillStyle = pal.accent;
      c.fillRect(80.5, 118, 9, 40);
      c.restore();
    }
  }

  // ---------- warp transition ----------
  private drawWarp(t: Table, pal: Palette): void {
    const c = this.ctx;
    const p = t.warpProgress;
    const a = Math.min(1, Math.sin(p * Math.PI) * 1.6);
    const to = ZONES[t.warpTarget].palette;
    c.save();
    c.globalAlpha = a * 0.92;
    c.fillStyle = to.bg;
    c.fillRect(0, 0, W, H);
    c.globalAlpha = a;
    c.lineCap = 'round';
    const cx = 45, cy = 80;
    for (const s of this.streaks) {
      const k = (this.time * s.s * 0.9 + s.o) % 1;
      const r = k * k * 110;
      const r2 = r + s.l * k;
      c.strokeStyle = s.s > 1 ? to.primary : s.s > 0.8 ? to.secondary : '#ffffff';
      c.lineWidth = 0.25 + k * 0.7;
      c.beginPath();
      c.moveTo(cx + Math.cos(s.a) * r, cy + Math.sin(s.a) * r);
      c.lineTo(cx + Math.cos(s.a) * r2, cy + Math.sin(s.a) * r2);
      c.stroke();
    }
    c.restore();

    // Win95 dial-up dialog
    c.save();
    c.globalAlpha = Math.min(1, a * 1.3);
    const x = 17, y = 66, w = 56, h = 30;
    this.bevel(x, y, w, h, '#c0c0c0', true);
    const g = c.createLinearGradient(x, 0, x + w, 0);
    g.addColorStop(0, '#000080');
    g.addColorStop(1, '#1084d0');
    c.fillStyle = g;
    c.fillRect(x + 0.5, y + 0.5, w - 1, 3.2);
    this.text(t.warpTarget === 1 ? 'Connecting...' : 'Connection lost', x + 1.4, y + 2.1, 2, '#fff', 'left', false);
    const label = t.warpTarget === 1 ? 'Dialing GEOCITIES VOID' : 'Returning to NEON STREET GRID';
    this.text(label, x + w / 2, y + 8, 2, '#000', 'center', false);
    this.text(t.warpProgress < 0.35 ? 'Dialing...' : t.warpProgress < 0.7 ? 'Handshaking 56000 bps' : t.warpMsg, x + w / 2, y + 13, 1.9, '#000080', 'center', false);
    this.bevel(x + 4, y + 17, w - 8, 4.5, '#ffffff', false);
    const blocks = 16;
    const fill = Math.floor(p * blocks);
    for (let i = 0; i < fill; i++) {
      c.fillStyle = '#000080';
      c.fillRect(x + 4.8 + i * ((w - 9.6) / blocks), y + 17.8, (w - 9.6) / blocks - 0.35, 2.9);
    }
    this.bevel(x + w / 2 - 6, y + 23.5, 12, 4.2, '#c0c0c0', true);
    this.text('Cancel', x + w / 2, y + 25.6, 1.9, '#000', 'center', false);
    c.restore();
    void pal;
  }
}
