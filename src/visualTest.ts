// Dev-only visual test hook: `?visualTest=1` on the dev server exposes `window.__pinballDebug`.
// It only stages states for screenshots (starts a game, injects visual FX events, spawns fast balls).
// It never changes rules, constants or the physics step. Not reachable in production builds (gated by import.meta.env.DEV in main.ts).
import { PHYS } from './constants';
import type { Table } from './table';

export interface VisualTestCtx {
  table: Table;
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
  frozen: boolean;
}

type Anyish = Record<string, any>;

export function installVisualTest(ctx: VisualTestCtx): PinballDebug {
  const t = ctx.table;
  const raw = t as unknown as Anyish;

  const ensurePlaying = (): void => {
    ctx.startGame();
    // skip the serve: ball goes straight into play
    raw.setPhase('play');
  };

  const clearBalls = (): void => { raw.clearBalls(); };

  const dbg: PinballDebug = {
    frozen: false,
    idle() {
      dbg.frozen = false;
      ctx.startGame(); // phase 'serve', ball in the plunger lane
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
  };
  (window as unknown as Anyish).__pinballDebug = dbg;
  return dbg;
}
