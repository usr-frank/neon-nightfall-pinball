/**
 * Centralised look-and-feel settings shared by every renderer backend (Canvas 2D now, PixiJS next).
 * Values here are visual only: nothing in the simulation reads this file.
 *
 * The per-zone palettes stay defined in constants.ts (`ZONES[].palette`) because the table also uses them for
 * bumper colours; they are re-exported here so renderers have one place to look.
 */
import { ZONES, type Palette } from '../constants';

export const visualConfig = {
  palette: {
    /** Per-zone palettes: zone 0 NEON STREET GRID (cyan / magenta / acid), zone 1 MAINFRAME CORE (acid / amber). */
    zones: ZONES.map((z) => z.palette) as readonly Palette[],
    /** Shot arrow colours by state (Table.shotState); 'lock' uses the zone accent, 'none' the zone primary. */
    shot: { chain: '#ffe95c', jackpot: '#ffc43a', super: '#ffffff', root: '#ff2bd6' },
    /** Flasher domes during tilt (police lights). */
    police: { left: '#ff2a2a', right: '#2a6bff' },
    /** Unlit insert print and outline ink. */
    dim: '#58607a',
    ink: '#05060c',
    gold: '#ffe95c',
  },

  /** Glow / flasher settings. The Canvas backend has no live blur: glows are radial light pools ("bloom"). */
  bloom: {
    /** Flasher wash over the playfield: radius (world units) and peak alpha. */
    flasherWashRadius: 62,
    flasherWashAlpha: 0.42,
    /** Seconds between flasher strobes, and how fast a strobe fades (1/s). */
    flasherStrobe: 0.12,
    flasherDecay: 8,
    /** Police strobe on tilt: interval (s), duration on TILT and on a warning (s). */
    policeStrobe: 0.14,
    policeTilt: 3,
    policeWarn: 1.1,
    /** Device-pixel-ratio cap: 2x reads the same as 3x for glowing lines and fills ~2.25x fewer pixels. */
    maxDpr: 2,
  },

  /** CRT overlay (scanlines + vignette + flicker), screen space. `enabled` is the settings toggle (nnp-crt). */
  crt: {
    enabled: true,
    scanlinePitch: 0.7, // world units between dark lines (min 2 device px)
    scanlineAlpha: 0.2,
    vignetteAlpha: 0.6,
    flicker: 0.08, // overlay alpha = 1 - flicker + flicker * sin(t * flickerHz)
    flickerHz: 47,
  },

  /** Ball trail: samples kept per ball (newest last). The table records up to 18. */
  trail: { length: 18 },

  /**
   * Overhead chrome wireform ("backbone" bridge, visual only): quadratic curve p0 -> c -> p1, height h0 -> h1
   * (in SHADOW multiples) from the rail mounts to mid-span, three wires at `rails` offsets, ties every `tie` units.
   */
  wireform: {
    p0: { x: 0.6, y: 36 }, c: { x: 45, y: 22 }, p1: { x: 89.4, y: 36 },
    h0: 2.2, h1: 3.6, rails: [-1.05, 0, 1.05], tie: 3.4,
  },

  /** PixiJS backend: post-processing (pixi-filters v6). Both filters switch off in `lowPowerMode`. */
  pixi: {
    /** AdvancedBloomFilter on the emissive layer only (neon tubes, bumper rings, flashes, sparks). */
    bloom: { enabled: true, threshold: 0.45, bloomScale: 1.15, brightness: 1.1, blur: 6, quality: 4 },
    /** CRTFilter on the whole cabinet. curvature stays 0 so touch positions never skew. Also gated by `crt.enabled`. */
    crtFilter: { curvature: 0, lineWidth: 1, lineContrast: 0.12, noise: 0.03, vignetting: 0.25, vignettingAlpha: 0.6, timeSpeed: 0.5 },
    /** Pool sizes (allocated once at init). */
    pools: { sparks: 160, shockwaves: 16, trailBalls: 6, popups: 10 },
  },

  /**
   * Mobile low-power mode: the renderer starts at a reduced resolution and skips decorative animation
   * (Canvas: governor level 1 + no surround rain; Pixi: also no post-process filters). Off by default; the
   * frame governor still steps quality down on its own when a device struggles. `?lowpower` in the URL turns it on.
   */
  lowPowerMode: false,
};

export type VisualConfig = typeof visualConfig;

/** A cheap guess at a weak device (for a future default; not applied automatically). */
export function detectLowPower(): boolean {
  if (typeof navigator === 'undefined') return false;
  const n = navigator as Navigator & { deviceMemory?: number };
  const cores = n.hardwareConcurrency || 8;
  return (n.deviceMemory !== undefined && n.deviceMemory <= 2) || cores <= 2;
}
