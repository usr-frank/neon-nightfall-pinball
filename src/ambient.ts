import { HEADER, W, ZONES, type Palette } from './constants';
import { daylight, hexCss, type Daylight } from './render/daylight';

/** Deterministic PRNG so the city is the same on every resize. */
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

/** Same horizon as the skyline printed on the playfield, so the city reads as one place behind the cabinet. */
const HORIZON = 86;

/**
 * Hor+ ambient surround. The playfield keeps its fixed 9:16 shape on every screen (gameplay never changes with the
 * aspect ratio), but the letterbox space around it on wide or tall screens is filled with the city the table sits in:
 * skyline, street-level haze, a wet grid street, rain, and light spilling from the machine. It is a separate canvas
 * behind the game canvas, drawn at CSS resolution and at most 30 times a second.
 */
/** What the surround needs from the game: the Table itself (Canvas path) or a view of the RenderSnapshot (Pixi path). */
export interface AmbientState {
  readonly zone: number;
  readonly bumpers: readonly { readonly flash: number; readonly color: string }[];
  readonly overclock: boolean;
  readonly giDip: number;
}

export class Ambient {
  private ctx: CanvasRenderingContext2D;
  private base = document.createElement('canvas');
  private key = '';
  private acc = 1;
  private empty = false;
  private drops: { x: number; y: number; v: number; l: number }[] = [];
  private spill = 0;
  private time = 0;
  /** Sky line (CSS px) and the reused night -> morning sky; the sky is drawn live under the baked city. */
  private hy = 0;
  private day: Daylight = { dawn: 0, top: 0, hor: 0, sun: 0, sunI: 0 };
  /** Set by the frame governor: skip the animated layers when the device is struggling. */
  lite = false;

