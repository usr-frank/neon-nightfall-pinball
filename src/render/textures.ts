/**
 * Procedural texture baker for the PixiJS renderer: every surface is painted once, at startup, on an offscreen
 * 2D canvas and uploaded as a Pixi `Texture` (`Texture.from({ resource: canvas })`). No image files.
 *
 * Usage (PixiJS v8 only, after `await app.init()`):
 *   const tex = bakeTextures({ pxPerUnit });       // ~10-40 ms desktop, budget < 150 ms on a phone
 *   new Sprite(tex.playfieldBase)                   // sized to the table: width = 90, height = 160 (world units)
 *   const glow = new Sprite(tex.glowSprite); glow.tint = bumper.color; glow.blendMode = 'add';
 *   ...
 *   destroyTextures();                              // on renderer destroy: frees GPU + canvas memory
 *
 * Sprite sizes: every texture is baked at a known pixel size; `meta` says how many world units each covers, so the
 * renderer can do `sprite.setSize(meta.ballSpan)` instead of guessing. Tintable sprites (glow, spark) are white.
 * The bumper cap is untinted metal with a white-hot core; colour it by adding the tinted glow on top.
 */
import { Texture } from 'pixi.js';
import { H, PHYS, W, BUMPER, type Palette } from '../constants';
import { drawTraces } from '../art';
import { visualConfig } from './visualConfig';

export interface BakedTextures {
  /** Dark brushed obsidian/carbon metal, hex grid, faint PCB traces, darkened edges. Covers W x H world units. */
  readonly playfieldBase: Texture;
  /** Chrome pinball: dark steel edge, cyan / magenta rim reflections, white specular core. */
  readonly chromeBall: Texture;
  /** Soft white radial glow (tint + additive blend at runtime). */
  readonly glowSprite: Texture;
  /** Elongated bright streak / diamond for collision sparks (points along +x; rotate to the spark direction). */
  readonly sparkParticle: Texture;
  /** Pop-bumper cap: metal ring with a glass core, unlit and lit. */
  readonly bumperCap: { readonly unlit: Texture; readonly lit: Texture };
  /** Trail ribbon segment: white, full along x, soft falloff across y (stretch + rotate between trail points). */
  readonly ribbon: Texture;
  /** Thin white ring with a soft edge (shockwaves; scale it up and fade it out). */
  readonly shockRing: Texture;
  /** Black edge vignette, transparent centre (stretch over the table). */
  readonly vignette: Texture;
  readonly meta: {
    /** Playfield texture density (px per world unit). */
    readonly pxPerUnit: number;
    /** World units the ball texture spans edge to edge (the ball diameter plus a 1 px antialias margin). */
    readonly ballSpan: number;
    /** World units the bumper cap texture spans (bumper diameter + margin). */
    readonly bumperSpan: number;
    /** Wall-clock time the bake took (ms). */
    readonly bakeMs: number;
  };
}

export interface BakeOptions {
  /**
   * Playfield density in px per world unit. Default: the on-screen density (CSS px per unit x DPR, DPR capped by
   * `visualConfig.bloom.maxDpr`), clamped to [4, 9]; 5 in `lowPowerMode`. 9 px/unit = 810 x 1440.
   */
  pxPerUnit?: number;
  /** Palette for the trace / hex tint (defaults to zone 0). The base is neutral so it suits both zones. */
  palette?: Palette;
}

let baked: BakedTextures | null = null;
let bakedPal: Palette | null = null;
const canvases: HTMLCanvasElement[] = [];

/** Deterministic PRNG: the playfield looks the same on every device and reload. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(w));
  cv.height = Math.max(1, Math.round(h));
  const c = cv.getContext('2d');
  if (!c) throw new Error('2D canvas unavailable for texture baking');
  canvases.push(cv);
  return [cv, c];
}

function upload(cv: HTMLCanvasElement, label: string, mipmaps: boolean): Texture {
  return Texture.from({ resource: cv, label, autoGenerateMipmaps: mipmaps, scaleMode: 'linear' }, true);
}

/**
 * Playfield density (px per world unit) for a stage of cssW x cssH CSS px: on-screen density x DPR, clamped
 * 4..9 (5 in low-power mode). Without a size it measures `#stage`.
 */
