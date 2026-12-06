/**
 * The player's status face: a small pixel-art portrait on the apron at the bottom of the table that reacts to the
 * game, the way the marine's face in old first-person shooters reacted to the fight. DOM-free (runs in the Node
 * tests). `FaceDirector` turns the per-frame game state into a `FaceSnapshot`; `src/faceArt.ts` paints it.
 *
 * It is presentation only: it never touches the simulation and never calls Math.random (the rules use it, so a
 * call here would change the game), see the seeded-game test in tests/snapshot.test.ts.
 *
 * What it does:
 *   - eyes follow the lowest ball (left / centre / right), and the plunger lane while serving
 *   - battered by lost balls: `hurt` 0..3 = balls lost this game (an extra ball heals one level)
 *   - drain -> OUCH (pain, mouth open) · jackpot / skill shot / lock / warp / replay / multiball -> GRIN
 *   - nudge -> RAMPAGE (gritted teeth) for a moment, and the whole DIAL-UP OVERCLOCK
 *   - tilt warning / tilted / a ball heading for the drain -> WORRY
 *   - ROOT ACCESS -> GOD (glowing eyes) · game over -> DEAD · idle blinks now and then
 */
import { GAME } from './constants';

export type FaceExpr = 'idle' | 'blink' | 'grin' | 'ouch' | 'rampage' | 'worry' | 'god' | 'dead';
export type FaceLook = -1 | 0 | 1;

export interface FaceSnapshot {
  /** Character id (`CHARACTERS[].id`). */
  readonly char: string;
  /** The character's accent colour (rim light, frame). */
  readonly color: string;
  readonly expr: FaceExpr;
  /** -1 = eyes to the screen's left, 1 = right. */
  readonly look: FaceLook;
  /** 0..3: balls lost this game, minus extra balls. */
  readonly hurt: number;
}

/** What the director reads each frame (all of it is in the RenderSnapshot too). */
export interface FaceInput {
  readonly timeMs: number;
  readonly phase: string;
  readonly player: { readonly id: string; readonly color: string } | null;
  readonly balls: readonly { readonly x: number; readonly y: number; readonly vy: number; readonly held: number }[];
  readonly ballsLeft: number;
  readonly tilted: boolean;
  readonly tiltWarning: boolean;
  readonly tiltLevel: number;
  readonly overclock: boolean;
  readonly mode: 'none' | 'mb' | 'root' | 'dual';
  readonly ballSave: boolean;
  readonly events: readonly { readonly kind: string }[];
}

/** Hit-event kinds that make the face grin (the big moments). */
const GRIN_ON = new Set(['jackpot', 'skill', 'lock', 'warp', 'knock', 'breach']);

/** Reaction lengths (s) and priorities: a reaction only replaces a lower-priority one that is still running. */
export const FACE = {
  ouch: { dur: 1.4, prio: 5 },
  grin: { dur: 1.5, prio: 4 },
  worry: { dur: 1.0, prio: 3 },
  rampage: { dur: 0.55, prio: 2 },
  /** Eyes switch side once the ball is this far past the centre band (x 28..52), and stay put at least this long. */
  lookBand: [28, 52] as const,
  lookHyst: 2,
  lookHold: 0.18,
  /** A ball below this y, falling faster than `dangerVy`, within `dangerX` of the centre is heading for the drain. */
  dangerY: 128,
  dangerVy: 40,
  dangerX: 14,
  /** Idle blink every `blinkMin..blinkMax` s, eyes shut for `blinkDur` s. */
  blinkMin: 2.2,
  blinkMax: 5.5,
  blinkDur: 0.13,
};

export class FaceDirector {
  private expr: FaceExpr = 'idle';
  private exprT = 0;
  private prio = 0;
  private look: FaceLook = 0;
  private lookT = 0;
  private blinkT = 3;
  private blinkOn = 0;
  private dangerT = 0;
  private lastMs = NaN;
  private lastBalls = -1;
  private lastTilted = false;
  private lastWarn = false;
  private lastTilt = 0;
  private lastMode = 'none';
  private lastPhase = '';
  private seed = 0x5eed;

  /** Forget everything (a new game). */
  reset(): void {
    this.expr = 'idle';
    this.exprT = this.prio = this.lookT = this.blinkOn = this.dangerT = 0;
    this.look = 0;
    this.blinkT = 3;
    this.lastMs = NaN;
    this.lastBalls = -1;
    this.lastTilted = this.lastWarn = false;
    this.lastTilt = 0;
    this.lastMode = 'none';
    this.lastPhase = '';
  }

