/**
 * The Copper Relay's back wall, drawn behind the player-select screen: brick above a wood wainscot, a dim payphone and
 * jukebox on the sides, neon-sign bokeh, scanlines (CSS). The accent colour and the animated motif follow whoever is
 * highlighted: cyan modem-handshake waves for one, amber/magenta radio VU bars for the other.
 *
 * Plain 2D canvas, ~30 fps, only running while the select screen is visible (and paused when the tab is hidden).
 */

import { art, onArtLoad } from './assets';

const hex = (h: string): [number, number, number] => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const mixRgb = (a: [number, number, number], b: [number, number, number], t: number): string =>
  `${Math.round(a[0] + (b[0] - a[0]) * t)},${Math.round(a[1] + (b[1] - a[1]) * t)},${Math.round(a[2] + (b[2] - a[2]) * t)}`;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fixed bokeh lights: position (fractions), size (fraction of width), base colour or -1 = follow the accent. */
const BOKEH = [
  { x: 0.1, y: 0.12, r: 0.13, c: '#ff3b3b', p: 0 }, { x: 0.82, y: 0.08, r: 0.1, c: '#ffb000', p: 1.3 },
  { x: 0.55, y: 0.2, r: 0.07, c: '#39ff6a', p: 2.1 }, { x: 0.92, y: 0.3, r: 0.12, c: '', p: 0.6 },
  { x: 0.05, y: 0.42, r: 0.09, c: '', p: 3.3 }, { x: 0.34, y: 0.06, r: 0.06, c: '#ff3b3b', p: 4.2 },
  { x: 0.7, y: 0.5, r: 0.08, c: '#ffb000', p: 5.1 }, { x: 0.2, y: 0.62, r: 0.1, c: '', p: 2.7 },
];