export function playfieldDensity(cssW?: number, cssH?: number): number {
  if (visualConfig.lowPowerMode) return 5;
  if (typeof window === 'undefined') return 8;
  const stage = document.getElementById('stage');
  const w = cssW || stage?.clientWidth || window.innerWidth;
  const h = cssH || stage?.clientHeight || window.innerHeight;
  const perUnit = Math.min(w / W, h / (H + 27)); // the table + backglass header fit the stage
  const dpr = Math.min(window.devicePixelRatio || 1, visualConfig.bloom.maxDpr);
  return Math.min(9, Math.max(4, Math.round(perUnit * dpr * 2) / 2));
}

// ---------------------------------------------------------------------------------------------------------------
// playfieldBase
// ---------------------------------------------------------------------------------------------------------------

function bakePlayfield(ppu: number, pal: Palette): HTMLCanvasElement {
  const [cv, c] = canvas(W * ppu, H * ppu);
  const w = cv.width, h = cv.height;
  const r = rng(0xc0ffee);

  // 1. obsidian base: neutral near-black with a faint cool lift toward the backglass end. Colour on the table
  //    comes from light (lamps, pools, the clear-coat shader), not from the paint.
  const base = c.createLinearGradient(0, 0, 0, h);
  base.addColorStop(0, '#16181f');
  base.addColorStop(0.5, '#0f1116');
  base.addColorStop(1, '#0a0b0f');
  c.fillStyle = base;
  c.fillRect(0, 0, w, h);

  // 2. brushed metal: a small noise tile stretched 10x horizontally, repeated (one ImageData pass on 128 x 128 px)
  const [tile, tc] = canvas(128, 128);
  const img = tc.createImageData(128, 128);
  for (let y = 0; y < 128; y++) {
    const row = r() * 18; // per-row bias gives the long brushed grain
    for (let x = 0; x < 128; x++) {
      const v = Math.min(255, row + r() * 26);
      const i = (y * 128 + x) * 4;
      img.data[i] = v * 0.94; img.data[i + 1] = v * 0.96; img.data[i + 2] = v; img.data[i + 3] = 255; // neutral steel
    }
  }
  tc.putImageData(img, 0, 0);
  const [brush, bc] = canvas(1280, 128);
  bc.imageSmoothingEnabled = true;
  bc.drawImage(tile, 0, 0, 1280, 128);
  c.save();
  c.globalCompositeOperation = 'lighter';
  c.globalAlpha = 0.17;
  const pat = c.createPattern(brush, 'repeat');
  if (pat) { // native scale: no resampling of a full-screen pattern
    c.fillStyle = pat;
    c.fillRect(0, 0, w, h);
  }
  c.restore();

  // 3. carbon weave: faint diagonal twill, barely there, just breaks up flat areas
  c.save();
  c.globalAlpha = 0.05;
  c.strokeStyle = '#8fa6c8';
  c.lineWidth = Math.max(1, ppu * 0.12);
  c.beginPath();
  const step = ppu * 1.6;
  for (let x = -h; x < w; x += step) { c.moveTo(x, 0); c.lineTo(x + h, h); }
  c.stroke();
  c.restore();

  // world-unit drawing from here on
  c.save();
  c.scale(ppu, ppu);

  // 4. hexagonal grid: one period baked into a small tile and repeated as a pattern (stroking ~700 hexes directly
  //    cost ~65 ms on a throttled phone-class CPU), then faded towards the flippers so the lower playfield stays readable.
  //    The tile is a whole number of pixels at TILE_PPU, so the real cell size (hx, hy) comes from it.
  const hr = 2.3; // hex circumradius, world units
  const TILE_PPU = ppu; // baked at the final density: the pattern then repeats without any resampling
  const tw = Math.round(hr * Math.sqrt(3) * TILE_PPU), th = 2 * Math.round(hr * 1.5 * TILE_PPU);
  const hx = tw / TILE_PPU, hy = th / TILE_PPU / 2;
  const sxr = hx / (hr * Math.sqrt(3)), syr = hy / (hr * 1.5); // tiny stretch from rounding to whole pixels
  const [hexTile, hc] = canvas(tw, th);
  hc.scale(TILE_PPU, TILE_PPU);
  hc.lineWidth = 0.09;
  hc.strokeStyle = '#8c96aa';
  hc.beginPath();
  for (let row = -1; row <= 2; row++) {
    for (let col = -1; col <= 1; col++) {
      const x = col * hx + (row % 2 ? hx / 2 : 0), y = row * hy;
      for (let k = 0; k < 6; k++) {
        const a = Math.PI / 6 + (k * Math.PI) / 3;
        const px = x + hr * sxr * Math.cos(a), py = y + hr * syr * Math.sin(a);
        if (k) hc.lineTo(px, py); else hc.moveTo(px, py);
      }
      hc.closePath();
    }
  }
  hc.stroke();
  c.restore();
  const hexPat = c.createPattern(hexTile, 'repeat');
  if (hexPat) { // faded in 12 bands (0.16 at the top -> 0.04 at the drain): steps of 0.01 alpha on a faint line are invisible
    c.save();
    c.fillStyle = hexPat;
    const bands = 12;
    for (let i = 0; i < bands; i++) {
      const y0 = Math.round((i * h) / bands), y1 = Math.round(((i + 1) * h) / bands);
      const k = (i + 0.5) / bands;
      c.globalAlpha = 0.7 * (k < 0.65 ? 0.16 - (0.06 * k) / 0.65 : 0.1 - (0.06 * (k - 0.65)) / 0.35);
      c.fillRect(0, y0, w, y1 - y0);
    }
    c.restore();
  }
  c.save();
  c.scale(ppu, ppu);
  // a few hex cells "lit" from below, like a lightboard behind the clearcoat
  for (let i = 0; i < 26; i++) {
    const row = Math.floor(r() * (H / hy)), col = Math.floor(r() * (W / hx));
    const x = col * hx + (row % 2 ? hx / 2 : 0), y = row * hy;
    c.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = Math.PI / 6 + (k * Math.PI) / 3;
      c.lineTo(x + hr * sxr * 0.92 * Math.cos(a), y + hr * syr * 0.92 * Math.sin(a));
    }
    c.closePath();
    c.fillStyle = i % 3 ? 'rgba(25,240,255,0.035)' : 'rgba(255,43,214,0.03)';
    c.fill();
  }

  // 5. PCB traces: the same seeded layout as the Canvas renderer's printed art, in a muted steel tone
  c.globalAlpha = 0.6;
  drawTraces(c, { ...pal, grid: '#7d8494' }, 0);
  c.globalAlpha = 1;

  // 6. general illumination: soft pools where the lamps under the plastics light the lacquer (same spots as the
  //    Canvas surface, scaled by visualConfig.lighting.gi)
  c.globalCompositeOperation = 'lighter';
  const gi = visualConfig.lighting.gi;
  const pool = (x: number, y: number, rad: number, col: string, a: number): void => {
    const g = c.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, col);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    c.globalAlpha = Math.min(1, a * gi);
    c.fillStyle = g;
    c.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  };
  pool(40, 40, 46, '#c8d6ff', 0.05); // key light from the backglass end
  pool(40, 46, 38, pal.violet, 0.07);
  pool(40, 80, 24, pal.primary, 0.08);
  pool(14, 112, 22, pal.secondary, 0.08);
  pool(66, 112, 22, pal.secondary, 0.08);
  pool(40, 138, 28, pal.primary, 0.07);
  c.globalAlpha = 1;
  c.globalCompositeOperation = 'source-over';

  c.restore();

  // 7. edge vignette (screen-space-ish, on the texture): shade the rails a little so the neon in the middle pops
  const vk = visualConfig.lighting.vignette;
  const v = c.createRadialGradient(w / 2, h * 0.52, Math.min(w, h) * 0.3, w / 2, h * 0.52, Math.max(w, h) * 0.66);
  v.addColorStop(0, 'rgba(0,0,0,0)');
  v.addColorStop(0.7, `rgba(0,0,0,${0.35 * vk})`);
  v.addColorStop(1, `rgba(0,0,0,${0.78 * vk})`);
  c.fillStyle = v;
  c.fillRect(0, 0, w, h);
  const side = c.createLinearGradient(0, 0, w, 0);
  side.addColorStop(0, `rgba(0,0,0,${0.45 * vk})`);
  side.addColorStop(0.08, 'rgba(0,0,0,0)');
  side.addColorStop(0.92, 'rgba(0,0,0,0)');
  side.addColorStop(1, `rgba(0,0,0,${0.45 * vk})`);
  c.fillStyle = side;
  c.fillRect(0, 0, w, h);
  return cv;
}

