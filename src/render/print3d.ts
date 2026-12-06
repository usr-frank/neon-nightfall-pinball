/**
 * Printed art for the 3D cabinet, painted once on canvases (seeded, no Math.random, no network): the inside "art
 * blades" along the side walls, the back panel under the backglass, and the slingshot plastics' print (a base map and a
 * mask of the parts that glow when the plastic is lit from underneath). DOM-only helpers for ThreePinballRenderer /
 * TableParts3d; nothing here runs per frame.
 */
import { CanvasTexture, LinearMipmapLinearFilter, RepeatWrapping, SRGBColorSpace } from 'three';

/** Small LCG so every bake looks the same. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  if (!g) throw new Error('2d canvas unavailable');
  return [c, g];
}

function tex(c: HTMLCanvasElement, srgb = true): CanvasTexture {
  const t = new CanvasTexture(c);
  if (srgb) t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  t.minFilter = LinearMipmapLinearFilter;
  return t;
}

/**
 * Inside art blade for a side wall: u runs along the table (0 = far end), v up the wall (0 = playfield). Black lacquer
 * with dim etched circuit traces, a low skyline silhouette, a pair of thin neon print lines along the top and a
 * hazard band at the playfield edge. Colours are the zone palette's (passed in), printed dark: the table's lights
 * make it read, not the print.
 */
export function bladeTexture(primary: string, secondary: string, seed: number): CanvasTexture {
  const Wp = 2048, Hp = 128;
  const [c, g] = canvas(Wp, Hp);
  const rnd = lcg(seed);
  const bg = g.createLinearGradient(0, 0, 0, Hp);
  bg.addColorStop(0, '#0c0d16');
  bg.addColorStop(1, '#06070c');
  g.fillStyle = bg;
  g.fillRect(0, 0, Wp, Hp);
  // skyline silhouette along the lower half (a little lighter than the lacquer, windows in the palette colour)
  let x = 0;
  while (x < Wp) {
    const w = 22 + rnd() * 60, h = 26 + rnd() * 56;
    g.fillStyle = '#12131f';
    g.fillRect(x, Hp - 14 - h, w - 3, h);
    g.fillStyle = rnd() < 0.5 ? primary : secondary;
    for (let wy = Hp - 14 - h + 6; wy < Hp - 20; wy += 7) {
      for (let wx = x + 4; wx < x + w - 8; wx += 6) {
        if (rnd() < 0.16) { g.globalAlpha = 0.25 + rnd() * 0.35; g.fillRect(wx, wy, 2.5, 3); }
      }
    }
    g.globalAlpha = 1;
    x += w;
  }
  // etched traces over the upper part
  g.lineWidth = 1.4;
  for (let i = 0; i < 70; i++) {
    let px = rnd() * Wp, py = 10 + rnd() * 50;
    g.strokeStyle = rnd() < 0.5 ? primary : secondary;
    g.globalAlpha = 0.18 + rnd() * 0.16;
    g.beginPath();
    g.moveTo(px, py);
    for (let k = 0; k < 4; k++) {
      const len = 20 + rnd() * 70;
      if (k % 2 === 0) px += len; else { const d = (rnd() < 0.5 ? -1 : 1) * len * 0.35; px += Math.abs(d); py = Math.max(6, Math.min(70, py + d)); }
      g.lineTo(px, py);
    }
    g.stroke();
    g.beginPath();
    g.arc(px, py, 2.4, 0, Math.PI * 2);
    g.fillStyle = g.strokeStyle;
    g.fill();
  }
  g.globalAlpha = 1;
  // two neon print lines under the top lip
  g.fillStyle = primary; g.globalAlpha = 0.85; g.fillRect(0, 4, Wp, 3);
  g.fillStyle = secondary; g.globalAlpha = 0.7; g.fillRect(0, 10, Wp, 1.6);
  // hazard band at the playfield edge
  g.globalAlpha = 1;
  g.fillStyle = '#0a0a0c';
  g.fillRect(0, Hp - 12, Wp, 12);
  g.fillStyle = '#c9a227';
  g.globalAlpha = 0.55;
  for (let hx = -12; hx < Wp; hx += 18) {
    g.beginPath();
    g.moveTo(hx, Hp); g.lineTo(hx + 9, Hp); g.lineTo(hx + 21, Hp - 12); g.lineTo(hx + 12, Hp - 12);
    g.closePath(); g.fill();
  }
  g.globalAlpha = 1;
  return tex(c);
}

/** Back panel under the backglass: black lacquer, a speaker grille of round holes either side, a thin neon print. */
export function backPanelTexture(primary: string): CanvasTexture {
  const Wp = 512, Hp = 160;
  const [c, g] = canvas(Wp, Hp);
  g.fillStyle = '#08090f';
  g.fillRect(0, 0, Wp, Hp);
  for (const cx of [90, Wp - 90]) {
    g.fillStyle = '#020203';
    for (let y = 30; y < 130; y += 7) for (let x = cx - 60; x < cx + 60; x += 7) {
      if (Math.hypot(x - cx, y - 80) < 52) { g.beginPath(); g.arc(x + ((y / 7) % 2) * 3.5, y, 2.3, 0, Math.PI * 2); g.fill(); }
    }
    g.strokeStyle = '#3a3e4c'; g.lineWidth = 3;
    g.beginPath(); g.arc(cx, 80, 56, 0, Math.PI * 2); g.stroke();
  }
  g.fillStyle = primary; g.globalAlpha = 0.8;
  g.fillRect(170, Hp - 24, Wp - 340, 3);
  g.globalAlpha = 1;
  return tex(c);
}