export class Tavern {
  private ctx: CanvasRenderingContext2D;
  private wall = document.createElement('canvas');
  private w = 0;
  private h = 0;
  private dpr = 1;
  private time = 0;
  private acc = 1;
  private raf = 0;
  private last = 0;
  private running = false;
  private a1 = hex('#19f0ff');
  private a2 = hex('#5b8cff');
  private t1 = this.a1;
  private t2 = this.a2;
  private mix = 0; // 0 = modem waves, 1 = VU bars (eased)
  private mixTo = 0;
  private photo = false; // the art-pack backdrop is drawn (the procedural wall is the fallback)
  private reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    // reduced motion draws one static frame: repaint it when the painted backdrop finishes decoding
    // (the animated loop picks the photo up on its own)
    onArtLoad((name) => { if (name === 'copper-relay-bg' && this.running && this.reduced && !this.photo) this.frame(0); });
  }

  /** Switch the accent colours and the motif (0 or 1); they ease over about a quarter of a second. */
  setAccent(c1: string, c2: string, motif: number): void {
    this.t1 = hex(c1);
    this.t2 = hex(c2);
    this.mixTo = motif;
    if (!this.running || this.reduced) this.frame(0.3);
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.resize();
    this.last = performance.now();
    if (this.reduced) { this.a1 = this.t1; this.a2 = this.t2; this.mix = this.mixTo; this.frame(0); return; }
    const loop = (now: number): void => {
      if (!this.running) return;
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      if (!document.hidden) this.frame(dt);
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  /** Re-measure (the select panel is resized by the renderer on window changes). */
  resize(): void {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    this.w = w; this.h = h; this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.buildWall();
  }

  /** The static wall: bricks, wainscot, payphone and jukebox silhouettes, baked once per size. */
  private buildWall(): void {
    const { w, h, dpr } = this;
    const cv = this.wall;
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    const c = cv.getContext('2d')!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const bg = art('copper-relay-bg');
    this.photo = !!bg;
    if (bg) { // art-pack bar: cover-fit, darkened so the text on top stays readable
      const k = Math.max(w / bg.naturalWidth, h / bg.naturalHeight);
      const bw = bg.naturalWidth * k, bh = bg.naturalHeight * k;
      c.drawImage(bg, (w - bw) / 2, (h - bh) / 2, bw, bh);
      const g = c.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, 'rgba(4,3,8,0.35)');
      g.addColorStop(0.55, 'rgba(4,3,8,0.5)');
      g.addColorStop(1, 'rgba(4,3,8,0.72)');
      c.fillStyle = g;
      c.fillRect(0, 0, w, h);
      return;
    }
    const split = h * 0.64;
    let g = c.createLinearGradient(0, 0, 0, split);
    g.addColorStop(0, '#0b0709');
    g.addColorStop(1, '#170d0c');
    c.fillStyle = g;
    c.fillRect(0, 0, w, split);
    const r = rng(1998);
    const bh = h * 0.027, bw = w * 0.1;
    for (let row = 0, y = 0; y < split; row++, y += bh) {
      const off = row % 2 ? -bw / 2 : 0;
      for (let x = off; x < w; x += bw) {
        const k = r();
        c.fillStyle = `rgb(${24 + k * 16},${12 + k * 7},${11 + k * 6})`;
        c.fillRect(x + 1, y + 1, bw - 2, bh - 2);
      }
    }
    // wood wainscot + chair rail
    g = c.createLinearGradient(0, split, 0, h);
    g.addColorStop(0, '#1d120d');
    g.addColorStop(1, '#070405');
    c.fillStyle = g;
    c.fillRect(0, split, w, h - split);
    c.fillStyle = 'rgba(0,0,0,.55)';
    for (let x = 0; x < w; x += w * 0.16) c.fillRect(x, split, 2, h - split);
    c.fillStyle = '#3a2316';
    c.fillRect(0, split - 3, w, 6);
    c.fillStyle = 'rgba(255,200,140,.25)';
    c.fillRect(0, split - 3, w, 1.2);
    // payphone (left): steel box, coin slot, handset on its hook
    c.save();
    c.globalAlpha = 0.55;
    const px = w * 0.025, py = h * 0.5, pw = w * 0.1, ph = h * 0.12;
    c.fillStyle = '#10131c';
    c.fillRect(px, py, pw, ph);
    c.strokeStyle = '#3a4160';
    c.lineWidth = 1.5;
    c.strokeRect(px, py, pw, ph);
    c.fillStyle = '#05060c';
    c.fillRect(px + pw * 0.2, py + ph * 0.12, pw * 0.6, ph * 0.18);
    c.fillStyle = '#ffb000';
    c.fillRect(px + pw * 0.42, py + ph * 0.5, pw * 0.16, ph * 0.05);
    c.strokeStyle = '#3a4160';
    c.lineWidth = 3;
    c.beginPath();
    c.arc(px + pw * 0.5, py + ph * 0.72, pw * 0.34, 0.15 * Math.PI, 0.85 * Math.PI);
    c.stroke();
    c.restore();
    // jukebox (right): arched top, glowing bands
    c.save();
    c.globalAlpha = 0.5;
    const jx = w * 0.86, jw = w * 0.12, jy = h * 0.46, jh = h * 0.2;
    c.fillStyle = '#17090b';
    c.beginPath();
    c.moveTo(jx, jy + jh);
    c.lineTo(jx, jy + jw / 2);
    c.arc(jx + jw / 2, jy + jw / 2, jw / 2, Math.PI, 0);
    c.lineTo(jx + jw, jy + jh);
    c.closePath();
    c.fill();
    ['#ff3b3b', '#ffb000', '#39ff6a', '#19f0ff'].forEach((col, i) => {
      c.strokeStyle = col;
      c.lineWidth = 2;
      c.globalAlpha = 0.35;
      c.beginPath();
      c.arc(jx + jw / 2, jy + jw / 2, jw / 2 - 3 - i * 4, Math.PI, 0);
      c.stroke();
    });
    c.restore();
  }

  private frame(dt: number): void {
    this.acc += dt;
    if (this.acc < 1 / 30 && dt > 0) return;
    this.acc = 0;
    this.resize(); // the panel follows window resizes
    if (!this.photo && art('copper-relay-bg')) this.buildWall(); // the photo finished loading
    const { w, h, dpr } = this;
    if (!w) return;
    this.time += dt;
    const k = 1 - Math.exp(-dt * 9);
    for (let i = 0; i < 3; i++) {
      this.a1[i] += (this.t1[i] - this.a1[i]) * k;
      this.a2[i] += (this.t2[i] - this.a2[i]) * k;
    }
    this.mix += (this.mixTo - this.mix) * k;
    const c = this.ctx;
    const col1 = mixRgb(this.a1, this.a1, 0), col2 = mixRgb(this.a2, this.a2, 0);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;
    c.drawImage(this.wall, 0, 0, w, h);

    // neon-sign bokeh: soft discs that breathe and flicker
    c.globalCompositeOperation = 'lighter';
    for (const b of BOKEH) {
      const rgb = b.c ? mixRgb(hex(b.c), hex(b.c), 0) : (b.p > 3 ? col2 : col1);
      const fl = 0.7 + 0.3 * Math.sin(this.time * 1.7 + b.p) + (Math.sin(this.time * 23 + b.p * 5) > 0.97 ? -0.35 : 0);
      const rad = b.r * w * (1 + 0.04 * Math.sin(this.time * 0.9 + b.p));
      const x = b.x * w + Math.sin(this.time * 0.15 + b.p) * 3, y = b.y * h;
      const g = c.createRadialGradient(x, y, 0, x, y, rad);
      const q = this.photo ? 0.55 : 1; // the photo has its own lights: keep the bokeh as a tint
      g.addColorStop(0, `rgba(${rgb},${0.22 * fl * q})`);
      g.addColorStop(0.7, `rgba(${rgb},${0.07 * fl * q})`);
      g.addColorStop(1, `rgba(${rgb},0)`);
      c.fillStyle = g;
      c.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    // a neon OPEN sign, a little sick (the photo already has its own sign)
    if (!this.photo) {
      c.font = `bold ${w * 0.075}px "Courier New", monospace`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      const on = Math.sin(this.time * 31) > -0.92 ? 1 : 0.2;
      for (const [dx, a] of [[0, 0.16], [1.5, 0.1], [-1.5, 0.1]] as const) {
        c.fillStyle = `rgba(255,59,59,${a * on})`;
        c.fillText('OPEN', w * 0.78 + dx, h * 0.205);
      }
    }

    // accent wash behind the hero
    const wx = w * 0.7, wy = h * 0.2, wr = w * 0.75;
    const g = c.createRadialGradient(wx, wy, 0, wx, wy, wr);
    g.addColorStop(0, `rgba(${col1},0.22)`);
    g.addColorStop(1, `rgba(${col1},0)`);
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);

    // motif A: modem handshake, three sine carriers pulsing in bursts
    const ma = 1 - this.mix, mb = this.mix;
    if (ma > 0.02) {
      c.lineWidth = 1.6;
      for (let i = 0; i < 3; i++) {
        const y0 = h * (0.72 + i * 0.045);
        c.strokeStyle = `rgba(${i === 1 ? col2 : col1},${(0.3 - i * 0.05) * ma})`;
        c.beginPath();
        for (let x = 0; x <= w; x += 4) {
          const env = 0.35 + 0.65 * Math.max(0, Math.sin(x * 0.012 - this.time * (1.2 + i * 0.3)));
          const y = y0 + Math.sin(x * (0.05 + i * 0.02) + this.time * (5 + i * 2)) * 7 * env;
          if (x) c.lineTo(x, y); else c.moveTo(x, y);
        }
        c.stroke();
      }
    }
    // motif B: radio VU bars, segmented amber -> magenta
    if (mb > 0.02) {
      const n = 22, bw = w / n, seg = h * 0.016;
      for (let i = 0; i < n; i++) {
        const lvl = 0.5 + 0.5 * Math.sin(this.time * (2.4 + (i % 5) * 0.7) + i * 1.9) * Math.sin(this.time * 1.3 + i * 0.4);
        const segs = Math.round(2 + lvl * 9);
        for (let s = 0; s < segs; s++) {
          const hot = s / 11;
          c.fillStyle = `rgba(${mixRgb(this.a2, this.a1, hot)},${(0.1 + 0.2 * hot) * mb + 0.04 * mb})`;
          c.fillRect(i * bw + 2, h * 0.9 - s * (seg + 2), bw - 4, seg);
        }
      }
    }
    c.globalCompositeOperation = 'source-over';
  }
}
