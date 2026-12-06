/**
 * Picks and starts the renderer backend.
 *
 * - Default: Three.js 3D (WebGL2, ThreePinballRenderer, which runs Pixi on the same context for the flat layers and
 *   the hud). Each backend is a dynamic import, so the fallbacks never download what they don't use.
 * - `?renderer=three|pixi|canvas` forces a backend and remembers it (localStorage `nnp-renderer`);
 *   `?renderer=auto` clears the choice.
 * - Fallback chain: Three -> Pixi (no WebGL2, or Three / Pixi failed in shared mode) -> Canvas 2D. A canvas that
 *   once had a WebGL context can never give a 2D one, so the `#game` element is swapped for a fresh clone and
 *   `onCanvas` tells the caller (Input measures pointers against it).
 */
import { Canvas2DRenderer } from './canvas2d';
import type { PinballRenderer } from './types';
import type { Table } from '../table';

export type RendererKind = 'three' | 'pixi' | 'canvas';

export interface RendererChoice {
  renderer: PinballRenderer;
  kind: RendererKind;
  /** Why the Canvas renderer is running when Pixi was wanted (null when the preferred backend started). */
  fallback: string | null;
  /** Dev hook value for `window.__nnpR`. */
  debug: unknown;
}

interface Store { get(k: string): string | null; set(k: string, v: string): void }

/** The backend the user asked for: URL override (remembered), else the stored choice, else Pixi. */
export function preferredRenderer(search: string, store: Store): RendererKind {
  const q = new URLSearchParams(search).get('renderer');
  if (q === 'canvas' || q === 'pixi' || q === 'three') { store.set('nnp-renderer', q); return q; }
  if (q === 'auto') store.set('nnp-renderer', '');
  const v = store.get('nnp-renderer');
  return v === 'canvas' || v === 'pixi' ? v : 'three';
}

/** WebGL probe on a throwaway canvas, so the real one is never claimed by a context we cannot use. */
export function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    const gl = (c.getContext('webgl2') ?? c.getContext('webgl')) as WebGLRenderingContext | null;
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export async function createRenderer(opts: {
  kind: RendererKind;
  canvas: HTMLCanvasElement;
  surround: HTMLCanvasElement;
  table: Table;
  onCanvas: (c: HTMLCanvasElement) => void;
}): Promise<RendererChoice> {
  let canvas = opts.canvas;
  let fallback: string | null = null;
  const fresh = (): void => { // a canvas that had a WebGL context: start the next backend on a clean element
    const c = canvas.cloneNode(false) as HTMLCanvasElement;
    canvas.replaceWith(c);
    canvas = c;
    opts.onCanvas(c);
  };
  if (opts.kind === 'three') {
    let three: { destroy(): void } | null = null;
    try {
      const { ThreePinballRenderer } = await import('./ThreePinballRenderer');
      const r = new ThreePinballRenderer(canvas, opts.surround);
      three = r;
      await r.init();
      return { renderer: r, kind: 'three', fallback: null, debug: r.debug };
    } catch (err) {
      fallback = `Three failed: ${err instanceof Error ? err.message : String(err)}`;
      console.warn('[renderer] 3D unavailable, falling back to Pixi:', err);
      try { three?.destroy(); } catch { /* half-initialised */ }
      fresh();
    }
  }
  if (opts.kind === 'pixi' || opts.kind === 'three') {
    if (!webglAvailable()) fallback = 'WebGL unavailable';
    else {
      let pixi: { destroy(): void } | null = null;
      try {
        const { PixiPinballRenderer } = await import('./PixiPinballRenderer');
        const r = new PixiPinballRenderer(canvas, opts.surround);
        pixi = r;
        await r.init();
        return { renderer: r, kind: 'pixi', fallback, debug: r.debug };
      } catch (err) {
        fallback = `Pixi failed: ${err instanceof Error ? err.message : String(err)}`;
        console.warn('[renderer] falling back to Canvas 2D:', err);
        try { pixi?.destroy(); } catch { /* half-initialised */ }
        // the old canvas may hold a WebGL context: replace it so the 2D context can be created
        fresh();
      }
    }
  }
  const c2d = new Canvas2DRenderer(canvas, opts.surround, opts.table);
  await c2d.init();
  return { renderer: c2d, kind: 'canvas', fallback, debug: c2d.debug };
}