  constructor(private canvas: HTMLCanvasElement, private game: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  /** `dawn` 0 = night .. 1 = morning (RenderSnapshot.sky.dawn). */
  draw(t: AmbientState, dt: number, dawn = 0): void {
    const stage = this.canvas.parentElement!;
    const w = stage.clientWidth, h = stage.clientHeight;
    const tw = this.game.clientWidth, th = this.game.clientHeight;
    const key = `${w}x${h}:${tw}x${th}:${t.zone}`;
    if (key !== this.key) {
      this.key = key;
      this.build(w, h, tw, th, t.zone);
      this.acc = 1;
    }
    if (this.empty) return;

    this.time += dt;
    // room light follows the machine: bumper flashes, overclock, and the GI brown-out
    let flash = 0;
    let col = ZONES[t.zone].palette.primary;
    for (const b of t.bumpers) if (b.flash > flash) { flash = b.flash; col = b.color; }
    const target = Math.min(1, 0.15 + flash * 0.55 + (t.overclock ? 0.25 : 0)) * (1 - 0.6 * t.giDip);
    this.spill += (target - this.spill) * (1 - Math.exp(-dt * 10));

    this.acc += dt;
    if (this.acc < 1 / 30 && dt > 0) return;
    const step = this.acc;
    this.acc = 0;

    const c = this.ctx;
    c.setTransform(1, 0, 0, 1, 0, 0);
    const tx = (w - tw) / 2, ty = (h - th) / 2;
    const u = tw / W;
    // the sky: night, fading to the dawn sky with the sun rising behind the towers, then the baked city on top
    const hy = this.hy, pal0 = ZONES[t.zone].palette, d = daylight(dawn, this.day);
    let sg = c.createLinearGradient(0, 0, 0, hy);
    sg.addColorStop(0, '#020208');
    sg.addColorStop(1, pal0.bg);
    c.fillStyle = sg;
    c.fillRect(0, 0, w, hy);
    if (d.dawn > 0.003) {
      c.globalAlpha = Math.min(1, d.dawn * 2);
      sg = c.createLinearGradient(0, 0, 0, hy);
      sg.addColorStop(0, hexCss(d.top));
      sg.addColorStop(1, hexCss(d.hor));
      c.fillStyle = sg;
      c.fillRect(0, 0, w, hy);
      if (d.sunI > 0.01) { // the sun comes up beside the cabinet (left), a glow first, then the disc
        const sx = Math.max(tx * 0.45, 10 * u), sy = hy - (6 + 46 * d.dawn) * u, r = 26 * u;
        const rg = c.createRadialGradient(sx, sy, 0, sx, sy, r);
        const sun = hexCss(d.sun);
        rg.addColorStop(0, sun);
        rg.addColorStop(0.12, sun);
        rg.addColorStop(0.14, 'rgba(255,200,150,0.55)');
        rg.addColorStop(1, 'rgba(255,170,120,0)');
        c.globalAlpha = d.sunI;
        c.fillStyle = rg;
        c.fillRect(sx - r, sy - r, 2 * r, 2 * r);
      }
      c.globalAlpha = 1;
    }
    c.drawImage(this.base, 0, 0);
    if (d.dawn > 0.003) { // daylight on the city and the street
      c.globalCompositeOperation = 'screen';
      c.globalAlpha = 0.16 * d.dawn;
      const wg = c.createLinearGradient(0, hy - 60 * u, 0, hy);
      wg.addColorStop(0, 'rgba(0,0,0,0)');
      wg.addColorStop(1, hexCss(d.hor));
      c.fillStyle = wg;
      c.fillRect(0, hy - 60 * u, w, 60 * u);
      c.fillStyle = hexCss(d.hor);
      c.fillRect(0, hy, w, h - hy);
      c.globalCompositeOperation = 'source-over';
      c.globalAlpha = 1;
    }

    // light spilling out of the cabinet onto the surroundings
    const reach = 26 * u;
    c.globalCompositeOperation = 'lighter';
    c.globalAlpha = 0.35 * this.spill;
    if (tx > 1) {
      let g = c.createLinearGradient(tx, 0, tx - reach, 0);
      g.addColorStop(0, col);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g;
      c.fillRect(Math.max(0, tx - reach), ty, Math.min(reach, tx), th);
      g = c.createLinearGradient(tx + tw, 0, tx + tw + reach, 0);
      g.addColorStop(0, col);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g;
      c.fillRect(tx + tw, ty, Math.min(reach, tx), th);
    }
    c.globalCompositeOperation = 'source-over';
    c.globalAlpha = 1;

    if (this.lite) return;
    // rain over the city (the cabinet itself is covered by the game canvas)
    const pal = ZONES[t.zone].palette;
    c.strokeStyle = pal.rain;
    c.lineWidth = Math.max(1, 0.18 * u);
    c.beginPath();
    const rain = Math.round(this.drops.length * (1 - Math.min(1, dawn * 1.25))); // the rain stops by morning
    for (let i = 0; i < rain; i++) {
      const d = this.drops[i];
      d.y += d.v * u * step;
      d.x -= d.v * 0.08 * u * step;
      if (d.y > h) { d.y = -d.l * u; d.x = Math.random() * (w + 40); }
      c.moveTo(d.x, d.y);
      c.lineTo(d.x + d.l * 0.08 * u, d.y - d.l * u);
    }
    c.stroke();
  }

  private build(w: number, h: number, tw: number, th: number, zone: number): void {
    this.canvas.width = w;
    this.canvas.height = h;
    this.base.width = w;
    this.base.height = h;
    const tx = (w - tw) / 2, ty = (h - th) / 2;
    this.empty = tx < 6 && ty < 6;
    const c = this.base.getContext('2d')!;
    const pal = ZONES[zone].palette;
    c.fillStyle = pal.bg;
    c.fillRect(0, 0, w, h);
    if (this.empty) {
      this.ctx.drawImage(this.base, 0, 0);
      return;
    }
    const u = tw / W;
    const hy = ty + (HEADER + HORIZON) * u;
    this.hy = hy;
    // the sky stays transparent here: draw() paints it live (night -> morning) under this layer
    c.clearRect(0, 0, w, hy);
    let g: CanvasGradient;

    // two layers of towers, mirrored about the cabinet so both sides stay in step
    this.towers(c, pal, zone, tx, tw, hy, u, 0.55, 2 + zone);
    // atmospheric haze between the layers: it is what gives the city its depth and scale
    g = c.createLinearGradient(0, hy - 40 * u, 0, hy + 4 * u);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, zone === 0 ? 'rgba(255,43,214,0.22)' : 'rgba(182,255,0,0.14)');
    c.fillStyle = g;
    c.fillRect(0, hy - 40 * u, w, 44 * u);
    this.towers(c, pal, zone, tx, tw, hy, u, 1, 11 + zone);

    // wet street: dark floor with a perspective grid running away from the machine
    g = c.createLinearGradient(0, hy, 0, h);
    g.addColorStop(0, '#0b0d1c');
    g.addColorStop(1, '#010103');
    c.fillStyle = g;
    c.fillRect(0, hy, w, h - hy);
    c.strokeStyle = pal.grid;
    c.lineWidth = 1;
    const cx = w / 2;
    for (let i = 1; i < 14; i++) {
      const y = hy + (h - hy) * Math.pow(i / 14, 1.8);
      c.globalAlpha = 0.04 + 0.12 * (i / 14);
      c.beginPath();
      c.moveTo(0, y);
      c.lineTo(w, y);
      c.stroke();
    }
    for (let i = -24; i <= 24; i++) {
      c.globalAlpha = 0.08;
      c.beginPath();
      c.moveTo(cx + i * 6 * u, hy);
      c.lineTo(cx + i * 40 * u, h);
      c.stroke();
    }
    c.globalAlpha = 1;
    // reflection of the horizon glow on the wet street
    g = c.createLinearGradient(0, hy, 0, hy + 30 * u);
    g.addColorStop(0, zone === 0 ? 'rgba(25,240,255,0.14)' : 'rgba(57,255,106,0.1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = g;
    c.fillRect(0, hy, w, 30 * u);

    // the cabinet's own shadow on its surroundings, so the table reads as a physical object in the scene
    for (const [x0, dir] of [[tx, -1], [tx + tw, 1]] as const) {
      g = c.createLinearGradient(x0, 0, x0 + dir * 7 * u, 0);
      g.addColorStop(0, 'rgba(0,0,0,0.85)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.fillStyle = g;
      c.fillRect(dir < 0 ? x0 - 7 * u : x0, 0, 7 * u, h);
    }
    if (ty > 2) {
      c.fillStyle = 'rgba(0,0,0,0.6)';
      c.fillRect(tx, 0, tw, ty);
      c.fillRect(tx, ty + th, tw, h - ty - th);
    }

    this.drops = [];
    const n = Math.min(160, Math.round((w * h - tw * th) / 2600));
    for (let i = 0; i < n; i++) this.drops.push({ x: Math.random() * (w + 40), y: Math.random() * h, v: 90 + Math.random() * 120, l: 4 + Math.random() * 8 });
    this.ctx.drawImage(this.base, 0, 0);
  }

  private towers(
    c: CanvasRenderingContext2D, pal: Palette, zone: number, tx: number, tw: number,
    hy: number, u: number, near: number, seed: number,
  ): void {
    const lights = zone === 0 ? [pal.accent, pal.secondary, '#ffd36b', pal.primary] : ['#39ff6a', '#ff9d00', '#b6ff00'];
    const side = Math.max(tx, 0);
    for (const dir of [-1, 1]) {
      const r = rng(seed * 97);
      let d = near < 1 ? -2 * u : 1 * u; // distance from the cabinet edge
      while (d < side + 8 * u) {
        const bw = (3 + r() * 6) * u * (near < 1 ? 1.3 : 1);
        const bh = (near < 1 ? 18 + r() * 34 : 6 + r() * 22) * u;
        const x = dir < 0 ? tx - d - bw : tx + tw + d;
        const top = hy - bh;
        const body = c.createLinearGradient(0, top, 0, hy);
        body.addColorStop(0, near < 1 ? '#0b0e20' : '#12162e');
        body.addColorStop(1, '#04050c');
        c.fillStyle = body;
        c.globalAlpha = near < 1 ? 0.8 : 1;
        c.fillRect(x, top, bw, bh);
        c.fillStyle = pal.grid;
        c.globalAlpha = near < 1 ? 0.2 : 0.45;
        c.fillRect(x, top, bw, Math.max(1, 0.22 * u));
        const gap = (near < 1 ? 1.6 : 1.3) * u;
        for (let wy = top + gap; wy < hy - gap * 0.6; wy += gap) {
          for (let wx = x + 0.7 * u; wx < x + bw - 0.6 * u; wx += 1.1 * u) {
            if (r() < (near < 1 ? 0.2 : 0.32)) {
              c.fillStyle = lights[Math.floor(r() * lights.length)];
              c.globalAlpha = (0.25 + r() * 0.4) * (near < 1 ? 0.6 : 1);
              c.fillRect(wx, wy, Math.max(1, 0.5 * u), Math.max(1, 0.5 * u));
            }
          }
        }
        if (r() < 0.25) { // antenna with a red aircraft-warning light
          c.globalAlpha = 0.6;
          c.fillStyle = pal.grid;
          c.fillRect(x + bw / 2 - 0.1 * u, top - 3 * u, Math.max(1, 0.2 * u), 3 * u);
          c.fillStyle = '#ff3355';
          c.fillRect(x + bw / 2 - 0.3 * u, top - 3.4 * u, Math.max(1, 0.6 * u), Math.max(1, 0.6 * u));
        }
        c.globalAlpha = 1;
        d += bw + (0.3 + r() * 1.2) * u;
      }
    }
  }
}