/**
 * Slingshot plastic print in the plastic's own bounding box (plane frame, y up): smoked acrylic with racing stripes
 * parallel to the rubber face. `map` = the print (dark base, light stripes, tinted by the lights), `glow` = the
 * stripes only (lit from underneath by the sling colour). `face` = the rubber face's two ends, `box` = [minX, minY,
 * w, h] of the plastic in the same frame.
 */
export function slingPrint(face: [number, number, number, number], box: [number, number, number, number]): { map: CanvasTexture; glow: CanvasTexture } {
  const S = 18; // px per unit
  const Wp = Math.ceil(box[2] * S), Hp = Math.ceil(box[3] * S);
  const [cm, gm] = canvas(Wp, Hp);
  const [cg, gg] = canvas(Wp, Hp);
  const toPx = (x: number, y: number): [number, number] => [(x - box[0]) * S, Hp - (y - box[1]) * S];
  const [ax, ay] = toPx(face[0], face[1]), [bx, by] = toPx(face[2], face[3]);
  let tx = bx - ax, ty = by - ay;
  const l = Math.hypot(tx, ty) || 1;
  tx /= l; ty /= l;
  // inward normal: toward the box centre
  let nx = -ty, ny = tx;
  if ((Wp / 2 - ax) * nx + (Hp / 2 - ay) * ny < 0) { nx = -nx; ny = -ny; }
  gm.fillStyle = '#16171f';
  gm.fillRect(0, 0, Wp, Hp);
  gg.fillStyle = '#000';
  gg.fillRect(0, 0, Wp, Hp);
  const stripe = (off: number, w: number, a: number, gold: boolean): void => {
    for (const [g, col] of [[gm, gold ? '#b08a3a' : '#9aa0b4'], [gg, gold ? '#000' : '#fff']] as [CanvasRenderingContext2D, string][]) {
      g.save();
      g.strokeStyle = col;
      g.globalAlpha = a;
      g.lineWidth = w;
      g.beginPath();
      g.moveTo(ax + nx * off - tx * Hp, ay + ny * off - ty * Hp);
      g.lineTo(bx + nx * off + tx * Hp, by + ny * off + ty * Hp);
      g.stroke();
      g.restore();
    }
  };
  stripe(0.9 * S, 0.5 * S, 1, false);
  stripe(1.75 * S, 0.22 * S, 0.9, false);
  stripe(2.4 * S, 0.12 * S, 0.8, false);
  stripe(3.6 * S, 0.5 * S, 0.9, true);
  stripe(4.4 * S, 0.14 * S, 0.8, true);
  // a fine hex mesh in the smoked part, barely there
  gm.strokeStyle = '#2a2c38';
  gm.lineWidth = 1;
  for (let y = 0; y < Hp; y += 10) for (let x = (y / 10) % 2 ? 6 : 0; x < Wp; x += 12) {
    gm.beginPath(); gm.arc(x, y, 4, 0, Math.PI * 2); gm.stroke();
  }
  const map = tex(cm), glow = tex(cg);
  for (const t of [map, glow]) {
    t.wrapS = t.wrapT = RepeatWrapping; // ExtrudeGeometry's caps carry world-plane uvs: repeat/offset map them in
    t.repeat.set(1 / box[2], 1 / box[3]);
    t.offset.set(-box[0] / box[2], -box[1] / box[3]);
  }
  return { map, glow };
}

/** Soft light shafts for the flasher domes: a radial glow with uneven rays, white (tinted at runtime), additive. */
export function rayTexture(): CanvasTexture {
  const N = 256, c0 = N / 2;
  const [c, g] = canvas(N, N);
  const rnd = lcg(7781);
  const glow = g.createRadialGradient(c0, c0, 0, c0, c0, c0);
  glow.addColorStop(0, 'rgba(255,255,255,0.9)');
  glow.addColorStop(0.12, 'rgba(255,255,255,0.35)');
  glow.addColorStop(0.5, 'rgba(255,255,255,0.06)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, N, N);
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 18; i++) {
    const a = rnd() * Math.PI * 2, w = 0.03 + rnd() * 0.07, len = c0 * (0.55 + rnd() * 0.45);
    const grad = g.createLinearGradient(c0, c0, c0 + Math.cos(a) * len, c0 + Math.sin(a) * len);
    grad.addColorStop(0, `rgba(255,255,255,${0.12 + rnd() * 0.18})`);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(c0, c0);
    g.arc(c0, c0, len, a - w, a + w);
    g.closePath();
    g.fill();
  }
  return tex(c, false);
}
