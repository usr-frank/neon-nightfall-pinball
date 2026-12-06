/**
 * The shared-element hand-off from the select screen into the game: a copy of the picked card's pixel face flies
 * down into the apron's face window and lands on the real one. The target is re-read every frame (`target()`), so it
 * follows the 3D camera while it dollies back from the menu shot. Interruptible (`skip()` drops it at once); the
 * caller skips it under reduced motion. Also used for any other "this element becomes that one" move (flyRect).
 */

export interface Flight { skip(): void }

const ease = (t: number): number => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

/**
 * Fly `node` (fixed-positioned, appended to the body) from rect `from` to the rect `target()` returns (client px),
 * over `ms`, with an arc and a fade at the end. Removes the node when done.
 */
export function flyRect(node: HTMLElement, from: DOMRect, target: () => { x: number; y: number; w: number; h: number } | null, ms = 850, arc = -0.12, onDone?: () => void): Flight {
  Object.assign(node.style, {
    position: 'fixed', left: '0px', top: '0px', width: `${from.width}px`, height: `${from.height}px`, zIndex: '9',
    pointerEvents: 'none', transformOrigin: '0 0', willChange: 'transform, opacity',
  });
  document.body.appendChild(node);
  let done = false;
  const end = (): void => { if (!done) { done = true; node.remove(); onDone?.(); } };
  const t0 = performance.now();
  const step = (now: number): void => {
    if (done) return;
    const p = Math.min(1, (now - t0) / ms);
    const e = ease(p);
    const to = target() ?? { x: from.left, y: from.top, w: from.width, h: from.height };
    const x = from.left + (to.x - from.left) * e;
    const y = from.top + (to.y - from.top) * e + Math.sin(Math.PI * e) * arc * window.innerHeight;
    const sx = (from.width + (to.w - from.width) * e) / from.width;
    const sy = (from.height + (to.h - from.height) * e) / from.height;
    node.style.transform = `translate(${x}px, ${y}px) scale(${sx}, ${sy}) rotate(${Math.sin(Math.PI * e) * -8}deg)`;
    node.style.opacity = onDone || p < 0.85 ? '1' : String(1 - (p - 0.85) / 0.15);
    if (p >= 1) { end(); return; }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  return { skip: end };
}

/** A pixel-sharp copy of a canvas, with the glow of the player colour. */
export function canvasCopy(src: HTMLCanvasElement, color: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  c.getContext('2d')?.drawImage(src, 0, 0);
  c.style.imageRendering = 'pixelated';
  c.style.filter = `drop-shadow(0 0 6px ${color})`;
  return c;
}
