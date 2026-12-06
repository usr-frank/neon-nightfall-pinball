/**
 * Wireform paths (DOM-free, shared by the Table's ball rides and every renderer): a control polyline (x, y, z) is
 * smoothed with a Catmull-Rom spline through its points and resampled by arc length, so the ball rides exactly the
 * curve the renderers draw. Lengths are measured in plan view (x, y), the way the ride speed is.
 */

export type P3 = readonly [number, number, number];

export interface WireTrack {
  readonly x: Float64Array; readonly y: Float64Array; readonly z: Float64Array;
  /** Plan-view arc length at each sample. */
  readonly cum: Float64Array;
  readonly len: number;
  readonly n: number;
}

/** Catmull-Rom through `pts` (end tangents mirrored), about one sample per `step` units. */
export function smoothPath(pts: readonly P3[], step = 0.5): [number, number, number][] {
  const out: [number, number, number][] = [];
  const n = pts.length;
  const at = (i: number): P3 => {
    if (i < 0) return [2 * pts[0][0] - pts[1][0], 2 * pts[0][1] - pts[1][1], 2 * pts[0][2] - pts[1][2]];
    if (i >= n) {
      const a = pts[n - 1], b = pts[n - 2];
      return [2 * a[0] - b[0], 2 * a[1] - b[1], 2 * a[2] - b[2]];
    }
    return pts[i];
  };
  for (let i = 0; i < n - 1; i++) {
    const p0 = at(i - 1), p1 = at(i), p2 = at(i + 1), p3 = at(i + 2);
    const segs = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
    for (let k = 0; k < segs; k++) {
      const t = k / segs, t2 = t * t, t3 = t2 * t;
      const c = (j: number): number => 0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2
        + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3);
      out.push([c(0), c(1), c(2)]);
    }
  }
  const e = pts[n - 1];
  out.push([e[0], e[1], e[2]]);
  return out;
}

export function makeTrack(ctrl: readonly P3[]): WireTrack {
  const s = smoothPath(ctrl);
  const n = s.length;
  const x = new Float64Array(n), y = new Float64Array(n), z = new Float64Array(n), cum = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    x[i] = s[i][0]; y[i] = s[i][1]; z[i] = s[i][2];
    if (i) cum[i] = cum[i - 1] + Math.hypot(x[i] - x[i - 1], y[i] - y[i - 1]);
  }
  return { x, y, z, cum, len: cum[n - 1], n };
}

/** Point at plan-view arc length `s` (clamped), with the unit plan-view direction of travel. */
export function trackAt(t: WireTrack, s: number, out: { x: number; y: number; z: number; dx?: number; dy?: number }): void {
  // binary search: last sample with cum <= s
  let lo = 0, hi = t.n - 1;
  if (s <= 0) hi = 1;
  else if (s >= t.len) lo = t.n - 2;
  else {
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (t.cum[m] <= s) lo = m; else hi = m;
    }
  }
  const i = lo, j = Math.min(t.n - 1, lo + 1);
  const seg = t.cum[j] - t.cum[i] || 1;
  const k = Math.min(1, Math.max(0, (s - t.cum[i]) / seg));
  out.x = t.x[i] + (t.x[j] - t.x[i]) * k;
  out.y = t.y[i] + (t.y[j] - t.y[i]) * k;
  out.z = t.z[i] + (t.z[j] - t.z[i]) * k;
  const dx = t.x[j] - t.x[i], dy = t.y[j] - t.y[i], l = Math.hypot(dx, dy) || 1;
  out.dx = dx / l;
  out.dy = dy / l;
}
