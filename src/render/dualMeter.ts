/**
 * DUAL LINK meter: an arch over a rectangle (up its left side, across the top, down its right side; the bottom edge is
 * the table's own edge), `p` (0..1) of the way along. Shared by the Pixi and Canvas aprons (the meter frames the status
 * face's window). Writes x, y pairs into `out` (reused, no allocation once it has grown) and returns the point count.
 */
export function perimeter(x: number, y: number, w: number, h: number, p: number, out: number[]): number {
  const total = w + 2 * h;
  let left = Math.max(0, Math.min(1, p)) * total;
  let n = 0;
  const put = (px: number, py: number): void => { out[n * 2] = px; out[n * 2 + 1] = py; n++; };
  const pts = [x, y + h, x, y, x + w, y, x + w, y + h];
  put(pts[0], pts[1]);
  for (let i = 1; i < 4 && left > 0; i++) {
    const ax = pts[i * 2 - 2], ay = pts[i * 2 - 1], bx = pts[i * 2], by = pts[i * 2 + 1];
    const seg = Math.hypot(bx - ax, by - ay);
    if (seg <= left) { put(bx, by); left -= seg; }
    else { const k = left / seg; put(ax + (bx - ax) * k, ay + (by - ay) * k); left = 0; }
  }
  return n;
}

/** Meter colour: cyan while filling, white for the last 10 s (blinking), gold while two balls play. */
export function dualColor(active: boolean, timeLeft: number, t: number): { color: string; alpha: number } {
  if (active) return { color: '#ffe95c', alpha: 0.75 + 0.25 * Math.sin(t * 10) };
  if (timeLeft <= 10) return { color: '#ffffff', alpha: Math.floor(t * 4) % 2 ? 1 : 0.45 };
  return { color: '#19f0ff', alpha: 0.9 };
}
