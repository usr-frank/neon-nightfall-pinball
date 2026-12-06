import {
  BUMPER, CANVAS_H, CHAIN, COMBO, CORE, FLIPPER, MIRROR_X, SLING, GATE, H, HAZARD, HEADER, JACKPOT, LOCK, NUDGE, PAUSE_BTN, PLUNGER, ROOT, SKILL, W, WALLS, WARP,
  ZONES, type Palette, type ShotId, DOOR, doorWalls, RAMP, DROPS, SPINNER, KICKBACK, POSTS,
} from './constants';
import { smoothPath } from './wirePath';
import { MARQUEE_SPEED } from './sysop';
import { dmdColumns } from './dmdfont';
import { drawHazardStripes, drawSkyline, drawTraces } from './art';
import { Fx } from './fx';
import { art } from './assets';
import type { AlertKind, Ball, FxEvent, ShotState, Table, TableInput } from './table';
import { visualConfig } from './render/visualConfig';
import { sizeDomOverlays, stageScale } from './render/stage';
import type { FaceSnapshot } from './face';
import { FACE_H, FACE_W, faceKey, paintFace } from './faceArt';
import { dualColor, perimeter } from './render/dualMeter';
import { INSERTS, SHOT_LAMPS } from './render/snapshot';

const LINK_BLUE = '#5b8cff';
const DMD_COLS = 112;
const DMD_ROWS = 9;
const DMD_PITCH = 0.72;
const DMD_BOX = { x: 2, y: 15.8, w: 86, h: 9.2 }; // backglass header coordinates
const DIM = visualConfig.palette.dim;
/** One overhead light rig for the whole cabinet: every raised part casts its shadow this way (down and a bit right). */
const SHADOW = { x: 0.55, y: 0.95 };

/** The playfield outline (arch + straight sides incl. the plunger lane). */
function playfieldPath(c: CanvasRenderingContext2D): void {
  c.beginPath();
  c.moveTo(0, H);
  c.lineTo(0, 45);
  c.arc(45, 45, 45, Math.PI, Math.PI * 2);
  c.lineTo(90, H);
  c.closePath();
}

/**
 * The wireform ramps (visual side; the Table moves riding balls along the same smoothed paths): the ramp lead-in from
 * the mouth over to the left orbit, the scoop's habitrail round the top arch, and the shared run down to the left
 * inlane. No colliders: a riding ball is off the physics. The higher the wire, the further its shadow falls.
 */
const WIRE = visualConfig.wireform;
const BL = visualConfig.bloom;
interface WirePt { x: number; y: number; nx: number; ny: number; h: number; s: number }
const wirePts = (ctrl: [number, number, number][]): WirePt[] => {
  const pts = smoothPath(ctrl);
  let s = 0;
  return pts.map((p, i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1;
    if (i) s += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]);
    return { x: p[0], y: p[1], nx: -dy / l, ny: dx / l, h: p[2] * WIRE.heightK, s };
  });
};
/** 0 = ramp lead-in, 1 = scoop habitrail, 2 = the shared run to the left inlane. */
const WIRES: WirePt[][] = [wirePts(RAMP.lead), wirePts(RAMP.scoopLead), wirePts(RAMP.merge)];
/** The band of the table the wireform layer covers: only this strip is baked and blitted each frame. */
const WIRE_BAND = { y0: 12, y1: 114 };
/** Point at arc length s along wire w (clamped). */
function wireAt(w: WirePt[], s: number): WirePt {
  let i = 1;
  while (i < w.length - 1 && w[i].s < s) i++;
  return w[i];
}

interface Drop { x: number; y: number; v: number; len: number; ch: string }
interface Streak { a: number; s: number; o: number; l: number }

