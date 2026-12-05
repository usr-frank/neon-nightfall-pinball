/**
 * Auto downgrade for weak GPUs (DOM-free, so it is unit-tested headless).
 *
 * The frame governor (src/governor.ts) watches CPU time; this watches the *frame interval*, which also includes
 * GPU time that the CPU never sees (bloom, CRT). If the smoothed interval stays above `limitMs` for `holdS`
 * seconds of active play, `sample()` returns true once: the caller switches `visualConfig.lowPowerMode` on.
 * Pauses, menus, hidden tabs and single hitches (> 250 ms) restart the count.
 */
export class PerfGuard {
  /** Smoothed frame interval (ms). */
  ema = 16.7;
  /** Seconds the smoothed interval has been over the limit. */
  over = 0;
  /** Already fired (it fires once per session). */
  tripped = false;
  /** Off once the player chooses the low-power setting by hand. */
  enabled = true;

  constructor(private limitMs = 22, private holdS = 2) {}

  sample(frameMs: number, active: boolean): boolean {
    if (!this.enabled || this.tripped) return false;
    if (!active || !(frameMs > 0) || frameMs > 250) { this.over = 0; this.ema = 16.7; return false; }
    this.ema += (frameMs - this.ema) * 0.1;
    this.over = this.ema > this.limitMs ? this.over + frameMs / 1000 : 0;
    if (this.over >= this.holdS) { this.tripped = true; return true; }
    return false;
  }
}
