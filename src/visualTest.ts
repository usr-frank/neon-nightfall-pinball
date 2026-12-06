// Dev-only visual test hook: `?visualTest=1` on the dev server exposes `window.__pinballDebug`.
// It only stages states for screenshots (starts a game, injects visual FX events, spawns fast balls).
// It never changes rules, constants or the physics step. Not reachable in production builds (gated by import.meta.env.DEV in main.ts).
import { PHYS } from './constants';
import { apcaContrast, parseColor } from './apca';
import { visualConfig } from './render/visualConfig';
import type { Table } from './table';

export interface VisualTestCtx {
  table: Table;
  /** Render one frame now and return the game canvas plus a world -> canvas-pixel mapping. */
  grab: () => { canvas: HTMLCanvasElement; toPx: (x: number, y: number) => { x: number; y: number }; pxPerUnit: number } | null;
  /** Leave the menu / select screen and start a fresh game with a default player. */
  startGame: () => void;
}

export interface PinballDebug {
  /** Clean table view: fresh game, ball resting in the plunger lane, physics frozen. */
  idle(): void;
  /** Mid-flash bumper hit: cap hot, sparks + shockwave fired this frame, physics frozen so the frame holds. */
  bumperImpact(index?: number): void;
  /** Four fast balls + OVERCLOCK MULTIBALL lamp chase; physics running (trails need motion). */
  multiballPeak(): void;
  /** Resume physics after idle() / bumperImpact(). */
  thaw(): void;
  /** Switch the table to zone 0 (NEON STREET GRID) or 1 (MAINFRAME CORE); call before a state. */
  zone(z: number): void;
  /**
   * Ball contrast (CLAUDE.md "Ball contrast" method): for each ball, mean luma of the brightest 10% of its disk
   * over mean luma of a ring at 1.15-1.9 r, plus the brightest bumper's ring luma. Higher ball ratio = more readable.
   */
  contrast(): { balls: number[]; ballLuma: number[]; ringLuma: number[]; bumperLuma: number };
  /**
   * Upscaled close-ups of every ball (tiles `zoom` x larger, side by side) in a fixed overlay canvas on top of the
   * page, for screenshots. `closeup(0)` removes it. Returns the overlay size in CSS px.
   */
  closeup(zoom?: number, span?: number): { w: number; h: number } | null;
  /**
   * Copy a table-space rectangle (world units, x y w h) of the current frame into the fixed overlay, `outW` CSS px
   * wide. Pair with hires() for real detail. Returns the overlay size.
   */
  region(x: number, y: number, w: number, h: number, outW?: number): { w: number; h: number } | null;
  /** Render the game canvas k x larger than the screen (it overflows; region() / closeup() read it). hires(1) restores. */
  hires(k: number): void;
  /** Hold renderer time too (particles, flashes, lamp fades stop where they are) for inspecting one frame. */
  hold: boolean;
  /** Advance the held renderer by `ms` of animation (in one step of dt), then hold again. */
  step(ms: number): void;
  /** Pin the night -> morning sky at `v` (0 night .. 1 morning); `dawn(null)` lets the cycle run again. */
  dawn(v: number | null): void;
  /** The live `visualConfig` (same module instance as the renderer): flip settings for A/B shots. */
  config: typeof visualConfig;
  frozen: boolean;
}

type Anyish = Record<string, any>;