// ---------------------------------------------------------------------------------------------------------------
// chromeBall
// ---------------------------------------------------------------------------------------------------------------

const BALL_PX = 128;

function bakeBall(): HTMLCanvasElement {
  const [cv, c] = canvas(BALL_PX, BALL_PX);
  const R = BALL_PX / 2 - 1; // 1 px antialias margin
  const cx = BALL_PX / 2, cy = BALL_PX / 2;
  const disc = (): void => { c.beginPath(); c.arc(cx, cy, R, 0, Math.PI * 2); };

  // body: bright silver sky reflection on top, dark ground below, a crisp horizon (classic chrome read)
  disc();
  const body = c.createLinearGradient(0, cy - R, 0, cy + R);
  body.addColorStop(0, '#f4f9ff');
  body.addColorStop(0.36, '#aebdd6');
  body.addColorStop(0.5, '#5d6b86');
  body.addColorStop(0.53, '#1a2132');
  body.addColorStop(0.75, '#2d3a52');
  body.addColorStop(1, '#0d111b');
  c.fillStyle = body;
  c.fill();

  c.save();
  disc();
  c.clip();
  // cyan rim reflection (lower left) and magenta (upper right), offset so they never meet
  const cyan = c.createRadialGradient(cx - R * 0.72, cy + R * 0.72, 0, cx - R * 0.72, cy + R * 0.72, R * 0.8);
  cyan.addColorStop(0, 'rgba(25,240,255,0.85)');
  cyan.addColorStop(0.4, 'rgba(25,240,255,0.28)');
  cyan.addColorStop(1, 'rgba(25,240,255,0)');
  c.globalCompositeOperation = 'lighter';
  c.fillStyle = cyan;
  c.fillRect(0, 0, BALL_PX, BALL_PX);
  const mag = c.createRadialGradient(cx + R * 0.7, cy - R * 0.35, 0, cx + R * 0.7, cy - R * 0.35, R * 0.7);
  mag.addColorStop(0, 'rgba(255,43,214,0.75)');
  mag.addColorStop(0.5, 'rgba(255,43,214,0.22)');
  mag.addColorStop(1, 'rgba(255,43,214,0)');
  c.fillStyle = mag;
  c.fillRect(0, 0, BALL_PX, BALL_PX);
  c.globalCompositeOperation = 'source-over';
  // horizon line glint
  c.fillStyle = 'rgba(255,255,255,0.35)';
  c.fillRect(cx - R, cy - R * 0.02, R * 2, R * 0.05);
  // dark steel edge: Fresnel darkening into a hard rim
  const edge = c.createRadialGradient(cx, cy, R * 0.62, cx, cy, R);
  edge.addColorStop(0, 'rgba(0,0,0,0)');
  edge.addColorStop(0.82, 'rgba(4,6,12,0.25)');
  edge.addColorStop(1, 'rgba(4,6,12,0.95)');
  c.fillStyle = edge;
  c.fillRect(0, 0, BALL_PX, BALL_PX);
  c.restore();

  // thin bright outer ring so the ball separates from dark AND neon backgrounds
  disc();
  c.lineWidth = 2;
  c.strokeStyle = 'rgba(210,230,255,0.55)';
  c.stroke();
  c.beginPath();
  c.arc(cx, cy, R - 2, 0, Math.PI * 2);
  c.lineWidth = 2;
  c.strokeStyle = 'rgba(0,0,0,0.6)';
  c.stroke();

  // specular: soft bloom + sharp white core, upper left
  const sx = cx - R * 0.34, sy = cy - R * 0.4;
  const spec = c.createRadialGradient(sx, sy, 0, sx, sy, R * 0.42);
  spec.addColorStop(0, 'rgba(255,255,255,1)');
  spec.addColorStop(0.25, 'rgba(255,255,255,0.85)');
  spec.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = spec;
  c.beginPath();
  c.arc(sx, sy, R * 0.42, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = '#ffffff';
  c.beginPath();
  c.ellipse(sx, sy, R * 0.15, R * 0.1, -0.7, 0, Math.PI * 2);
  c.fill();
  return cv;
}

// ---------------------------------------------------------------------------------------------------------------
// glowSprite / sparkParticle
// ---------------------------------------------------------------------------------------------------------------

const GLOW_PX = 128;

function bakeGlow(): HTMLCanvasElement {
  const [cv, c] = canvas(GLOW_PX, GLOW_PX);
  const m = GLOW_PX / 2;
  // multi-stop falloff approximating a gaussian + a long faint tail (reads as light, not as a disc)
  const g = c.createRadialGradient(m, m, 0, m, m, m);
  const stops: [number, number][] = [[0, 1], [0.08, 0.86], [0.2, 0.55], [0.35, 0.28], [0.5, 0.13], [0.68, 0.05], [0.85, 0.015], [1, 0]];
  for (const [o, a] of stops) g.addColorStop(o, `rgba(255,255,255,${a})`);
  c.fillStyle = g;
  c.fillRect(0, 0, GLOW_PX, GLOW_PX);
  return cv;
}

const SPARK_W = 64, SPARK_H = 16;

function bakeSpark(): HTMLCanvasElement {
  const [cv, c] = canvas(SPARK_W, SPARK_H);
  const my = SPARK_H / 2;
  // soft halo streak
  const halo = c.createLinearGradient(0, 0, SPARK_W, 0);
  halo.addColorStop(0, 'rgba(255,255,255,0)');
  halo.addColorStop(0.55, 'rgba(255,255,255,0.35)');
  halo.addColorStop(0.8, 'rgba(255,255,255,0.6)');
  halo.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = halo;
  c.beginPath();
  c.moveTo(0, my);
  c.lineTo(SPARK_W * 0.78, 1);
  c.lineTo(SPARK_W, my);
  c.lineTo(SPARK_W * 0.78, SPARK_H - 1);
  c.closePath();
  c.fill();
  // white-hot diamond core, brightest near the head
  const core = c.createLinearGradient(SPARK_W * 0.2, 0, SPARK_W, 0);
  core.addColorStop(0, 'rgba(255,255,255,0)');
  core.addColorStop(0.7, 'rgba(255,255,255,1)');
  core.addColorStop(1, 'rgba(255,255,255,0.6)');
  c.fillStyle = core;
  c.beginPath();
  c.moveTo(SPARK_W * 0.2, my);
  c.lineTo(SPARK_W * 0.8, my - 2.5);
  c.lineTo(SPARK_W - 1, my);
  c.lineTo(SPARK_W * 0.8, my + 2.5);
  c.closePath();
  c.fill();
  return cv;
}

// ---------------------------------------------------------------------------------------------------------------
// bumperCap
// ---------------------------------------------------------------------------------------------------------------

const CAP_PX = 256;

function bakeBumperCap(lit: boolean): HTMLCanvasElement {
  const [cv, c] = canvas(CAP_PX, CAP_PX);
  const m = CAP_PX / 2;
  const R = m - 2; // outer ring radius = bumper radius
  const inner = R * 0.62;

  // outer metal ring: brushed chrome, lit from the top left (same light rig as the Canvas renderer's SHADOW)
  c.beginPath();
  c.arc(m, m, R, 0, Math.PI * 2);
  c.arc(m, m, inner, 0, Math.PI * 2, true);
  const ring = c.createLinearGradient(m - R, m - R, m + R, m + R);
  ring.addColorStop(0, '#f2f6ff');
  ring.addColorStop(0.3, '#8d9ab8');
  ring.addColorStop(0.55, '#2b3348');
  ring.addColorStop(0.8, '#6c7894');
  ring.addColorStop(1, '#1a1f2e');
  c.fillStyle = ring;
  c.fill('evenodd');
  // concentric machining rings
  c.lineWidth = 1;
  for (let k = 0; k < 9; k++) {
    const rr = inner + ((R - inner) * (k + 0.5)) / 9;
    c.beginPath();
    c.arc(m, m, rr, 0, Math.PI * 2);
    c.strokeStyle = k % 2 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.12)';
    c.stroke();
  }
  // bevels: bright outer lip, dark inner step down into the glass
  c.lineWidth = 3;
  c.beginPath();
  c.arc(m, m, R - 1.5, Math.PI * 0.9, Math.PI * 1.9);
  c.strokeStyle = 'rgba(255,255,255,0.7)';
  c.stroke();
  c.beginPath();
  c.arc(m, m, R - 1.5, Math.PI * 1.9, Math.PI * 2.9);
  c.strokeStyle = 'rgba(0,0,0,0.55)';
  c.stroke();
  c.lineWidth = 4;
  c.beginPath();
  c.arc(m, m, inner + 2, 0, Math.PI * 2);
  c.strokeStyle = 'rgba(0,0,0,0.75)';
  c.stroke();

  // glass core
  const g = c.createRadialGradient(m - inner * 0.25, m - inner * 0.3, inner * 0.05, m, m, inner);
  if (lit) {
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.35, '#f2f6ff');
    g.addColorStop(0.7, 'rgba(200,215,240,0.9)');
    g.addColorStop(1, 'rgba(120,135,170,0.85)');
  } else {
    g.addColorStop(0, '#5a6378');
    g.addColorStop(0.4, '#262c3c');
    g.addColorStop(1, '#0c0f18');
  }
  c.beginPath();
  c.arc(m, m, inner, 0, Math.PI * 2);
  c.fillStyle = g;
  c.fill();
  // filament / LED ring inside the glass
  c.lineWidth = 3;
  c.beginPath();
  c.arc(m, m, inner * 0.55, 0, Math.PI * 2);
  c.strokeStyle = lit ? 'rgba(255,255,255,0.95)' : 'rgba(150,160,190,0.25)';
  c.stroke();
  if (lit) { // halo that spills over the inner bevel
    const halo = c.createRadialGradient(m, m, inner * 0.5, m, m, inner * 1.25);
    halo.addColorStop(0, 'rgba(255,255,255,0.45)');
    halo.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = halo;
    c.beginPath();
    c.arc(m, m, inner * 1.25, 0, Math.PI * 2);
    c.fill();
  }
  // glass glint
  c.fillStyle = 'rgba(255,255,255,0.7)';
  c.beginPath();
  c.ellipse(m - inner * 0.38, m - inner * 0.45, inner * 0.22, inner * 0.09, -0.7, 0, Math.PI * 2);
  c.fill();
  return cv;
}

