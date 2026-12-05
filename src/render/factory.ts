/**
 * Picks and starts the renderer backend.
 *
 * - Default: PixiJS (WebGL). Loaded with a dynamic import, so the Canvas fallback never downloads Pixi.
 * - `?renderer=canvas` / `?renderer=pixi` forces a backend and remembers it (localStorage `nnp-renderer`);
 *   `?renderer=auto` clears the choice.
 * - If WebGL is missing or Pixi fails to start, the game falls back to the Canvas 2D renderer. A canvas that
 *   once had a WebGL context can never give a 2D one, so the `#game` element is swapped for a fresh clone and
 *   `onCanvas` tells the caller (Input measures pointers against it).
 */
import { Canvas2DRenderer } from './canvas2d';
import type { PinballRenderer } from './types';
import type { Table } from '../table';

export type RendererKind = 'pixi' | 'canvas';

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
  if (q === 'canvas' || q === 'pixi') { store.set('nnp-renderer', q); return q; }
  if (q === 'auto') store.set('nnp-renderer', '');
  return store.get('nnp-renderer') === 'canvas' ? 'canvas' : 'pixi';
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
  if (opts.kind === 'pixi') {
    if (!webglAvailable()) fallback = 'WebGL unavailable';
    else {
      let pixi: { destroy(): void } | null = null;
      try {
        const { PixiPinballRenderer } = await import('./PixiPinballRenderer');
        const r = new PixiPinballRenderer(canvas, opts.surround);
        pixi = r;
        await r.init();
        return { renderer: r, kind: 'pixi', fallback: null, debug: r.debug };
      } catch (err) {
        fallback = `Pixi failed: ${err instanceof Error ? err.message : String(err)}`;
        console.warn('[renderer] falling back to Canvas 2D:', err);
        try { pixi?.destroy(); } catch { /* half-initialised */ }
        // the old canvas may hold a WebGL context: replace it so the 2D context can be created
        const fresh = canvas.cloneNode(false) as HTMLCanvasElement;
        canvas.replaceWith(fresh);
        canvas = fresh;
        opts.onCanvas(fresh);
      }
    }
  }
  const c2d = new Canvas2DRenderer(canvas, opts.surround, opts.table);
  await c2d.init();
  return { renderer: c2d, kind: 'canvas', fallback, debug: c2d.debug };
}
