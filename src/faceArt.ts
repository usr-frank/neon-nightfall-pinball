/**
 * Pixel-art status faces (24 x 28 px), painted in code into an RGBA buffer: no image files, DOM-free (tested in Node).
 * Renderers keep one small canvas, call `paintFace` when `faceKey` changes and scale it up with nearest-neighbour
 * sampling, so every face pixel stays a crisp block.
 *
 * Built from layers: shoulders / neck -> shaded head (4 skin tones, lit from the front left) -> ears / stubble ->
 * hair -> eyes, brows, nose, mouth (per expression and look) -> damage (per hurt level) -> neon rim light in the
 * character's colour on the silhouette. Each character only supplies colours and a hair / outfit style, so adding
 * one means adding a `STYLES` entry (characters without one get the default style).
 */
import type { FaceSnapshot } from './face';

export const FACE_W = 24;
export const FACE_H = 28;

interface FaceStyle {
  skin: readonly [hi: string, base: string, shade: string, deep: string];
  hair: readonly [base: string, hi: string];
  iris: string;
  lips: string;
  cloth: readonly [base: string, hi: string];
  /** Second rim colour (right edge). */
  rim2: string;
  kind: 'spiky' | 'shag';
}

const STYLES: Record<string, FaceStyle> = {
  // Marco "Dialtone": tan, black spiky hair, stubble, black leather jacket, cyan rim light
  marco: {
    skin: ['#e9b58b', '#c98a60', '#9a6143', '#6a402f'], hair: ['#121017', '#2d2a3a'], iris: '#3b2417', lips: '#8f4c3c',
    cloth: ['#17151d', '#3d3949'], rim2: '#5b8cff', kind: 'spiky',
  },
  // Claire "Static": fair, dark-brown shag with bangs, eyeliner, headphones round the neck, magenta rim light
  claire: {
    skin: ['#f7d3ba', '#e3aa8b', '#b87a62', '#80513f'], hair: ['#2c1813', '#5c3224'], iris: '#4b7d6c', lips: '#c4516c',
    cloth: ['#2a1830', '#4a3150'], rim2: '#ff9d00', kind: 'shag',
  },
};

/** Changes whenever the painted pixels would change. */
export function faceKey(f: FaceSnapshot | null): string {
  return f ? `${f.char}|${f.expr}|${f.look}|${f.hurt}|${f.color}` : '';
}

const rgbCache = new Map<string, [number, number, number]>();
function rgb(hex: string): [number, number, number] {
  let c = rgbCache.get(hex);
  if (!c) {
    const n = parseInt(hex.slice(1), 16);
    c = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    rgbCache.set(hex, c);
  }
  return c;
}

// head outline: skin span (x0..x1) per row
const HEAD: Record<number, [number, number]> = {
  4: [8, 15], 5: [7, 16], 6: [6, 17], 7: [6, 17], 8: [5, 18], 9: [5, 18], 10: [5, 18], 11: [5, 18], 12: [5, 18],
  13: [5, 18], 14: [5, 18], 15: [5, 18], 16: [6, 17], 17: [6, 17], 18: [7, 16], 19: [7, 16], 20: [8, 15], 21: [9, 14], 22: [10, 13],
};
const DARK = '#140b0c';
const WHITE = '#f1e9df';
const BLOOD = '#a3101c';
const BRUISE = '#6e3d5c';

/**
 * Paint `f` into `out` (FACE_W * FACE_H * 4 RGBA bytes; cleared first). Transparent outside the silhouette.
 */