// ---------------------------------------------------------------------------------------------------------------
// ribbon / shockRing / vignette (small helpers for the trail, shockwaves and the glass overlay)
// ---------------------------------------------------------------------------------------------------------------

function bakeRibbon(): HTMLCanvasElement {
  const [cv, c] = canvas(32, 32);
  const g = c.createLinearGradient(0, 0, 0, 32);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.3, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.5, 'rgba(255,255,255,1)');
  g.addColorStop(0.7, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  c.fillRect(0, 0, 32, 32);
  return cv;
}

const RING_PX = 128;

function bakeRing(): HTMLCanvasElement {
  const [cv, c] = canvas(RING_PX, RING_PX);
  const m = RING_PX / 2;
  const g = c.createRadialGradient(m, m, m * 0.72, m, m, m);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.55, 'rgba(255,255,255,1)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = g;
  c.fillRect(0, 0, RING_PX, RING_PX);
  return cv;
}

function bakeVignette(): HTMLCanvasElement {
  const [cv, c] = canvas(90, 160);
  const g = c.createRadialGradient(45, 84, 30, 45, 84, 100);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(0.6, 'rgba(0,0,0,0.25)');
  g.addColorStop(1, 'rgba(0,0,0,0.85)');
  c.fillStyle = g;
  c.fillRect(0, 0, 90, 160);
  return cv;
}

