/**
 * Blender-rendered particles (PixiJS v8): embers, smoke puffs and electric arcs from the `fx-sheet` atlas
 * (assets/blender/build_fx.py). The renderer's existing spark pool also swaps to the atlas's spark filaments.
 *
 *   embers  additive, hot chunks thrown off a hard bumper / sling hit, a breach or a jackpot. They slide down the
 *           inclined playfield and cool from white through orange to dull red.
 *   smoke   normal-blended 8-frame flipbook puffs (breach, lock, a burnt-out TILT), tinted by the neon around them.
 *   arcs    additive, 2-3 frame flickers of electricity crawling along a bumper rim on a hard hit, around the core
 *           on a breach and the portal on a warp.
 * Fixed pools, no allocation after construction. Visual only.
 */
import { Container, Rectangle, Sprite, Texture } from 'pixi.js';

/** Atlas layout (must match build_fx.py): 128 px cells, 8 columns. */
export const FX_ATLAS = { cell: 128, smoke: 0, ember: 1, spark: 2, arc: 3, sparkH: 32 } as const;
/** World units each frame spans: smoke cell (ortho 4, puff fills ~3.6), ember cell (ortho 2), arc frame (4 x 2, bolt 3.6 long). */
const SMOKE_UNITS = 4, EMBER_UNITS = 2, ARC_LEN = 3.6 / 4;

interface Ember { s: Sprite; vx: number; vy: number; spin: number; life: number; max: number; size: number; hot: number }
interface Puff { s: Sprite; vx: number; vy: number; life: number; max: number; size: number; alpha: number }
interface Arc { s: Sprite; life: number; max: number; v: number; swap: number }

export interface FxTuning { emberGravity: number; emberDrag: number; smokeAlpha: number }

/** Ember colour by remaining heat 1..0: white-hot -> amber -> orange -> dull red. */
const HEAT = [0xfff4e0, 0xffc860, 0xff7a20, 0xd02a10, 0x501008];
function heat(k: number, gold: number): number {
  const t = Math.max(0, Math.min(1, 1 - k)) * (HEAT.length - 1);
  const i = Math.min(HEAT.length - 2, Math.floor(t)), f = t - i;
  const a = i === 0 && gold ? gold : HEAT[i], b = HEAT[i + 1];
  const ar = a >> 16, ag = (a >> 8) & 255, ab = a & 255, br = b >> 16, bg = (b >> 8) & 255, bb = b & 255;
  return (Math.round(ar + (br - ar) * f) << 16) | (Math.round(ag + (bg - ag) * f) << 8) | Math.round(ab + (bb - ab) * f);
}

export class FxParticles {
  readonly frames: { smoke: Texture[]; ember: Texture[]; spark: Texture[]; arc: Texture[] };
  private embers: Ember[] = [];
  private puffs: Puff[] = [];
  private arcs: Arc[] = [];
  private nextEmber = 0;
  private nextPuff = 0;
  private nextArc = 0;
  private seed = 1;

  constructor(sheet: Texture, smokeLayer: Container, addLayer: Container, pools: { embers: number; smoke: number; arcs: number }) {
    const src = sheet.source, C = FX_ATLAS.cell;
    const cut = (x: number, y: number, w: number, h: number, label: string): Texture =>
      new Texture({ source: src, frame: new Rectangle(x, y, w, h), label });
    this.frames = {
      smoke: Array.from({ length: 8 }, (_, i) => cut(i * C, FX_ATLAS.smoke * C, C, C, `nnp.fx.smoke${i}`)),
      ember: Array.from({ length: 8 }, (_, i) => cut(i * C, FX_ATLAS.ember * C, C, C, `nnp.fx.ember${i}`)),
      spark: Array.from({ length: 8 }, (_, i) => cut(i * C, FX_ATLAS.spark * C + (C - FX_ATLAS.sparkH) / 2, C, FX_ATLAS.sparkH, `nnp.fx.spark${i}`)),
      arc: Array.from({ length: 4 }, (_, i) => cut(i * 2 * C, FX_ATLAS.arc * C, 2 * C, C, `nnp.fx.arc${i}`)),
    };
    const mk = (tex: Texture, parent: Container, add: boolean): Sprite => {
      const s = new Sprite(tex);
      s.anchor.set(0.5);
      if (add) s.blendMode = 'add';
      s.visible = false;
      parent.addChild(s);
      return s;
    };
    for (let i = 0; i < pools.embers; i++) {
      this.embers.push({ s: mk(this.frames.ember[i % 8], addLayer, true), vx: 0, vy: 0, spin: 0, life: 0, max: 1, size: 1, hot: 0 });
    }
    for (let i = 0; i < pools.smoke; i++) this.puffs.push({ s: mk(this.frames.smoke[0], smokeLayer, false), vx: 0, vy: 0, life: 0, max: 1, size: 1, alpha: 1 });
    for (let i = 0; i < pools.arcs; i++) this.arcs.push({ s: mk(this.frames.arc[i % 4], addLayer, true), life: 0, max: 1, v: 0, swap: 0 });
  }