export class Renderer {
  private ctx: CanvasRenderingContext2D;
  private statics = new Map<number, HTMLCanvasElement>(); // cached layers: key zone * 3 + (0 surface | 1 art | 2 overhead)
  private dmdCache = { text: '', cols: [] as number[] };
  private px = 1; // device px per world unit
  private drops: Drop[] = [];
  private streaks: Streak[] = [];
  private stars: { x: number; y: number; p: number }[] = [];
  private time = 0;
  private glow = { l: 0, r: 0, p: 0 };
  private hint = { text: '', a: 0, wait: 0 };
  /**
   * Flasher domes in the two top corners (outside the arch), fired by the big moments. Each strobes `n` times.
   * Visual only: driven by the Table's fx event feed.
   */
  private flashers = [
    { x: 6.2, y: 8.6, v: 0, n: 0, t: 0, side: 0 },
    { x: 83.8, y: 8.6, v: 0, n: 0, t: 0, side: 1 },
  ];
  /** Police lights on the flasher domes (tilt): seconds left, and the strobe clock. */
  private police = 0;
  private policeT = 0;
  /** Pre-rendered part sprites (bumper chrome, glass), rebuilt at the current resolution on resize. */
  private sprites = new Map<string, HTMLCanvasElement>();
  /** Art-pack sprites per part (trial switches; a part falls back to its drawn version while its image is loading). */
  artOn = { ball: true, sling: true, bumper: true, scoop: true };
  private packets = 0; // data packets running along the wireform (phase 0..1)
  private frozen = false; // paused: dt == 0
  private dt = 0;
  /** The player's status face this frame (from the snapshot; set by Canvas2DRenderer before draw). */
  face: FaceSnapshot | null = null;
  private faceCv: HTMLCanvasElement | null = null;
  private faceKeyNow = '-';
  /** Dynamic-resolution scale from the frame governor (1 = full). */
  private quality = 1;
  /** Lamp filament state per insert (keyed by position): incandescent bulbs light fast and glow down slowly. */
  private lamps = new Map<number, number>();
  private fx = new Fx();
  private arrowBoost = 0; // left-orbit arrow flash after an orbit / warp event
  private zf = { x: 40, y: 80 }; // eased camera-zoom focus

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    for (let i = 0; i < 70; i++) this.drops.push(this.newDrop(true));
    for (let i = 0; i < 70; i++) this.streaks.push({ a: Math.random() * Math.PI * 2, s: 0.5 + Math.random() * 1.2, o: Math.random(), l: 6 + Math.random() * 22 });
    for (let i = 0; i < 40; i++) this.stars.push({ x: Math.random() * W, y: Math.random() * H, p: Math.random() * 6 });
    this.resize(); // the host calls resize() again whenever the stage changes size (see Canvas2DRenderer)
  }

  private newDrop(anywhere: boolean): Drop {
    return {
      x: Math.random() * (W + 20), y: anywhere ? Math.random() * H : -10,
      v: 90 + Math.random() * 120, len: 4 + Math.random() * 8, ch: Math.random() < 0.5 ? '0' : '1',
    };
  }

  /** Fit the stage (CSS px). Without arguments it measures #stage, which is inset by the safe area (notch / home bar). */
  resize(width?: number, height?: number): void {
    const stage = this.canvas.parentElement;
    const vw = width || stage?.clientWidth || window.innerWidth;
    const vh = height || stage?.clientHeight || window.innerHeight;
    const s = stageScale(vw, vh);
    // 2x is visually indistinguishable from 3x for glowing lines but ~2.25x cheaper to fill
    const full = Math.min(window.devicePixelRatio || 1, BL.maxDpr);
    // the governor may trade resolution for frame rate, but never below one device pixel per CSS pixel
    const dpr = Math.max(Math.min(full, 1), full * this.quality);
    this.px = s * dpr;
    this.canvas.style.width = `${W * s}px`;
    this.canvas.style.height = `${CANVAS_H * s}px`;
    this.canvas.width = Math.round(W * this.px);
    this.canvas.height = Math.round(CANVAS_H * this.px);
    this.statics.clear();
    this.sprites.clear();
    sizeDomOverlays(s); // DOM dialogs share the table's size; 1em = 4 world units
  }

  /** Set the dynamic-resolution scale (frame governor). Rebuilds the cached layers at the new size. */
  setQuality(q: number): void {
    if (q === this.quality) return;
    this.quality = q;
    this.resize();
  }

  // ---------- helpers ----------
  /** A cached sprite of half-size `r` world units (+0.2 margin), drawn by `paint` centred on the origin. */
  private sprite(key: string, r: number, paint: (c: CanvasRenderingContext2D) => void): HTMLCanvasElement {
    let cv = this.sprites.get(key);
    if (!cv) {
      cv = document.createElement('canvas');
      const half = r + 0.2;
      cv.width = cv.height = Math.ceil(half * 2 * this.px);
      const s = cv.getContext('2d')!;
      s.setTransform(cv.width / (half * 2), 0, 0, cv.width / (half * 2), cv.width / 2, cv.width / 2);
      paint(s);
      this.sprites.set(key, cv);
    }
    return cv;
  }

  /** shadowBlur for `units` world units, capped on the live canvas (the cached static layers can afford more). */
  private blur(c: CanvasRenderingContext2D, units: number): number {
    // the live canvas never blurs: shadowBlur is the single most expensive call on mobile, so live glows are faked
    // with stacked strokes (neonLite) and additive light pools (bloom); the cached layers can afford the real thing
    return c === this.ctx ? 0 : units * this.px;
  }

  /** Layered neon stroke: wide soft glow + colored line + white-hot core. */
  /**
   * Blur-free neon for parts drawn every frame: stacked translucent strokes fake the halo. `shadowBlur` on the live
   * canvas is the single most expensive call on mobile Safari; the baked layers keep using the real thing.
   */
  private neonLite(c: CanvasRenderingContext2D, color: string, width: number, glow = 1): void {
    c.save();
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.strokeStyle = color;
    c.globalAlpha = 0.12 * glow;
    c.lineWidth = width * 5;
    c.stroke();
    c.globalAlpha = 0.3 * glow;
    c.lineWidth = width * 2.4;
    c.stroke();
    c.globalAlpha = 1;
    c.lineWidth = width;
    c.stroke();
    c.strokeStyle = '#ffffff';
    c.globalAlpha = 0.75;
    c.lineWidth = width * 0.32;
    c.stroke();
    c.restore();
  }

  private neon(c: CanvasRenderingContext2D, color: string, width: number, glow = 6): void {
    if (c === this.ctx) { // live canvas: blur-free equivalent
      this.neonLite(c, color, width, Math.min(1.6, 0.3 + glow / 6));
      return;
    }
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

  /**
   * Pre-rendered layers (rebuilt on resize / zone change): 0 = lacquered playfield surface, 1 = printed art, rails,
   * shadows, 2 = the overhead wireform (drawn above the ball).
   */
  private staticFor(zone: number, layer: 0 | 1 | 2): HTMLCanvasElement {
    const key = zone * 3 + layer;
    let cv = this.statics.get(key);
    if (!cv) {
      cv = document.createElement('canvas');
      if (layer === 0) this.buildSurface(cv, ZONES[zone].palette, zone);
      else if (layer === 1) this.buildStatic(cv, ZONES[zone].palette, zone);
      else this.buildOverhead(cv, ZONES[zone].palette);
      this.statics.set(key, cv);
    }
    return cv;
  }

  /**
   * The playfield itself: dark clearcoat over printed wood. Deep lacquer base, general-illumination pools from the
   * lamps under the plastics, a glossy sheen band, fine grain, and the cabinet's dark sides outside the playfield.
   * Everything here is baked once, so it costs one drawImage per frame.
   */
  private buildSurface(cv: HTMLCanvasElement, pal: Palette, zone: number): void {
    const c = cv.getContext('2d')!;
    cv.width = Math.round(W * this.px);
    cv.height = Math.round(H * this.px);
    c.setTransform(this.px, 0, 0, this.px, 0, 0);
    // cabinet interior outside the playfield (top corners above the arch)
    c.fillStyle = '#020207';
    c.fillRect(0, 0, W, H);
    c.save();
    playfieldPath(c);
    c.clip();
    const base = c.createLinearGradient(0, 0, 0, H);
    // a lit lacquer, not a black void (visualConfig.lighting)
    if (zone === 0) {
      base.addColorStop(0, '#1b1f42');
      base.addColorStop(0.45, '#151933');
      base.addColorStop(1, '#0e1124');
    } else {
      base.addColorStop(0, '#11301e');
      base.addColorStop(0.45, '#0d2517');
      base.addColorStop(1, '#08180f');
    }
    c.fillStyle = base;
    c.fillRect(0, 0, W, H);
    // general illumination: soft pools where the lamps under the plastics light the wood
    c.globalCompositeOperation = 'lighter';
    const pool = (x: number, y: number, r: number, col: string, a: number) => {
      const g = c.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, col);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      c.globalAlpha = Math.min(1, a * visualConfig.lighting.gi);
      c.fillStyle = g;
      c.fillRect(x - r, y - r, r * 2, r * 2);
    };
    pool(40, 40, 46, '#c8d6ff', 0.06); // key light from the backglass end
    pool(40, 46, 38, pal.violet, 0.16);
    pool(40, 78, 22, pal.primary, 0.08);
    pool(14, 112, 20, pal.secondary, 0.08);
    pool(66, 112, 20, pal.secondary, 0.08);
    pool(40, 140, 26, pal.primary, 0.07);
    c.globalAlpha = 1;
    c.globalCompositeOperation = 'source-over';
    // clearcoat sheen: a broad diagonal reflection of the cabinet lights across the glossy finish
    const sh = c.createLinearGradient(10, 0, 70, 160);
    sh.addColorStop(0, 'rgba(255,255,255,0)');
    sh.addColorStop(0.36, 'rgba(255,255,255,0)');
    sh.addColorStop(0.43, 'rgba(200,225,255,0.045)');
    sh.addColorStop(0.5, 'rgba(255,255,255,0)');
    sh.addColorStop(0.62, 'rgba(200,225,255,0.025)');
    sh.addColorStop(0.68, 'rgba(255,255,255,0)');
    c.fillStyle = sh;
    c.fillRect(0, 0, W, H);
    // fine grain so the large dark areas read as a printed surface, not an empty void
    let seed = 1234 + zone;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    c.fillStyle = '#ffffff';
    for (let i = 0; i < 2600; i++) {
      c.globalAlpha = 0.015 + rnd() * 0.03;
      c.fillRect(rnd() * W, rnd() * H, 0.22, 0.22);
    }
    c.globalAlpha = 1;
    // the rails shade the wood next to them: soft inner edge darkening
    c.lineJoin = 'round';
    for (const line of WALLS) {
      c.beginPath();
      line.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
      c.strokeStyle = 'rgba(0,0,0,0.4)';
      c.lineWidth = 5;
      c.shadowColor = '#000';
      c.shadowBlur = 3 * this.px;
      c.stroke();
    }
    c.restore();
  }

  /** Every raised part's soft drop shadow, baked under the live-drawn parts (light from above, see SHADOW). */
  private bakeShadows(c: CanvasRenderingContext2D, zone: number): void {
    c.save();
    c.translate(SHADOW.x, SHADOW.y);
    c.fillStyle = 'rgba(0,0,0,0.6)';
    c.shadowColor = 'rgba(0,0,0,0.9)';
    c.shadowBlur = 1.4 * this.px;
    for (const b of ZONES[zone].bumpers) {
      c.beginPath();
      c.arc(b.x, b.y, BUMPER.radius, 0, Math.PI * 2);
      c.fill();
    }
    for (const mirror of [false, true]) {
      c.beginPath();
      SLING.left.forEach((p, i) => {
        const x = mirror ? MIRROR_X - p.x : p.x;
        if (i) c.lineTo(x, p.y); else c.moveTo(x, p.y);
      });
      c.closePath();
      c.fill();
    }
    c.beginPath();
    CORE.hull.forEach((p, i) => (i ? c.lineTo(CORE.x + p.x, CORE.y + p.y) : c.moveTo(CORE.x + p.x, CORE.y + p.y)));
    c.closePath();
    c.fill();
    c.restore();
    this.wireShadow(c);
  }

  /** The wireforms' shadow: the higher the wire, the further (and softer) its shadow falls from it. */
  private wireShadow(c: CanvasRenderingContext2D): void {
    c.save();
    playfieldPath(c);
    c.clip();
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.strokeStyle = 'rgba(0,0,0,0.5)';
    c.shadowColor = 'rgba(0,0,0,0.8)';
    c.shadowBlur = 1.2 * this.px;
    for (const w of WIRES) {
      c.lineWidth = 0.42;
      for (const off of WIRE.rails) {
        c.beginPath();
        w.forEach((p, i) => {
          const x = p.x + p.nx * off + SHADOW.x * p.h, y = p.y + p.ny * off + SHADOW.y * p.h;
          if (i) c.lineTo(x, y); else c.moveTo(x, y);
        });
        c.stroke();
      }
      c.lineWidth = 0.3;
      c.beginPath();
      for (const p of this.wireTies(w)) {
        const sx = SHADOW.x * p.h, sy = SHADOW.y * p.h;
        c.moveTo(p.x - p.nx * 1.35 + sx, p.y - p.ny * 1.35 + sy);
        c.lineTo(p.x + p.nx * 1.35 + sx, p.y + p.ny * 1.35 + sy);
      }
      c.stroke();
    }
    c.restore();
  }

  /** Evenly spaced (by arc length) cross-tie positions along a wireform. */
  private wireTies(w: WirePt[]): WirePt[] {
    const pts: WirePt[] = [];
    let next = WIRE.tie * 0.5;
    for (const p of w) if (p.s >= next && p.s < w[w.length - 1].s - 1) { pts.push(p); next = p.s + WIRE.tie; }
    return pts;
  }

  /** The wireforms, baked once: chrome wires and cross-ties, a lit fibre in the centre wire, the ramp's entry flap. */
  private buildOverhead(cv: HTMLCanvasElement, pal: Palette): void {
    const c = cv.getContext('2d')!;
    cv.width = Math.round(W * this.px);
    cv.height = Math.round((WIRE_BAND.y1 - WIRE_BAND.y0) * this.px);
    c.setTransform(this.px, 0, 0, this.px, 0, -WIRE_BAND.y0 * this.px);
    c.lineCap = 'round';
    c.lineJoin = 'round';
    for (const w of WIRES) {
      const rail = (off: number, dx = 0, dy = 0) => {
        c.beginPath();
        w.forEach((p, i) => {
          const x = p.x + p.nx * off + dx, y = p.y + p.ny * off + dy;
          if (i) c.lineTo(x, y); else c.moveTo(x, y);
        });
      };
      const ties = this.wireTies(w);
      for (const [col, lw, dx, dy] of [['#04050b', 0.5, 0, 0], ['#7a85a8', 0.28, 0, 0], ['rgba(255,255,255,0.55)', 0.09, -0.06, -0.08]] as const) {
        c.beginPath();
        for (const p of ties) {
          c.moveTo(p.x - p.nx * 1.35 + dx, p.y - p.ny * 1.35 + dy);
          c.lineTo(p.x + p.nx * 1.35 + dx, p.y + p.ny * 1.35 + dy);
        }
        c.strokeStyle = col;
        c.lineWidth = lw;
        c.stroke();
      }
      rail(0);
      c.strokeStyle = '#04050b';
      c.lineWidth = 0.5;
      c.stroke();
      rail(0);
      c.strokeStyle = '#4b5577';
      c.lineWidth = 0.3;
      c.stroke();
      rail(0);
      this.neon(c, pal.primary, 0.12, 1.6);
      for (const off of [WIRE.rails[0], WIRE.rails[2]]) {
        rail(off);
        c.strokeStyle = '#04050b';
        c.lineWidth = 0.56;
        c.stroke();
        rail(off);
        c.strokeStyle = '#9aa6c8';
        c.lineWidth = 0.36;
        c.stroke();
        rail(off, -0.07, -0.1);
        c.strokeStyle = 'rgba(255,255,255,0.8)';
        c.lineWidth = 0.1;
        c.stroke();
      }
    }
    // the ramp's entry flap: a chrome plate where the ball leaves the playfield
    const p = WIRES[0][0];
    c.save();
    c.translate(p.x, p.y);
    c.rotate(Math.atan2(p.ny, p.nx));
    const g = c.createLinearGradient(0, -1.5, 0, 1.5);
    g.addColorStop(0, '#e8eeff');
    g.addColorStop(0.5, '#5a6488');
    g.addColorStop(1, '#c9d2ee');
    c.fillStyle = '#04050b';
    c.fillRect(-3.4, -1.6, 6.8, 3.2);
    c.fillStyle = g;
    c.fillRect(-3.2, -1.4, 6.4, 2.8);
    c.restore();
  }

  /** Raised guide rails: soft cast shadow, dark gunmetal body, lit top bevel, a neon light strip set into the rail. */
  private rails(c: CanvasRenderingContext2D, pal: Palette): void {
    const path = (line: [number, number][], dx = 0, dy = 0) => {
      c.beginPath();
      line.forEach(([x, y], i) => (i ? c.lineTo(x + dx, y + dy) : c.moveTo(x + dx, y + dy)));
    };
    c.save();
    c.lineJoin = 'round';
    c.lineCap = 'round';
    for (const line of WALLS) {
      path(line, SHADOW.x, SHADOW.y);
      c.strokeStyle = 'rgba(0,0,0,0.75)';
      c.lineWidth = 1.8;
      c.shadowColor = '#000';
      c.shadowBlur = 1.6 * this.px;
      c.stroke();
      c.shadowBlur = 0;
      path(line);
      c.strokeStyle = '#06070f';
      c.lineWidth = 1.75;
      c.stroke();
      path(line);
      c.strokeStyle = '#2b3352';
      c.lineWidth = 1.3;
      c.stroke();
      path(line, -0.22, -0.3);
      c.strokeStyle = 'rgba(190,205,240,0.55)';
      c.lineWidth = 0.28;
      c.stroke();
      path(line);
      this.neon(c, pal.wall, 0.34, 3.5);
    }
    c.restore();
  }

  private buildStatic(cv: HTMLCanvasElement, pal: Palette, zone: number): void {
    const c = cv.getContext('2d')!;
    cv.width = Math.round(W * this.px);
    cv.height = Math.round(H * this.px);
    c.setTransform(this.px, 0, 0, this.px, 0, 0);
    c.clearRect(0, 0, W, H);

    // printed playfield art: skyline on the grid horizon, PCB traces, hazard-striped aprons
    drawSkyline(c, pal, zone);
    drawTraces(c, pal, zone);
    drawHazardStripes(c, pal);

    // everything raised casts a shadow onto the print, then the rails sit on top
    this.bakeShadows(c, zone);
    this.rails(c, pal);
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
  }

  // ---------- frame ----------
  /** `fx`: this frame's visual events (the snapshot builder drains them from the Table). */
  draw(t: Table, dt: number, input: TableInput, hint: string, fx: readonly FxEvent[]): void {
    const c = this.ctx;
    const pal = ZONES[t.zone].palette;
    this.time += dt;
    this.frozen = dt === 0;
    this.dt = dt;

    // visual-only events -> particles
    for (const e of fx) {
      this.fx.spawn(e, pal);
      if (e.kind === 'orbit' || e.kind === 'warp') this.arrowBoost = 1;
      if (e.kind === 'tilt') { this.police = Math.max(this.police, e.nx ? BL.policeTilt : BL.policeWarn); this.policeT = 0; }
      // flasher cues: [left strobes, right strobes]
      const cue: Partial<Record<typeof e.kind, [number, number]>> = {
        jackpot: [2, 2], skill: [3, 3], knock: [4, 4], warp: [2, 0], lock: [0, 2], breach: [1, 1],
      };
      const f = cue[e.kind];
      if (f) this.flashers.forEach((fl, i) => { if (f[i]) { fl.n = Math.max(fl.n, f[i]); fl.t = Math.min(fl.t, 0); } });
    }
    if (this.police > 0) {
      this.police -= dt;
      this.policeT -= dt;
      if (this.policeT <= 0) {
        this.policeT = BL.policeStrobe;
        const k = Math.floor(this.police / BL.policeStrobe) & 1;
        this.flashers[k].v = 1;
      }
    }
    for (const fl of this.flashers) {
      fl.t -= dt;
      if (fl.n > 0 && fl.t <= 0) { fl.v = 1; fl.n--; fl.t = BL.flasherStrobe; }
      fl.v = Math.max(0, fl.v - dt * BL.flasherDecay);
    }
    this.fx.update(dt);
    this.arrowBoost = Math.max(0, this.arrowBoost - dt * 1.4);

    // touch zone glow easing
    const ease = 1 - Math.exp(-dt * 18);
    this.glow.l += ((input.left ? 1 : 0) - this.glow.l) * ease;
    this.glow.r += ((input.right ? 1 : 0) - this.glow.r) * ease;
    this.glow.p += ((input.plunger || (input.pull ?? -1) >= 0 ? 1 : 0) - this.glow.p) * ease;

    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = pal.bg;
    c.fillRect(0, 0, this.canvas.width, this.canvas.height);

    // ---- playfield (offset below the backglass; directional camera micro-shake; clipped to its own area)
    const osc = Math.cos(this.time * 75);
    const sx = t.shakeDx * t.shakeAmp * osc;
    const sy = t.shakeDy * t.shakeAmp * osc;
    c.save();
    // camera push-in (lock suspense / big moments) about an eased focus point
    const fk = 1 - Math.exp(-dt * 8);
    const fx0 = t.holding ? t.zoomX : 40, fy0 = t.holding ? t.zoomY : 80;
    this.zf.x += (fx0 - this.zf.x) * fk;
    this.zf.y += (fy0 - this.zf.y) * fk;
    const zs = 1 + Math.min(1.2, t.zoom) * 0.06;
    c.setTransform(
      this.px * zs, 0, 0, this.px * zs,
      (sx + (1 - zs) * this.zf.x) * this.px, (HEADER + sy + (1 - zs) * this.zf.y) * this.px,
    );
    c.beginPath();
    c.rect(-4, 0, W + 8, H);
    c.clip();

    if (t.inDoor) {
      this.drawDoor(t, pal, sx, sy, input, hint);
    } else {
    c.drawImage(this.staticFor(t.zone, 0), 0, 0, W, H);
    // the street grid and rain read as reflections in the clearcoat, so they sit between the surface and the print
    this.drawBackdrop(t, dt, pal, 0.6);
    c.drawImage(this.staticFor(t.zone, 1), 0, 0, W, H);
    for (const fl of this.flashers) { // flasher light washing down over the playfield
      if (fl.v > 0.01) this.bloom(fl.x + (fl.side ? -14 : 14), fl.y + 26, BL.flasherWashRadius, this.flasherColor(fl.side, pal), BL.flasherWashAlpha * fl.v);
    }
    this.drawBleed(t, pal);
    this.drawGiDip(t);
    this.drawInserts(t, pal);
    this.drawGate(t, pal);
    this.drawShotParts(t, pal);

    this.drawSlings(t, pal);
    this.drawBumpers(t);
    this.drawCore(t, pal);
    this.drawLock(t, pal);
    if (t.zone === 0) this.drawPortal(t, pal);
    else {
      this.drawJackpot(t, pal);
      this.drawHazard(t, pal);
    }
    this.drawPlunger(t, pal);
    this.drawSkillGauge(t, pal);
    this.drawApron(t, pal);
    this.drawFlippers(t, pal);
    this.drawSave(t);
    this.drawBall(t, pal);
    this.drawWireform(t, pal);
    this.drawBall(t, pal, true);
    this.drawFlashers(pal);
    this.fx.draw(c);
    this.drawPopups(t, pal);
    this.drawHint(hint, input);
    this.drawTouchGlow(pal);
    this.drawTension(t, pal);
    if (t.phase === 'warp') this.drawWarp(t, pal);
    }
    c.restore();

    // ---- backglass header: static (no shake), drawn last so nothing from the table can overlap it
    c.setTransform(this.px, 0, 0, this.px, 0, 0);
    this.drawBackglass(t, pal);
  }

  private drawBackdrop(t: Table, dt: number, pal: Palette, fade = 1): void {
    const c = this.ctx;
    // Rain (zone 1: green matrix glyphs, zone 2 uses same system)
    c.save();
    if (t.zone === 0) {
      c.strokeStyle = pal.rain;
      c.globalAlpha = fade;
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
        c.globalAlpha = (0.25 + 0.5 * ((d.x * 7) % 1)) * fade;
        c.fillText(d.ch, d.x % W, d.y);
      }
      // starfield blink
      c.fillStyle = '#fff';
      for (const s of this.stars) {
        c.globalAlpha = (0.15 + 0.35 * Math.abs(Math.sin(this.time * 2 + s.p))) * fade;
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
    c.globalAlpha = (0.16) * fade;
    c.stroke();
    const N = 9;
    for (let k = 0; k < N; k++) {
      const z = ((k + (this.time * 0.5) % 1) / N);
      const y = yh + (H + 4 - yh) * z * z;
      c.globalAlpha = (0.06 + 0.2 * z) * fade;
      c.beginPath();
      c.moveTo(0, y);
      c.lineTo(W, y);
      c.stroke();
    }
    c.restore();
  }

  /**
   * The overhead wireform above the ball: the baked chrome layer, data packets running along its fibre (faster while
   * the combo builds), and the flashers glinting off the chrome.
   */
  private drawWireform(t: Table, pal: Palette): void {
    const c = this.ctx;
    const layer = this.staticFor(t.zone, 2);
    const bh = WIRE_BAND.y1 - WIRE_BAND.y0;
    c.drawImage(layer, 0, WIRE_BAND.y0, W, bh);
    const glint = Math.max(this.flashers[0].v, this.flashers[1].v);
    c.save();
    c.globalCompositeOperation = 'lighter';
    if (glint > 0.05) {
      c.globalAlpha = 0.6 * glint;
      c.drawImage(layer, 0, WIRE_BAND.y0, W, bh);
    }
    this.packets = (this.packets + this.dt * (0.09 + Math.min(t.combo, 8) * 0.03)) % 1;
    c.fillStyle = pal.primary;
    for (let i = 0; i < 6; i++) {
      const w = WIRES[i % 3], k = (this.packets + Math.floor(i / 3) / 2 + i * 0.17) % 1;
      const p = wireAt(w, k * w[w.length - 1].s);
      c.globalAlpha = 0.35;
      c.fillRect(p.x - 0.8, p.y - 0.8, 1.6, 1.6);
      c.globalAlpha = 0.9;
      c.fillRect(p.x - 0.3, p.y - 0.3, 0.6, 0.6);
    }
    c.restore();
  }

  private flasherColor(side: number, pal: Palette): string {
    if (this.police > 0) return side ? visualConfig.palette.police.right : visualConfig.palette.police.left;
    return side ? pal.primary : pal.secondary;
  }

  /** The flasher domes: chrome bezel + tinted glass, white-hot when they fire. */
  private drawFlashers(pal: Palette): void {
    const c = this.ctx;
    for (const fl of this.flashers) {
      const col = this.flasherColor(fl.side, pal);
      const r = 3, v = fl.v;
      if (v > 0.01) this.bloom(fl.x, fl.y, 14, col, 0.8 * v);
      // soft shadow + chrome bezel
      c.save();
      c.fillStyle = 'rgba(0,0,0,0.55)';
      c.beginPath();
      c.arc(fl.x + SHADOW.x, fl.y + SHADOW.y, r + 0.7, 0, Math.PI * 2);
      c.fill();
      const bz = c.createLinearGradient(fl.x - r, fl.y - r, fl.x + r, fl.y + r);
      bz.addColorStop(0, '#f4f8ff');
      bz.addColorStop(0.45, '#5d6788');
      bz.addColorStop(1, '#c9d2ea');
      c.beginPath();
      c.arc(fl.x, fl.y, r + 0.6, 0, Math.PI * 2);
      c.fillStyle = bz;
      c.fill();
      // tinted glass: dark and coloured when off, white-hot core when firing
      const g = c.createRadialGradient(fl.x - r * 0.3, fl.y - r * 0.35, 0.1, fl.x, fl.y, r);
      if (v > 0.02) {
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.35 + 0.3 * (1 - v), col);
        g.addColorStop(1, 'rgba(10,10,20,0.9)');
      } else {
        g.addColorStop(0, 'rgba(255,255,255,0.55)');
        g.addColorStop(0.25, col);
        g.addColorStop(1, '#07070f');
      }
      c.beginPath();
      c.arc(fl.x, fl.y, r, 0, Math.PI * 2);
      c.globalAlpha = v > 0.02 ? 1 : 0.55;
      c.fillStyle = g;
      c.fill();
      c.globalAlpha = 0.85;
      c.fillStyle = '#ffffff';
      c.beginPath();
      c.ellipse(fl.x - r * 0.38, fl.y - r * 0.45, r * 0.28, r * 0.15, -0.6, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }
  }

  /**
   * Launch hint: a small dark pill above the flipper zone (below the 1-2-3 inserts), fading in a moment after the ball
   * reaches the plunger and fading out as soon as the player starts pulling, so it never covers live play.
   */
  private drawHint(text: string, input: TableInput): void {
    const h = this.hint;
    if (text) {
      if (!h.text) h.wait = 0.45;
      h.text = text;
    }
    h.wait = Math.max(0, h.wait - this.dt);
    const target = text && !input.plunger && (input.pull ?? -1) < 0 && h.wait <= 0 ? 1 : 0;
    h.a += (target - h.a) * (1 - Math.exp(-this.dt * (target ? 6 : 16)));
    if (!text && h.a < 0.02) { h.text = ''; h.a = 0; }
    if (h.a < 0.02 || !h.text) return;
    const c = this.ctx;
    const lines = h.text.split('\n');
    const y0 = 117.4;
    c.save();
    c.globalAlpha = h.a;
    c.fillStyle = 'rgba(4,5,12,0.78)';
    c.strokeStyle = 'rgba(255,233,92,0.45)';
    c.lineWidth = 0.2;
    c.beginPath();
    c.roundRect(40 - 17, y0 - 2.6, 34, 3.4 * lines.length + 1.8, 1.6);
    c.fill();
    c.stroke();
    lines.forEach((line, i) => this.textCrisp(line, 40, y0 + i * 3.4, 2.3, i ? '#ffe95c' : '#ffffff'));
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
    for (const s of t.slings) {
      if (s.flash < 0.02) continue; // the kicker lamp under the plastic lights the wood around it
      const [p0, p1, p2] = s.pts;
      this.bloom((p0.x + p1.x + p2.x) / 3 + s.nx * 3, (p0.y + p1.y + p2.y) / 3 + s.ny * 3, 16, pal.secondary, 0.5 * s.flash);
    }
    const pulse = 0.5 + 0.5 * Math.sin(this.time * 4);
    if (t.zone === 0 && t.warpLit) this.bloom(WARP.hole.x, WARP.hole.y, 16, pal.accent, 0.22 + 0.12 * pulse);
    if (t.zone === 1 && t.jackpotLit) this.bloom(JACKPOT.x, JACKPOT.y, 14, pal.accent, 0.2 + 0.12 * pulse);
    if (t.phase !== 'warp') {
      for (const b of t.balls) {
        if (b.y > 158 && b.x < 80) continue;
        const sp = Math.min(1, Math.hypot(b.vx, b.vy) / 170);
        this.bloom(b.rx, b.ry, 11, pal.primary, 0.2 + 0.2 * sp);
      }
    }
  }

  // ---------- lit playfield inserts ----------
  /** A printed insert: dark plate + dim pulsing outline, igniting with bloom as `level` -> 1. */
  private insert(path: () => void, x: number, y: number, rad: number, color: string, target: number, phase = 0): void {
    const c = this.ctx;
    const level = this.lamp(x, y, target);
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

  /**
   * Filament lag for anything lamp-lit, keyed by position: ~25 ms to light, ~110 ms afterglow, so chasing arrows
   * smear like real bulbs instead of strobing.
   */
  private lamp(x: number, y: number, target: number): number {
    const key = Math.round(x * 10) * 4096 + Math.round(y * 10);
    const prev = this.lamps.get(key) ?? target;
    const k = 1 - Math.exp(-this.dt / (target > prev ? 0.025 : 0.11));
    const level = prev + (target - prev) * k;
    this.lamps.set(key, level);
    return level;
  }

  /**
   * A printed playfield callout with a lamp behind it. Unlit it is still clearly readable (a dark plate with the
   * words printed in the feature's own colour); lit, the plate fills with light and the words knock out dark, like
   * a backlit insert. The two states never look alike, even in a fast glance.
   * `x` is the centre, or the left edge with align 'left'.
   */
  private decal(text: string, x: number, y: number, size: number, color: string, target: number, align: 'center' | 'left' = 'center'): void {
    const c = this.ctx;
    const w = text.length * size * 0.62 + size * 0.9, h = size * 1.3;
    const cx = align === 'left' ? x + w / 2 : x;
    const lv = this.lamp(cx, y + 0.01, Math.max(0, Math.min(1, target)));
    if (lv > 0.02) this.bloom(cx, y, w * 0.85, color, 0.35 * lv);
    c.save();
    c.beginPath();
    c.roundRect(cx - w / 2, y - h / 2, w, h, h * 0.3);
    c.fillStyle = 'rgba(6,8,16,0.88)';
    c.fill();
    if (lv > 0.02) {
      c.globalAlpha = Math.min(1, lv * 1.1);
      c.fillStyle = color;
      c.fill();
      c.globalAlpha = 0.5 * lv; // hot centre of the lamp behind the plastic
      const g = c.createRadialGradient(cx, y, 0, cx, y, w / 2);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = g;
      c.fill();
    }
    c.globalAlpha = 0.45 + 0.5 * lv;
    c.strokeStyle = color;
    c.lineWidth = 0.18;
    c.stroke();
    c.font = `bold ${size}px "Courier New", monospace`;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    if (lv > 0.5) {
      c.globalAlpha = 1;
      c.fillStyle = '#05060c';
    } else {
      c.globalAlpha = 0.82 * (1 - lv);
      c.fillStyle = color;
    }
    c.fillText(text, cx, y + size * 0.04);
    c.restore();
  }

  private drawInserts(t: Table, pal: Palette): void {
    const c = this.ctx;
    const disc = (x: number, y: number, r: number) => () => c.arc(x, y, r, 0, Math.PI * 2);

    // -- shot arrows ("shoot the flashing light"): every strip points at its shot and chases toward it while the shot is
    //    lit (the left orbit also for a lit portal / cache); the right orbit lights with the hit combo / overclock
    const leftLit = t.zone === 0 ? t.warpLit : t.jackpotLit;
    const comboLit = Math.min(3, Math.floor(t.combo / 2));
    for (const id of ['LO', 'RAMP', 'RO', 'SCOOP'] as const) {
      const a = SHOT_LAMPS[id], st = t.shotState(id);
      const col = st !== 'none' ? this.stateColor(st, pal) : id === 'LO' ? pal.secondary : pal.primary;
      const rot = Math.atan2(a.dx, -a.dy);
      for (let i = 0; i < a.n; i++) {
        const x = a.x - a.dx * 5.5 * i, y = a.y - a.dy * 5.5 * i;
        let lv = id === 'LO' ? this.arrowBoost * Math.max(0, 1 - i * 0.12) : 0;
        if (id === 'RO') {
          lv = a.n - 1 - i < comboLit ? 0.9 : 0;
          if (t.overclock) lv = Math.max(0, 1 - Math.abs(i - ((this.time * 5) % (a.n + 1))) * 0.5);
        }
        if (st !== 'none' || (id === 'LO' && leftLit)) lv = Math.max(lv, Math.max(0, 1 - Math.abs((a.n - 1 - i) - ((this.time * 3.2) % (a.n + 1))) * 0.55));
        const tri = () => {
          const p = (px: number, py: number) => [x + px * Math.cos(rot) - py * Math.sin(rot), y + px * Math.sin(rot) + py * Math.cos(rot)] as const;
          const [x0, y0] = p(0, -1.86), [x1, y1] = p(-1.74, 1.5), [x2, y2] = p(1.74, 1.5);
          c.moveTo(x0, y0); c.lineTo(x1, y1); c.lineTo(x2, y2); c.closePath();
        };
        this.insert(tri, x, y, 2.2, col, lv, -i * 0.8);
      }
    }

    // -- circular target badges: LINK charge (zone 1) / DATA-cache charge (zone 2)
    const filled = t.zone === 0
      ? (t.warpLit ? 3 : Math.floor((t.warpCharge / t.warpNeed) * 3))
      : (t.jackpotLit ? 3 : Math.floor((t.jackpotHits / JACKPOT.hitsToLight) * 3));
    const labels = t.zone === 0 ? ['1', '2', '3'] : ['D', 'A', 'T'];
    INSERTS.badges.x.forEach((x, i) => {
      const lit = i < filled;
      const col = lit ? pal.accent : pal.violet;
      const by = INSERTS.badges.y;
      this.insert(disc(x, by, 2.9), x, by, 2.9, col, lit ? 0.85 + 0.15 * Math.sin(this.time * 6) : 0, i);
      this.textCrisp(labels[i], x, by + 0.15, 2.3, lit ? '#06130a' : DIM, lit ? 'rgba(255,255,255,0.0)' : '#05060c');
    });

    // -- central status ring: combo meter; full ring = overclock
    const cx = INSERTS.ring.x, cy = INSERTS.ring.y, R = INSERTS.ring.r, N = 20;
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
    this.textCrisp(`x${t.totalMult}`, cx, cy - 0.2, 3.4, t.overclock ? '#ffffff' : litN > 0 ? pal.primary : '#9fb0d8');
    this.decal('MULT', INSERTS.mult.x, INSERTS.mult.y, 1.5, pal.primary, t.overclock ? 0.75 + 0.25 * Math.sin(this.time * 9) : t.totalMult > 1 ? 0.8 : 0);

    // -- "WARP" callout beside the left orbit
    if (t.zone === 0) {
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 5);
      this.decal('WARP', 14, 40, 2.4, pal.accent, t.warpLit ? 0.7 + 0.3 * pulse : 0);
    }
    this.drawLanes(t, pal);
    this.drawChain(t, pal);
  }

  // ---------- hardware ----------
  /** Drop targets, the left-orbit spinner, the kickback, the outlane posts and the ramp's mouth. */
  private drawShotParts(t: Table, pal: Palette): void {
    const c = this.ctx;
    // ramp mouth: a dark recess between its two guide walls, lit with the shot colour
    const st = t.shotState('RAMP');
    const mx = (RAMP.mouth.x0 + RAMP.mouth.x1) / 2;
    c.save();
    c.fillStyle = 'rgba(0,0,0,0.55)';
    c.beginPath();
    c.moveTo(22, 74); c.lineTo(20.5, 60); c.lineTo(27.5, 58); c.lineTo(29, 72); c.closePath();
    c.fill();
    c.restore();
    if (st !== 'none') this.bloom(mx, RAMP.mouth.enterY, 9, this.stateColor(st, pal), 0.25 + 0.15 * Math.sin(this.time * 7));
    // drop targets: a lit face while up, a dark slot (and a flash) once knocked down
    DROPS.targets.forEach((d, i) => {
      c.save();
      c.translate(d.x, d.y);
      c.rotate(d.angle);
      const down = t.drops[i];
      if (down) {
        c.fillStyle = '#05060c';
        c.fillRect(-DROPS.halfLen, -0.3, DROPS.halfLen * 2, 0.6);
      } else {
        c.fillStyle = 'rgba(0,0,0,0.45)';
        c.fillRect(-DROPS.halfLen + 0.3, -DROPS.halfThick + 0.5, DROPS.halfLen * 2, DROPS.halfThick * 2);
        c.fillStyle = '#ffe95c';
        c.fillRect(-DROPS.halfLen, -DROPS.halfThick, DROPS.halfLen * 2, DROPS.halfThick * 2);
        c.fillStyle = 'rgba(255,255,255,0.6)';
        c.fillRect(-DROPS.halfLen, -DROPS.halfThick, DROPS.halfLen * 2, 0.25);
      }
      c.restore();
      if (t.dropFlash[i] > 0) this.bloom(d.x, d.y, 6, '#ffe95c', 0.6 * t.dropFlash[i]);
    });
    // spinner: a flat plate on a wire across the left orbit, its width follows the spin (cos of the angle)
    const sw = Math.abs(Math.cos(t.spinnerAngle));
    c.save();
    c.strokeStyle = '#9aa6c8';
    c.lineWidth = 0.25;
    c.beginPath();
    c.moveTo(SPINNER.x - SPINNER.halfW - 0.4, SPINNER.y);
    c.lineTo(SPINNER.x + SPINNER.halfW + 0.4, SPINNER.y);
    c.stroke();
    c.fillStyle = sw > 0.5 ? '#c9d2ee' : '#5a6488';
    c.fillRect(SPINNER.x - SPINNER.halfW, SPINNER.y - 0.9 * sw, SPINNER.halfW * 2, 1.8 * sw + 0.15);
    c.restore();
    if (Math.abs(t.spinnerOmega) > 4) this.bloom(SPINNER.x, SPINNER.y, 6, pal.secondary, Math.min(0.5, Math.abs(t.spinnerOmega) / 120));
    // kickback: the plunger plate at the bottom of the left outlane + its arrow lamp
    const ky = KICKBACK.sensorY + 6, kl = t.kickbackLit ? 0.75 + 0.25 * Math.sin(this.time * 8) : t.kickbackFlash;
    c.fillStyle = '#2a3050';
    c.fillRect(KICKBACK.x - 1.6, ky, 3.2, 1.2);
    c.fillStyle = '#c9d2ee';
    c.fillRect(KICKBACK.x - 1.4, ky - 0.5 - 2 * t.kickbackFlash, 2.8, 0.6);
    this.insert(() => {
      c.moveTo(KICKBACK.x + 0.2, 134); c.lineTo(KICKBACK.x - 1.4, 138); c.lineTo(KICKBACK.x + 1.8, 138); c.closePath();
    }, KICKBACK.x + 0.2, 136, 2, pal.accent, kl, 0);
    // rubber posts on the outlane dividers
    for (const p of POSTS) {
      c.fillStyle = '#05060c';
      c.beginPath(); c.arc(p.x + 0.3, p.y + 0.5, p.r + 0.3, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#c9d2ee';
      c.beginPath(); c.arc(p.x, p.y, p.r, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#ffffff';
      c.beginPath(); c.arc(p.x - 0.3, p.y - 0.3, p.r * 0.35, 0, Math.PI * 2); c.fill();
    }
  }

  /** Slingshots: rubberised neon face band that flexes on impact, inner truss bracing, metal corner posts. */
  private drawSlings(t: Table, pal: Palette): void {
    const c = this.ctx;
    for (const s of t.slings) {
      const [p0, p1, p2] = s.pts;
      const cx = (p0.x + p1.x + p2.x) / 3, cy = (p0.y + p1.y + p2.y) / 3;
      const ins = (p: { x: number; y: number }) => ({ x: p.x + (cx - p.x) * 0.3, y: p.y + (cy - p.y) * 0.3 });
      const [q0, q1, q2] = [ins(p0), ins(p1), ins(p2)];
      const f = s.flash;

      const spr = this.artOn.sling ? art(cx > 40 ? 'slingshot-right' : 'slingshot-left') : null;
      if (spr) { // art-pack acrylic slingshot assembly: sprite + kick flash + the live rubber band on the collider face
        const xs = [p0.x, p1.x, p2.x], ys = [p0.y, p1.y, p2.y];
        const x0 = Math.min(...xs) - 1.1, x1 = Math.max(...xs) + 1.1, y0 = Math.min(...ys) - 1.1, y1 = Math.max(...ys) + 1.1;
        c.drawImage(spr, x0, y0, x1 - x0, y1 - y0);
        if (f > 0.02) {
          c.save();
          c.beginPath();
          c.moveTo(p0.x, p0.y); c.lineTo(p1.x, p1.y); c.lineTo(p2.x, p2.y); c.closePath();
          c.clip();
          c.globalCompositeOperation = 'lighter';
          c.globalAlpha = Math.min(0.75, f * 0.7);
          c.fillStyle = pal.secondary;
          c.fillRect(x0, y0, x1 - x0, y1 - y0);
          c.restore();
        }
        const bulge = -1.5 * f * Math.cos((1 - f) * Math.PI * 2.6);
        const mx = (s.a.x + s.b.x) / 2 + s.nx * (0.5 + bulge), my = (s.a.y + s.b.y) / 2 + s.ny * (0.5 + bulge);
        c.save();
        c.lineCap = 'round';
        c.beginPath();
        c.moveTo(s.a.x + s.nx * 0.5, s.a.y + s.ny * 0.5);
        c.quadraticCurveTo(mx, my, s.b.x + s.nx * 0.5, s.b.y + s.ny * 0.5);
        c.strokeStyle = '#090a13';
        c.lineWidth = 1.5;
        c.stroke();
        c.strokeStyle = f > 0.1 ? '#ffffff' : pal.secondary;
        c.lineWidth = 0.45;
        c.stroke();
        c.restore();
        continue;
      }

      // body: dark translucent plate with a colour wash that flares on impact
      c.beginPath();
      c.moveTo(p0.x, p0.y);
      c.lineTo(p1.x, p1.y);
      c.lineTo(p2.x, p2.y);
      c.closePath();
      // smoked acrylic plastic: solid and dark, lit from inside only when the kicker fires
      const g = c.createLinearGradient(p1.x, p1.y, s.a.x + s.nx * 6, s.a.y + s.ny * 6);
      g.addColorStop(0, '#0b0d1c');
      g.addColorStop(1, '#1a1030');
      c.fillStyle = g;
      c.fill();
      c.save();
      c.fillStyle = pal.secondary;
      c.globalAlpha = 0.06 + f * 0.4;
      c.fill();
      // bevelled plastic edge catching the overhead light
      c.strokeStyle = 'rgba(200,210,255,0.22)';
      c.lineWidth = 0.25;
      c.stroke();
      c.restore();

      // internal truss bracing: inset triangle + struts to the corners + a diagonal cross-brace
      c.save();
      c.strokeStyle = pal.secondary;
      c.globalAlpha = 0.22 + f * 0.5;
      c.lineWidth = 0.18;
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
      this.neonLite(c, f > 0.1 ? '#ffffff' : pal.secondary, 0.42, 0.45 + f * 1.2);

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
      c.lineWidth = 0.55;
      c.stroke();
      c.setLineDash([0.5, 0.9]); // rubber ridges
      c.strokeStyle = 'rgba(255,255,255,0.4)';
      c.lineWidth = 0.2;
      c.beginPath();
      c.moveTo(s.a.x + s.nx * 1.1, s.a.y + s.ny * 1.1);
      c.quadraticCurveTo(mx + s.nx * 0.6, my + s.ny * 0.6, s.b.x + s.nx * 1.1, s.b.y + s.ny * 1.1);
      c.stroke();
      c.restore();

      // raised printed plastic cap screwed onto the posts: it stands higher than the rubber, so its shadow falls
      // further, and the kicker lights it from underneath
      const k = 0.13;
      const cp = [p0, p1, p2].map((p) => ({ x: p.x + (cx - p.x) * k, y: p.y + (cy - p.y) * k }));
      const cap = (dx = 0, dy = 0) => {
        c.beginPath();
        cp.forEach((p, i) => (i ? c.lineTo(p.x + dx, p.y + dy) : c.moveTo(p.x + dx, p.y + dy)));
        c.closePath();
      };
      c.save();
      c.lineJoin = 'round';
      cap(SHADOW.x * 1.5, SHADOW.y * 1.5);
      c.fillStyle = 'rgba(0,0,0,0.4)';
      c.fill();
      cap();
      c.fillStyle = 'rgba(14,10,30,0.82)';
      c.fill();
      c.fillStyle = pal.secondary;
      c.globalAlpha = 0.16 + f * 0.55;
      c.fill();
      // printed art: racing stripes running parallel to the rubber face
      c.save();
      cap();
      c.clip();
      c.lineWidth = 0.38;
      [0.3, 0.42, 0.54].forEach((u, i) => {
        c.strokeStyle = i === 1 ? pal.accent : pal.primary;
        c.globalAlpha = (i === 1 ? 0.7 : 0.45) + f * 0.3;
        c.beginPath();
        c.moveTo(s.a.x + (cx - s.a.x) * u * 2 - (s.b.x - s.a.x) * 0.3, s.a.y + (cy - s.a.y) * u * 2 - (s.b.y - s.a.y) * 0.3);
        c.lineTo(s.b.x + (cx - s.b.x) * u * 2 + (s.b.x - s.a.x) * 0.3, s.b.y + (cy - s.b.y) * u * 2 + (s.b.y - s.a.y) * 0.3);
        c.stroke();
      });
      c.restore();
      // moulded edge: dark lip below, lit bevel above
      c.globalAlpha = 1;
      cap(0.08, 0.12);
      c.strokeStyle = 'rgba(0,0,0,0.7)';
      c.lineWidth = 0.4;
      c.stroke();
      cap(-0.06, -0.09);
      c.strokeStyle = f > 0.1 ? '#ffffff' : 'rgba(215,225,255,0.75)';
      c.lineWidth = 0.22;
      c.stroke();
      // glossy plastic: the overhead light reflected across the top of the cap
      cap();
      const gl = c.createLinearGradient(cp[0].x, cp[0].y - 4, cx, cy + 4);
      gl.addColorStop(0, 'rgba(255,255,255,0.16)');
      gl.addColorStop(0.5, 'rgba(255,255,255,0.03)');
      gl.addColorStop(1, 'rgba(255,255,255,0)');
      c.fillStyle = gl;
      c.fill();
      c.restore();

      // chrome corner posts (their nuts hold the cap down)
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

  /**
   * General-illumination sag: on a real machine a big coil (knocker, scoop eject, multiball) pulls the shared supply
   * down for a moment and the playfield lamps visibly brown out. Drawn over the static art but under the inserts,
   * which (like controlled lamps / flashers) stay at full brightness.
   */
  private drawGiDip(t: Table): void {
    if (t.giDip < 0.01) return;
    const c = this.ctx;
    const flicker = 0.75 + 0.25 * Math.sin(this.time * 2 * Math.PI * 30); // mains-rate shimmer while it recovers
    c.save();
    c.globalAlpha = Math.min(0.45, t.giDip * 0.42 * flicker);
    c.fillStyle = '#000000';
    c.fillRect(-4, 0, W + 8, H);
    c.restore();
  }

  /** "56K" cyber-turbine bumpers: chrome ring, neon ring, spinning blades, translucent dome cap. */
  private drawBumpers(t: Table): void {
    const c = this.ctx;
    for (const b of t.bumpers) {
      const f = b.flash;
      const { x, y } = b;
      // the coil yanks the metal ring down onto the ball: from above it shrinks a touch and drops into shadow
      const pull = Math.min(1, b.coil);
      const r = b.r - pull * 0.55;
      const hot = f > 0.25;

      const bspr = this.artOn.bumper ? art('bumper-56k') : null;
      if (bspr) { // art-pack 56K pop bumper: the coil pulls it down (scale), a hit flashes it in the bumper's colour
        const w = ((r + 0.3) * 2) / 0.94, h = w * (bspr.naturalHeight / bspr.naturalWidth);
        const dx = x - w / 2, dy = y - h * 0.46;
        c.drawImage(bspr, dx, dy, w, h);
        // the sprite is one fixed colour scheme: a soft underglow keeps each bumper's own colour (and the zone palette)
        this.bloom(x, y, b.r * 1.35, b.color, 0.2 + Math.min(0.7, f * 0.7));
        if (hot) this.bloom(x, y, b.r * 0.9, '#ffffff', 0.35);
        continue;
      }

      // outer chrome ring + dark turbine housing: one pre-rendered sprite (scaled down a touch while pulled)
      const base = this.sprite('bumper-base', b.r, (s) => {
        const R = b.r;
        const chrome = s.createLinearGradient(-R, -R, R, R);
        chrome.addColorStop(0, '#f4f8ff');
        chrome.addColorStop(0.3, '#8d98b8');
        chrome.addColorStop(0.55, '#262c46');
        chrome.addColorStop(0.8, '#9aa5c4');
        chrome.addColorStop(1, '#ffffff');
        s.beginPath();
        s.arc(0, 0, R - 0.4, 0, Math.PI * 2);
        s.strokeStyle = chrome;
        s.lineWidth = 1.1;
        s.stroke();
        const hg = s.createRadialGradient(0, 0, 0.5, 0, 0, R - 0.9);
        hg.addColorStop(0, '#05060d');
        hg.addColorStop(0.7, '#0d1126');
        hg.addColorStop(1, '#1a2040');
        s.beginPath();
        s.arc(0, 0, R - 0.95, 0, Math.PI * 2);
        s.fillStyle = hg;
        s.fill();
      });
      const half = (b.r + 0.2) * (r / b.r);
      c.drawImage(base, x - half, y - half, half * 2, half * 2);
      if (pull > 0.05) {
        c.beginPath();
        c.arc(x, y + pull * 0.35, b.r - 0.2, 0, Math.PI * 2);
        c.strokeStyle = `rgba(0,0,0,${0.55 * pull})`;
        c.lineWidth = 0.7;
        c.stroke();
      }

      // neon ring just inside the chrome
      c.beginPath();
      c.arc(x, y, r - 1.45, 0, Math.PI * 2);
      this.neonLite(c, hot ? '#ffffff' : b.color, 0.55, 0.8 + f * 1.2);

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
      c.beginPath();
      c.arc(x, y, dr, 0, Math.PI * 2);
      c.fillStyle = 'rgba(6,8,18,0.7)';
      c.fill();
      c.save();
      c.fillStyle = b.color;
      c.globalAlpha = 0.28 + f * 0.6;
      c.fill();
      c.restore();
      c.beginPath();
      c.arc(x, y, dr, 0, Math.PI * 2);
      c.strokeStyle = hot ? '#ffffff' : b.color;
      c.globalAlpha = 0.9;
      c.lineWidth = 0.3;
      c.stroke();
      c.globalAlpha = 1;
      // glass: shading + specular glint, pre-rendered
      const D = b.r * 0.58;
      const glass = this.sprite('bumper-glass', D, (s) => {
        const dome = s.createRadialGradient(-D * 0.35, -D * 0.45, 0.1, 0, 0, D);
        dome.addColorStop(0, 'rgba(255,255,255,0.75)');
        dome.addColorStop(0.35, 'rgba(255,255,255,0.12)');
        dome.addColorStop(1, 'rgba(0,0,0,0.55)');
        s.beginPath();
        s.arc(0, 0, D, 0, Math.PI * 2);
        s.fillStyle = dome;
        s.fill();
        s.fillStyle = 'rgba(255,255,255,0.8)';
        s.beginPath();
        s.ellipse(-D * 0.36, -D * 0.5, D * 0.3, D * 0.14, -0.6, 0, Math.PI * 2);
        s.fill();
      });
      const gh = (D + 0.2) * (dr / D);
      c.drawImage(glass, x - gh, y - gh, gh * 2, gh * 2);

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
    const lx = x + r + 1.6;
    this.decal(label, lx, y + 0.3, 1.7, LINK_BLUE, lit ? 0.75 + 0.25 * pulse : 0, 'left');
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
    if (t.zone !== 0) return;
    const left = t.ballSaveUntil - t.clock;
    // blinks faster as the save is about to expire
    const rate = left < 2 ? 10 : 4;
    const on = left > 0 && Math.floor(this.time * rate) % 2 === 0;
    this.decal('SAVE', 40, 146.5, 1.6, '#ffe95c', on ? 1 : 0);
  }

  /**
   * BBS DOOR GAME: the camera cuts to the mini table (world x0.. at DOOR.view x; see DOOR in constants.ts). The status
   * bar, hint, touch glow and warp overlay stay in table space, the balls, sparks and popups are drawn in door space.
   */
  private drawDoor(t: Table, pal: Palette, sx: number, sy: number, input: TableInput, hint: string): void {
    const c = this.ctx, D = DOOR, k = D.view, px = this.px;
    const X = (x: number): number => D.x0 + x, Y = (y: number): number => D.y0 + y;
    const doorSpace = (): void => c.setTransform(px * k, 0, 0, px * k, (sx - D.x0 * k) * px, (HEADER + sy - D.y0 * k) * px);
    const tableSpace = (): void => c.setTransform(px, 0, 0, px, sx * px, (HEADER + sy) * px);
    const vw = W / k, vh = H / k;
    doorSpace();
    c.fillStyle = '#0a0d22';
    c.fillRect(D.x0 - 3, D.y0 - 3, vw + 6, vh + 6);
    c.fillStyle = 'rgba(25,240,255,0.06)';
    for (let x = 0; x <= D.w; x += 2.5) c.fillRect(X(x), D.y0, 0.06, vh);
    for (let y = 0; y <= vh; y += 2.5) c.fillRect(D.x0, Y(y), D.w, 0.06);
    c.fillStyle = '#05060f';
    c.fillRect(X(D.w), D.y0 - 3, vw - D.w + 3, vh + 6);
    c.globalAlpha = 0.35;
    this.text('THE BACK ROOM BBS', X(25), Y(74), 2.1, '#5ff8ff', 'center', false);
    c.globalAlpha = 0.4;
    this.text('DOOR GAME v1.0  (C)1998', X(25), Y(77.5), 1.3, '#ff2bd6', 'center', false);
    c.globalAlpha = 1;
    // walls: gunmetal with a neon strip
    const wall = (): void => { c.beginPath(); doorWalls().forEach(([x, y], i) => (i ? c.lineTo(X(x), Y(y)) : c.moveTo(X(x), Y(y)))); };
    c.lineJoin = 'round'; c.lineCap = 'round';
    wall(); c.strokeStyle = '#3a4266'; c.lineWidth = 1.3; c.stroke();
    wall(); this.neon(c, '#19f0ff', 0.5, 6);
    // mini bumpers
    D.bumpers.forEach((b, i) => {
      const f = t.doorFlash[i], r = D.bumperR, x = X(b.x), y = Y(b.y);
      this.bloom(x, y, r * 2.6, '#19f0ff', 0.18 + 0.6 * f);
      c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fillStyle = '#141a36'; c.fill();
      c.beginPath(); c.arc(x, y, r * 0.55, 0, Math.PI * 2); c.fillStyle = f > 0.3 ? '#ffffff' : '#19f0ff'; c.fill();
      c.beginPath(); c.arc(x, y, (r - 0.3) * (1 - 0.1 * t.doorCoil[i]), 0, Math.PI * 2);
      c.strokeStyle = f > 0.3 ? '#ffffff' : '#19f0ff'; c.lineWidth = 0.6; c.stroke();
    });
    // B-B-S targets
    D.targets.forEach((g, i) => {
      const lit = t.doorTargets[i], f = t.doorFlash[3 + i], r = D.targetR + 0.4, x = X(g.x), y = Y(g.y);
      if (lit || f > 0) this.bloom(x, y, r * 3, '#ffe95c', (lit ? 0.35 : 0) + 0.5 * f);
      c.beginPath(); c.roundRect(x - r, y - r, r * 2, r * 2, 0.6);
      c.fillStyle = f > 0.4 ? '#ffffff' : lit ? '#ffe95c' : '#4a5378'; c.fill();
      this.textCrisp(D.letters[i], x, y + 0.1, 2.4, '#05060c', 'rgba(0,0,0,0)');
    });
    // the SYSOP hole
    const h = D.hole, hx = X(h.x), hy = Y(h.y), blink = t.doorJackpotLit && Math.floor(this.time * 6) % 2 === 0;
    if (t.doorJackpotLit || t.doorHoleFlash > 0) this.bloom(hx, hy, h.r * 3.5, '#ffe95c', Math.max(t.doorJackpotLit ? (blink ? 0.6 : 0.35) : 0, t.doorHoleFlash));
    c.beginPath(); c.arc(hx, hy, h.r, 0, Math.PI * 2); c.fillStyle = '#000000'; c.fill();
    c.strokeStyle = t.doorJackpotLit ? (blink ? '#ffffff' : '#ffe95c') : '#4a5378'; c.lineWidth = 0.45; c.stroke();
    c.globalAlpha = t.doorJackpotLit ? 1 : 0.45;
    this.textCrisp('SYSOP', hx, hy + h.r + 1.6, 1.4, '#ffe95c');
    c.globalAlpha = 1;
    // mini flippers (same angles as the main ones)
    const F = D.flipper;
    ([[F.left, t.leftDraw, t.leftHeld], [F.right, t.rightDraw, t.rightHeld]] as const).forEach(([pv, a, held]) => {
      c.save();
      c.translate(X(pv.x), Y(pv.y));
      c.rotate(a);
      const r = F.radius, tr = r * 0.6, len = F.length;
      c.beginPath();
      c.moveTo(0, -r); c.lineTo(len - tr, -tr); c.arc(len - tr, 0, tr, -Math.PI / 2, Math.PI / 2); c.lineTo(0, r); c.arc(0, 0, r, Math.PI / 2, -Math.PI / 2);
      c.closePath();
      c.fillStyle = '#eef2fb'; c.fill();
      c.strokeStyle = held ? '#ffffff' : '#19f0ff'; c.lineWidth = 0.3; c.stroke();
      c.restore();
    });
    // table space: the status bar and the clock column
    tableSpace();
    this.drawApron(t, pal);
    const frac = Math.max(0, Math.min(1, t.doorT / D.time)), cx = D.w * k + (W - D.w * k) / 2;
    this.text('TIME', cx, 8, 1.3 * k, '#8f9ac4', 'center', false);
    c.fillStyle = '#0b0e1e';
    c.fillRect(cx - 2.5, 12.8, 5, 134.4);
    const col = frac > 0.4 ? '#5ff8ff' : frac > 0.2 ? '#ffb400' : '#ff3b30';
    this.bloom(cx, 146 - 66 * frac, 6, col, 0.25);
    c.fillStyle = col;
    c.fillRect(cx - 1.75, 146.4 - 132.8 * frac, 3.5, 132.8 * frac);
    this.text(`${Math.ceil(Math.max(0, t.doorT))}`, cx, 152, 3.2, '#ffffff', 'center', false);
    // door space again: balls, sparks, popups over the board
    doorSpace();
    this.drawBall(t, pal);
    this.fx.draw(c);
    this.drawPopups(t, pal);
    tableSpace();
    this.drawHint(hint, input);
    this.drawTouchGlow(pal);
    this.drawTension(t, pal);
    if (t.phase === 'warp') this.drawWarp(t, pal);
  }

  /** The apron status bar (same layout as the Pixi one, see visualConfig.apron): face window + BALL / MULT / P1 / keys / tilt. */
  private dualPts: number[] = [];
  private drawApron(t: Table, pal: Palette): void {
    const c = this.ctx, A = visualConfig.apron, b = A.bar, f = A.face;
    c.save();
    c.beginPath();
    c.roundRect(b.x, b.y, b.w, b.h, 0.8);
    c.fillStyle = '#2a3150';
    c.fill();
    c.lineWidth = 0.3;
    c.strokeStyle = 'rgba(140,150,192,0.9)';
    c.stroke();
    const cy = b.y + 0.7, ch = b.h - 1.3;
    const cell = (x: number, w: number): void => {
      c.fillStyle = '#0b0d18';
      c.fillRect(x, cy, w, ch);
      c.lineWidth = 0.22;
      c.strokeStyle = '#05060c';
      c.beginPath(); c.moveTo(x, cy + ch); c.lineTo(x, cy); c.lineTo(x + w, cy); c.stroke();
      c.strokeStyle = '#7d86a8';
      c.beginPath(); c.moveTo(x + w, cy); c.lineTo(x + w, cy + ch); c.lineTo(x, cy + ch); c.stroke();
    };
    cell(3, 10.5); cell(14.5, 9.5); cell(25, 8.6); cell(46.4, 14.6); cell(62, 15);
    for (const [s, x] of [['BALL', 8.25], ['MULT', 19.25], ['P1', 29.3], ['ROOT KEYS', 53.7], ['TILT', 69.5]] as const) {
      this.text(s, x, b.y + 1.55, 1.15, '#8f9ac4', 'center', false);
    }
    this.text(String(Math.max(0, t.ballsLeft)), 8.25, b.y + 4.25, 3.6, A.ballColor, 'center', false);
    this.text(`x${t.totalMult}`, 19.25, b.y + 4.25, 2.8, '#ffe95c', 'center', false);
    this.text(t.player?.tag ?? '---', 29.3, b.y + 4.25, 2.4, t.player?.color ?? '#ffffff', 'center', false);
    const k = t.rootKeys, have = [k.lock, k.core, k.mainframe];
    'LCM'.split('').forEach((ch2, i) => {
      const x = 48.4 + i * 4.3;
      c.fillStyle = have[i] ? '#ffe95c' : '#3a4060';
      c.beginPath(); c.roundRect(x, b.y + 2.4, 3, 3.1, 0.35); c.fill();
      this.text(ch2, x + 1.5, b.y + 4.35, 1.5, '#05060c', 'center', false);
    });
    const lit = Math.min(6, Math.round(t.tilt * 6));
    for (let i = 0; i < 6; i++) {
      c.fillStyle = i < lit ? (t.tilted || i >= 4 ? '#ff3b30' : '#ffb400') : '#2a3150';
      c.fillRect(63.4 + i * 2.2, b.y + 2.5, 1.6, 2.9);
    }
    // face window
    const face = this.face, col = face?.color ?? '#5f6a90';
    this.bloom(f.x + f.w / 2, f.y + f.h / 2, 9, face?.expr === 'god' ? '#ffe95c' : face?.expr === 'dead' ? '#ff2a2a' : col, face ? 0.22 : 0.06);
    c.beginPath(); c.roundRect(f.x - 0.35, f.y - 0.35, f.w + 0.7, f.h + 0.7, 0.9);
    c.fillStyle = '#1a1f36'; c.fill();
    c.lineWidth = 0.35; c.strokeStyle = col; c.stroke();
    c.beginPath(); c.roundRect(f.x, f.y, f.w, f.h, 0.6);
    c.fillStyle = '#070912'; c.fill();
    const dualOn = t.phase !== 'menu' && !t.inDoor && (t.multi === 'dual' || t.dualProgress > 0);
    if (dualOn) { // DUAL LINK meter round the window
      const m = 0.85, dc = dualColor(t.multi === 'dual', t.dualNeed - t.dualT, this.time);
      const n = perimeter(f.x - m, f.y - m, f.w + 2 * m, f.h + m, t.dualProgress, this.dualPts);
      c.beginPath();
      c.moveTo(this.dualPts[0], this.dualPts[1]);
      for (let i = 1; i < n; i++) c.lineTo(this.dualPts[i * 2], this.dualPts[i * 2 + 1]);
      c.save();
      c.globalAlpha = dc.alpha;
      c.lineWidth = 0.55; c.lineCap = 'round'; c.lineJoin = 'round';
      c.strokeStyle = dc.color;
      c.stroke();
      c.restore();
    }
    if (face) {
      const key = faceKey(face);
      if (!this.faceCv) { this.faceCv = document.createElement('canvas'); this.faceCv.width = FACE_W; this.faceCv.height = FACE_H; }
      if (key !== this.faceKeyNow) {
        this.faceKeyNow = key;
        const fc = this.faceCv.getContext('2d')!;
        const img = fc.createImageData(FACE_W, FACE_H);
        paintFace(img.data, face);
        fc.putImageData(img, 0, 0);
      }
      const s = Math.min((f.w - 1) / FACE_W, (f.h - 1) / FACE_H);
      c.imageSmoothingEnabled = false;
      c.drawImage(this.faceCv, f.x + (f.w - FACE_W * s) / 2, f.y + f.h - 0.5 - FACE_H * s, FACE_W * s, FACE_H * s);
      c.imageSmoothingEnabled = true;
    } else {
      this.text('NO', f.x + f.w / 2, f.y + f.h / 2 - 0.9, 1.3, '#5f6a90', 'center', false);
      this.text('CARRIER', f.x + f.w / 2, f.y + f.h / 2 + 0.9, 1.3, '#5f6a90', 'center', false);
    }
    c.restore();
    void pal;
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
  /**
   * Flippers: solid pearl-white bats with a neon rubber ring, so they are the highest-contrast thing at the bottom of
   * the table. A cast shadow (same light as everything else) lifts them off the playfield; holding one lights the
   * rubber white-hot and throws light on the wood. No shadowBlur: the glow is a cheap additive light pool.
   */
  private drawFlippers(t: Table, pal: Palette): void {
    const c = this.ctx;
    const r = FLIPPER.radius;
    const tipR = r * 0.6;
    const tip = FLIPPER.length - tipR; // tip cap centre: the tapered tip ends exactly at FLIPPER.length
    const body = (grow = 0) => {
      c.beginPath();
      c.moveTo(0, -r - grow);
      c.lineTo(tip, -tipR - grow);
      c.arc(tip, 0, tipR + grow, -Math.PI / 2, Math.PI / 2);
      c.lineTo(0, r + grow);
      c.arc(0, 0, r + grow, Math.PI / 2, -Math.PI / 2);
      c.closePath();
    };
    const one = (px: number, py: number, ang: number, held: boolean, side: number) => {
      // side: local-y sign of the TOP (ball-hitting) face: left flipper = -1, right flipper = +1
      const midX = px + Math.cos(ang) * FLIPPER.length * 0.5, midY = py + Math.sin(ang) * FLIPPER.length * 0.5;
      if (held) this.bloom(midX, midY, 13, pal.primary, 0.32);
      // cast shadow: hard core + soft fringe
      c.save();
      c.translate(px + SHADOW.x, py + SHADOW.y);
      c.rotate(ang);
      body(0.35);
      c.fillStyle = 'rgba(0,0,0,0.28)';
      c.fill();
      body();
      c.fillStyle = 'rgba(0,0,0,0.5)';
      c.fill();
      c.restore();

      c.save();
      c.translate(px, py);
      c.rotate(ang);
      // pearl plastic bat, lit from above: bright on the top face, shading toward the underside
      const g = c.createLinearGradient(0, side * r, 0, -side * r);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.6, '#eef2fb');
      g.addColorStop(1, '#aab4cf');
      // the bat is drawn a hair wider than its collider so it reads as a solid paddle at phone size
      body(0.2);
      c.fillStyle = '#05060c';
      c.fill();
      body(0.05);
      c.fillStyle = held ? '#ffffff' : pal.primary; // coloured rubber ring (the part that actually hits the ball)
      c.fill();
      body(-0.32);
      c.fillStyle = g;
      c.fill();
      // rubber sheen on the hitting face
      c.beginPath();
      c.moveTo(r * 0.8, side * (r - 0.12));
      c.lineTo(tip, side * (tipR - 0.12));
      c.strokeStyle = 'rgba(255,255,255,0.6)';
      c.lineWidth = 0.12;
      c.stroke();
      // moulded logo groove + specular streak on the plastic
      c.beginPath();
      c.moveTo(r * 1.4, 0);
      c.lineTo(tip - 1, 0);
      c.strokeStyle = 'rgba(40,50,80,0.35)';
      c.lineWidth = 0.22;
      c.stroke();
      c.beginPath();
      c.moveTo(r * 1.3, side * r * 0.35);
      c.lineTo(tip * 0.8, side * tipR * 0.3);
      c.strokeStyle = 'rgba(255,255,255,0.9)';
      c.lineWidth = 0.2;
      c.stroke();
      // chrome pivot cap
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
    one(FLIPPER.leftPivot.x, FLIPPER.leftPivot.y, t.leftDraw, t.leftHeld, -1);
    one(FLIPPER.rightPivot.x, FLIPPER.rightPivot.y, t.rightDraw, t.rightHeld, 1);
  }

  private drawPlunger(t: Table, pal: Palette): void {
    const c = this.ctx;
    const top = PLUNGER.restTop + t.plungerPull;
    c.beginPath();
    const S = visualConfig.spring, k = t.spring;
    const n = S.coils[k] ?? 8;
    for (let i = 0; i <= n; i++) {
      const y = top + PLUNGER.halfH * 2 + (i / n) * (PLUNGER.floorY - top - PLUNGER.halfH * 2);
      const x = PLUNGER.x + (i % 2 ? 3 : -3);
      i ? c.lineTo(x, y) : c.moveTo(PLUNGER.x, y);
      c.lineTo(x, y);
    }
    c.save();
    c.globalAlpha = 0.8;
    this.neon(c, S.colors[k] ?? pal.violet, S.width[k] ?? 0.5, 3);
    c.restore();
    c.beginPath();
    c.moveTo(PLUNGER.x - PLUNGER.halfW, top + 1);
    c.lineTo(PLUNGER.x + PLUNGER.halfW, top + 1);
    this.neon(c, pal.secondary, 1.6, 6 + t.charge * 8);
  }

  /** Heavy chrome ball: neon trail, contact shadow, multi-stop metal, environment reflection, specular. */
  /** Balls on the playfield (`riding` false) or up on the wireforms, drawn after the wires (`riding` true). */
  private drawBall(t: Table, pal: Palette, riding = false): void {
    for (const b of t.balls) if ((b.ride !== null) === riding) this.drawOneBall(t, pal, b);
  }

  private drawOneBall(t: Table, pal: Palette, ball: Ball): void {
    const c = this.ctx;
    const tr = ball.trail;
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

    if (ball.y > 158 && ball.x < 80) return;
    const p = { x: ball.rx, y: ball.ry }; // interpolated between the last two physics steps
    let br = 2.2;
    if (ball.held > 0) { // caught in the memory-bank scoop: the ball pulses with building energy
      const k = 1 - ball.held / ball.heldDur;
      this.bloom(p.x, p.y, 8 + 10 * k, pal.accent, 0.35 + 0.5 * k);
      br *= 1 - 0.15 * k + 0.08 * Math.sin(this.time * (14 + 30 * k));
    }
    if (t.phase === 'warp') {
      if (t.warpTarget !== 1 || t.warpSwapped) return; // hidden behind the tunnel / still draining
      br *= Math.max(0, 1 - t.warpProgress * 2.5); // sucked into the portal
      if (br < 0.05) return;
    }

    // soft dark contact shadow on the glass, offset away from the overhead light (further when the ball rides a wire)
    const lift = 1 + ball.rz * WIRE.heightK;
    const sxo = SHADOW.x * lift, syo = SHADOW.y * lift;
    br *= 1 + ball.rz * 0.025;
    const sh = c.createRadialGradient(p.x + sxo, p.y + syo, br * 0.2, p.x + sxo, p.y + syo, br * 1.55);
    sh.addColorStop(0, 'rgba(0,0,0,0.6)');
    sh.addColorStop(0.6, 'rgba(0,0,0,0.28)');
    sh.addColorStop(1, 'rgba(0,0,0,0)');
    c.fillStyle = sh;
    c.beginPath();
    c.ellipse(p.x + sxo, p.y + syo, br * 1.55, br * 1.3, 0, 0, Math.PI * 2);
    c.fill();

    const ballImg = this.artOn.ball ? art('pinball-chrome') : null;
    if (ballImg) { // art-pack chrome ball: one drawImage instead of the drawn gradients
      const d = br * 2 * (120 / 116);
      c.drawImage(ballImg, p.x - d / 2, p.y - d / 2, d, d);
    } else {
      c.save();
      // polished steel: the brightest object on the table (no shadowBlur; the floor light pool is the glow)
      const g = c.createRadialGradient(p.x - br * 0.36, p.y - br * 0.42, br * 0.05, p.x, p.y, br * 1.05);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.2, '#ffffff');
      g.addColorStop(0.42, '#d3dbee');
      g.addColorStop(0.66, '#7d8bad');
      g.addColorStop(0.86, '#353e5e');
      g.addColorStop(1, '#151a30');
      c.fillStyle = g;
      c.beginPath();
      c.arc(p.x, p.y, br, 0, Math.PI * 2);
      c.fill();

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

    }

    c.save();
    if (!ballImg) {
      c.fillStyle = '#ffffff';
      c.globalAlpha = 0.95;
      c.beginPath();
      c.ellipse(p.x - br * 0.4, p.y - br * 0.46, br * 0.32, br * 0.19, -0.65, 0, Math.PI * 2);
      c.fill();
      c.globalAlpha = 0.7; // secondary glint: the second lamp in the backbox
      c.beginPath();
      c.arc(p.x + br * 0.34, p.y - br * 0.5, br * 0.08, 0, Math.PI * 2);
      c.fill();
      c.globalAlpha = 0.55;
      c.strokeStyle = pal.secondary;
      c.lineWidth = br * 0.09;
      c.beginPath();
      c.arc(p.x, p.y, br * 0.9, 0.25, 1.2);
      c.stroke();
    }
    // a flasher firing glints off the steel on the side facing it
    for (const fl of this.flashers) {
      if (fl.v < 0.05) continue;
      const dx = fl.x - p.x, dy = fl.y - p.y, d = Math.hypot(dx, dy) || 1;
      c.globalAlpha = Math.min(1, fl.v * 1.2);
      c.fillStyle = '#ffffff';
      c.beginPath();
      c.arc(p.x + (dx / d) * br * 0.55, p.y + (dy / d) * br * 0.55, br * 0.2, 0, Math.PI * 2);
      c.fill();
      c.globalAlpha = 0.5 * fl.v;
      c.strokeStyle = this.flasherColor(fl.side, pal);
      c.lineWidth = br * 0.14;
      c.beginPath();
      const a = Math.atan2(dy, dx);
      c.arc(p.x, p.y, br * 0.88, a - 0.7, a + 0.7);
      c.stroke();
    }
    // crisp dark edge: separates the ball from bright lamps and white flippers at speed
    c.globalAlpha = 0.85;
    c.strokeStyle = '#03040a';
    c.lineWidth = br * 0.1;
    c.beginPath();
    c.arc(p.x, p.y, br + br * 0.03, 0, Math.PI * 2);
    c.stroke();
    c.restore();
  }


  // ---------- barroom hardware: core tower, memory-bank scoop, lanes, gauge ----------
  private stateColor(st: ShotState, pal: Palette): string {
    switch (st) {
      case 'chain': return visualConfig.palette.shot.chain;
      case 'jackpot': return visualConfig.palette.shot.jackpot;
      case 'super': return visualConfig.palette.shot.super;
      case 'lock': return pal.accent;
      case 'root': return visualConfig.palette.shot.root;
      default: return pal.primary;
    }
  }

  /** The centre "server tower" bash toy: cracks as it is hit, bursts open when breached. */
  private drawCore(t: Table, pal: Palette): void {
    const c = this.ctx;
    const cx = CORE.x, cy = CORE.y;
    const hull = () => {
      c.beginPath();
      CORE.hull.forEach((p, i) => (i ? c.lineTo(cx + p.x, cy + p.y) : c.moveTo(cx + p.x, cy + p.y)));
      c.closePath();
    };
    const breached = t.zone === 0 && t.lockLit;
    const level = t.zone === 0 ? (breached ? CORE.hitsPerLock : t.coreProgress) : Math.min(2, Math.floor((t.jackpotHits / JACKPOT.hitsToLight) * 3));
    const st = t.shotState('CORE');
    const stCol = this.stateColor(st, pal);
    const neonCol = breached ? pal.accent : pal.primary;
    const pulse = 0.5 + 0.5 * Math.sin(this.time * 6);

    this.bloom(cx, cy + 2, 15, neonCol, 0.1 + 0.4 * t.coreFlash + (breached ? 0.22 + 0.12 * pulse : 0) + (st !== 'none' ? 0.1 * pulse : 0));
    // contact shadow
    c.save();
    c.fillStyle = 'rgba(0,0,0,0.45)';
    c.beginPath();
    c.ellipse(cx + 0.8, cy + 5.6, 6.6, 1.6, 0, 0, Math.PI * 2);
    c.fill();
    c.restore();

    // shot ring: dashed, rotating, in the colour of whatever the core is worth right now
    if (st !== 'none') {
      c.save();
      c.translate(cx, cy);
      c.rotate(this.time * 1.4);
      c.setLineDash([2.2, 2]);
      c.beginPath();
      c.arc(0, 0, 9.4 + pulse * 0.8, 0, Math.PI * 2);
      c.strokeStyle = stCol;
      c.shadowColor = stCol;
      c.shadowBlur = this.blur(c, 6);
      c.globalAlpha = 0.55 + 0.45 * pulse;
      c.lineWidth = 0.5;
      c.stroke();
      c.restore();
    }

    // housing
    hull();
    const g = c.createLinearGradient(cx - 5, cy - 5, cx + 5, cy + 5);
    g.addColorStop(0, '#2c3658');
    g.addColorStop(0.5, '#151b34');
    g.addColorStop(1, '#0a0e1f');
    c.fillStyle = g;
    c.fill();
    c.save();
    hull();
    this.neon(c, st !== 'none' ? stCol : neonCol, 0.5, 5);
    c.restore();
    // rack slots with blinking drive LEDs (they go amber, then red, as the firewall takes damage)
    c.save();
    hull();
    c.clip();
    const ledCol = breached ? '#ffffff' : level === 0 ? '#39ff6a' : level === 1 ? '#ffb000' : '#ff3b5c';
    for (let j = 0; j < 3; j++) {
      const yy = cy - 0.9 + j * 2.5;
      c.fillStyle = '#04060d';
      c.fillRect(cx - 3.6, yy, 7.2, 1.5);
      c.strokeStyle = 'rgba(160,180,230,0.35)';
      c.lineWidth = 0.12;
      c.strokeRect(cx - 3.6, yy, 7.2, 1.5);
      for (let i = 0; i < 4; i++) {
        const on = breached ? Math.sin(this.time * 25 + i + j) > -0.2 : Math.sin(this.time * (2.5 + j * 1.3) + i * 2.1) > 0.1;
        c.fillStyle = on ? ledCol : 'rgba(255,255,255,0.1)';
        c.fillRect(cx - 3 + i * 1.1, yy + 0.45, 0.7, 0.6);
      }
      c.fillStyle = 'rgba(255,255,255,0.14)';
      c.fillRect(cx + 1.4, yy + 0.4, 1.9, 0.7); // drive bay handle
    }
    // exposed glowing core once breached
    if (breached) {
      const gg = c.createRadialGradient(cx, cy + 1, 0, cx, cy + 1, 6);
      gg.addColorStop(0, '#ffffff');
      gg.addColorStop(0.35, pal.accent);
      gg.addColorStop(1, 'rgba(0,0,0,0)');
      c.globalAlpha = 0.55 + 0.35 * pulse;
      c.fillStyle = gg;
      c.fillRect(cx - 6, cy - 5, 12, 11);
    }
    c.restore();
    // cracks
    const cracks: [number, number][][] = [
      [[-0.8, -4.4], [0.7, -2.4], [-0.5, -0.2], [1.0, 1.8], [0.2, 4.6]],
      [[2.6, -1.4], [1.3, 0.8], [2.5, 2.8], [1.6, 4.8]],
      [[-2.8, -0.6], [-1.5, 1.2], [-3.0, 3.2], [-2.2, 4.8]],
      [[-3.6, -2.4], [-1.9, -1.0]], [[3.7, 1.4], [2.0, 2.4]],
    ];
    const nCr = level <= 0 ? 0 : level === 1 ? 1 : level === 2 ? 3 : 5;
    c.save();
    c.lineCap = 'round';
    c.lineJoin = 'round';
    for (let i = 0; i < nCr; i++) {
      c.beginPath();
      cracks[i].forEach(([x, y], k) => (k ? c.lineTo(cx + x, cy + y) : c.moveTo(cx + x, cy + y)));
      c.strokeStyle = '#02030a';
      c.lineWidth = 0.55;
      c.stroke();
      c.globalCompositeOperation = 'lighter';
      c.strokeStyle = breached ? pal.accent : ledCol;
      c.shadowColor = c.strokeStyle as string;
      c.shadowBlur = this.blur(c, 3 + level * 1.5);
      c.lineWidth = 0.22;
      c.stroke();
      c.globalCompositeOperation = 'source-over';
      c.shadowBlur = 0;
    }
    c.restore();
    // impact flash
    if (t.coreFlash > 0.02) {
      hull();
      c.fillStyle = '#ffffff';
      c.globalAlpha = t.coreFlash * 0.7;
      c.fill();
      c.globalAlpha = 1;
    }
    // breach charge pips on the left flank
    if (t.zone === 0) {
      for (let i = 0; i < CORE.hitsPerLock; i++) {
        const on = i < level;
        const x = cx - 6.8, y = cy - 1.5 + i * 2.6;
        this.insert(() => c.arc(x, y, 0.85, 0, Math.PI * 2), x, y, 0.85, pal.accent, on ? 0.9 : 0, i);
      }
    }
    // label
    if (st === 'super' || st === 'jackpot') this.decal(st === 'super' ? 'SUPER' : 'JACKPOT', cx, cy + 8.4, 1.7, stCol, 0.75 + 0.25 * pulse);
    else if (breached) this.decal('BREACH', cx, cy + 8.4, 1.6, pal.accent, 0.75 + 0.25 * pulse);
    else this.decal('CORE', cx, cy + 8.4, 1.6, pal.primary, Math.max(t.coreFlash, st === 'chain' ? 0.35 + 0.35 * pulse : 0));
  }

  /** Right-orbit memory-bank scoop (mirror of the warp portal): holds the ball for suspense when lit. */
  private drawLock(t: Table, pal: Palette): void {
    const c = this.ctx;
    const x = LOCK.x, y = LOCK.y;
    const live = t.zone === 0;
    const open = t.lockReady;
    const st = t.shotState('SCOOP');
    const col = open ? pal.accent : st === 'none' ? pal.primary : this.stateColor(st, pal);
    const pulse = 0.5 + 0.5 * Math.sin(this.time * 7);
    const hold = t.holdProgress;
    c.save();
    if (!live) c.globalAlpha = 0.5;
    if (open || st !== 'none') this.bloom(x, y, 15, col, 0.18 + 0.14 * pulse + 0.4 * hold);
    const sspr = this.artOn.scoop ? art('vortex-saucer') : null;
    // chrome lip + recessed bore (drawn); the art-pack turbine saucer replaces them when loaded
    if (sspr) c.drawImage(sspr, x - 5.4, y - 5.4, 10.8, 10.8);
    else {
    const lip = c.createLinearGradient(x - 5, y - 5, x + 5, y + 5);
    lip.addColorStop(0, '#e9efff');
    lip.addColorStop(0.5, '#6d7aa6');
    lip.addColorStop(1, '#1a2040');
    c.beginPath();
    c.arc(x, y, 5.2, 0, Math.PI * 2);
    c.fillStyle = lip;
    c.fill();
    const bore = c.createRadialGradient(x, y, 0.5, x, y, 4.4);
    bore.addColorStop(0, '#000000');
    bore.addColorStop(0.7, '#070a16');
    bore.addColorStop(1, '#1b2342');
    c.beginPath();
    c.arc(x, y, 4.4, 0, Math.PI * 2);
    c.fillStyle = bore;
    c.fill();
    }
    // memory-chip pin ring + rotating neon arcs
    c.save();
    c.translate(x, y);
    c.rotate(this.time * (open ? 2.4 : 0.6));
    c.strokeStyle = col;
    c.lineWidth = 0.3;
    c.globalAlpha *= open ? 0.95 : 0.55;
    c.setLineDash([1.4, 1.1]);
    c.beginPath();
    c.arc(0, 0, 3.3, 0, Math.PI * 2);
    c.stroke();
    c.rotate(-this.time * 1.7);
    c.setLineDash([0.6, 1.2]);
    c.beginPath();
    c.arc(0, 0, 2.1, 0, Math.PI * 2);
    c.stroke();
    c.restore();
    // lit: contracting pull ring + inward chevrons
    if (open) {
      const k = (this.time * 1.4) % 1;
      c.save();
      c.globalAlpha = 0.7 * (1 - k);
      c.strokeStyle = col;
      c.lineWidth = 0.45;
      c.setLineDash([2, 1.6]);
      c.beginPath();
      c.arc(x, y, LOCK.pullR - k * (LOCK.pullR - 5), 0, Math.PI * 2);
      c.stroke();
      c.restore();
    }
    // suspense while holding the ball: shock rings implode, faster as the release nears
    if (hold > 0) {
      for (let i = 0; i < 3; i++) {
        const k = (hold * (2 + i) + this.time * 2 + i / 3) % 1;
        c.save();
        c.globalAlpha = 0.8 * (1 - k);
        c.strokeStyle = i % 2 ? '#ffffff' : col;
        c.lineWidth = 0.35;
        c.beginPath();
        c.arc(x, y, 12 * (1 - k) + 2, 0, Math.PI * 2);
        c.stroke();
        c.restore();
      }
    }
    c.restore();
    // label + the three memory banks
    const lbl = st === 'jackpot' ? 'JACKPOT' : open ? 'LOCK' : 'MEM';
    this.decal(lbl, x, y - 7.6, 1.7, col, open || st !== 'none' ? 0.7 + 0.3 * pulse : 0);
    for (let i = 0; i < LOCK.banks; i++) {
      const bx = x - 4.6 + i * 4.6, by = y + 8.2;
      const filled = i < t.locks;
      const next = i === t.locks && open;
      let lv = filled ? 0.9 : next ? 0.35 + 0.4 * pulse : 0;
      if (t.multi === 'mb') lv = 0.5 + 0.5 * Math.sin(this.time * 9 - i);
      this.insert(() => c.rect(bx - 1.5, by - 1.1, 3, 2.2), bx, by, 1.6, pal.accent, lv, i);
    }
  }

  /** WWW rollover lanes across the top of the arch + the three ROOT keys / countdown beneath them. */
  private drawLanes(t: Table, pal: Palette): void {
    const c = this.ctx;
    SKILL.laneX.forEach((lx, i) => {
      let lv = t.lanes[i] ? 0.85 : 0;
      lv = Math.max(lv, t.laneFlash[i], t.skillFlash);
      if (t.skillArmed) lv = Math.max(lv, 0.5 + 0.5 * Math.sin(this.time * 16 - i * 1.3));
      const door = i === 1 && t.doorLit && t.zone === 0 && !t.skillArmed; // the lit DOOR: the middle W chases cyan
      if (door) lv = Math.max(lv, Math.floor(this.time * 8) % 2 ? 1 : 0.25);
      const col = door ? '#19f0ff' : t.skillArmed || t.skillFlash > 0 ? '#ffe95c' : pal.primary;
      if (door) this.textCrisp('DOOR', lx, SKILL.laneY + 4.2, 1.4, '#19f0ff');
      this.insert(() => c.ellipse(lx, SKILL.laneY, 1.7, 2.3, 0, 0, Math.PI * 2), lx, SKILL.laneY, 1.8, col, lv, i);
      this.textCrisp('W', lx, SKILL.laneY + 0.1, 1.9, lv > 0.4 ? '#06130a' : DIM, lv > 0.4 ? 'rgba(0,0,0,0)' : '#05060c');
    });
    if (t.multi === 'root') {
      const k = Math.max(0, t.rootT / ROOT.duration);
      const x0 = 24, w = 32, y = INSERTS.keys.y;
      const col = k < 0.25 ? '#ff3b5c' : '#ff2bd6';
      this.bloom(40, y, 24, col, 0.18 + 0.1 * Math.sin(this.time * 9));
      this.textCrisp('ROOT ACCESS', 40, y - 3.4, 2.5, col);
      c.fillStyle = 'rgba(5,7,15,0.85)';
      c.fillRect(x0, y, w, 1.8);
      c.save();
      c.shadowColor = col;
      c.shadowBlur = this.blur(c, 4);
      c.fillStyle = col;
      c.fillRect(x0 + 0.2, y + 0.2, (w - 0.4) * k, 1.4);
      c.restore();
      this.textCrisp(`${t.rootT.toFixed(1)}S`, 40, y + 4.4, 2.4, '#ffffff');
      return;
    }
    // keys: L(ock played) C(ore breached x3) M(ainframe jackpot)
    const keys = t.rootKeys;
    const on = [keys.lock, keys.core, keys.mainframe];
    const lbl = ['L', 'C', 'M'];
    const nOn = on.filter(Boolean).length;
    this.decal('ROOT KEYS', 40, INSERTS.keys.labelY, 1.5, '#ffe95c', nOn === 3 ? 0.75 + 0.25 * Math.sin(this.time * 8) : nOn ? 0.6 : 0);
    on.forEach((o, i) => {
      const x = INSERTS.keys.x[i], y = INSERTS.keys.y;
      this.insert(() => c.arc(x, y, 2, 0, Math.PI * 2), x, y, 2, '#ffe95c', o ? 0.85 + 0.15 * Math.sin(this.time * 6 + i) : 0, i);
      this.textCrisp(lbl[i], x, y + 0.1, 1.9, o ? '#1a1300' : DIM, o ? 'rgba(0,0,0,0)' : '#05060c');
    });
  }

  /** Shot-chain countdown bar under the target badges. */
  private drawChain(t: Table, pal: Palette): void {
    if (t.chain <= 0 || t.phase === 'serve') return;
    const c = this.ctx;
    const k = Math.max(0, Math.min(1, t.chainT / CHAIN.window));
    const x0 = 28, w = 24, y = 115.4;
    const col = k > 0.5 ? '#ffe95c' : k > 0.25 ? '#ffb000' : '#ff3b5c';
    c.fillStyle = 'rgba(5,7,15,0.85)';
    c.fillRect(x0, y, w, 1.5);
    c.save();
    c.shadowColor = col;
    c.shadowBlur = this.blur(c, 4);
    c.fillStyle = col;
    c.fillRect(x0 + 0.2, y + 0.2, (w - 0.4) * k, 1.1);
    c.restore();
    this.textCrisp(`CHAIN X${t.chain}`, 40, y + 3.9, 2.3, col);
    void pal;
  }

  /** Skill-shot power gauge in the plunger lane: release inside the glowing band. */
  private drawSkillGauge(t: Table, pal: Palette): void {
    if (t.phase !== 'serve' && t.charge <= 0) return;
    const c = this.ctx;
    const x = 87.2, w = 1.7, top = 70, bot = 140;
    const yAt = (p: number) => bot - p * (bot - top);
    const pulse = 0.5 + 0.5 * Math.sin(this.time * 8);
    c.fillStyle = 'rgba(4,6,14,0.85)';
    c.fillRect(x - 0.4, top - 0.4, w + 0.8, bot - top + 0.8);
    c.strokeStyle = 'rgba(160,180,230,0.4)';
    c.lineWidth = 0.15;
    c.strokeRect(x - 0.4, top - 0.4, w + 0.8, bot - top + 0.8);
    const { lo, hi } = t.skillBand;
    const inBand = t.charge >= lo && t.charge <= hi;
    // the sweet spot
    this.bloom(x + w / 2, (yAt(lo) + yAt(hi)) / 2, 10, '#39ff6a', 0.2 + 0.25 * pulse);
    c.save();
    c.shadowColor = '#39ff6a';
    c.shadowBlur = this.blur(c, 5);
    c.fillStyle = '#39ff6a';
    c.globalAlpha = 0.45 + 0.4 * pulse;
    c.fillRect(x - 0.9, yAt(hi), w + 1.8, yAt(lo) - yAt(hi));
    c.restore();
    // charge fill
    if (t.charge > 0) {
      c.save();
      c.fillStyle = inBand ? '#ffffff' : pal.primary;
      c.shadowColor = inBand ? '#39ff6a' : pal.primary;
      c.shadowBlur = this.blur(c, 5);
      c.fillRect(x, yAt(t.charge), w, bot - yAt(t.charge));
      c.restore();
    }
    // ticks
    c.fillStyle = 'rgba(200,215,255,0.45)';
    for (let i = 0; i <= 10; i++) c.fillRect(x - 1.1, yAt(i / 10) - 0.08, 0.7, 0.16);
    this.textCrisp('SKILL', 84.4, top - 3, 1.5, '#39ff6a');
    this.textCrisp(t.springName, 85, bot + 2.2, 1.35, visualConfig.spring.colors[t.spring] ?? '#ffffff');
  }

  /** Suspense overlay: darkening vignette while a ball is held, root-access red pulse, drain flash. */
  private drawTension(t: Table, _pal: Palette): void {
    const c = this.ctx;
    const hp = t.holding ? t.holdProgress : 0;
    if (hp > 0) {
      const g = c.createRadialGradient(this.zf.x, this.zf.y, 6, this.zf.x, this.zf.y, 78);
      g.addColorStop(0, 'rgba(0,0,0,0)');
      g.addColorStop(1, `rgba(0,0,10,${0.25 + 0.5 * hp})`);
      c.fillStyle = g;
      c.fillRect(-6, -6, W + 12, H + 12);
      const beat = Math.max(0, Math.sin(this.time * (8 + 22 * hp)));
      c.save();
      c.globalAlpha = 0.12 + 0.3 * hp * beat;
      c.strokeStyle = '#ffffff';
      c.lineWidth = 2.5;
      c.strokeRect(1, 1, W - 12, H - 2);
      c.restore();
    }
    if (t.multi === 'root') {
      const fast = t.rootT < 8 ? 14 : 5;
      const a = 0.1 + 0.08 * (0.5 + 0.5 * Math.sin(this.time * fast));
      const g = c.createRadialGradient(40, 80, 30, 40, 80, 95);
      g.addColorStop(0, 'rgba(255,43,214,0)');
      g.addColorStop(1, `rgba(255,43,214,${a * 3})`);
      c.fillStyle = g;
      c.fillRect(-6, -6, W + 12, H + 12);
    }
    if (t.dangerPulse > 0.02) {
      c.fillStyle = `rgba(255,30,60,${t.dangerPulse * 0.22})`;
      c.fillRect(-6, -6, W + 12, H + 12);
    }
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
  private dmdText(t: Table): { text: string; kind: AlertKind | 'idle'; flash: boolean; scrollT: number; color?: string } {
    const name: Record<ShotId, string> = { LO: 'LEFT ORBIT', RAMP: 'THE RAMP', RO: 'RIGHT ORBIT', SCOOP: 'THE SCOOP', CORE: 'THE CORE' };
    if (t.alert) {
      const flash = t.alert.kind !== 'info' && t.alert.kind !== 'sysop' && t.alert.t < Math.min(1.6, t.alert.dur);
      return { text: t.alert.text, kind: t.alert.kind, flash, scrollT: t.alert.scroll ? t.alert.t : -1, color: t.alert.color };
    }
    const o = (text: string, kind: AlertKind | 'idle', flash = false) => ({ text, kind, flash, scrollT: -1 });
    if (t.phase === 'menu') return o('NET-LINK 56K  INSERT COIN', 'idle');
    if (t.phase === 'serve') {
      const k = Math.floor(this.time / 1.4) % 3;
      return o(k === 0 ? 'PULL PLUNGER' : k === 1 ? 'HIT THE GREEN BAND' : `SPRING ${t.springName}`, 'idle', true);
    }
    if (t.tilted) return o('SYSTEM TILT', 'warn', true);
    if (t.multi === 'root') return o(`ROOT ACCESS ${t.rootT.toFixed(1)}S`, 'jackpot', t.rootT < 8);
    if (t.multi === 'mb') {
      return t.mbSuper
        ? o('SUPER JACKPOT: SHOOT THE CORE', 'jackpot', true)
        : o(`JACKPOT ${t.jackpotValue * t.totalMult}  SHOOT LIT ARROWS`, 'jackpot');
    }
    if (t.multi === 'dual') return o('DUAL LINK X2  TWO BALLS', 'jackpot');
    if (t.zone === 0 && t.lockLit) return o('>> RIGHT ORBIT: LOCK LIT', 'warp');
    if (t.zone === 0 && t.warpLit) return o('<< SHOOT LEFT ORBIT', 'warp');
    if (t.overclock) return o('OVERCLOCK X2', 'good');
    if (t.zone === 1) return o(`GEOCITIES VOID X${t.zoneMult}  BANK ${t.bank}`, 'idle');
    const keys = t.rootKeys;
    const nKeys = Number(keys.lock) + Number(keys.core) + Number(keys.mainframe);
    const items = [
      t.chain > 0 ? `CHAIN X${t.chain} NEXT ${name[t.litShot]}` : `SHOOT ${name[t.litShot]}`,
      `LINK ${t.warpCharge}/${t.warpNeed}  CORE ${t.coreProgress}/3  MEM ${t.locks}/3`,
      nKeys ? `ROOT KEYS ${nKeys}/3` : 'NET-LINK 56K',
      `DUAL LINK IN ${Math.ceil(Math.max(0, t.dualNeed - t.dualT))}S`,
    ];
    return o(items[Math.floor(this.time / 2.4) % items.length], 'idle');
  }

  // ---- dot-matrix drawing: dots are collected per colour, then flushed in one pass
  private dmdLayers = new Map<string, number[]>();
  private dp(i: number, j: number, col: string): void {
    i = Math.round(i); j = Math.round(j);
    if (i < 0 || i >= DMD_COLS || j < 0 || j >= DMD_ROWS) return;
    let a = this.dmdLayers.get(col);
    if (!a) { a = []; this.dmdLayers.set(col, a); }
    a.push(i, j);
  }
  /** Draw text starting at column `c0`; `invert` knocks the glyphs out of a filled bar. Returns the width. */
  private dtext(text: string, c0: number, col: string, invert = false): number {
    const cols = dmdColumns(text);
    if (invert) {
      for (let i = -2; i < cols.length + 2; i++) {
        const m = cols[i] ?? 0;
        for (let j = 0; j < DMD_ROWS; j++) if (j === 0 || j === 8 || !(m & (1 << (j - 1)))) this.dp(c0 + i, j, col);
      }
    } else {
      for (let i = 0; i < cols.length; i++) for (let j = 0; j < 7; j++) if (cols[i] & (1 << j)) this.dp(c0 + i, j + 1, col);
    }
    return cols.length;
  }
  private dcenter(text: string, col: string, invert = false, dx = 0): void {
    const w = dmdColumns(text).length;
    this.dtext(text, Math.floor((DMD_COLS - w) / 2) + dx, col, invert);
  }
  private dnoise(density: number, col: string): void {
    const n = Math.floor(DMD_COLS * DMD_ROWS * density);
    for (let k = 0; k < n; k++) this.dp(Math.random() * DMD_COLS, Math.random() * DMD_ROWS, col);
  }
  private dbox(c0: number, r0: number, w: number, h: number, col: string, fill = false): void {
    for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) if (fill || i === 0 || j === 0 || i === w - 1 || j === h - 1) this.dp(c0 + i, r0 + j, col);
  }

  /** Full-DMD takeover animations: memory banks loading, multiball reveal, typewriter ROOT, cracking firewall... */
  private dmdAnim(t: Table, pal: Palette): void {
    const a = t.anim!;
    const T = a.t;
    const gold = '#ffe95c', red = '#ff3b5c', green = '#39ff6a', white = '#ffffff';
    const f8 = Math.floor(this.time * 8) % 2 === 0;
    const f12 = Math.floor(this.time * 12) % 2 === 0;
    switch (a.kind) {
      case 'lock': {
        const hold = a.n >= 3 ? 1.2 : 1.0;
        const k = Math.min(1, T / hold);
        const done = T >= hold;
        this.dtext('MEM', 6, pal.primary);
        for (let b = 0; b < 3; b++) {
          const x0 = 30 + b * 15;
          this.dbox(x0, 1, 12, 7, done && b === a.n - 1 && f8 ? white : pal.primary);
          const full = b < a.n - 1 || (b === a.n - 1 && done);
          const w = full ? 10 : b === a.n - 1 ? Math.floor(k * 10) : 0;
          if (w > 0) this.dbox(x0 + 1, 2, w, 5, done && b === a.n - 1 ? (f8 ? gold : pal.accent) : pal.accent, true);
          if (!done && b === a.n - 1 && w < 10) this.dbox(x0 + 1 + w, 2, 1, 5, white, true);
        }
        this.dtext(`${a.n}/3`, 86, done ? gold : pal.secondary);
        if (!done) this.dnoise(0.01 + 0.07 * k * k, pal.secondary);
        else if (f12) { this.dmdLayers.clear(); this.dcenter('BANK LOCKED', white); }
        break;
      }
      case 'mb': {
        if (T < 0.7) {
          this.dnoise(0.5 * (1 - T / 0.7), pal.secondary);
          if (T > 0.35 && f12) this.dcenter('OVERCLOCK', pal.accent);
        } else if (T < 1.7) {
          this.dcenter('OVERCLOCK', f8 ? gold : pal.accent);
        } else {
          this.dcenter('MULTIBALL', f8 ? white : gold);
          for (let i = 0; i < 3; i++) {
            const bx = 10 + i * 6, by = 4 + Math.round(2.5 * Math.sin(this.time * 9 + i * 1.4));
            for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) { this.dp(bx + dx, by + dy, white); this.dp(DMD_COLS - 1 - bx + dx, by + dy, white); }
          }
        }
        break;
      }
      case 'skill': {
        const k = Math.min(1, T / 0.7);
        const r = Math.floor(k * 58);
        for (let i = 0; i < r; i += 2) { this.dp(56 - i, 4, gold); this.dp(56 + i, 4, gold); }
        this.dnoise(0.04 * (1 - k * 0.5), white);
        this.dcenter('SKILL SHOT', f8 ? white : gold);
        break;
      }
      case 'root': {
        if (T < 1.3) {
          const s = '> SUDO SU';
          const n = Math.min(s.length, Math.floor((T / 1.2) * (s.length + 1)));
          const w = this.dtext(s.slice(0, n), 6, green);
          if (f8) this.dbox(6 + w + 1, 1, 5, 7, green, true);
        } else {
          this.dcenter('ROOT ACCESS', f12 ? red : pal.secondary, f12);
          if (!f12) this.dnoise(0.02, red);
        }
        break;
      }
      case 'rootend': {
        if (T < 1.2) this.dcenter('ROOT SECURED', f8 ? gold : white);
        else this.dcenter(String(Math.floor(a.n * Math.min(1, (T - 1.2) / 1.0))), gold);
        break;
      }
      case 'breach': {
        if (T < 0.8) {
          this.dcenter('FIREWALL', red, false, Math.round(Math.sin(T * 60) * Math.min(2, T * 4)));
          const rows = Math.floor((T / 0.8) * 9);
          for (let j = 0; j < rows; j++) this.dp(56 + (j % 2 ? 2 : -2) + Math.round(Math.sin(j * 2.3) * 2), j, white);
        } else {
          this.dcenter('BREACHED', f8 ? white : green);
          this.dnoise(0.015, pal.accent);
        }
        break;
      }
      case 'knock': {
        if (T < 1.2) this.dcenter('REPLAY!', white, f12);
        else this.dcenter('EXTRA BALL', f8 ? gold : white);
        break;
      }
      case 'jackpot': {
        if (a.n <= 0 || T < 0.8) this.dcenter('JACKPOT', f8 ? white : gold);
        else this.dcenter(String(Math.round(a.n * t.totalMult * Math.min(1, (T - 0.8) / 0.6))), gold);
        break;
      }
    }
  }

  /** Dot-matrix display, docked in the header strip. */
  private drawDmd(t: Table, pal: Palette): void {
    const c = this.ctx;
    const { x: hx, y: hy, w: hw, h: hh } = DMD_BOX;
    this.bevel(hx, hy, hw, hh, '#07090f', false);
    const x0 = hx + (hw - DMD_COLS * DMD_PITCH) / 2, y0 = hy + (hh - DMD_ROWS * DMD_PITCH) / 2, sz = DMD_PITCH * 0.78;
    c.fillStyle = 'rgba(255,255,255,0.06)';
    c.beginPath();
    for (let j = 0; j < DMD_ROWS; j++) for (let i = 0; i < DMD_COLS; i++) c.rect(x0 + i * DMD_PITCH, y0 + j * DMD_PITCH, sz, sz);
    c.fill();

    this.dmdLayers.clear();
    if (t.anim) this.dmdAnim(t, pal);
    else {
      const { text, kind, flash, scrollT, color: own } = this.dmdText(t);
      const color: Record<string, string> = {
        idle: pal.secondary, info: pal.primary, good: pal.primary, jackpot: pal.accent, warn: '#ff3b5c', warp: pal.accent,
        sysop: '#39ff6a',
      };
      if (this.dmdCache.text !== text) this.dmdCache = { text, cols: dmdColumns(text) };
      const cols = this.dmdCache.cols;
      const visible = !flash || this.frozen || Math.floor(this.time * 7) % 2 === 0;
      if (visible) {
        // static if it fits, otherwise a marquee scrolling right-to-left (SysOp lines scroll from their own start)
        const off = cols.length <= DMD_COLS
          ? Math.floor((DMD_COLS - cols.length) / 2)
          : scrollT >= 0
            ? DMD_COLS - Math.floor(scrollT * MARQUEE_SPEED)
            : DMD_COLS - (Math.floor(this.time * MARQUEE_SPEED * 0.7) % (cols.length + DMD_COLS));
        for (let i = 0; i < DMD_COLS; i++) {
          const m = cols[i - off];
          if (!m) continue;
          for (let j = 0; j < 7; j++) if (m & (1 << j)) this.dp(i, j + 1, own ?? color[kind]);
        }
      }
    }
    // flush: one path per colour
    c.save();
    for (const [col, dots] of this.dmdLayers) {
      c.fillStyle = col;
      c.shadowColor = col;
      c.shadowBlur = this.blur(c, 3);
      c.beginPath();
      for (let k = 0; k < dots.length; k += 2) c.rect(x0 + dots[k] * DMD_PITCH, y0 + dots[k + 1] * DMD_PITCH, sz, sz);
      c.fill();
    }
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
    if (t.player) { // who is playing: P1 chip in the character's signature colour
      this.text(`P1 ${t.player.handle}`, x + 17.5, y + 1.95, 1.6, t.player.color, 'left', false);
    }
    this.text(ZONES[t.zone].name, x + w - 1.4, y + 1.95, 1.6, '#bfe4ff', 'right', false);
    // sunken black LCD body
    const bx = x + 0.9, by = y + 3.6, bw = w - 1.8, bh = h - 4.5;
    this.bevel(bx, by, bw, bh, '#04070a', false);
    this.text('SCORE', 4.6, by + 1.9, 1.5, DIM, 'left', false);
    this.text(String(t.score).padStart(8, '0'), 4.4, by + 5.3, 5, pal.primary, 'left');
    // ball pips
    const ball = Math.max(1, Math.min(3, 4 - t.ballsLeft));
    this.text('BALL', 31.5, by + 1.9, 1.5, DIM, 'left', false);
    for (let i = 0; i < 3; i++) {
      c.beginPath();
      c.arc(32.4 + i * 3, by + 5.5, 1.05, 0, Math.PI * 2);
      c.fillStyle = i < ball ? pal.secondary : 'rgba(255,255,255,0.12)';
      if (i < ball) {
        c.save();
        c.shadowColor = pal.secondary;
        c.shadowBlur = this.blur(c, 4);
        c.fill();
        c.restore();
      } else c.fill();
    }
    // memory banks (lock progress); all flash during multiball
    this.text('MEM', 43, by + 1.9, 1.5, t.lockLit ? pal.accent : DIM, 'left', false);
    for (let i = 0; i < 3; i++) {
      const on = i < t.locks || (t.multi === 'mb' && Math.floor(this.time * 6) % 2 === 0);
      const lit = on || (t.lockLit && i === t.locks && Math.floor(this.time * 5) % 2 === 0);
      c.save();
      c.fillStyle = lit ? pal.accent : 'rgba(255,255,255,0.12)';
      if (lit) {
        c.shadowColor = pal.accent;
        c.shadowBlur = this.blur(c, 4);
      }
      c.fillRect(43.2 + i * 3, by + 4.6, 2.2, 1.9);
      c.restore();
    }
    // tilt meter
    this.text('TILT', 54.5, by + 1.9, 1.5, t.tilt >= NUDGE.warnAt ? '#ff3b5c' : DIM, 'left', false);
    const segs = 8, filled = Math.round(Math.min(1, t.tilt) * segs);
    for (let i = 0; i < segs; i++) {
      c.fillStyle = i < filled ? (i >= 5 ? '#ff3b5c' : '#ffb000') : 'rgba(255,255,255,0.12)';
      c.fillRect(54.5 + i * 1.45, by + 4.2, 1.1, 2.4);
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
      // a soft edge light over the lower table only (it used to be a full-height slab)
      c.save();
      c.globalCompositeOperation = 'lighter';
      c.globalAlpha = a * 0.3;
      c.fillStyle = g;
      c.fillRect(Math.min(x0, x1), 96, Math.abs(x1 - x0), H - 96);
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
    const to = ZONES[Math.min(1, t.warpTarget)].palette; // the DOOR (target 2) dials in with the street palette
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
    this.text(t.warpTarget !== 0 ? 'Connecting...' : 'Connection lost', x + 1.4, y + 2.1, 2, '#fff', 'left', false);
    const label = t.warpTarget === 2 ? 'Dialing THE BACK ROOM BBS' : t.warpTarget === 1 ? 'Dialing GEOCITIES VOID' : 'Returning to NEON STREET GRID';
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
