/**
 * Frame-pacing governor (dynamic resolution). A remaster that stutters loses the feel of the original, so instead of
 * letting the frame rate sag, the renderer trades pixels for time: when the CPU work per frame stays over budget, the
 * canvas resolution steps down; after a long calm stretch it steps back up. The gameplay never changes, since physics
 * runs on its own fixed 120 Hz tick.
 *
 * It measures the work done inside a frame (update + draw), not the time between frames, so a phone capped at 30 Hz in
 * low-power mode is not mistaken for a struggling one. DOM-free so it can be tested headless.
 */
export const GOVERNOR = {
  levels: [1, 0.8, 0.65, 0.5], // render-resolution scale per level
  budgetMs: 10, // per-frame CPU work that leaves room for raster/compositing inside a 60 Hz frame
  overFor: 2, // s over budget before stepping down
  calmFrac: 0.45, // under budget * calmFrac ...
  calmFor: 12, // ... for this long before stepping back up
  smoothing: 0.06, // EMA weight per sample
};

export class FrameGovernor {
  level = 0;
  ema = 0;
  private over = 0;
  private calm = 0;

  get scale(): number { return GOVERNOR.levels[this.level]; }
  /** Lowest levels also drop purely decorative animation (the ambient surround's rain). */
  get lite(): boolean { return this.level >= 2; }

  /** Feed one frame. `workMs`: CPU time spent in update + draw; `dt`: frame interval (s). Returns true when the level changed. */
  sample(workMs: number, dt: number): boolean {
    this.ema = this.ema === 0 ? workMs : this.ema + (workMs - this.ema) * GOVERNOR.smoothing;
    if (this.ema > GOVERNOR.budgetMs) {
      this.over += dt;
      this.calm = 0;
      if (this.over >= GOVERNOR.overFor && this.level < GOVERNOR.levels.length - 1) {
        this.level++;
        this.over = 0;
        this.ema = GOVERNOR.budgetMs; // give the new resolution a fair start
        return true;
      }
    } else {
      this.over = 0;
      if (this.ema < GOVERNOR.budgetMs * GOVERNOR.calmFrac) {
        this.calm += dt;
        if (this.calm >= GOVERNOR.calmFor && this.level > 0) {
          this.level--;
          this.calm = 0;
          return true;
        }
      } else this.calm = 0;
    }
    return false;
  }

  /** Pauses, menus and hidden tabs say nothing about rendering cost. */
  reset(): void {
    this.over = 0;
    this.calm = 0;
  }
}