export function installVisualTest(ctx: VisualTestCtx): PinballDebug {
  const t = ctx.table;
  const raw = t as unknown as Anyish;

  let zoneWanted = 0;
  const ensurePlaying = (): void => {
    ctx.startGame();
    if (zoneWanted !== t.zone) raw.setZone(zoneWanted);
    // skip the serve: ball goes straight into play
    raw.setPhase('play');
  };

  const clearBalls = (): void => { raw.clearBalls(); };

  let overlay: HTMLCanvasElement | null = null;

  const dbg: PinballDebug = {
    frozen: false,
    hold: false,
    step(ms: number) {
      const R = (window as unknown as Anyish).__nnpRenderer, snap = (window as unknown as Anyish).__nnpLast;
      if (R && snap) R.render(snap, ms / 1000);
    },
    config: visualConfig,
    idle() {
      dbg.frozen = false;
      ctx.startGame(); // phase 'serve', ball in the plunger lane
      if (zoneWanted !== t.zone) raw.setZone(zoneWanted);
      dbg.frozen = true;
    },
    bumperImpact(index = 0) {
      ensurePlaying();
      const b = t.bumpers[index % t.bumpers.length];
      // ball just touching the bumper from the lower left, moving fast toward it
      const ang = Math.PI * 0.75;
      const nx = Math.cos(ang), ny = Math.sin(ang);
      const dist = b.r + PHYS.ballRadius + 0.05;
      clearBalls();
      const ball = raw.createBall({ x: b.x + nx * dist, y: b.y + ny * dist }) as Anyish;
      ball.body.setLinvel({ x: -nx * PHYS.maxSpeed * 0.6, y: -ny * PHYS.maxSpeed * 0.6 }, true);
      ball.vx = -nx * PHYS.maxSpeed * 0.6; ball.vy = -ny * PHYS.maxSpeed * 0.6; // physics is frozen: the snapshot reads these
      t.fx.push({ kind: 'bumper', x: b.x + nx * b.r, y: b.y + ny * b.r, nx, ny, color: b.color, cx: b.x, cy: b.y });
      b.flash = 1;
      raw.giDip = Math.max(raw.giDip ?? 0, 0.3);
      dbg.frozen = true; // hold the frame; sparks / shockwave / glow keep animating on render time
    },
    multiballPeak() {
      dbg.frozen = false;
      ensurePlaying();
      clearBalls();
      raw.multi = 'mb';
      raw.mbDone = [false, false, false];
      const cx = t.bumpers.reduce((s, b) => s + b.x, 0) / t.bumpers.length;
      const cy = t.bumpers.reduce((s, b) => s + b.y, 0) / t.bumpers.length;
      const dirs = [0.2, 1.7, 3.3, 4.9];
      dirs.forEach((a, i) => {
        const ball = raw.createBall({ x: cx + Math.cos(a) * 9, y: cy + Math.sin(a) * 9 }) as Anyish;
        const sp = PHYS.maxSpeed * (0.75 + 0.05 * i);
        ball.body.setLinvel({ x: Math.cos(a + 0.4) * sp, y: Math.sin(a + 0.4) * sp }, true);
      });
      raw.setGate?.(false);
    },
    thaw() { dbg.frozen = false; },
    dawn(v: number | null) { const sb = (window as Anyish).__nnpSnap; if (sb) sb.forceDawn = v; },
    zone(z: number) { zoneWanted = z ? 1 : 0; if (t.zone !== zoneWanted) raw.setZone(zoneWanted); },
    region(x: number, y: number, w: number, h: number, outW = 600) {
      overlay?.remove();
      overlay = null;
      const g = ctx.grab();
      if (!g) throw new Error('no renderer frame');
      const p0 = g.toPx(x, y), p1 = g.toPx(x + w, y + h);
      const c = document.createElement('canvas');
      const outH = Math.round((outW * h) / w);
      c.width = Math.round(outW * devicePixelRatio); c.height = Math.round(outH * devicePixelRatio);
      Object.assign(c.style, { position: 'fixed', left: '0', top: '0', zIndex: '99', width: `${outW}px`, height: `${outH}px`, background: '#000' });
      const cx = c.getContext('2d')!;
      cx.imageSmoothingQuality = 'high';
      cx.drawImage(g.canvas, p0.x, p0.y, p1.x - p0.x, p1.y - p0.y, 0, 0, c.width, c.height);
      document.body.appendChild(c);
      overlay = c;
      return { w: outW, h: outH };
    },
    hires(k: number) {
      const R = (window as unknown as Anyish).__nnpRenderer;
      const st = document.getElementById('stage') ?? document.body;
      R.resize(st.clientWidth * k, st.clientHeight * k);
    },
    closeup(zoom = 6, span = 4.2) {
      overlay?.remove();
      overlay = null;
      if (!zoom) return null;
      const g = ctx.grab();
      if (!g) throw new Error('no renderer frame');
      const side = Math.round(span * PHYS.ballRadius * g.pxPerUnit); // device px around each ball
      const tile = Math.round((side * zoom) / devicePixelRatio);
      const n = Math.max(1, t.balls.length);
      const c = document.createElement('canvas');
      c.width = tile * n; c.height = tile;
      Object.assign(c.style, { position: 'fixed', left: '0', top: '0', zIndex: '99', width: `${tile * n}px`, height: `${tile}px`, background: '#000' });
      const x = c.getContext('2d')!;
      x.imageSmoothingQuality = 'high';
      t.balls.forEach((b, i) => {
        const p = g.toPx(b.rx, b.ry);
        x.drawImage(g.canvas, p.x - side / 2, p.y - side / 2, side, side, i * tile, 0, tile, tile);
      });
      document.body.appendChild(c);
      overlay = c;
      return { w: tile * n, h: tile };
    },
    contrast() {
      const g = ctx.grab();
      if (!g) throw new Error('no renderer frame');
      const { canvas, toPx, pxPerUnit } = g;
      const c2 = document.createElement('canvas');
      c2.width = canvas.width; c2.height = canvas.height;
      const c = c2.getContext('2d', { willReadFrequently: true })!;
      c.drawImage(canvas, 0, 0);
      const img = c.getImageData(0, 0, c2.width, c2.height).data;
      const luma = (x: number, y: number): number => {
        const i = (Math.round(y) * c2.width + Math.round(x)) * 4;
        return 0.2126 * img[i] + 0.7152 * img[i + 1] + 0.0722 * img[i + 2];
      };
      const sample = (cx: number, cy: number, r0: number, r1: number): number[] => {
        const out: number[] = [];
        for (let y = Math.floor(cy - r1); y <= cy + r1; y++) for (let x = Math.floor(cx - r1); x <= cx + r1; x++) {
          const d = Math.hypot(x - cx, y - cy);
          if (d >= r0 && d <= r1 && x >= 0 && y >= 0 && x < c2.width && y < c2.height) out.push(luma(x, y));
        }
        return out;
      };
      const mean = (a: number[]): number => a.reduce((s, v) => s + v, 0) / Math.max(1, a.length);
      const ballLuma: number[] = [], ringLuma: number[] = [], balls: number[] = [];
      for (const b of t.balls) {
        // local scale (under the 3D camera a ball near the far end is smaller on screen)
        const p = toPx(b.rx, b.ry), q = toPx(b.rx + PHYS.ballRadius, b.ry), r = Math.hypot(q.x - p.x, q.y - p.y) || PHYS.ballRadius * pxPerUnit;
        const disk = sample(p.x, p.y, 0, r * 0.95).sort((a, z) => z - a);
        const top = mean(disk.slice(0, Math.max(1, Math.round(disk.length * 0.1))));
        const ring = mean(sample(p.x, p.y, r * 1.15, r * 1.9));
        ballLuma.push(+top.toFixed(1)); ringLuma.push(+ring.toFixed(1)); balls.push(+(top / Math.max(1, ring)).toFixed(2));
      }
      let bumperLuma = 0;
      for (const b of t.bumpers) {
        const p = toPx(b.x, b.y), q = toPx(b.x + b.r, b.y), r = Math.hypot(q.x - p.x, q.y - p.y) || b.r * pxPerUnit;
        bumperLuma = Math.max(bumperLuma, mean(sample(p.x, p.y, r * 0.9, r * 1.3)));
      }
      return { balls, ballLuma, ringLuma, bumperLuma: +bumperLuma.toFixed(1) };
    },
  };
  /**
   * APCA readability of every visible DOM text (dialogs, the select screen): Lc of its colour on the first opaque
   * background up the tree (translucent ones are blended on the way down). Lists the ones below the target for their
   * size: |Lc| 60 under 16 px (bold 14 px), 45 above; text drawn on canvases is not covered.
   */
  (dbg as unknown as Anyish).apca = () => {
    let image = false;
    const bgOf = (el: Element | null): { r: number; g: number; b: number } => {
      const stack: { r: number; g: number; b: number; a: number }[] = [];
      image = false;
      for (let e = el; e; e = e.parentElement) {
        const cs = getComputedStyle(e);
        const c = parseColor(cs.backgroundColor);
        if (c && c.a > 0) { stack.push(c); if (c.a >= 0.99) break; }
        if (cs.backgroundImage !== 'none') image = true; // a gradient / picture: the result is approximate
      }
      let r = 0, g = 0, b = 0; // the page under everything is near black
      for (let i = stack.length - 1; i >= 0; i--) { const c = stack[i]; r = c.r * c.a + r * (1 - c.a); g = c.g * c.a + g * (1 - c.a); b = c.b * c.a + b * (1 - c.a); }
      return { r, g, b };
    };
    const rows: { text: string; lc: number; px: number; need: number; approx: boolean }[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = (n.textContent ?? '').trim();
      const el = n.parentElement;
      if (!text || !el) continue;
      const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      if (!r.width || !r.height || cs.visibility === 'hidden' || +cs.opacity === 0 || !el.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true })) continue;
      const bg = bgOf(el);
      const lc = apcaContrast(cs.color, `rgb(${bg.r}, ${bg.g}, ${bg.b})`);
      const px = parseFloat(cs.fontSize), bold = +cs.fontWeight >= 700;
      const need = px >= 24 || (bold && px >= 16) ? 45 : 60;
      rows.push({ text: text.slice(0, 40), lc: Math.round(lc * 10) / 10, px: Math.round(px * 10) / 10, need, approx: image });
    }
    const low = rows.filter((x) => Math.abs(x.lc) < x.need && !x.approx);
    const unsure = rows.filter((x) => Math.abs(x.lc) < x.need && x.approx);
    return { checked: rows.length, low, unsure };
  };
  (window as unknown as Anyish).__pinballDebug = dbg;
  return dbg;
}
