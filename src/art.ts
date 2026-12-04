import type { Palette } from './constants';
import { SLING, MIRROR_X } from './constants';

/** Small deterministic PRNG so the printed art is identical on every run / resize. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Clip to the playfield interior (arch + straight section, left of the lane divider). */
function clipPlayfield(c: CanvasRenderingContext2D): void {
  c.beginPath();
  c.moveTo(0.6, 160);
  c.lineTo(0.6, 45);
  c.arc(45, 45, 44.4, Math.PI, Math.PI * 2);
  c.lineTo(80, 45);
  c.lineTo(80, 160);
  c.closePath();
  c.clip();
  c.beginPath();
  c.rect(0, 0, 79.6, 160);
  c.clip();
}

/** Faint PCB circuit-board traces, bus lines, via pads and IC footprints printed on the playfield. */
export function drawTraces(c: CanvasRenderingContext2D, pal: Palette, zone: number): void {
  const r = rng(1337 + zone * 101);
  c.save();
  clipPlayfield(c);
  c.lineJoin = 'miter';
  c.lineCap = 'butt';
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const snap = (v: number) => Math.round(v / 3) * 3;
  const trace = (sx: number, sy: number, steps: number, bus: boolean): void => {
    let x = sx, y = sy, d = Math.floor(r() * 8);
    const pts: [number, number][] = [[x, y]];
    for (let i = 0; i < steps; i++) {
      if (r() < 0.45) d = (d + (r() < 0.5 ? 1 : 7)) % 8; // 45 degree bends only
      const len = 3 * (1 + Math.floor(r() * 4));
      const [dx, dy] = dirs[d];
      const n = dx && dy ? Math.SQRT1_2 : 1;
      x += dx * len * n;
      y += dy * len * n;
      pts.push([x, y]);
    }
    const lanes = bus ? [-0.9, 0, 0.9] : [0];
    for (const off of lanes) {
      c.beginPath();
      pts.forEach(([px, py], i) => (i ? c.lineTo(px + off, py + off * 0.4) : c.moveTo(px + off, py + off * 0.4)));
      c.stroke();
    }
    // via pads at both ends
    for (const [px, py] of [pts[0], pts[pts.length - 1]]) {
      c.beginPath();
      c.arc(px, py, 0.75, 0, Math.PI * 2);
      c.stroke();
      c.beginPath();
      c.arc(px, py, 0.25, 0, Math.PI * 2);
      c.fill();
    }
  };
  c.strokeStyle = pal.grid;
  c.fillStyle = pal.grid;
  c.lineWidth = 0.2;
  c.globalAlpha = 0.17;
  for (let i = 0; i < 26; i++) trace(snap(3 + r() * 74), snap(22 + r() * 128), 3 + Math.floor(r() * 5), i % 5 === 0);

  // IC footprints with pins and a tiny silk-screen label
  const chips: [number, number, number, number, string][] = [
    [60, 80, 11, 6.5, '56K'], [10, 76, 9, 6, 'NET'], [31, 126, 9, 5.5, 'DSP'],
  ];
  c.globalAlpha = 0.24;
  for (const [x, y, w, h, label] of chips) {
    c.strokeRect(x, y, w, h);
    for (let i = 0; i < 6; i++) {
      const px = x + 1 + (i * (w - 2)) / 5;
      c.fillRect(px - 0.2, y - 0.9, 0.4, 0.9);
      c.fillRect(px - 0.2, y + h, 0.4, 0.9);
    }
    c.beginPath();
    c.arc(x + 1.1, y + 1.1, 0.35, 0, Math.PI * 2);
    c.fill();
    c.font = 'bold 1.7px "Courier New", monospace';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(label, x + w / 2, y + h / 2 + 0.1);
  }
  c.restore();
}

