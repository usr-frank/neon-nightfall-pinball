/**
 * APCA readability contrast (APCA-W3 0.0.98G-4g, the constants published with the WCAG 3 draft): the lightness
 * contrast `Lc` of text on a background, signed (+ dark text on light, - light text on dark). Rough targets: |Lc| 75
 * for body text, 60 for content text, 45 for large / bold headlines, 30 for non-text. DOM-free; the dev visual
 * test (`__pinballDebug.apca()`) runs it over every visible text element. Unit tests: tests/apca.test.ts.
 */
const TRC = 2.4;
const R = 0.2126729, G = 0.7151522, B = 0.072175;
const NORM_BG = 0.56, NORM_TXT = 0.57, REV_TXT = 0.62, REV_BG = 0.65;
const BLK_THRS = 0.022, BLK_CLMP = 1.414, SCALE = 1.14, LO_OFFSET = 0.027, LO_CLIP = 0.1, DELTA_Y_MIN = 0.0005;

/** Screen luminance of an sRGB colour (0..255 channels), APCA's simple 2.4 exponent. */
export function apcaY(r: number, g: number, b: number): number {
  return R * Math.pow(r / 255, TRC) + G * Math.pow(g / 255, TRC) + B * Math.pow(b / 255, TRC);
}

/** Lc of text luminance `yt` on background luminance `yb`. */
export function apcaLc(yt: number, yb: number): number {
  const clamp = (y: number): number => (y > BLK_THRS ? y : y + Math.pow(BLK_THRS - y, BLK_CLMP));
  yt = clamp(yt); yb = clamp(yb);
  if (Math.abs(yb - yt) < DELTA_Y_MIN) return 0;
  if (yb > yt) {
    const s = (Math.pow(yb, NORM_BG) - Math.pow(yt, NORM_TXT)) * SCALE;
    return s < LO_CLIP ? 0 : (s - LO_OFFSET) * 100;
  }
  const s = (Math.pow(yb, REV_BG) - Math.pow(yt, REV_TXT)) * SCALE;
  return s > -LO_CLIP ? 0 : (s + LO_OFFSET) * 100;
}

/** Parse '#rgb', '#rrggbb' or 'rgb(a)(r, g, b[, a])' (what getComputedStyle returns). Null if unknown. */
export function parseColor(c: string): { r: number; g: number; b: number; a: number } | null {
  const h = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
  if (h) {
    const s = h[1].length === 3 ? h[1].split('').map((x) => x + x).join('') : h[1];
    const v = parseInt(s, 16);
    return { r: (v >> 16) & 255, g: (v >> 8) & 255, b: v & 255, a: 1 };
  }
  // color(display-p3 r g b [/ a]) (our P3 neons): read as sRGB channel values, close enough for a readability check
  const p = /^color\(\s*(?:display-p3|srgb)\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/i.exec(c.trim());
  if (p) {
    const a = p[4] === undefined ? 1 : p[4].endsWith('%') ? parseFloat(p[4]) / 100 : parseFloat(p[4]);
    return { r: +p[1] * 255, g: +p[2] * 255, b: +p[3] * 255, a };
  }
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(c.trim());
  if (!m) return null;
  const a = m[4] === undefined ? 1 : m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
  return { r: +m[1], g: +m[2], b: +m[3], a };
}

/** Lc of two CSS colours (text on background); NaN when either can't be parsed. */
export function apcaContrast(text: string, bg: string): number {
  const t = parseColor(text), b = parseColor(bg);
  if (!t || !b) return NaN;
  // translucent text over the background
  const mix = (x: number, y: number): number => x * t.a + y * (1 - t.a);
  return apcaLc(apcaY(mix(t.r, b.r), mix(t.g, b.g), mix(t.b, b.b)), apcaY(b.r, b.g, b.b));
}

/**
 * The accent `hex` mixed toward white just enough (2 % steps) that text and background reach |Lc| >= `target`:
 * `mode` 'text' = the accent as text on `against`, 'fill' = `against`-coloured text on the accent. Saturated colours
 * that already pass come back unchanged.
 */
export function readable(hex: string, against: string, target: number, mode: 'text' | 'fill'): string {
  const c = parseColor(hex);
  if (!c) return hex;
  for (let k = 1; k >= 0; k -= 0.02) {
    const r = Math.round(c.r * k + 255 * (1 - k)), g = Math.round(c.g * k + 255 * (1 - k)), b = Math.round(c.b * k + 255 * (1 - k));
    const mixed = `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
    const lc = mode === 'text' ? apcaContrast(mixed, against) : apcaContrast(against, mixed);
    if (Math.abs(lc) >= target) return mixed;
  }
  return '#ffffff';
}
