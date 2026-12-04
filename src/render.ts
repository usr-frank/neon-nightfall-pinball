import {
  CANVAS_H, COMBO, FLIPPER, GATE, H, HAZARD, HEADER, JACKPOT, NUDGE, PAUSE_BTN, PLUNGER, W, WALLS, WARP, ZONES, type Palette,
} from './constants';
import { dmdColumns } from './dmdfont';
import { drawHazardStripes, drawSkyline, drawTraces } from './art';
import { Fx } from './fx';
import type { AlertKind, Table, TableInput } from './table';

const LINK_BLUE = '#5b8cff';
const DMD_COLS = 112;
const DMD_ROWS = 9;
const DMD_PITCH = 0.72;
const DMD_BOX = { x: 2, y: 15.8, w: 86, h: 9.2 }; // backglass header coordinates
const DIM = '#58607a';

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
  private fx = new Fx();
  private arrowBoost = 0; // left-orbit arrow flash after an orbit / warp event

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
    const s = Math.min(vw / W, vh / CANVAS_H);
    // 2x is visually indistinguishable from 3x for glowing lines but ~2.25x cheaper to fill
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.px = s * dpr;
    this.blurCap = 18 * dpr;
    this.canvas.style.width = `${W * s}px`;
    this.canvas.style.height = `${CANVAS_H * s}px`;
    this.canvas.width = Math.round(W * this.px);
    this.canvas.height = Math.round(CANVAS_H * this.px);
    this.statics.clear();
    this.buildCrt();
    const ov = document.getElementById('overlay');
    if (ov) {
      ov.style.width = `${W * s}px`;
      ov.style.height = `${CANVAS_H * s}px`;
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
    cv.width = Math.round(W * this.px);
    cv.height = Math.round(H * this.px);
    c.setTransform(this.px, 0, 0, this.px, 0, 0);
    c.clearRect(0, 0, W, H);

    const g = c.createLinearGradient(0, H * 0.6, 0, H);
    g.addColorStop(0, 'rgba(25,240,255,0)');
    g.addColorStop(1, zone === 0 ? 'rgba(155,77,255,0.12)' : 'rgba(182,255,0,0.1)');
    c.fillStyle = g;
    c.fillRect(0, 0, W, H);

    // printed playfield art: skyline on the grid horizon, PCB traces, hazard-striped aprons
    drawSkyline(c, pal, zone);
    drawTraces(c, pal, zone);
    drawHazardStripes(c, pal);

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
    c.fillText('SAVE', 40, 146.5);
  }

  // ---------- frame ----------
  draw(t: Table, dt: number, input: TableInput, hint: string): void {
    const c = this.ctx;
    const pal = ZONES[t.zone].palette;
    this.time += dt;
    this.frozen = dt === 0;

    // visual-only events -> particles
    for (const e of t.fx) {
      this.fx.spawn(e, pal);
      if (e.kind === 'orbit' || e.kind === 'warp') this.arrowBoost = 1;
    }
    t.fx.length = 0;
    this.fx.update(dt);
    this.arrowBoost = Math.max(0, this.arrowBoost - dt * 1.4);

    // touch zone glow easing
    const ease = 1 - Math.exp(-dt * 18);
    this.glow.l += ((input.left ? 1 : 0) - this.glow.l) * ease;
    this.glow.r += ((input.right ? 1 : 0) - this.glow.r) * ease;
    this.glow.p += ((input.plunger ? 1 : 0) - this.glow.p) * ease;

    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = pal.bg;
    c.fillRect(0, 0, this.canvas.width, this.canvas.height);

    // ---- playfield (offset below the backglass; directional camera micro-shake; clipped to its own area)
    const osc = Math.cos(this.time * 75);
    const sx = t.shakeDx * t.shakeAmp * osc;
    const sy = t.shakeDy * t.shakeAmp * osc;
    c.save();
    c.setTransform(this.px, 0, 0, this.px, sx * this.px, (HEADER + sy) * this.px);
    c.beginPath();
    c.rect(-4, 0, W + 8, H);
    c.clip();

    this.drawBackdrop(t, dt, pal);
    c.drawImage(this.staticFor(t.zone), 0, 0, W, H);
    this.drawBleed(t, pal);
    this.drawInserts(t, pal);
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
    this.drawBall(t, pal);
    this.fx.draw(c);
    this.drawPopups(t, pal);
    if (hint) hint.split('\n').forEach((line, i) => this.text(line, 40, 79 + i * 4.2, 2.6, '#ffe95c'));
    this.drawTouchGlow(pal);
    if (t.phase === 'warp') this.drawWarp(t, pal);
    c.restore();

    // ---- backglass header: static (no shake), drawn last so nothing from the table can overlap it
    c.setTransform(this.px, 0, 0, this.px, 0, 0);
    this.drawBackglass(t, pal);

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

  /** Soft additive light pool (floor light-bleed, insert bloom). */
  private bloom(x: number, y: number, r: number, color: string, alpha: number): void {
    if (alpha < 0.01) return;
    const c = this.ctx;
    const g = c.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, color);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    c.save();
    c.globalCompositeOperation = 'lighter';
    c.globalAlpha = Math.min(1, alpha);
    c.fillStyle = g;
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
    c.restore();
  }

  /** Crisp outlined label (dark outline keeps it legible on busy artwork). */
  private textCrisp(s: string, x: number, y: number, size: number, fill: string, outline = '#05060c'): void {
    const c = this.ctx;
    c.save();
    c.font = `bold ${size}px "Courier New", monospace`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.lineJoin = 'round';
    c.lineWidth = size * 0.24;
    c.strokeStyle = outline;
    c.strokeText(s, x, y);
    c.fillStyle = fill;
    c.fillText(s, x, y);
    c.restore();
  }

  /** Light spilling onto the playfield floor from the ball, active bumpers and lit targets. */
  private drawBleed(t: Table, pal: Palette): void {
    for (const b of t.bumpers) this.bloom(b.x, b.y, b.r * 3.4, b.color, 0.1 + 0.4 * b.flash);
    const pulse = 0.5 + 0.5 * Math.sin(this.time * 4);
    if (t.zone === 0 && t.warpLit) this.bloom(WARP.hole.x, WARP.hole.y, 16, pal.accent, 0.22 + 0.12 * pulse);
    if (t.zone === 1 && t.jackpotLit) this.bloom(JACKPOT.x, JACKPOT.y, 14, pal.accent, 0.2 + 0.12 * pulse);
    const p = t.ballPos;
    if (!(p.y > 158 && p.x < 80) && t.phase !== 'warp') {
      const v = t.ballVel;
      const sp = Math.min(1, Math.hypot(v.x, v.y) / 170);
      this.bloom(p.x, p.y, 11, pal.primary, 0.2 + 0.2 * sp);
    }
  }

  // ---------- lit playfield inserts ----------
  /** A printed insert: dark plate + dim pulsing outline, igniting with bloom as `level` -> 1. */
  private insert(path: () => void, x: number, y: number, rad: number, color: string, level: number, phase = 0): void {
    const c = this.ctx;
    const dim = 0.14 + 0.1 * Math.sin(this.time * 2.4 + phase);
    c.save();
    c.beginPath();
    path();
    c.fillStyle = 'rgba(5,7,15,0.8)';
    c.fill();
    c.lineWidth = 0.28;
    c.strokeStyle = color;
    c.globalAlpha = 0.25 + dim * 0.8;
    c.stroke();
    if (level > 0.02) {
      this.bloom(x, y, rad * 3.4, color, level * 0.5);
      c.beginPath();
      path();
      c.globalAlpha = Math.min(1, 0.2 + 0.8 * level);
      c.fillStyle = color;
      c.shadowColor = color;
      c.shadowBlur = this.blur(c, 6 * level);
      c.fill();
      c.shadowBlur = 0;
      c.strokeStyle = '#ffffff';
      c.globalAlpha = 0.75 * level;
      c.lineWidth = 0.2;
      c.stroke();
    } else {
      c.fillStyle = color;
      c.globalAlpha = dim * 0.5;
      c.fill();
    }
    c.restore();
  }

  private drawInserts(t: Table, pal: Palette): void {
    const c = this.ctx;
    const up = (x: number, y: number, s: number) => () => {
      c.moveTo(x, y - s * 0.62);
      c.lineTo(x - s * 0.58, y + s * 0.5);
      c.lineTo(x + s * 0.58, y + s * 0.5);
      c.closePath();
    };
    const disc = (x: number, y: number, r: number) => () => c.arc(x, y, r, 0, Math.PI * 2);

    // -- left orbit lane arrows: chase toward the portal when it is lit, flash on orbit passes
    const leftLit = t.zone === 0 ? t.warpLit : t.jackpotLit;
    for (let i = 0; i < 5; i++) {
      const y = 90 - i * 6;
      let lv = this.arrowBoost * Math.max(0, 1 - i * 0.12);
      if (leftLit) lv = Math.max(lv, Math.max(0, 1 - Math.abs(i - ((this.time * 3.2) % 6)) * 0.55));
      this.insert(up(4.2, y, 3), 4.2, y, 2.2, pal.secondary, lv, -i * 0.8);
    }
    // -- right lane arrows: light up with the hit combo, chase while overclocked
    const comboLit = Math.min(4, Math.floor(t.combo / 2));
    for (let i = 0; i < 4; i++) {
      const y = 92 - i * 6;
      let lv = i < comboLit ? 0.9 : 0;
      if (t.overclock) lv = Math.max(0, 1 - Math.abs(i - ((this.time * 5) % 5)) * 0.5);
      this.insert(up(75.8, y, 3), 75.8, y, 2.2, pal.primary, lv, -i * 0.8);
    }

    // -- circular target badges: LINK charge (zone 1) / DATA-cache charge (zone 2)
    const filled = t.zone === 0
      ? (t.warpLit ? 3 : Math.floor((t.warpCharge / t.warpNeed) * 3))
      : (t.jackpotLit ? 3 : Math.floor((t.jackpotHits / JACKPOT.hitsToLight) * 3));
    const labels = t.zone === 0 ? ['1', '2', '3'] : ['D', 'A', 'T'];
    [31, 40, 49].forEach((x, i) => {
      const lit = i < filled;
      const col = lit ? pal.accent : pal.violet;
      this.insert(disc(x, 110, 2.9), x, 110, 2.9, col, lit ? 0.85 + 0.15 * Math.sin(this.time * 6) : 0, i);
      this.textCrisp(labels[i], x, 110.15, 2.3, lit ? '#06130a' : DIM, lit ? 'rgba(255,255,255,0.0)' : '#05060c');
    });

    // -- central status ring: combo meter; full ring = overclock
    const cx = 40, cy = 96, R = 6.4, N = 20;
    const litN = t.overclock ? N : Math.min(N, Math.round((t.combo / COMBO.overclockAt) * N));
    const ringCol = t.overclock ? '#ffffff' : pal.primary;
    c.save();
    c.beginPath();
    c.arc(cx, cy, R + 1.1, 0, Math.PI * 2);
    c.fillStyle = 'rgba(5,7,15,0.7)';
    c.fill();
    c.lineCap = 'butt';
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * Math.PI * 2 - Math.PI / 2 + 0.07;
      const a1 = ((i + 1) / N) * Math.PI * 2 - Math.PI / 2 - 0.07;
      let lv = i < litN ? 1 : 0;
      if (t.overclock) lv = 0.5 + 0.5 * Math.sin(this.time * 9 - i * 0.7);
      c.beginPath();
      c.arc(cx, cy, R, a0, a1);
      c.lineWidth = 1.1;
      if (lv > 0.05) {
        c.strokeStyle = ringCol;
        c.shadowColor = ringCol;
        c.shadowBlur = this.blur(c, 5 * lv);
        c.globalAlpha = 0.4 + 0.6 * lv;
      } else {
        c.shadowBlur = 0;
        c.strokeStyle = pal.primary;
        c.globalAlpha = 0.14 + 0.08 * Math.sin(this.time * 2.4 + i * 0.3);
      }
      c.stroke();
    }
    c.restore();
    if (litN > 0) this.bloom(cx, cy, R * 2.6, ringCol, 0.25 * (litN / N) + (t.overclock ? 0.2 : 0));
    this.textCrisp(`x${t.totalMult}`, cx, cy - 0.2, 3.4, t.overclock ? '#ffffff' : litN > 0 ? pal.primary : DIM);
    this.textCrisp('MULT', cx, cy + 3.1, 1.3, DIM);

    // -- "WARP" floor lettering beside the left orbit
    if (t.zone === 0) {
      const lit = t.warpLit;
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 5);
      if (lit) this.bloom(10.5, 62, 9, pal.accent, 0.25 + 0.15 * pulse);
      c.save();
      c.font = 'bold 2.9px "Courier New", monospace';
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      'WARP'.split('').forEach((ch, i) => {
        const x = 5.4 + i * 3.1;
        c.globalAlpha = lit ? 0.8 + 0.2 * pulse : 0.38;
        c.fillStyle = lit ? pal.accent : '#46507a';
        if (lit) {
          c.shadowColor = pal.accent;
          c.shadowBlur = this.blur(c, 5);
        }
        c.fillText(ch, x, 62);
      });
      c.restore();
    }
  }

  // ---------- hardware ----------
  /** Slingshots: rubberised neon face band that flexes on impact, inner truss bracing, metal corner posts. */
  private drawSlings(t: Table, pal: Palette): void {
    const c = this.ctx;
    for (const s of t.slings) {
      const [p0, p1, p2] = s.pts;
      const cx = (p0.x + p1.x + p2.x) / 3, cy = (p0.y + p1.y + p2.y) / 3;
      const ins = (p: { x: number; y: number }) => ({ x: p.x + (cx - p.x) * 0.3, y: p.y + (cy - p.y) * 0.3 });
      const [q0, q1, q2] = [ins(p0), ins(p1), ins(p2)];
      const f = s.flash;

      // body: dark translucent plate with a colour wash that flares on impact
      c.beginPath();
      c.moveTo(p0.x, p0.y);
      c.lineTo(p1.x, p1.y);
      c.lineTo(p2.x, p2.y);
      c.closePath();
      const g = c.createLinearGradient(p1.x, p1.y, s.a.x + s.nx * 6, s.a.y + s.ny * 6);
      g.addColorStop(0, 'rgba(6,8,18,0.9)');
      g.addColorStop(1, 'rgba(20,10,30,0.55)');
      c.fillStyle = g;
      c.fill();
      c.save();
      c.fillStyle = pal.secondary;
      c.globalAlpha = 0.1 + f * 0.45;
      c.fill();
      c.restore();

      // internal truss bracing: inset triangle + struts to the corners + a diagonal cross-brace
      c.save();
      c.strokeStyle = pal.secondary;
      c.globalAlpha = 0.38 + f * 0.4;
      c.lineWidth = 0.2;
      c.beginPath();
      c.moveTo(q0.x, q0.y); c.lineTo(q1.x, q1.y); c.lineTo(q2.x, q2.y); c.closePath();
      c.moveTo(p0.x, p0.y); c.lineTo(q0.x, q0.y);
      c.moveTo(p1.x, p1.y); c.lineTo(q1.x, q1.y);
      c.moveTo(p2.x, p2.y); c.lineTo(q2.x, q2.y);
      c.moveTo(q0.x, q0.y); c.lineTo((q1.x + q2.x) / 2, (q1.y + q2.y) / 2);
      c.moveTo(q2.x, q2.y); c.lineTo((q0.x + q1.x) / 2, (q0.y + q1.y) / 2);
      c.stroke();
      c.restore();

      // outer frame (the two non-rubber sides)
      c.beginPath();
      c.moveTo(p0.x, p0.y);
      c.lineTo(p1.x, p1.y);
      c.lineTo(p2.x, p2.y);
      this.neon(c, f > 0.1 ? '#ffffff' : pal.secondary, 0.7, 4 + f * 6);

      // rubber band on the playfield face: compresses then rebounds after a hit
      const bulge = -1.5 * f * Math.cos((1 - f) * Math.PI * 2.6);
      const mx = (s.a.x + s.b.x) / 2 + s.nx * (0.5 + bulge);
      const my = (s.a.y + s.b.y) / 2 + s.ny * (0.5 + bulge);
      const band = () => {
        c.beginPath();
        c.moveTo(s.a.x + s.nx * 0.5, s.a.y + s.ny * 0.5);
        c.quadraticCurveTo(mx, my, s.b.x + s.nx * 0.5, s.b.y + s.ny * 0.5);
      };
      c.save();
      c.lineCap = 'round';
      band();
      c.strokeStyle = '#090a13';
      c.lineWidth = 1.9;
      c.stroke();
      band();
      c.strokeStyle = f > 0.1 ? '#ffffff' : pal.secondary;
      c.shadowColor = pal.secondary;
      c.shadowBlur = this.blur(c, 4 + f * 8);
      c.lineWidth = 0.55;
      c.stroke();
      c.shadowBlur = 0;
      c.setLineDash([0.5, 0.9]); // rubber ridges
      c.strokeStyle = 'rgba(255,255,255,0.4)';
      c.lineWidth = 0.2;
      c.beginPath();
      c.moveTo(s.a.x + s.nx * 1.1, s.a.y + s.ny * 1.1);
      c.quadraticCurveTo(mx + s.nx * 0.6, my + s.ny * 0.6, s.b.x + s.nx * 1.1, s.b.y + s.ny * 1.1);
      c.stroke();
      c.restore();

      // chrome corner posts
      for (const p of [p0, p1, p2]) this.post(p.x, p.y, 0.95);
    }
  }

  private post(x: number, y: number, r: number): void {
    const c = this.ctx;
    const g = c.createRadialGradient(x - r * 0.35, y - r * 0.4, 0.05, x, y, r);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.4, '#aab4d0');
    g.addColorStop(1, '#2a3050');
    c.fillStyle = g;
    c.beginPath();
    c.arc(x, y, r, 0, Math.PI * 2);
    c.fill();
  }

  /** "56K" cyber-turbine bumpers: chrome ring, neon ring, spinning blades, translucent dome cap. */
  private drawBumpers(t: Table): void {
    const c = this.ctx;
    for (const b of t.bumpers) {
      const f = b.flash;
      const { x, y, r } = b;
      const hot = f > 0.25;

      // outer chrome ring
      const chrome = c.createLinearGradient(x - r, y - r, x + r, y + r);
      chrome.addColorStop(0, '#f4f8ff');
      chrome.addColorStop(0.3, '#8d98b8');
      chrome.addColorStop(0.55, '#262c46');
      chrome.addColorStop(0.8, '#9aa5c4');
      chrome.addColorStop(1, '#ffffff');
      c.beginPath();
      c.arc(x, y, r - 0.4, 0, Math.PI * 2);
      c.strokeStyle = chrome;
      c.lineWidth = 1.1;
      c.stroke();

      // dark turbine housing
      const hg = c.createRadialGradient(x, y, 0.5, x, y, r - 0.9);
      hg.addColorStop(0, '#05060d');
      hg.addColorStop(0.7, '#0d1126');
      hg.addColorStop(1, '#1a2040');
      c.beginPath();
      c.arc(x, y, r - 0.95, 0, Math.PI * 2);
      c.fillStyle = hg;
      c.fill();

      // neon ring just inside the chrome
      c.beginPath();
      c.arc(x, y, r - 1.45, 0, Math.PI * 2);
      this.neon(c, hot ? '#ffffff' : b.color, 0.55, 5 + f * 12);

      // spinning turbine blades (speed up on impact)
      const spin = this.time * (1.2 + f * 14) * (b.x < 40 ? 1 : -1);
      c.save();
      c.translate(x, y);
      c.rotate(spin);
      c.strokeStyle = b.color;
      c.globalAlpha = 0.5 + f * 0.4;
      c.lineWidth = 0.42;
      c.lineCap = 'round';
      for (let i = 0; i < 8; i++) {
        c.rotate(Math.PI / 4);
        c.beginPath();
        c.moveTo(r * 0.28, 0);
        c.quadraticCurveTo(r * 0.55, -r * 0.34, r * 0.78, -r * 0.08);
        c.stroke();
      }
      c.restore();

      // translucent inner dome cap: colour body + glassy highlight
      const dr = r * 0.58;
      const dome = c.createRadialGradient(x - dr * 0.35, y - dr * 0.45, 0.1, x, y, dr);
      dome.addColorStop(0, 'rgba(255,255,255,0.75)');
      dome.addColorStop(0.35, 'rgba(255,255,255,0.12)');
      dome.addColorStop(1, 'rgba(0,0,0,0.55)');
      c.beginPath();
      c.arc(x, y, dr, 0, Math.PI * 2);
      c.fillStyle = 'rgba(6,8,18,0.7)';
      c.fill();
      c.save();
      c.fillStyle = b.color;
      c.globalAlpha = 0.28 + f * 0.6;
      c.fill();
      c.restore();
      c.fillStyle = dome;
      c.fill();
      c.beginPath();
      c.arc(x, y, dr, 0, Math.PI * 2);
      c.strokeStyle = hot ? '#ffffff' : b.color;
      c.globalAlpha = 0.9;
      c.lineWidth = 0.3;
      c.stroke();
      c.globalAlpha = 1;
      // specular glint
      c.save();
      c.fillStyle = 'rgba(255,255,255,0.8)';
      c.beginPath();
      c.ellipse(x - dr * 0.36, y - dr * 0.5, dr * 0.3, dr * 0.14, -0.6, 0, Math.PI * 2);
      c.fill();
      c.restore();

      // blinking modem LEDs on the chrome ring
      for (let i = 0; i < 4; i++) {
        const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
        const on = Math.floor(this.time * 6 + i * 1.7 + x) % 3 !== 0 || f > 0.3;
        c.fillStyle = on ? '#b6ff00' : 'rgba(255,255,255,0.15)';
        c.fillRect(x + Math.cos(a) * (r - 0.4) - 0.22, y + Math.sin(a) * (r - 0.4) - 0.22, 0.44, 0.44);
      }

      this.textCrisp('56K', x, y + 0.2, 2.5, hot ? '#ffffff' : '#eaf2ff');
    }
  }

  /** Warp hole: a recessed cyber-vortex with a chrome rim, rotating neon rings, spiral arms and a suction field. */
  private drawPortal(t: Table, pal: Palette): void {
    const c = this.ctx;
    const { x, y, r } = WARP.hole;
    const lit = t.warpLit;
    const col = lit ? pal.accent : '#46507a';
    const spin = this.time * (lit ? 2.6 : 0.8);
    const pulse = 0.5 + 0.5 * Math.sin(this.time * 5);

    // suction field (lit): dashed pull-radius ring + chevrons streaming inward on a spiral
    if (lit) {
      c.save();
      c.setLineDash([1.2, 1.4]);
      c.lineDashOffset = -this.time * 3;
      c.strokeStyle = pal.accent;
      c.globalAlpha = 0.14 + 0.12 * pulse;
      c.lineWidth = 0.25;
      c.beginPath();
      c.arc(x, y, WARP.vortexR, 0, Math.PI * 2);
      c.stroke();
      c.setLineDash([]);
      c.fillStyle = pal.accent;
      for (let i = 0; i < 12; i++) {
        const k = (this.time * 0.8 + i / 12) % 1; // 0 outside -> 1 at the hole
        const rad = WARP.vortexR * (1 - k) + r * 0.45;
        const ang = (i / 12) * Math.PI * 2 + k * 1.3 + spin * 0.15;
        const px = x + Math.cos(ang) * rad, py = y + Math.sin(ang) * rad;
        c.globalAlpha = Math.min(1, k * 1.4) * 0.85;
        c.save();
        c.translate(px, py);
        c.rotate(ang + Math.PI + 0.5);
        const s = 0.5 + (1 - k) * 0.9;
        c.beginPath();
        c.moveTo(s, 0);
        c.lineTo(-s * 0.7, -s * 0.6);
        c.lineTo(-s * 0.7, s * 0.6);
        c.closePath();
        c.fill();
        c.restore();
      }
      c.restore();
    }

    // recess: deep radial shadow
    const rg = c.createRadialGradient(x, y, r * 0.1, x, y, r * 1.3);
    rg.addColorStop(0, '#000000');
    rg.addColorStop(0.55, '#04060e');
    rg.addColorStop(0.85, '#10142c');
    rg.addColorStop(1, '#222a4a');
    c.beginPath();
    c.arc(x, y, r * 1.3, 0, Math.PI * 2);
    c.fillStyle = rg;
    c.fill();

    // spiral arms swirling into the singularity
    c.save();
    c.lineCap = 'round';
    c.strokeStyle = col;
    for (let arm = 0; arm < 3; arm++) {
      c.beginPath();
      for (let a = 0; a <= 2.6; a += 0.1) {
        const rad = r * (1.05 - (a / 2.6) * 0.88);
        const ang = a * 1.9 + arm * 2.094 + spin * (lit ? 1.4 : 0.5);
        const px = x + Math.cos(ang) * rad, py = y + Math.sin(ang) * rad;
        a === 0 ? c.moveTo(px, py) : c.lineTo(px, py);
      }
      c.globalAlpha = lit ? 0.7 : 0.22;
      c.lineWidth = 0.35;
      c.stroke();
    }
    c.restore();

    // concentric rotating neon rings (alternating direction)
    for (let i = 0; i < 4; i++) {
      const rr = r * (1.0 - i * 0.2);
      c.save();
      c.setLineDash([rr * 0.95, rr * 0.55]);
      c.lineDashOffset = -spin * rr * (i % 2 ? -1 : 1) * (0.7 + i * 0.3);
      c.beginPath();
      c.arc(x, y, rr, 0, Math.PI * 2);
      this.neon(c, col, 0.42, lit ? 6 : 0);
      c.restore();
    }

    // singularity core
    const sg = c.createRadialGradient(x, y, 0, x, y, r * 0.5);
    sg.addColorStop(0, lit ? '#ffffff' : '#000000');
    sg.addColorStop(0.35, lit ? pal.accent : '#05070f');
    sg.addColorStop(1, 'rgba(0,0,0,0)');
    c.save();
    c.globalAlpha = lit ? 0.5 + 0.4 * pulse : 0.9;
    c.fillStyle = sg;
    c.beginPath();
    c.arc(x, y, r * 0.5, 0, Math.PI * 2);
    c.fill();
    c.restore();

    // chrome bevelled lip around the recess
    const lip = c.createLinearGradient(x - r, y - r, x + r, y + r);
    lip.addColorStop(0, '#f4f8ff');
    lip.addColorStop(0.35, '#6a7496');
    lip.addColorStop(0.6, '#171c33');
    lip.addColorStop(1, '#8e99bc');
    c.beginPath();
    c.arc(x, y, r * 1.3, 0, Math.PI * 2);
    c.strokeStyle = lip;
    c.lineWidth = 0.75;
    c.stroke();

    // underlined hyperlink label, to the right of the portal
    const label = lit ? 'ENTER LINK' : 'LINK DEAD';
    const lc = lit ? LINK_BLUE : '#4a5275';
    const lx = x + r + 1.9;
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
    this.text('SAVE', 40, 146.5, 1.8, '#ffe95c');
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

  /** Mechanical flippers: tapered metal body, dark rubber hitting surface, neon edge trim, chrome pivot pin. */
  private drawFlippers(t: Table, pal: Palette): void {
    const c = this.ctx;
    const one = (px: number, py: number, ang: number, held: boolean, side: number) => {
      // side: local-y sign of the TOP (ball-hitting) face: left flipper = -1, right flipper = +1
      c.save();
      c.translate(px, py);
      c.rotate(ang);
      const r = FLIPPER.radius;
      const tipR = r * 0.6;
      const tip = FLIPPER.length - tipR; // tip cap centre: the tapered tip ends exactly at FLIPPER.length
      const body = () => {
        c.beginPath();
        c.moveTo(0, -r);
        c.lineTo(tip, -tipR);
        c.arc(tip, 0, tipR, -Math.PI / 2, Math.PI / 2);
        c.lineTo(0, r);
        c.arc(0, 0, r, Math.PI / 2, -Math.PI / 2);
        c.closePath();
      };
      // brushed-metal body, lit from the hitting side
      const g = c.createLinearGradient(0, side * r, 0, -side * r);
      g.addColorStop(0, '#56658a');
      g.addColorStop(0.4, '#232b47');
      g.addColorStop(1, '#0a0d1b');
      body();
      c.fillStyle = g;
      c.fill();
      if (held) {
        body();
        c.fillStyle = 'rgba(255,255,255,0.22)';
        c.fill();
      }
      // dark rubberised hitting surface with ridges
      c.save();
      c.lineCap = 'round';
      c.beginPath();
      c.moveTo(r * 0.6, side * r * 0.74);
      c.lineTo(tip, side * tipR * 0.72);
      c.strokeStyle = '#05060b';
      c.lineWidth = 0.62;
      c.stroke();
      c.setLineDash([0.35, 0.8]);
      c.strokeStyle = 'rgba(255,255,255,0.28)';
      c.lineWidth = 0.14;
      c.beginPath();
      c.moveTo(r * 0.6, side * r * 0.74);
      c.lineTo(tip, side * tipR * 0.72);
      c.stroke();
      c.restore();
      // gloss line
      c.beginPath();
      c.moveTo(r * 1.6, -side * r * 0.1);
      c.lineTo(tip * 0.85, -side * tipR * 0.15);
      c.strokeStyle = 'rgba(255,255,255,0.2)';
      c.lineWidth = 0.16;
      c.stroke();
      // glowing neon edge trim
      body();
      this.neon(c, held ? '#ffffff' : pal.primary, 0.5, held ? 10 : 5);
      // metallic pivot pin
      const pin = c.createRadialGradient(-0.3, -0.35, 0.05, 0, 0, 1.0);
      pin.addColorStop(0, '#ffffff');
      pin.addColorStop(0.45, '#aab4d0');
      pin.addColorStop(1, '#2a3050');
      c.beginPath();
      c.arc(0, 0, 0.95, 0, Math.PI * 2);
      c.fillStyle = pin;
      c.fill();
      c.beginPath();
      c.moveTo(-0.55, 0.05);
      c.lineTo(0.55, -0.05);
      c.strokeStyle = 'rgba(10,12,24,0.8)';
      c.lineWidth = 0.18;
      c.stroke();
      c.restore();
    };
    one(FLIPPER.leftPivot.x, FLIPPER.leftPivot.y, t.leftAngle, t.leftHeld, -1);
    one(FLIPPER.rightPivot.x, FLIPPER.rightPivot.y, t.rightAngle, t.rightHeld, 1);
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

  /** Heavy chrome ball: neon trail, contact shadow, multi-stop metal, environment reflection, specular. */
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

    // soft dark contact shadow on the glass, offset away from the overhead light
    const sh = c.createRadialGradient(p.x + 0.55, p.y + 0.95, br * 0.2, p.x + 0.55, p.y + 0.95, br * 1.55);
    sh.addColorStop(0, 'rgba(0,0,0,0.6)');
    sh.addColorStop(0.6, 'rgba(0,0,0,0.28)');
    sh.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = sh;
    c.beginPath();
    c.ellipse(p.x + 0.55, p.y + 0.95, br * 1.55, br * 1.3, 0, 0, Math.PI * 2);
    c.fill();

    c.save();
    c.shadowColor = pal.primary;
    c.shadowBlur = this.blur(c, 7);
    const g = c.createRadialGradient(p.x - br * 0.36, p.y - br * 0.42, br * 0.05, p.x, p.y, br * 1.05);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.14, '#f1f6ff');
    g.addColorStop(0.38, '#b4c0d8');
    g.addColorStop(0.62, '#5a688a');
    g.addColorStop(0.83, '#222945');
    g.addColorStop(1, '#0a0d1c');
    c.fillStyle = g;
    c.beginPath();
    c.arc(p.x, p.y, br, 0, Math.PI * 2);
    c.fill();
    c.shadowBlur = 0;

    // environment reflection (clipped to the sphere): neon sign glow below, bright horizon, window glint above
    c.beginPath();
    c.arc(p.x, p.y, br, 0, Math.PI * 2);
    c.clip();
    const env = c.createLinearGradient(p.x, p.y + br * 0.1, p.x, p.y + br);
    env.addColorStop(0, 'rgba(255,255,255,0.0)');
    env.addColorStop(0.4, pal.primary);
    env.addColorStop(1, pal.secondary);
    c.globalAlpha = 0.42;
    c.fillStyle = env;
    c.beginPath();
    c.ellipse(p.x + br * 0.05, p.y + br * 0.62, br * 0.95, br * 0.55, 0, 0, Math.PI * 2);
    c.fill();
    c.globalAlpha = 0.55;
    c.fillStyle = '#ffffff';
    c.fillRect(p.x - br, p.y + br * 0.08, br * 2, br * 0.1); // horizon line
    c.globalAlpha = 0.5;
    c.beginPath();
    c.roundRect(p.x - br * 0.62, p.y - br * 0.72, br * 0.58, br * 0.32, br * 0.1);
    c.fill();
    c.restore();

    // specular highlight + coloured rim light + thin dark edge
    c.save();
    c.fillStyle = '#ffffff';
    c.globalAlpha = 0.95;
    c.beginPath();
    c.ellipse(p.x - br * 0.4, p.y - br * 0.46, br * 0.26, br * 0.15, -0.65, 0, Math.PI * 2);
    c.fill();
    c.globalAlpha = 0.55;
    c.strokeStyle = pal.secondary;
    c.lineWidth = br * 0.09;
    c.beginPath();
    c.arc(p.x, p.y, br * 0.9, 0.25, 1.2);
    c.stroke();
    c.globalAlpha = 0.5;
    c.strokeStyle = '#05060c';
    c.lineWidth = br * 0.07;
    c.beginPath();
    c.arc(p.x, p.y, br, 0, Math.PI * 2);
    c.stroke();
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

  // ---------- backglass header ----------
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

  /** Dot-matrix display, docked in the header strip. */
  private drawDmd(t: Table, pal: Palette): void {
    const c = this.ctx;
    const { x: hx, y: hy, w: hw, h: hh } = DMD_BOX;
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

  /** Backglass: panel + NET-LINK.EXE score window + DMD + status LEDs + pause button. Header coordinates. */
  private drawBackglass(t: Table, pal: Palette): void {
    const c = this.ctx;
    const g = c.createLinearGradient(0, 0, 0, HEADER);
    g.addColorStop(0, '#121631');
    g.addColorStop(1, '#070916');
    c.fillStyle = g;
    c.fillRect(0, 0, W, HEADER);
    // faint vertical backlight mullions
    c.fillStyle = 'rgba(255,255,255,0.025)';
    for (let x = 0; x < W; x += 6) c.fillRect(x, 0, 0.3, HEADER);
    // glowing bottom trim + dark seam where the glass meets the playfield
    c.fillStyle = '#02030a';
    c.fillRect(0, HEADER - 0.9, W, 0.9);
    c.beginPath();
    c.moveTo(0, HEADER - 1.05);
    c.lineTo(W, HEADER - 1.05);
    this.neon(c, pal.wall, 0.35, 4);
    for (const rx of [1.0, W - 1.0]) this.post(rx, 1.0, 0.5); // rivets

    // --- NET-LINK.EXE score window
    const x = 2, y = 2, w = 75, h = 12.5;
    this.bevel(x, y, w, h, '#c0c0c0', true);
    const tg = c.createLinearGradient(x, 0, x + w, 0);
    tg.addColorStop(0, '#000080');
    tg.addColorStop(1, '#1084d0');
    c.fillStyle = tg;
    c.fillRect(x + 0.5, y + 0.5, w - 1, 2.8);
    this.text('NET-LINK.EXE', x + 1.4, y + 1.95, 1.9, '#ffffff', 'left', false);
    this.text(ZONES[t.zone].name, x + w - 1.4, y + 1.95, 1.6, '#bfe4ff', 'right', false);
    // sunken black LCD body
    const bx = x + 0.9, by = y + 3.6, bw = w - 1.8, bh = h - 4.5;
    this.bevel(bx, by, bw, bh, '#04070a', false);
    this.text('SCORE', 4.6, by + 1.9, 1.5, DIM, 'left', false);
    this.text(String(t.score).padStart(8, '0'), 4.4, by + 5.3, 5, pal.primary, 'left');
    // ball pips
    const ball = Math.max(1, Math.min(3, 4 - t.ballsLeft));
    this.text('BALL', 34, by + 1.9, 1.5, DIM, 'left', false);
    for (let i = 0; i < 3; i++) {
      c.beginPath();
      c.arc(35 + i * 3.3, by + 5.5, 1.1, 0, Math.PI * 2);
      c.fillStyle = i < ball ? pal.secondary : 'rgba(255,255,255,0.12)';
      if (i < ball) {
        c.save();
        c.shadowColor = pal.secondary;
        c.shadowBlur = this.blur(c, 4);
        c.fill();
        c.restore();
      } else c.fill();
    }
    // tilt meter
    this.text('TILT', 46, by + 1.9, 1.5, t.tilt >= NUDGE.warnAt ? '#ff3b5c' : DIM, 'left', false);
    const segs = 10, filled = Math.round(Math.min(1, t.tilt) * segs);
    for (let i = 0; i < segs; i++) {
      c.fillStyle = i < filled ? (i >= 7 ? '#ff3b5c' : '#ffb000') : 'rgba(255,255,255,0.12)';
      c.fillRect(46 + i * 1.75, by + 4.2, 1.35, 2.4);
    }
    // multiplier
    this.text('MULT', bx + bw - 1.2, by + 1.9, 1.5, DIM, 'right', false);
    this.text(`x${t.totalMult}`, bx + bw - 1.2, by + 5.3, 4.2, t.overclock ? '#ffffff' : pal.accent, 'right');

    // --- status LEDs under the pause button
    const led = (label: string, yy: number, on: boolean, color: string) => {
      c.save();
      c.beginPath();
      c.arc(80.2, yy, 0.8, 0, Math.PI * 2);
      c.fillStyle = on ? color : 'rgba(255,255,255,0.14)';
      if (on) {
        c.shadowColor = color;
        c.shadowBlur = this.blur(c, 5);
      }
      c.fill();
      c.restore();
      this.text(label, 81.9, yy + 0.1, 1.6, on ? color : DIM, 'left', false);
    };
    led('LINK', 11, t.zone === 0 ? t.warpLit : t.jackpotLit, pal.accent);
    led('SAVE', 13.9, t.zone === 0 && t.ballSaveUntil - t.clock > 0, '#ffe95c');

    // --- Win95 pause button, top-right corner
    const pb = PAUSE_BTN;
    this.bevel(pb.x, pb.y, pb.w, pb.h, '#c0c0c0', true);
    this.text('[||]', pb.x + pb.w / 2, pb.y + pb.h / 2 + 0.1, 3, '#101018', 'center', false);

    this.drawDmd(t, pal);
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