export function paintFace(out: Uint8ClampedArray, f: FaceSnapshot): void {
  out.fill(0);
  const st = STYLES[f.char] ?? STYLES.marco;
  const [hi, base, shade, deep] = st.skin;
  const put = (x: number, y: number, hex: string): void => {
    if (x < 0 || y < 0 || x >= FACE_W || y >= FACE_H) return;
    const [r, g, b] = rgb(hex);
    const i = (y * FACE_W + x) * 4;
    out[i] = r; out[i + 1] = g; out[i + 2] = b; out[i + 3] = 255;
  };
  const row = (y: number, x0: number, x1: number, hex: string): void => { for (let x = x0; x <= x1; x++) put(x, y, hex); };
  const L = f.look;

  // ---- shoulders + clothes
  const shoulders: [number, number, number][] = [[24, 4, 19], [25, 2, 21], [26, 1, 22], [27, 0, 23]];
  for (const [y, x0, x1] of shoulders) row(y, x0, x1, st.cloth[0]);
  if (st.kind === 'spiky') { // leather jacket: lit lapels in a V, shirt inside
    for (let i = 0; i < 4; i++) { put(8 + i, 24 + i, st.cloth[1]); put(15 - i, 24 + i, st.cloth[1]); }
    for (let y = 24; y < 28; y++) for (let x = 9 + (y - 24); x <= 14 - (y - 24); x++) put(x, y, '#2b2735');
    put(3, 26, st.cloth[1]); put(2, 27, st.cloth[1]); put(20, 26, st.cloth[1]);
  } else { // tank top: bare shoulders, straps
    row(25, 2, 5, shade); row(26, 1, 5, shade); row(27, 0, 5, shade);
    row(25, 18, 21, deep); row(26, 18, 22, deep); row(27, 18, 23, deep);
    put(6, 25, st.cloth[1]); put(6, 26, st.cloth[1]); put(17, 25, st.cloth[1]); put(17, 26, st.cloth[1]);
  }

  // ---- neck (in shadow under the jaw)
  for (let y = 21; y <= 24; y++) for (let x = 9; x <= 14; x++) put(x, y, x >= 13 || y === 22 ? deep : shade);

  // ---- head, 4-tone shading (lit from the front left; jaw darker)
  for (const ys of Object.keys(HEAD)) {
    const y = Number(ys), [x0, x1] = HEAD[y];
    for (let x = x0; x <= x1; x++) {
      const t = (x - x0) / Math.max(1, x1 - x0);
      let tone = t < 0.12 ? shade : t < 0.5 ? hi : t < 0.8 ? base : t < 0.93 ? shade : deep;
      if (y >= 19) tone = tone === hi ? base : tone === base ? shade : tone;
      put(x, y, tone);
    }
  }
  // eye sockets
  for (const x of [6, 7, 8, 9, 10, 13, 14, 15, 16, 17]) put(x, 10, x >= 13 ? shade : base);

  if (st.kind === 'spiky') {
    // ears + stubble along the jaw
    for (let y = 11; y <= 14; y++) { put(4, y, shade); put(19, y, deep); }
    put(4, 12, deep);
    for (let y = 18; y <= 22; y++) {
      const [x0, x1] = HEAD[y];
      for (let x = x0; x <= x1; x++) if ((x + y) % 2 === 0 && (y >= 20 || x <= x0 + 1 || x >= x1 - 1)) put(x, y, '#7a4d36');
    }
  }

  // ---- hair
  const H0 = st.hair[0], H1 = st.hair[1];
  if (st.kind === 'spiky') {
    const rows: [number, number[]][] = [
      [0, [7, 10, 14, 17]], [1, [6, 7, 8, 10, 11, 13, 14, 15, 17, 18]],
    ];
    for (const [y, xs] of rows) for (const x of xs) put(x, y, H0);
    for (let y = 2; y <= 5; y++) row(y, y === 2 ? 5 : 4, y === 2 ? 18 : 19, H0);
    row(6, 4, 8, H0); row(6, 11, 19, H0);
    for (const x of [4, 5, 6, 9, 13, 14, 17, 18, 19]) put(x, 7, H0);
    for (let y = 8; y <= 13; y++) { put(5, y, H0); put(18, y, H0); }
    put(4, 8, H0); put(4, 9, H0); put(19, 8, H0); put(19, 9, H0);
    for (const [x, y] of [[8, 1], [7, 2], [10, 2], [9, 3], [12, 3], [15, 2], [6, 4], [11, 5]]) put(x, y, H1);
  } else {
    row(1, 7, 16, H0); row(2, 5, 18, H0); row(3, 4, 19, H0);
    for (let y = 4; y <= 6; y++) row(y, 3, 20, H0);
    row(7, 3, 10, H0); row(7, 14, 20, H0);
    row(8, 3, 7, H0); put(9, 8, H0); row(8, 16, 20, H0);
    row(9, 3, 5, H0); row(9, 18, 20, H0);
    for (let y = 10; y <= 20; y++) { row(y, 2, 5, H0); row(y, 18, 21, H0); }
    row(21, 2, 4, H0); row(21, 19, 21, H0);
    put(3, 22, H0); put(5, 22, H0); put(18, 22, H0); put(20, 22, H0); put(2, 23, H0); put(21, 23, H0);
    for (const [x, y] of [[6, 3], [7, 4], [8, 5], [9, 6], [14, 3], [15, 4], [16, 5], [3, 12], [3, 15], [20, 13], [4, 18]]) put(x, y, H1);
    // headphones round the neck: two cups on the collarbones, the band behind
    for (const cx of [6, 17]) {
      for (let y = 22; y <= 24; y++) row(y, cx - 1, cx + 1, '#23232b');
      put(cx - 1, 22, '#6b6b7a'); put(cx, 23, '#3a3a46');
      put(cx + (cx < 12 ? -1 : 1), 24, f.color);
    }
    row(24, 8, 15, '#23232b');
  }

  // ---- brows
  const expr = f.expr;
  const browDark = st.kind === 'spiky' ? H0 : '#1d0f0c';
  const brows = (pts: [number, number][]): void => { for (const [x, y] of pts) { put(x, y, browDark); put(23 - x, y, browDark); } };
  if (expr === 'rampage') brows([[6, 8], [7, 8], [8, 9], [9, 9], [9, 10]]);
  else if (expr === 'grin') brows([[6, 8], [7, 9], [8, 9], [9, 9]]);
  else if (expr === 'ouch' || expr === 'worry') brows([[6, 9], [7, 9], [8, 8], [9, 8]]);
  else if (expr === 'dead') brows([[6, 9], [7, 9], [8, 9]]);
  else brows([[6, 9], [7, 9], [8, 9], [9, 9]]);

  // ---- eyes: left x 7..9, right x 14..16, rows 10..12; pupils move with the look
  const liner = st.kind === 'shag' ? '#0e0606' : DARK;
  for (const ex of [7, 14]) {
    const pc = ex + 1 + L;
    if (expr === 'blink') {
      row(12, ex, ex + 2, liner);
    } else if (expr === 'dead') { // X eyes
      put(ex, 10, DARK); put(ex + 2, 10, DARK); put(ex + 1, 11, DARK); put(ex, 12, DARK); put(ex + 2, 12, DARK);
    } else if (expr === 'god') {
      row(10, ex, ex + 2, liner);
      row(11, ex, ex + 2, '#ffe95c'); row(12, ex, ex + 2, '#ffb800');
      put(ex + 1, 11, '#ffffff');
    } else if (expr === 'grin' || expr === 'rampage') { // narrowed
      row(11, ex, ex + 2, liner);
      row(12, ex, ex + 2, WHITE);
      put(pc, 12, '#08080a');
    } else if (expr === 'ouch' || expr === 'worry') { // wide, small pupils
      row(10, ex, ex + 2, WHITE); row(11, ex, ex + 2, WHITE); row(12, ex, ex + 2, WHITE);
      put(pc, 11, '#08080a');
    } else { // open
      row(10, ex, ex + 2, liner);
      row(11, ex, ex + 2, WHITE); row(12, ex, ex + 2, WHITE);
      put(pc, 11, st.iris); put(pc, 12, '#08080a');
    }
    if (st.kind === 'shag' && expr !== 'dead') put(ex === 7 ? 6 : 17, 10, liner); // eyeliner wing
  }

  // ---- nose (shifts a pixel with the look, like the head turning)
  put(12 + L, 12, shade); put(12 + L, 13, shade); put(12 + L, 14, shade);
  put(11 + L, 15, deep); put(12 + L, 15, deep); put(10 + L, 15, base);

  // ---- mouth (centre x 11.5)
  const lips = st.lips;
  switch (expr) {
    case 'grin':
      put(8, 17, DARK); put(15, 17, DARK);
      put(8, 18, DARK); row(18, 9, 14, WHITE); put(15, 18, DARK);
      row(19, 9, 14, DARK); row(20, 10, 13, lips);
      break;
    case 'rampage':
      row(17, 8, 15, DARK);
      put(8, 18, DARK); row(18, 9, 14, WHITE); put(15, 18, DARK);
      for (const x of [10, 12, 14]) put(x, 18, '#b5aba0');
      row(19, 8, 15, DARK);
      break;
    case 'ouch':
      row(17, 10, 13, DARK);
      put(9, 18, DARK); row(18, 10, 13, '#4e0c12'); put(14, 18, DARK);
      put(9, 19, DARK); row(19, 10, 13, '#4e0c12'); put(11, 19, '#c0404a'); put(12, 19, '#c0404a'); put(14, 19, DARK);
      row(20, 10, 13, DARK);
      break;
    case 'worry':
      row(17, 10, 13, DARK); put(9, 18, DARK); put(14, 18, DARK); row(18, 10, 13, lips);
      break;
    case 'god':
      row(18, 10, 12, DARK); put(13, 17, DARK); row(19, 10, 12, lips);
      break;
    case 'dead':
      row(17, 10, 13, DARK); row(18, 10, 13, '#2a0508'); row(19, 10, 13, DARK);
      break;
    default:
      row(18, 10, 13, DARK); row(19, 10, 13, lips);
  }

  // ---- damage: bruises, cuts and blood build up with every lost ball
  const h = f.hurt;
  if (h >= 1) { put(15, 14, BRUISE); put(16, 14, BRUISE); put(16, 15, BRUISE); put(9, 20, BLOOD); }
  if (h >= 2) { put(11, 16, BLOOD); put(6, 13, BLOOD); put(7, 14, BLOOD); put(16, 13, BRUISE); }
  if (h >= 3) {
    if (expr !== 'dead' && expr !== 'god') { row(13, 14, 17, '#3a1f30'); put(17, 11, '#3a1f30'); put(17, 12, '#3a1f30'); }
    for (let y = 8; y <= 12; y++) put(6, y, BLOOD);
    put(13, 19, BLOOD); put(12, 21, BLOOD);
  }

  // ---- game over: everything darker and redder
  if (expr === 'dead') {
    for (let i = 0; i < out.length; i += 4) {
      if (!out[i + 3]) continue;
      out[i] = out[i] * 0.72 + 20; out[i + 1] *= 0.55; out[i + 2] *= 0.58;
    }
  }

  // ---- neon rim light on the silhouette: the character's colour on the left edge, the second colour on the right
  const [rr, rg, rb] = rgb(f.color), [sr, sg, sb] = rgb(st.rim2);
  const alpha = (x: number, y: number): number => (x < 0 || x >= FACE_W || y < 0 || y >= FACE_H ? 0 : out[(y * FACE_W + x) * 4 + 3]);
  const edges: [number, number, number][] = [];
  for (let y = 0; y < FACE_H; y++) {
    for (let x = 0; x < FACE_W; x++) {
      if (!alpha(x, y)) continue;
      if (!alpha(x - 1, y)) edges.push([x, y, 0]);
      else if (!alpha(x + 1, y)) edges.push([x, y, 1]);
    }
  }
  for (const [x, y, side] of edges) {
    const i = (y * FACE_W + x) * 4, k = side ? 0.35 : 0.55;
    const [cr, cg, cb] = side ? [sr, sg, sb] : [rr, rg, rb];
    out[i] += (cr - out[i]) * k; out[i + 1] += (cg - out[i + 1]) * k; out[i + 2] += (cb - out[i + 2]) * k;
  }
}