// ---------------------------------------------------------------------------------------------------------------

/**
 * Bake every texture (once). A second call returns the same textures until `destroyTextures()` is called.
 * Must run in a browser (uses `document.createElement('canvas')`).
 */
export function bakeTextures(opts: BakeOptions = {}): BakedTextures {
  if (baked) return baked;
  const t0 = performance.now();
  const ppu = opts.pxPerUnit ?? playfieldDensity();
  const pal = opts.palette ?? visualConfig.palette.zones[0];
  bakedPal = pal;
  const playfield = bakePlayfield(ppu, pal);
  const ball = bakeBall();
  const glow = bakeGlow();
  const spark = bakeSpark();
  const capOff = bakeBumperCap(false);
  const capOn = bakeBumperCap(true);
  const ribbon = bakeRibbon();
  const ring = bakeRing();
  const vig = bakeVignette();
  const keep = new Set([playfield, ball, glow, spark, capOff, capOn, ribbon, ring, vig]);
  baked = {
    playfieldBase: upload(playfield, 'nnp.playfieldBase', false),
    chromeBall: upload(ball, 'nnp.chromeBall', true),
    glowSprite: upload(glow, 'nnp.glowSprite', true),
    sparkParticle: upload(spark, 'nnp.sparkParticle', false),
    bumperCap: { unlit: upload(capOff, 'nnp.bumperCap.unlit', true), lit: upload(capOn, 'nnp.bumperCap.lit', true) },
    ribbon: upload(ribbon, 'nnp.ribbon', false),
    shockRing: upload(ring, 'nnp.shockRing', true),
    vignette: upload(vig, 'nnp.vignette', false),
    meta: {
      pxPerUnit: ppu,
      ballSpan: (PHYS.ballRadius * 2 * (BALL_PX / 2)) / (BALL_PX / 2 - 1),
      bumperSpan: (BUMPER.radius * 2 * (CAP_PX / 2)) / (CAP_PX / 2 - 2),
      bakeMs: performance.now() - t0,
    },
  };
  // the scratch canvases (noise tile, brushed strip) are not uploaded: let them go now
  for (const cv of canvases.splice(0)) {
    if (keep.has(cv)) canvases.push(cv);
    else cv.width = cv.height = 0;
  }
  return baked;
}

