/**
 * Shake to nudge: the phone is the cabinet. A sharp jolt of the phone becomes a table nudge, exactly like the swipe /
 * tap nudge (same cooldown, same tilt meter, so it is no free extra power). DOM-free (tested in Node); main.ts feeds it
 * `devicemotion` events.
 *
 * Direction follows real physics, like bumping a cabinet: the table moves with the phone and the ball keeps going,
 * so relative to the table it slides the other way.
 *   - jolt the phone LEFT  -> the ball gets knocked RIGHT (nudge dir +1)
 *   - jolt the phone RIGHT -> the ball gets knocked LEFT  (nudge dir -1)
 *   - pull the phone TOWARD YOU (down the screen) -> the ball gets bumped up the table (nudge dir 0)
 *   - pushing it away would move the ball toward the flippers, which a nudge never does: ignored
 * Only the FIRST spike of a jolt counts: the stop at its end is an opposite spike, swallowed by `refractory`.
 *
 * Sensor conventions: per spec, `acceleration` (gravity removed) is in the device frame (x = right edge, y = top edge),
 * m/s². Devices that only report `accelerationIncludingGravity` are high-passed. A few devices / old browsers report
 * the axes inverted; held the way people play (top edge raised), gravity reads +y in screen axes per spec, so a
 * steady negative reading flips the signs. The screen orientation angle rotates device axes into screen axes.
 */

export const MOTION = {
  /** In-plane acceleration (m/s^2) that counts as a deliberate jolt. Holding the phone and flipping stays well under. */
  threshold: 9,
  /** The signal must settle below this before another jolt can count. */
  rearm: 3.5,
  /** Seconds after a jolt in which nothing else counts (swallows the stop spike of the same jolt). */
  refractory: 0.45,
  /** Sideways if |x| > |y| x this; otherwise vertical. */
  sideRatio: 1.15,
  /** Low-pass factor per sample for the gravity estimate (high-pass fallback + axis-sign check). */
  gravityK: 0.08,
  /** Gravity y below / above this (m/s^2) decides the device's axis sign (between: keep the last guess). */
  signAt: 2.5,
};

export type NudgeDir = -1 | 0 | 1;
interface Vec3 { x: number | null; y: number | null; z?: number | null }

export class MotionNudge {
  private armed = true;
  private cool = 0;
  private g = { x: 0, y: 0, n: 0 };
  private lastMs = NaN;
  /** -1 when the device reports its axes inverted (see header). */
  sign = 1;
  /** Nudges produced (for tests / debugging). */
  count = 0;

  /** Forget the jolt state (setting switched on, not in play): a shake outside play never uses up the next one. */
  reset(): void {
    this.armed = true;
    this.cool = 0;
  }

  /**
   * One `devicemotion` event. `acc` = event.acceleration (may be null), `accG` = event.accelerationIncludingGravity,
   * `tMs` = when it arrived (performance.now()), `angle` = screen orientation angle in degrees. Returns a nudge
   * direction or null. Timing comes from the arrival times, never from `event.interval`: iOS Safari reports that in
   * seconds while the spec (and Chrome) use milliseconds, and reading it as ms stretched the 0.45 s refractory window
   * into minutes on iPhones (one jolt, then nothing).
   */
  handle(acc: Vec3 | null, accG: Vec3 | null, tMs: number, angle = 0): NudgeDir | null {
    const dt = Number.isFinite(this.lastMs) ? Math.min(0.1, Math.max(0, (tMs - this.lastMs) / 1000)) : 1 / 60;
    this.lastMs = tMs;
    let x: number, y: number;
    const hasG = !!accG && accG.x != null && accG.y != null;
    if (hasG) {
      const k = this.g.n < 10 ? 0.5 : MOTION.gravityK; // settle fast on the first samples
      this.g.x += ((accG!.x as number) - this.g.x) * k;
      this.g.y += ((accG!.y as number) - this.g.y) * k;
      this.g.n++;
      if (this.g.n > 10) { // held to play, the screen's top edge is raised: gravity reads +y in screen axes per spec
        const up = MotionNudge.toScreen(this.g.x, this.g.y, angle).y;
        if (up > MOTION.signAt) this.sign = 1;
        else if (up < -MOTION.signAt) this.sign = -1;
      }
    }
    if (acc && acc.x != null && acc.y != null) { x = acc.x; y = acc.y; }
    else if (hasG && this.g.n > 10) { x = (accG!.x as number) - this.g.x; y = (accG!.y as number) - this.g.y; }
    else return null;
    const s = MotionNudge.toScreen(x * this.sign, y * this.sign, angle);
    return this.sample(s.x, s.y, dt);
  }

  /** Device axes -> screen axes (x right, y up) for a screen orientation angle (degrees, counter-clockwise). */
  static toScreen(x: number, y: number, angle: number): { x: number; y: number } {
    const a = (angle * Math.PI) / 180, c = Math.round(Math.cos(a)), s = Math.round(Math.sin(a));
    return { x: x * c - y * s, y: x * s + y * c };
  }

  /** One sample in screen axes (m/s^2): returns the nudge for the first spike of a jolt, else null. */
  sample(ax: number, ay: number, dt: number): NudgeDir | null {
    this.cool = Math.max(0, this.cool - Math.max(0, dt));
    const m = Math.hypot(ax, ay);
    if (!this.armed) {
      if (m < MOTION.rearm && this.cool <= 0) this.armed = true;
      return null;
    }
    if (this.cool > 0 || m < MOTION.threshold) return null;
    this.armed = false;
    this.cool = MOTION.refractory;
    let dir: NudgeDir | null;
    if (Math.abs(ax) > Math.abs(ay) * MOTION.sideRatio) dir = ax > 0 ? -1 : 1; // the table jumps one way, the ball the other
    else dir = ay < 0 ? 0 : null; // pulled toward the player: the ball hops up the table; pushed away: ignored
    if (dir !== null) this.count++;
    return dir;
  }
}
