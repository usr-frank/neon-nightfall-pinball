/**
 * One palette for the canvas and the DOM: the dialogs and the select screen take their neon from the same zone
 * palettes / character colours the renderers use (CSS custom properties on :root), and on a wide-gamut (P3) screen
 * those neons are pushed past sRGB: the sRGB channel values are reused as display-p3 values, which keeps the hue
 * and lifts the saturation the way a real neon tube looks next to printed art. Canvas drawing keeps the sRGB hex.
 */
let p3: boolean | null = null;

/** True on a P3 screen in a browser that understands `color(display-p3 ...)`. */
export function wideGamut(): boolean {
  if (p3 === null) {
    p3 = typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('color', 'color(display-p3 1 1 1)')
      && typeof matchMedia === 'function' && matchMedia('(color-gamut: p3)').matches;
  }
  return p3;
}

/** A neon colour for CSS: `color(display-p3 r g b)` on wide-gamut screens, the hex otherwise. */
export function neonCss(hex: string): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m || !wideGamut()) return hex;
  const v = parseInt(m[1], 16);
  const c = (x: number): string => (x / 255).toFixed(3);
  return `color(display-p3 ${c((v >> 16) & 255)} ${c((v >> 8) & 255)} ${c(v & 255)})`;
}

/** Put the live palette on :root: `--glow-a` / `--glow-b` (dialog glow), `--neon-p` / `--neon-s` / `--neon-a`, `--gold`. */
export function applyTheme(p: { primary: string; secondary: string; accent: string }, gold: string, player?: string | null): void {
  const s = document.documentElement.style;
  s.setProperty('--neon-p', neonCss(p.primary));
  s.setProperty('--neon-s', neonCss(p.secondary));
  s.setProperty('--neon-a', neonCss(p.accent));
  s.setProperty('--gold', neonCss(gold));
  s.setProperty('--glow-a', neonCss(player ?? p.secondary));
  s.setProperty('--glow-b', neonCss(p.primary));
}