/**
 * Repaint only the playfield at a new density (after a resize / rotation made the old one too coarse or needlessly
 * big). Every other texture keeps its identity, so sprites using them stay valid. Returns the new playfield
 * texture (the old one is destroyed: point the playfield sprite at the new one), or the current one if the density
 * is unchanged.
 */
export function rebakePlayfield(pxPerUnit: number): Texture {
  const cur = getTextures();
  if (pxPerUnit === cur.meta.pxPerUnit) return cur.playfieldBase;
  const t0 = performance.now();
  const oldCanvas = cur.playfieldBase.source.resource as HTMLCanvasElement;
  const before = canvases.length;
  const cv = bakePlayfield(pxPerUnit, bakedPal ?? visualConfig.palette.zones[0]);
  // release the scratch canvases this bake made, and the old playfield's backing store
  for (const c of canvases.splice(before)) if (c !== cv) c.width = c.height = 0;
  canvases.push(cv);
  const i = canvases.indexOf(oldCanvas);
  if (i >= 0) canvases.splice(i, 1);
  const tex = upload(cv, 'nnp.playfieldBase', false);
  cur.playfieldBase.destroy(true);
  oldCanvas.width = oldCanvas.height = 0;
  baked = { ...cur, playfieldBase: tex, meta: { ...cur.meta, pxPerUnit, bakeMs: performance.now() - t0 } };
  return tex;
}

