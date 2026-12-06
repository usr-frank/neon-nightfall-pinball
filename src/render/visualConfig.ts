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

  /**
   * Table illumination, shared by both backends. The playfield lacquer is a lit deep blue rather than black;
   * `gi` scales the general-illumination light pools baked into the playfield and `vignette` scales every
   * edge darkening (playfield texture, glass overlay). Raise `gi` / lower `vignette` for a brighter
   * cabinet; re-check the ball contrast (see CLAUDE.md) after making anything brighter.
   */
  lighting: { gi: 1.8, vignette: 0.5 },

  /**
   * The status bar on the apron below the flippers (world units): the player's pixel face in a window between the
   * flipper tips (src/face.ts, src/faceArt.ts), BALL / MULT / player tag on the left, the ROOT key cards and the
   * tilt bob on the right. Everything here is drawn under the balls, so a draining ball stays visible.
   */
  apron: {
    bar: { x: 1.5, y: 153.6, w: 77, h: 6.1 },
    face: { x: 35.2, y: 148.3, w: 9.6, h: 11.6 },
    ballColor: '#ff3b30',
  },

  /** Plunger spring look per tension (SOFT, STD, STIFF): label / coil colour, coil wire width, coil count. */
  spring: {
    colors: ['#7fd8ff', '#c48bff', '#ff7a3c'],
    width: [0.3, 0.45, 0.65],
    coils: [6, 8, 11],
  },

  /**
   * Night -> morning cycle: every game starts at night; each lost ball moves the sky to the next chapter
   * (`chapters`: ball 1 night, ball 2 pre-dawn, ball 3 sunrise; 1 = morning from ball 4 on), and during live play
   * it creeps `creep` of the way to the next chapter over `creepS` seconds (all the way to morning on ball 3).
   * Changes ease in over ~`ease` s (time constant), so a chapter turns while the next ball is being served.
   */
  /** Lamp power-on at a game start (three relay banks, GI dip lifting over `dur`) and the game-over drain toward the
   *  apron face (`drain` s from `drainFrom` u). SnapshotBuilder.gateLamps; Pixi's attract show waits for the drain. */
  power: { dur: 1.3, first: 0.2, bankGap: 0.3, flicker: 0.14, drain: 1.4, drainFrom: 175, face: { x: 40, y: 154 } },
  sky: { chapters: [0, 0.45, 0.8] as [number, number, number], creep: [0.3, 0.3, 1] as [number, number, number], creepS: 60, ease: 1.6 },
  /**
   * Three.js 3D renderer (ThreePinballRenderer): camera `fov` (deg) and `tiltDeg` (0 = straight down; the "3D view"
   * setting switches between the two), `farGap` = min. gap under the backglass (units) when the table is fitted;
   * ACES tone mapping `exposure`, environment-map strength `env`, key `key` + `ambient` light, chrome `ballRoughness`.
   */
  three: {
    fov: 32, tiltDeg: 22, farGap: 2, exposure: 0.85, env: 1.0, key: 2.4, ambient: 0.4, ballRoughness: 0.08, parts: true,
    /** Tone curve for the 3D pass: 'neutral' (Khronos PBR Neutral: keeps neon hue and saturation, only compresses
     *  highlights), 'agx' or 'aces' (the old one: shifts saturated blue toward purple and washes neon out). */
    toneMap: 'neutral' as 'neutral' | 'agx' | 'aces',
    /** Cabinet: printed art blades inside the side walls, a lacquered back panel (env reflection gain). */
    cabinet: { art: true, envGain: 0.3 },
    /** Clear-coat reflections: the 3D parts and balls mirrored in the playfield (a mirrored render at `res` x the
     *  canvas, blurred by `blur` texels, added at `strength`, more at grazing angles by `fresnel`). Off in low power. */
    /** Baked per-lamp light (public/art/lightmaps.webp, build_lightmaps.py): gains per lamp type, the rail neon's
     *  constant wash, `falloff` (> 1 tightens the path-traced 1/r^2 pools toward their lamp: at the flat gains they
     *  washed the whole upper table in the bumper colour), and how much of Pixi's own bumper pools stays while on. */
    baked: { enabled: true, bumper: 0.3, sling: 0.3, flasher: 0.1, core: 0.15, neon: 0.05, falloff: 1.8, pixiPools: 0.3 },
    /** The cabinet walls' neon strips as long area lights (LTC): streak highlights along the ball and the rails. */
    areaNeon: 3,
    /** Auto exposure: the 3D pass darkens by up to `depth` while flashers / big flashes fill the table, easing down in
     *  `down` s and back up in `up` s, so a strobe still punches instead of flattening everything. */
    autoExposure: { enabled: true, depth: 0.22, down: 0.25, up: 1.2 },
    /** Wear on the 3D metal and rubber (smudges, scratches, a polished ball track on the rails, grime at the base):
     *  `enabled` is read when the model loads, `amount` live. */
    wear: { enabled: true, amount: 1 },
    reflect: { enabled: true, res: 0.5, strength: 0.4, fresnel: 0.5, blur: 1.5 },
    /** Key-light shadow map (px) and how dark the shadows on the playfield get. */
    shadows: true, shadowMap: 2048, shadowOpacity: 0.6,
    /** Point-light intensities (candela-like, decay 2; distances in table units). */
    lights: { bumper: 160, flasher: 2600, sling: 180, core: 220 },
    /** The morning sun on the 3D parts (x daylight sunI). */
    sun: 1.4,
    /** HDR bloom of the 3D pass (neon, lit domes, LEDs, chrome glints). */
    bloom: { enabled: true, strength: 0.2, radius: 0, threshold: 0.1, clamp: 4,
      /** Weight per blur level, fine -> wide. The stock [1, .8, .6, .4, .2] spread the rail neon into a teal fog over the
       *  whole table; a tight core with a faint wide tail keeps the glow on the lights. */
      mips: [1, 0.7, 0.3, 0.1, 0.03] },
    /** Rail-crown neon brightness (HDR: above 1 it reads as light). */
    neon: 1.6,
    /** Overhead wireform in 3D: height = visualConfig.wireform h (SHADOW multiples) x heightK, wire radius. */
    wireform: { heightK: 1.6, wire: 0.2 },
    /** Attract mode (menu / game over): the camera sways slowly (amplitudes in degrees, rate in rad/s, ease in s). */
    sway: { yaw: 3.5, pitch: 2.2, rate: 0.23, ease: 1.2, menuPitch: 9, menuZoom: 0.14, menuFocus: { x: 42, y: 60 }, overPull: 0.08, overFocus: { x: 40, y: 120 } },
    /** Instant replays: a cinematic camera (they are not live play): extra tilt and a slow yaw (degrees, rad/s), a
     *  zoom toward the lead ball (1 + zoom), eased in / out over `ease` s. Off with the 3D view off or reduced motion. */
    cine: { tilt: 16, yaw: 9, rate: 0.35, zoom: 0.55, ease: 0.8 },
    /** Light shafts from the flasher domes while they strobe (additive ray sprite: size and gain at full strobe). */
    shafts: { size: 46, gain: 0.9 },
    /** A held ball sinks into the scoop's bore by this many ball radii. */
    scoopSink: 1.35,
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

  /** PixiJS backend: post-processing (pixi-filters v6). In `lowPowerMode` bloom runs at `lowPower.bloomQuality`. */
  pixi: {
    /** AdvancedBloomFilter on the emissive layer only (neon tubes, bumper rings, flashes, sparks). */
    bloom: { enabled: true, threshold: 0.5, bloomScale: 1.05, brightness: 1.1, blur: 5, quality: 4 },
    /** Pool sizes (allocated once at init). Trail segments per ball = `trail.max - 1`. */
    pools: { sparks: 160, shockwaves: 16, trailBalls: 6, popups: 10, embers: 48, smoke: 12, arcs: 6 },
    /**
     * Bumper / sling impacts: sparks (count scales with the ball's speed at the hit), the white-hot cap flash
     * (seconds) and a damped directional micro-shake of the table (world units; spring `freq` rad/s, damping `zeta`).
     */
    impact: {
      sparksMin: 8, sparksMax: 14, sparkSpread: 0.85, capFlash: 0.11,
      shake: { bumper: 0.3, sling: 0.2, max: 0.7, freq: 34, zeta: 0.3 },
    },
    /**
     * Ball trail kept by the renderer (one sample per drawn frame, at most `max`), cut to a world-unit length so it
     * looks the same at any frame rate: `length` normally, growing to `fastLength` (and wider, brighter) once the
     * ball is above `fastAt` x PHYS.maxSpeed. Colour by speed: violet -> magenta, then electric cyan -> white.
     */
    trail: { max: 30, length: 22, fastLength: 40, fastAt: 0.7, slow: ['#7a3cff', '#ff2bd6'], fast: ['#5ff8ff', '#ffffff'] },
    /** Additive light pools on the playfield under the ball, the bumpers and lit inserts (peak alpha). */
    lightPools: { ball: 0.22, bumper: 0.26, insert: 0.2 },
    /**
     * Light show: an LED wave chasing across the inserts (radius grows at `speed` u/s, ring `width` u) on a
     * multiplier step, multiball, ROOT, jackpot or replay, with a bloomScale pulse (x `1 + bloomPulse`) that
     * eases back at `bloomDecay`/s. In the menu / game-over attract mode a wave runs every `attractEvery` s.
     */
    lightShow: { speed: 120, width: 8, life: 1.6, bloomPulse: 0.8, bloomDecay: 3, attractEvery: 1.9 },
    /** How far the emissive layer dims in busy moments (multiball, overclock, light show) to keep the ball on top (0.34 since the brighter playfield). */
    duck: 0.34,
    /** lowPowerMode on Pixi: bloom blur quality down to this. */
    lowPower: { bloomQuality: 2 },
    /** Auto downgrade: average frame interval above `frameMs` for `holdS` seconds of play -> lowPowerMode. */
    perfGuard: { frameMs: 22, holdS: 2 },
    /**
     * Clear-coat obsidian playfield shader (playfieldSurface.ts): AO strength, broad brushed-metal sheen, sharp
     * clear-coat reflections, environment band. Lights per frame: `maxLights` (`lowPowerLights` in low power).
     * `public/art/surface-tile.webp` (assets/tools/derive_surface_maps.py) replaces the procedural grain once it
     * loads: one repeat spans `tileUnits` world units, its etched traces glow by `traceGlow` near lights.
     */
    surface: {
      enabled: true, ao: 0.8, sheen: 0.55, coat: 0.9, env: 0.16, maxLights: 16, lowPowerLights: 6, traceGlow: 0.35,
      /** Per zone: surface tile (public/art), world units per repeat, base tint. */
      tiles: ['surface-tile', 'surface-tile-z2'], tileUnits: [30, 24], tint: ['#ffffff', '#d4e8da'],
    },
    /**
     * Rolling chrome ball (ballShader.ts): reflection of the Blender-rendered cabinet (`ball-env`, gain `env`), wear
     * that rolls with the ball (`ball-scuff`, `wear`), highlights of the live lights (`glint`).
     */
    ball: { enabled: true, env: 1.2, wear: 1.0, glint: 1.0 },
    /**
     * Blender-rendered particles (particles.ts, `fx-sheet`): embers per hard bumper / sling hit (x hit strength, only
     * above `emberMinHard`), a rim arc on bumper hits above `arcMinHard`; ember slide (`emberGravity` u/s^2 down the
     * table, `emberDrag`/s), smoke opacity. Halved spawns in lowPowerMode.
     */
    fx: { enabled: true, bumperEmbers: 7, slingEmbers: 4, emberMinHard: 0.35, arcMinHard: 0.45, emberGravity: 26, emberDrag: 2.2, smokeAlpha: 0.85 },
    /**
     * Hero parts (litParts.ts, `hero-color` / `hero-maps` / `hero-glow` from assets/blender/build_hero.py): core tower
     * (4 damage stages), scoop + turbine, plunger tip, lit per pixel by the live lights from their normal + gloss maps.
     */
    hero: { enabled: true, diffuse: 0.75, specular: 1.1 },
    /**
     * Blender-baked table hardware (assets/blender/build_table.py): `table-rails` + `table-rails-maps` (steel rails and
     * chrome posts, lit like the hero parts) replace the drawn rails, `table-ao` replaces the playfield's canvas AO.
     * Read when the art decodes (not switchable at runtime).
     */
    table: { enabled: true },
    /**
     * Night -> morning look (daylight.ts; the cycle itself is `visualConfig.sky`): `sun` = morning light on the
     * playfield shader, `parts` = the sun's strength on the Blender-lit parts (rails, hero parts), `neonDim` = how much
     * the emissive layer fades at full morning.
     */
    sky: { sun: 1.0, parts: 0.8, neonDim: 0.18 },
    /**
     * Optional "3D view" (pause-screen setting, `nnp-3d`, off by default): the table is drawn tilted away from the
     * player. `topScale` = width of the far (backglass) edge vs the near edge, `drop` = how far the far edge sits
     * below the backglass (world units), `mesh` = PerspectiveMesh subdivisions (x, y).
     */
    view3d: { topScale: 0.8, drop: 1.5, mesh: [10, 24] as [number, number] },
    /**
     * Animated backglass (backglass.ts, `backglass` + `backglass-maps` from assets/blender/build_backglass.py) behind
     * the header: blinking windows / LEDs, sweeping beams, floor pulses. `gain` = brightness, `giDip` = how much a big
     * coil (GI dip) dims it.
     */
    backglass: { enabled: true, gain: 0.85, giDip: 0.5 },
    /**
     * Playfield glass (glassSurface.ts): dust / swirl scratches / smudges lit only by lights under them (`glass-dust`,
     * one tile per `dustTile` world units), the arcade room mirrored faintly (`room`, `glass-room`), lens flares on
     * the flasher domes (`flare` gain). `lampGain`: how much lit inserts light the dust.
     */
    glass: { enabled: true, dust: 2.0, scratches: 1.4, smudges: 0.45, room: 0.035, dustTile: 40, flares: true, flare: 0.9, lampGain: 0.25 },
    /**
     * Big-hit colour grade (hitGrade.ts): radial chromatic aberration (`aberration` CSS px at the frame edge on a
     * 6 CSS px-per-unit stage), saturation / exposure kick and a shadow lift toward the event colour, decaying at
     * `decay`/s. Peak per event kind / mode start. Off under prefers-reduced-motion.
     */
    hitGrade: {
      enabled: true, aberration: 3.2, saturation: 0.35, exposure: 0.12, lift: 0.22, decay: 4.5,
      peaks: { jackpot: 1, knock: 1, skill: 0.8, breach: 0.7, warp: 0.8, lock: 0.5, tilt: 0.6, mb: 1, root: 1 },
    },
    /** Small FPS / quality readout on the backglass (`?fps` in the URL). */
    showFps: false,
  },

  /**
   * Mobile low-power mode: the renderer starts at a reduced resolution and skips decorative animation
   * (Canvas: governor level 1 + no surround rain; Pixi: bloom quality 2). Off by default; the
   * frame governor still steps quality down on its own when a device struggles. `?lowpower` in the URL turns it on.
   */
  lowPowerMode: false,
  /** Resolution cap while `lowPowerMode` is on (both backends; the frame governor can still go lower). */
  lowPowerScale: 0.8,
};

/** The resolution scale a backend should use: the governor's, capped while low-power mode is on. */
export function effectiveQuality(scale: number): number {
  return visualConfig.lowPowerMode ? Math.min(scale, visualConfig.lowPowerScale) : scale;
}

export type VisualConfig = typeof visualConfig;

/** A cheap guess at a weak device (for a future default; not applied automatically). */
export function detectLowPower(): boolean {
  if (typeof navigator === 'undefined') return false;
  const n = navigator as Navigator & { deviceMemory?: number };
  const cores = n.hardwareConcurrency || 8;
  return (n.deviceMemory !== undefined && n.deviceMemory <= 2) || cores <= 2;
}
