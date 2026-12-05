/**
 * The existing Canvas 2D renderer (src/render.ts + the Hor+ surround in src/ambient.ts) behind the
 * `PinballRenderer` contract.
 *
 * Migration note: today this backend takes the frame's dt, controls, launch hint, hit events and settings from
 * the snapshot, but still reads the rest of its state from the `Table` it was created with (the legacy path).
 * That keeps the Canvas look pixel-identical while the snapshot contract is proven; a PixiJS backend must use
 * only the snapshot. Never call into the Table from here other than reading it.
 */
import { Renderer } from '../render';
import { Ambient } from '../ambient';
import type { Table } from '../table';
import type { PinballRenderer, RenderSnapshot } from './types';
import { effectiveQuality, visualConfig } from './visualConfig';

export class Canvas2DRenderer implements PinballRenderer {
  private renderer: Renderer | null = null;
  private ambient: Ambient | null = null;

  constructor(
    private game: HTMLCanvasElement,
    private surround: HTMLCanvasElement,
    /** Legacy read-only state source (see the migration note above). */
    private legacy: Table,
  ) {}

  async init(): Promise<void> {
    this.renderer = new Renderer(this.game);
    this.ambient = new Ambient(this.surround, this.game);
    this.setQuality(1, false); // applies the low-power cap if it is on
  }

  render(snapshot: RenderSnapshot, dt: number): void {
    const r = this.renderer, a = this.ambient;
    if (!r || !a) return;
    r.crtOn = visualConfig.crt.enabled && !visualConfig.lowPowerMode; // low power drops the CRT on both backends
    r.face = snapshot.face;
    r.draw(this.legacy, dt, snapshot.controls, snapshot.hint, snapshot.feedback.recentHitEvents);
    a.draw(this.legacy, dt);
  }

  resize(width: number, height: number): void {
    this.renderer?.resize(width, height);
  }

  setQuality(scale: number, lite: boolean): void {
    this.renderer?.setQuality(effectiveQuality(scale));
    if (this.ambient) this.ambient.lite = lite || visualConfig.lowPowerMode;
  }

  destroy(): void {
    this.renderer = null;
    this.ambient = null;
    for (const cv of [this.game, this.surround]) cv.getContext('2d')?.clearRect(0, 0, cv.width, cv.height);
  }

  /** Dev hook (window.__nnpR): the underlying Canvas renderer, for dumping baked layers. */
  get debug(): Renderer | null {
    return this.renderer;
  }
}