// ---------------------------------------------------------------------------------------------------------------
// surface maps for the clear-coat shader (playfieldSurface.ts): a tiling brushed-grain height map and a blurred
// ambient-occlusion mask. Owned by the caller (destroy them with the surface).
// ---------------------------------------------------------------------------------------------------------------

/**
 * 256 x 256 tiling surface tile, packed like public/art/surface-tile.webp (R height, G emissive traces, B albedo
 * detail): long horizontal brushed grain plus a few deeper scratches, no traces. Seamless
 * in both directions (rows are independent; the horizontal smoothing wraps). Address mode 'repeat'.
 */
export function bakeDetailTile(): Texture {
  const N = 256;
  const cv = document.createElement('canvas');
  cv.width = cv.height = N;
  const c = cv.getContext('2d')!;
  const r = rng(0xb105f00d);
  const img = c.createImageData(N, N);
  const row = new Float32Array(N), tmp = new Float32Array(N);
  for (let y = 0; y < N; y++) {
    const bias = r() * 0.35;
    for (let x = 0; x < N; x++) row[x] = r();
    for (let pass = 0; pass < 3; pass++) { // wrap-around box blur along x (running sum, 13 taps): long grain
      let s = 0;
      for (let k = -6; k <= 6; k++) s += row[(k + N) % N];
      for (let x = 0; x < N; x++) {
        tmp[x] = s / 13;
        s += row[(x + 7) % N] - row[(x - 6 + N) % N];
      }
      row.set(tmp);
    }
    const scratch = r() < 0.04 ? 0.35 : 0;
    for (let x = 0; x < N; x++) {
      const v = Math.min(1, 0.25 + bias + (row[x] - 0.5) * 1.6 + scratch);
      const i = (y * N + x) * 4;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = Math.round(v * 255);
      img.data[i + 3] = 255;
    }
  }
  // soften across rows (wrapping) so the grain reads as satin, not as static
  const d = img.data, out = new Uint8ClampedArray(d.length);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const i = (y * N + x) * 4;
      const v = (d[(((y + N - 1) % N) * N + x) * 4] + 2 * d[i] + d[(((y + 1) % N) * N + x) * 4]) / 4;
      out[i] = v; out[i + 1] = 0; out[i + 2] = 128; out[i + 3] = 255; // R height, G traces (none), B neutral albedo
    }
  }
  img.data.set(out);
  c.putImageData(img, 0, 0);
  const tex = Texture.from({ resource: cv, label: 'nnp.detailTile', autoGenerateMipmaps: true, scaleMode: 'linear' }, true);
  tex.source.addressMode = 'repeat';
  return tex;
}

/**
 * Lens-flare parts for the flasher domes (white, tint + additive at runtime), 128 px each:
 * `star`: a hot core with six thin diffraction spikes; `ghost`: a soft hexagonal aperture ghost (faint fill,
 * brighter rim), the shape a camera iris leaves along the line through the frame centre.
 */
