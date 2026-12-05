/**
 * Night -> morning light model (DOM-free, shared by the Pixi renderer, the backglass shader input and the Ambient
 * surround). `dawn` runs 0 (night) .. 1 (morning) and comes from `RenderSnapshot.sky` (SnapshotBuilder): one chapter
 * per ball played, with a slow creep while the ball is in play. Presentation only: the Table never reads it.
 */

/** Sky keyframes: dawn, sky colour overhead, at the horizon, the sun's colour and strength (0..1). */
const KEYS: readonly { d: number; top: number; hor: number; sun: number; i: number }[] = [
  { d: 0, top: 0x020208, hor: 0x1a0c2e, sun: 0xff6a4a, i: 0 },     // night
  { d: 0.45, top: 0x0c1030, hor: 0x5c2a5c, sun: 0xff7a5a, i: 0.14 }, // pre-dawn: a purple-pink glow on the horizon
  { d: 0.8, top: 0x2a3e78, hor: 0xff8a48, sun: 0xffad6a, i: 0.72 },  // sunrise
  { d: 1, top: 0x4f8fd6, hor: 0xffd8a8, sun: 0xfff0d8, i: 1 },       // morning
];

const mixRgb = (a: number, b: number, t: number): number => {
  const ch = (s: number): number => Math.round(((a >> s) & 255) + (((b >> s) & 255) - ((a >> s) & 255)) * t);
  return (ch(16) << 16) | (ch(8) << 8) | ch(0);
};

/** The sky at `dawn`, written into a reused object (no allocation per frame). */
export interface Daylight { dawn: number; top: number; hor: number; sun: number; sunI: number }

export function daylight(dawn: number, out: Daylight): Daylight {
  const d = Math.max(0, Math.min(1, dawn));
  let k = 1;
  while (k < KEYS.length - 1 && KEYS[k].d < d) k++;
  const a = KEYS[k - 1], b = KEYS[k];
  const t = b.d > a.d ? Math.max(0, Math.min(1, (d - a.d) / (b.d - a.d))) : 1;
  out.dawn = d;
  out.top = mixRgb(a.top, b.top, t);
  out.hor = mixRgb(a.hor, b.hor, t);
  out.sun = mixRgb(a.sun, b.sun, t);
  out.sunI = a.i + (b.i - a.i) * t;
  return out;
}

export const hexCss = (c: number): string => `#${c.toString(16).padStart(6, '0')}`;