  /** Own tiny PRNG for the blink timing (never Math.random: the rules use it). */
  private rand(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }

  private react(expr: FaceExpr, r: { dur: number; prio: number }): void {
    if (this.exprT > 0 && r.prio < this.prio) return;
    this.expr = expr;
    this.exprT = r.dur;
    this.prio = r.prio;
  }

  update(s: FaceInput): FaceSnapshot | null {
    if (!s.player || s.phase === 'menu') { this.reset(); return null; }
    // first frame, a new game after game over, or the game clock ran backwards (a replay jumping between clips)
    if (!(s.timeMs >= this.lastMs) || (this.lastPhase === 'over' && s.phase !== 'over')) {
      const ms = s.timeMs;
      this.reset();
      this.lastMs = ms;
      this.lastBalls = s.ballsLeft;
      this.lastTilt = s.tiltLevel;
    }
    const dt = Math.min(0.1, (s.timeMs - this.lastMs) / 1000);
    this.lastMs = s.timeMs;
    this.lastPhase = s.phase;
    const hurt = Math.max(0, Math.min(3, GAME.balls - s.ballsLeft));

    // ---- events -> timed reactions
    if (s.ballsLeft < this.lastBalls) this.react('ouch', FACE.ouch); // a ball drained for good
    if (s.ballsLeft > this.lastBalls && this.lastBalls >= 0) this.react('grin', FACE.grin); // extra ball: heal + grin
    this.lastBalls = s.ballsLeft;
    if (s.tilted && !this.lastTilted) this.react('ouch', FACE.ouch);
    else if (s.tiltWarning && !this.lastWarn) this.react('worry', FACE.worry);
    else if (s.tiltLevel > this.lastTilt + 0.25 && !s.tilted) this.react('rampage', FACE.rampage); // a nudge
    this.lastTilted = s.tilted;
    this.lastWarn = s.tiltWarning;
    this.lastTilt = s.tiltLevel;
    if (s.events.some((e) => GRIN_ON.has(e.kind))) this.react('grin', FACE.grin);
    if ((s.mode === 'mb' || s.mode === 'dual') && this.lastMode !== s.mode) this.react('grin', { dur: 2, prio: FACE.grin.prio });
    this.lastMode = s.mode;
    if (this.exprT > 0) this.exprT = Math.max(0, this.exprT - dt);
    if (this.exprT <= 0) this.prio = 0;

    // ---- eyes follow the lowest free ball (the one that can drain first); the lane while serving
    let tx = 40, ty = -1, tvy = 0;
    for (const b of s.balls) if (b.held <= 0 && b.y > ty) { ty = b.y; tx = b.x; tvy = b.vy; }
    let want: FaceLook = this.look;
    if (s.phase === 'serve') want = 1;
    else if (ty >= 0) {
      const [lo, hi] = FACE.lookBand, h = FACE.lookHyst;
      if (tx < lo - h) want = -1; // inside the +-h bands around each edge: keep looking where we were
      else if (tx > hi + h) want = 1;
      else if (tx > lo + h && tx < hi - h) want = 0;
    }
    this.lookT += dt;
    if (want !== this.look && this.lookT >= FACE.lookHold) { this.look = want; this.lookT = 0; }

    // ---- a ball falling fast toward the drain: worry (held a little so it doesn't flicker)
    const danger = s.phase === 'play' && !s.ballSave && ty > FACE.dangerY && tvy > FACE.dangerVy && Math.abs(tx - 40) < FACE.dangerX;
    this.dangerT = danger ? 0.35 : Math.max(0, this.dangerT - dt);

    // ---- idle blinks
    this.blinkT -= dt;
    if (this.blinkT <= 0) {
      this.blinkOn = FACE.blinkDur;
      this.blinkT = FACE.blinkMin + this.rand() * (FACE.blinkMax - FACE.blinkMin);
    }
    this.blinkOn = Math.max(0, this.blinkOn - dt);

    // ---- what shows: game over > timed reaction > modes > danger > idle
    let expr: FaceExpr;
    let look = this.look;
    if (s.phase === 'over') { expr = 'dead'; look = 0; }
    else if (this.exprT > 0) expr = this.expr;
    else if (s.mode === 'root') expr = 'god';
    else if (s.tilted) expr = 'worry';
    else if (s.overclock) expr = 'rampage';
    else if (this.dangerT > 0) expr = 'worry';
    else expr = this.blinkOn > 0 ? 'blink' : 'idle';
    if (expr === 'ouch') look = 0;
    return { char: s.player.id, color: s.player.color, expr, look, hurt: s.phase === 'over' ? 3 : hurt };
  }
}