export function bakeFlares(): { star: Texture; ghost: Texture } {
  const N = 128, h = N / 2;
  const [sc, s] = canvas(N, N);
  s.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + Math.PI / 12;
    const g = s.createLinearGradient(h, h, h + Math.cos(a) * h, h + Math.sin(a) * h);
    g.addColorStop(0, 'rgba(255,255,255,0.9)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.25)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    s.strokeStyle = g;
    s.lineWidth = i % 2 ? 1.2 : 2;
    s.beginPath(); s.moveTo(h, h); s.lineTo(h + Math.cos(a) * h, h + Math.sin(a) * h); s.stroke();
  }
  const core = s.createRadialGradient(h, h, 0, h, h, h * 0.4);
  core.addColorStop(0, 'rgba(255,255,255,1)');
  core.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  core.addColorStop(1, 'rgba(255,255,255,0)');
  s.fillStyle = core;
  s.fillRect(0, 0, N, N);
  const [gc, g] = canvas(N, N);
  const hex = (r: number): void => {
    g.beginPath();
    for (let i = 0; i <= 6; i++) { const a = (i / 6) * Math.PI * 2; g[i ? 'lineTo' : 'moveTo'](h + Math.cos(a) * r, h + Math.sin(a) * r); }
  };
  g.filter = 'blur(2px)';
  hex(h * 0.8); g.fillStyle = 'rgba(255,255,255,0.22)'; g.fill();
  hex(h * 0.8); g.strokeStyle = 'rgba(255,255,255,0.7)'; g.lineWidth = 3; g.stroke();
  g.filter = 'none';
  return { star: upload(sc, 'nnp.flareStar', true), ghost: upload(gc, 'nnp.flareGhost', true) };
}

type Pt = { readonly x: number; readonly y: number };

/**
 * Ambient occlusion around everything that stands on the playfield: rails, slings, the core tower, the scoop.
 * Painted with canvas shadow blur at a low density (soft by nature), alpha = how occluded. Offset a little away
 * from the key light (top left), like the cast shadows.
 */
export function bakeOcclusion(opts: {
  width: number; height: number; walls: readonly (readonly Pt[])[]; polys: readonly (readonly Pt[])[];
  discs: readonly { x: number; y: number; r: number }[];
}): Texture {
  const ppu = 3;
  const cv = document.createElement('canvas');
  cv.width = Math.round(opts.width * ppu);
  cv.height = Math.round(opts.height * ppu);
  const c = cv.getContext('2d')!;
  c.scale(ppu, ppu);
  const draw = (blur: number, width: number, alpha: number, off: number): void => {
    c.save();
    c.shadowColor = `rgba(0,0,0,${alpha})`;
    c.shadowBlur = blur * ppu;
    // draw the shapes far off-canvas and throw only their shadow back onto it
    const far = 4000;
    c.shadowOffsetX = far * ppu + off * 0.55 * ppu;
    c.shadowOffsetY = off * 0.95 * ppu;
    c.translate(-far, 0);
    c.strokeStyle = c.fillStyle = '#000';
    c.lineJoin = c.lineCap = 'round';
    c.lineWidth = width;
    for (const line of opts.walls) {
      c.beginPath();
      line.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
      c.stroke();
    }
    for (const poly of opts.polys) {
      c.beginPath();
      poly.forEach((p, i) => (i ? c.lineTo(p.x, p.y) : c.moveTo(p.x, p.y)));
      c.closePath();
      c.fill();
    }
    for (const d of opts.discs) { c.beginPath(); c.arc(d.x, d.y, d.r, 0, Math.PI * 2); c.fill(); }
    c.restore();
  };
  draw(5, 2.6, 0.55, 0.8); // wide, soft contact occlusion
  draw(1.6, 2.2, 0.7, 0.4); // tight crevice where the part meets the surface
  return Texture.from({ resource: cv, label: 'nnp.occlusion', autoGenerateMipmaps: false, scaleMode: 'linear' }, true);
}

/** The baked textures; throws if `bakeTextures()` has not run (or they were destroyed). */
export function getTextures(): BakedTextures {
  if (!baked) throw new Error('bakeTextures() has not been called');
  return baked;
}

/** Free the GPU textures and their canvases. Safe to call twice; a later `bakeTextures()` bakes afresh. */
export function destroyTextures(): void {
  if (!baked) return;
  const all = [
    baked.playfieldBase, baked.chromeBall, baked.glowSprite, baked.sparkParticle, baked.bumperCap.unlit, baked.bumperCap.lit,
    baked.ribbon, baked.shockRing, baked.vignette,
  ];
  for (const t of all) t.destroy(true);
  for (const cv of canvases.splice(0)) cv.width = cv.height = 0; // release the backing store (Safari keeps it otherwise)
  baked = null;
}