function stripes(
  c: CanvasRenderingContext2D, clip: () => void, bounds: [number, number, number, number], color: string, alpha: number,
): void {
  c.save();
  c.beginPath();
  clip();
  c.clip();
  c.fillStyle = '#07080f';
  c.globalAlpha = 0.9;
  c.fillRect(bounds[0], bounds[1], bounds[2], bounds[3]);
  c.fillStyle = color;
  c.globalAlpha = alpha;
  const pitch = 2.4;
  const [x, y, w, h] = bounds;
  for (let k = -h; k < w + h; k += pitch * 2) {
    c.beginPath();
    c.moveTo(x + k, y + h);
    c.lineTo(x + k + pitch, y + h);
    c.lineTo(x + k + pitch + h, y);
    c.lineTo(x + k + h, y);
    c.closePath();
    c.fill();
  }
  c.restore();
}

/** Hazard-striped aprons under the slingshots and around the drain. */
export function drawHazardStripes(c: CanvasRenderingContext2D, pal: Palette): void {
  const col = pal.secondary === '#ff9d00' ? '#ff9d00' : '#ffd21f';
  // drain apron
  stripes(c, () => c.rect(26, 153.2, 28, 4.6), [26, 153.2, 28, 4.6], col, 0.55);
  // sling bases (left, mirrored right): a thin wedge under each sling's bottom edge
  const [, b, cc] = SLING.left;
  for (const mirror of [false, true]) {
    const X = (x: number) => (mirror ? MIRROR_X - x : x);
    const poly = [[X(b.x), b.y + 0.9], [X(cc.x), cc.y + 0.9], [X(cc.x), cc.y + 3.3], [X(b.x), b.y + 3.3]];
    const xs = poly.map((p) => p[0]);
    stripes(
      c,
      () => {
        c.moveTo(poly[0][0], poly[0][1]);
        for (const p of poly.slice(1)) c.lineTo(p[0], p[1]);
        c.closePath();
      },
      [Math.min(...xs), b.y, Math.max(...xs) - Math.min(...xs), 6],
      col, 0.5,
    );
  }
}

/** Cyber-city skyline (zone 0) / server-rack silhouette (zone 1) along the grid horizon. */
export function drawSkyline(c: CanvasRenderingContext2D, pal: Palette, zone: number, horizon = 86): void {
  const r = rng(909 + zone * 31);
  c.save();
  clipPlayfield(c);
  // glow haze above the horizon
  const g = c.createLinearGradient(0, horizon - 16, 0, horizon);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, zone === 0 ? 'rgba(255,43,214,0.16)' : 'rgba(182,255,0,0.12)');
  c.fillStyle = g;
  c.fillRect(0, horizon - 16, 80, 16);

  const lights = zone === 0 ? [pal.accent, pal.secondary, '#ffd36b', pal.primary] : ['#39ff6a', '#ff9d00', '#b6ff00'];
  let x = -1;
  while (x < 80) {
    const w = zone === 0 ? 3 + r() * 4.5 : 4.4;
    const h = zone === 0 ? 4 + r() * 10 : 5 + r() * 6;
    const top = horizon - h;
    const body = c.createLinearGradient(0, top, 0, horizon);
    body.addColorStop(0, '#12162e');
    body.addColorStop(1, '#05060f');
    c.fillStyle = body;
    c.fillRect(x, top, w, h);
    // lit top edge
    c.fillStyle = pal.grid;
    c.globalAlpha = 0.5;
    c.fillRect(x, top, w, 0.22);
    c.globalAlpha = 1;
    // windows / rack LEDs
    for (let wy = top + 1.1; wy < horizon - 0.8; wy += zone === 0 ? 1.3 : 1.1) {
      for (let wx = x + 0.7; wx < x + w - 0.6; wx += zone === 0 ? 1.1 : 1.3) {
        if (r() < (zone === 0 ? 0.38 : 0.6)) {
          c.fillStyle = lights[Math.floor(r() * lights.length)];
          c.globalAlpha = 0.35 + r() * 0.4;
          c.fillRect(wx, wy, 0.5, 0.5);
        }
      }
    }
    c.globalAlpha = 1;
    // antenna on a few towers
    if (zone === 0 && r() < 0.3) {
      c.fillStyle = pal.grid;
      c.globalAlpha = 0.6;
      c.fillRect(x + w / 2 - 0.1, top - 2.5, 0.2, 2.5);
      c.globalAlpha = 1;
    }
    x += w + (zone === 0 ? 0.25 : 0.5);
  }
  c.restore();
}