  /** Deterministic-enough jitter without Math.random (keeps the renderer's randomness out of any seeded test). */
  private rnd(): number {
    this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  /** `n` embers from (x, y) flying out around direction `dir` (rad) within +-`spread`, at speed `v0..v1` (u/s). */
  embersAt(x: number, y: number, n: number, dir: number, spread: number, v0: number, v1: number, gold = 0): void {
    for (let i = 0; i < n; i++) {
      const e = this.embers[this.nextEmber];
      this.nextEmber = (this.nextEmber + 1) % this.embers.length;
      const a = dir + (this.rnd() - 0.5) * 2 * spread, v = v0 + (v1 - v0) * this.rnd();
      e.vx = Math.cos(a) * v; e.vy = Math.sin(a) * v;
      e.spin = (this.rnd() - 0.5) * 12;
      e.max = e.life = 0.55 + 0.6 * this.rnd();
      e.size = EMBER_UNITS * (1.8 + 1.0 * this.rnd()); // the chunk fills ~1/4 of its cell: ~0.9-1.4 u across
      e.hot = gold;
      e.s.position.set(x, y);
      e.s.rotation = this.rnd() * 6.28;
      e.s.visible = true;
    }
  }

  /** A smoke puff of `size` world units at (x, y), drifting (vx, vy), lit toward `tint`. */
  puff(x: number, y: number, size: number, tint: number, vx = 0, vy = -3, life = 1.6, alpha = 1): void {
    const p = this.puffs[this.nextPuff];
    this.nextPuff = (this.nextPuff + 1) % this.puffs.length;
    p.vx = vx + (this.rnd() - 0.5) * 2; p.vy = vy + (this.rnd() - 0.5) * 2;
    p.max = p.life = life * (0.85 + 0.3 * this.rnd());
    p.size = size; p.alpha = alpha;
    p.s.position.set(x, y);
    p.s.rotation = this.rnd() * 6.28;
    p.s.tint = tint;
    p.s.visible = true;
  }

  /** An electric arc flickering from (x1, y1) to (x2, y2) for `life` seconds. */
  arc(x1: number, y1: number, x2: number, y2: number, tint: number, life = 0.1, width = 0.5): void {
    const a = this.arcs[this.nextArc];
    this.nextArc = (this.nextArc + 1) % this.arcs.length;
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) / ARC_LEN;
    a.s.position.set((x1 + x2) / 2, (y1 + y2) / 2);
    a.s.rotation = Math.atan2(dy, dx);
    a.s.setSize(len, len * 0.5 * width);
    a.s.scale.y *= this.rnd() < 0.5 ? -1 : 1; // mirrored half the time: more shapes from four frames
    a.s.tint = tint;
    a.s.texture = this.frames.arc[Math.floor(this.rnd() * 4)];
    a.max = a.life = life; a.swap = 0.03; a.v = 1;
    a.s.visible = true;
  }

  update(dt: number, tune: FxTuning): void {
    if (dt <= 0) return;
    const drag = Math.exp(-dt * tune.emberDrag);
    for (const e of this.embers) {
      if (e.life <= 0) continue;
      e.life -= dt;
      if (e.life <= 0) { e.s.visible = false; continue; }
      e.vx *= drag; e.vy = e.vy * drag + tune.emberGravity * dt; // slides down the inclined playfield
      e.s.x += e.vx * dt; e.s.y += e.vy * dt;
      e.s.rotation += e.spin * dt;
      const k = e.life / e.max;
      e.s.tint = heat(k, e.hot);
      e.s.alpha = Math.min(1, k * 2.2);
      const sz = e.size * (0.55 + 0.45 * k);
      e.s.setSize(sz, sz);
    }
    for (const p of this.puffs) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) { p.s.visible = false; continue; }
      const age = 1 - p.life / p.max;
      p.vx *= Math.exp(-dt * 1.5); p.vy *= Math.exp(-dt * 1.5);
      p.s.x += p.vx * dt; p.s.y += p.vy * dt;
      p.s.rotation += dt * 0.25;
      p.s.texture = this.frames.smoke[Math.min(7, Math.floor(age * 8))];
      const sz = p.size * (0.8 + 0.7 * age) * SMOKE_UNITS / 3.6;
      p.s.setSize(sz, sz);
      p.s.alpha = tune.smokeAlpha * p.alpha * Math.min(1, age * 8) * (1 - age) ** 0.6;
    }
    for (const a of this.arcs) {
      if (a.life <= 0) continue;
      a.life -= dt;
      if (a.life <= 0) { a.s.visible = false; continue; }
      a.swap -= dt;
      if (a.swap <= 0) { a.swap = 0.03; a.s.texture = this.frames.arc[Math.floor(this.rnd() * 4)]; }
      a.s.alpha = 0.55 + 0.45 * Math.sin(a.life * 140) ** 2;
    }
  }

  destroy(): void {
    for (const list of [this.embers, this.puffs, this.arcs]) for (const p of list) p.s.destroy();
    for (const k of ['smoke', 'ember', 'spark', 'arc'] as const) for (const t of this.frames[k]) t.destroy(false);
  }
}
