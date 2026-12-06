import type { TableStaticLayout } from './types';

/** A wireform sample: position (z = height of the ball centre on it), plan-view unit normal, plan-view arc length. */
export interface WireN { x: number; y: number; z: number; nx: number; ny: number; s: number }

const wireCache = new WeakMap<object, WireN[][]>();
/** Every wireform of the layout with plan-view unit normals and arc length (computed once per layout). */
export function wireNormals(L: TableStaticLayout): WireN[][] {
  let out = wireCache.get(L);
  if (out) return out;
  out = L.wires.map((w) => {
    let s = 0;
    return w.points.map((p, i, a) => {
      const q0 = a[Math.max(0, i - 1)], q1 = a[Math.min(a.length - 1, i + 1)];
      const dx = q1.x - q0.x, dy = q1.y - q0.y, l = Math.hypot(dx, dy) || 1;
      if (i) s += Math.hypot(p.x - a[i - 1].x, p.y - a[i - 1].y);
      return { x: p.x, y: p.y, z: p.z, nx: -dy / l, ny: dx / l, s };
    });
  });
  wireCache.set(L, out);
  return out;
}
