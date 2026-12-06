/**
 * PixiJS v8 backend for the `PinballRenderer` contract. Reads ONLY the `RenderSnapshot` (never the Table), so it
 * cannot change the game. Scene graph:
 *
 *   app.stage                                                screen space (CSS px)
 *   └ cabinet  (scale = CSS px per world unit)
 *     └ worldContainer  (camera shake + lock zoom; y offset = backglass header)
 *       ├ bgLayer         baked playfield + static shadows / AO + GI dip
 *       ├ insertLayer     under-glass LED inserts: shot arrows, lanes, targets, keys, banks, decals, multiplier ring
 *       ├ structureLayer  rails, slings, bumper caps, core tower, scoop, portal, firewall, plunger, flippers, ramp
 *       ├ emissiveLayer   [AdvancedBloomFilter, blend add] neon tubes, glows, hit flashes, shockwaves, sparks
 *       ├ ballLayer       tapered neon ribbon trails, contact shadows, chrome balls (above the glow)
 *       └ overlayLayer    glass sheen, vignette, danger pulse, popups, hint, touch glow, warp tunnel,
 *                         + hud (counter-transformed so the backglass DMD / score never shake)
 *
 * Allocation rule: every Sprite / Graphics / Text is created in `init()` / the first `render()` (scene build) or,
 * for playfield lamps, the first time a lamp id appears (a fixed set of ~25). `render()` itself only moves, tints
 * and shows / hides pooled objects.
 */
import { Application, Container, Graphics, Matrix, PerspectiveMesh, Rectangle, RenderTexture, Sprite, Text, Texture } from 'pixi.js';
import { AdvancedBloomFilter } from 'pixi-filters';
import { COMBO, PHYS, ROOT, type Palette } from '../constants';
import { dmdColumns } from '../dmdfont';
import { MARQUEE_SPEED } from '../sysop';
import { Ambient, type AmbientState } from '../ambient';
import { bakeDetailTile, bakeFlares, bakeOcclusion, bakeTextures, destroyTextures, playfieldDensity, rebakePlayfield, type BakedTextures } from './textures';
import { PlayfieldSurface } from './playfieldSurface';
import { BallShading } from './ballShader';
import { GlassSurface } from './glassSurface';
import { HitGrade } from './hitGrade';
import { FxParticles } from './particles';
import { HERO_ATLAS, LitParts, atlasFrame, type LitPart } from './litParts';
import { Backglass } from './backglass';
import { daylight, type Daylight } from './daylight';
import { art, onArtLoad } from '../assets';
import { effectiveQuality, visualConfig } from './visualConfig';
import { sizeDomOverlays, stageScale } from './stage';
import type { HitEvent, LampSnapshot, PinballRenderer, RenderSnapshot, TableStaticLayout } from './types';
import { FACE_H, FACE_W, faceKey, paintFace } from '../faceArt';
import { dualColor, perimeter } from './dualMeter';
import { INSERTS, SHOT_LAMPS } from './snapshot';
import { wireNormals, type WireN } from './wires';

const SHADOW = { x: 0.55, y: 0.95 }; // the one light rig shared with the Canvas renderer
const TEXT_SS = 6; // Text is rasterised at TEXT_SS px per world unit (x renderer resolution), then scaled down
const DMD_COLS = 112, DMD_ROWS = 9, DMD_PITCH = 0.72, DMD_PX = 4;
const DMD_BOX = { x: 2, y: 15.8, w: 86, h: 9.2 };
const FLASHERS = [{ x: 6.2, y: 8.6, side: 0 }, { x: 83.8, y: 8.6, side: 1 }];
const FLASH_CUE: Partial<Record<HitEvent['kind'], [number, number]>> = {
  jackpot: [2, 2], skill: [3, 3], knock: [4, 4], warp: [2, 0], lock: [0, 2], breach: [1, 1],
};
const SPARKS_PER: Partial<Record<HitEvent['kind'], number>> = {
  bumper: 12, sling: 8, core: 10, orbit: 6, release: 8, lock: 14, breach: 18, skill: 20, jackpot: 26, knock: 26, warp: 18,
};

const colorCache = new Map<string, number>();
/** '#rrggbb' -> 0xrrggbb (cached; tints are set every frame). */
function hex(c: string): number {
  let v = colorCache.get(c);
  if (v === undefined) {
    v = c.startsWith('#') ? parseInt(c.length === 4 ? c.slice(1).split('').map((ch) => ch + ch).join('') : c.slice(1, 7), 16) : 0xffffff;
    colorCache.set(c, v);
  }
  return v;
}
const mix = (a: number, b: number, k: number): number => {
  const ar = a >> 16, ag = (a >> 8) & 255, ab = a & 255, br = b >> 16, bg = (b >> 8) & 255, bb = b & 255;
  return (Math.round(ar + (br - ar) * k) << 16) | (Math.round(ag + (bg - ag) * k) << 8) | Math.round(ab + (bb - ab) * k);
};
/** Filament model: incandescent lamps light in ~25 ms and glow down in ~110 ms. */
const lampEase = (cur: number, target: number, dt: number): number =>
  cur + (target - cur) * (1 - Math.exp(-dt / (target > cur ? 0.025 : 0.11)));

function text(str: string, size: number, color = '#ffffff', anchorX = 0.5): Text {
  const t = new Text({
    text: str,
    style: { fontFamily: '"Courier New", ui-monospace, monospace', fontSize: size * TEXT_SS, fontWeight: 'bold', fill: color },
  });
  t.scale.set(1 / TEXT_SS);
  t.anchor.set(anchorX, 0.5);
  return t;
}

function sprite(tex: Texture, parent: Container, opts: { add?: boolean; anchor?: number; visible?: boolean } = {}): Sprite {
  const s = new Sprite(tex);
  s.anchor.set(opts.anchor ?? 0.5);
  if (opts.add) s.blendMode = 'add';
  s.visible = opts.visible ?? true;
  parent.addChild(s);
  return s;
}

/** Shared result object of waveAt() (no per-lamp allocation). */
const WAVE_OUT = { lv: 0, color: 0xffffff };
/** Attract-mode wave origins: bottom centre, top left, top right, centre. */
const ATTRACT_FROM = [{ x: 40, y: 160 }, { x: 0, y: 0 }, { x: 90, y: 0 }, { x: 40, y: 80 }];

interface Spark { s: Sprite; vx: number; vy: number; life: number; max: number; len: number }
interface Ring { s: Sprite; life: number; max: number; r0: number; r1: number; a: number }
/** Light-show wave: an LED ring chasing out from (x, y). */
interface Wave { x: number; y: number; t: number; color: number; on: boolean }
/** Renderer-side ball trail (one sample per drawn frame), a ring buffer per ball slot. */
interface TrailHist { id: number; n: number; head: number; xs: Float32Array; ys: Float32Array; sp: Float32Array; fast: number }
interface LampView {
  group: LampSnapshot['group'];
  parts: { off: Graphics; on: Graphics; glow: Sprite; pool: Sprite; x: number; y: number; lv: number }[];
  label: Text | null;
  labelText: string;
}

/** The six layers, exposed for debugging / tests (`window.__nnpR.layers` in dev). */
export interface PixiLayers {
  world: Container; bg: Container; insert: Container; structure: Container; emissive: Container; ball: Container; overlay: Container;
}

export class PixiPinballRenderer implements PinballRenderer {
  readonly app = new Application();
  layers!: PixiLayers;
  private tex!: BakedTextures;
  private cabinet = new Container();
  private hud = new Container();
  /**
   * Optional 3D view (`setView3d`, off by default): the table (cabinet minus the hud) is rendered into `v3rt`
   * and shown on a PerspectiveMesh that narrows toward the backglass, between two cabinet side walls; the hud moves
   * to `v3hud` so the backglass stays flat. The canvas box is unchanged, so Input maps touches exactly as before.
   */
  private v3on = false;
  private v3root = new Container();
  private v3hud = new Container();
  private v3walls = new Graphics();
  private v3neon = new Graphics();
  private v3mesh: PerspectiveMesh | null = null;
  private v3rt: RenderTexture | null = null;
  private v3xf = new Matrix();
  private hudIndex = -1;
  /**
   * Shared-context mode (ThreePinballRenderer): Pixi runs on Three's WebGL2 context, the table is always the warped
   * 3D view with corners from Three's camera (`setCamera3d`), and each frame goes: table texture -> warped table
   * (pass 1) -> `between()` (Three draws the 3D parts on top) -> the flat hud (pass 2). Pixi's chrome ball steps aside.
   */
  private ext: { between: () => void } | null = null;
  private extCorners: number[] | null = null;
  /** ThreePinballRenderer draws the hardware in 3D: hide the flat rails, slings, bumper caps, tower, scoop,
   *  flippers, plunger tip and rail neon (their light pools, glows and shadows on the playfield stay). */
  private parts3d = false;
  /** ThreePinballRenderer casts real shadows: hide the flat bumper / flipper / ball shadow sprites. */
  private shadows3d = false;
  private railsMesh: Container | null = null;
  private view = { w: 0, h: 0, res: 1 };
  private glass = new Container();
  private bloom: AdvancedBloomFilter | null = null;
  private screenRect = new Rectangle();
  private ambient: Ambient | null = null;
  /** This frame's night -> morning sky (daylight.ts), refreshed at the top of render(). */
  private day: Daylight = { dawn: 0, top: 0, hor: 0, sun: 0, sunI: 0 };
  private ambientState = { zone: 0, bumpers: [] as AmbientState['bumpers'], overclock: false, giDip: 0 };
  private built = false;
  private destroyed = false;
  private rebakeTimer: ReturnType<typeof setTimeout> | 0 = 0;
  private quality = 1;
  private lite = false;
  private time = 0;
  private dt = 0;
  private lastW = 0;
  private lastH = 0;
  private zf = { x: 40, y: 80 }; // eased zoom focus
  private zone = -1;

  // ---- scene parts (created once) ----
  private playfield!: Sprite;
  /** Clear-coat obsidian shader quad over the baked playfield (null: plain sprite, e.g. low power or a GL failure). */
  private surface: PlayfieldSurface | null = null;
  private surfaceMaps: Texture[] = [];
  private surfaceTile = ''; // art name of the surface tile currently bound
  private surfaceWorn = false;
  private capArt = false;
  /** Rolling chrome ball shader (ballShader.ts), built once `ball-env` + `ball-scuff` decode; the baked sprite until then. */
  private ballShade: BallShading | null = null;
  /** Playfield glass (glassSurface.ts): lit dust / scratches + the room reflection; the flat `sheen` bands until then. */
  private glassSurf: GlassSurface | null = null;
  private sheen: Graphics | null = null;
  private glassPar = { x: 0, y: 0 }; // room reflection parallax (uv), against the shake
  private tableSize = { w: 90, h: 160 };
  /** Lens flares per flasher dome: diffraction star, anamorphic streak, three aperture ghosts. */
  private flares: { star: Sprite; streak: Sprite; ghosts: Sprite[] }[] = [];
  private flareTex: { star: Texture; ghost: Texture } | null = null;
  /** Big-hit grade (hitGrade.ts): on the stage only while `gradeK` > 0. */
  private grade: HitGrade | null = null;
  private gradeOn: HitGrade[] = [];
  private gradeK = 0;
  private gradeTint = 0xffffff;
  /** Blender-rendered embers / smoke / arcs (particles.ts), built once `fx-sheet` decodes; sparks swap to its filaments. */
  private fxp: FxParticles | null = null;
  private smokeLayer = new Container(); // top of the structure layer: over the parts, under the glow and the balls
  /** Blender-rendered hero parts (litParts.ts) lit by the live lights; the drawn shapes until `hero-*` decode. */
  private hero: LitParts | null = null;
  private heroParts: { core: LitPart; scoop: LitPart; turbine: LitPart; plunger: LitPart } | null = null;
  private heroGlow: { core: Sprite; coreFrames: Texture[]; plunger: Sprite } | null = null;
  private heroStage = -1;
  /** Blender-baked table hardware (build_table.py): lit rails + posts over the drawn rails, and the baked AO. */
  private tableParts: LitParts | null = null;
  private railsGfx: Graphics | null = null;
  private aoGfx: Graphics | null = null;
  /** The wireform's flat shadow and body (hidden once the 3D renderer draws and shadows the real one). */
  private rampShadow: Graphics | null = null;
  private ramp: Graphics | null = null;
  /** Drop targets, spinner, kickback plate, outlane posts (flat; hidden once the 3D hardware draws them). */
  private shotParts: {
    drops: { face: Container; glow: Sprite }[]; spinner: Graphics; spinGlow: Sprite; kick: Graphics; kickGlow: Sprite; posts: Graphics;
  } | null = null;
  private tableAo = false;
  private snapLayout: TableStaticLayout | null = null;
  /** Animated Blender backglass behind the header (backglass.ts); the flat panel until `backglass*` decode. */
  private backglass: Backglass | null = null;
  private hudPanel: Graphics | null = null;
  private sparkVar = 0;
  private giDip!: Graphics;
  private tubes!: Graphics;
  private tubeCore!: Graphics;
  private bumpers: { shadow: Sprite; capOff: Sprite; capOn: Sprite; glow: Sprite; ring: Graphics; label: Text; hot: Sprite; pool: Sprite }[] = [];
  private slings: { face: Graphics; band: Graphics; flash: Graphics; glow: Sprite; stripes: Graphics }[] = [];
  private flippers: { shadow: Graphics; body: Graphics; ring: Graphics; glow: Sprite; bodyArt: Sprite; ringArt: Sprite }[] = [];
  /** Rendered part sprites from public/art (Blender: assets/blender/build_parts.py); drawn shapes until they decode. */
  private artTex = new Map<string, Texture>();
  private core!: { body: Graphics; cracks: Graphics[]; leds: Graphics[]; outline: Graphics; glow: Sprite };
  private lock!: { body: Graphics; turbine: Graphics; glow: Sprite; ring: Graphics };
  private portal!: { root: Container; swirl: Graphics; glow: Sprite; core: Graphics; label: Text };
  private jackpot!: { root: Container; lit: Graphics; glow: Sprite };
  private hazard!: { body: Graphics; glow: Sprite; core: Graphics };
  private gate!: Graphics;
  private plunger!: { rod: Graphics; spring: Graphics; glow: Sprite };
  private springTop = NaN; // the spring geometry's current top (redrawn only when it moves)
  private gauge!: { root: Container; band: Graphics; fill: Graphics; glow: Sprite; spring: Text; springVal: string };
  private flashers: { dome: Graphics; lit: Graphics; glow: Sprite; wash: Sprite; v: number; n: number; t: number }[] = [];
  private police = 0;
  private policeT = 0;
  private sparks: Spark[] = [];
  private rings: Ring[] = [];
  private trails: Sprite[][] = [];
  private balls: { shadow: Sprite; ball: Sprite; glow: Sprite; halo: Sprite; pool: Sprite; rim: Graphics; spec: Sprite }[] = [];
  private hist: TrailHist[] = [];
  private poolLayer = new Container(); // additive light pools on the playfield (bg layer, under the inserts)
  private capHot: number[] = []; // white-hot cap flash per bumper slot (1 -> 0)
  private slingHot: number[] = [];
  private micro = { x: 0, y: 0, vx: 0, vy: 0 }; // damped directional micro-shake (renderer only)
  private reducedMotion = false;
  private waves: Wave[] = [];
  private attractT = 0;
  private patOn = false;
  private patT = 0;
  private patIdx = 0;
  /** Seconds in 'over' (the attract show waits for the snapshot's lamp drain, visualConfig.power.drain). */
  private overT = 0;
  private patCol = 0x19f0ff;
  private attractN = 0;
  private bloomPulse = 0;
  private lastMult = -1;
  private lastMode = '';
  private multPos: { x: number; y: number }[] = [];
  private fps = { text: null as Text | null, acc: 0, n: 0, t: 0, last: 0, val: '' };
  private lamps = new Map<string, LampView>();
  private multRing: Graphics[] = [];
  private root!: { keysLabel: Text; root: Container; label: Text; bar: Graphics; time: Text; timeVal: string; glow: Sprite };
  private multText!: Text;
  private multTextVal = '';
  private popups: Text[] = [];
  private hint!: { root: Container; pill: Graphics; l1: Text; l2: Text; a: number; wait: number; text: string };
  private touch!: { l: Sprite; r: Sprite; p: Sprite; gl: number; gr: number; gp: number };
  private warp!: { root: Container; dark: Graphics; rings: Sprite[]; flash: Graphics; label: Text; labelText: string };
  private danger!: Graphics;
  private vignette!: Sprite;
  // HUD / DMD
  private dmdCanvas = document.createElement('canvas');
  private dmdBase = document.createElement('canvas');
  private dmdTex!: Texture;
  private dmdKey = '';
  private dmdCols: { text: string; cols: number[] } = { text: '', cols: [] };
  private hudScore!: Text;
  private hudScoreVal = -1;
  private hudMult!: Text;
  private hudMultVal = '';
  private hudPlayer!: Text;
  private hudPlayerVal = '';
  private hudZone!: Text;
  private hudZoneVal = -1;
  private hudPips: Graphics[] = [];
  private hudMem: Graphics[] = [];
  private hudTilt: Graphics[] = [];
  private hudLeds: { dot: Graphics; label: Text }[] = [];
  private hudLabels: { tilt: Text; mem: Text } | null = null;
  // instant replay overlay (hud, unshaken)
  private rp!: {
    root: Container; fade: Graphics; band: Graphics; bar: Graphics; dot: Graphics; track: Graphics;
    count: Text; countVal: string; slow: Text; title: Text; titleVal: string; skip: Text; label: Text; labelVal: string;
  };
  // table-space layers: the status bar (under flippers and balls) and score popups (world space)
  private apronLayer = new Container();
  private popLayer = new Container();
  // BBS DOOR GAME mini-playfield scene (built once, shown while snapshot.door.active)
  private door!: {
    parts: Container[]; flippers: Graphics[]; rings: Graphics[]; caps: Graphics[]; glows: Sprite[];
    plates: Graphics[]; tglows: Sprite[]; hole: Graphics; holeGlow: Sprite; holeLabel: Text;
    fill: Graphics; secs: Text; secsVal: string; shown: boolean;
  };
  // apron status bar + pixel face
  private faceCanvas = document.createElement('canvas');
  private faceImg: ImageData | null = null;
  private faceTex!: Texture;
  private apron!: {
    face: Sprite; frame: Graphics; glow: Sprite; noSignal: Text; key: string;
    balls: Text; ballsVal: string; mult: Text; multVal: string; tag: Text; tagVal: string;
    keys: Graphics[]; tilt: Graphics[];
    dual: Graphics; dualKey: string; dualPts: number[];
  };

  constructor(private gameCanvas: HTMLCanvasElement, private surround: HTMLCanvasElement) {}

  async init(shared?: { context: WebGL2RenderingContext; between: () => void }): Promise<void> {
    const res = Math.min(window.devicePixelRatio || 1, visualConfig.bloom.maxDpr);
    if (shared) this.ext = { between: shared.between };
    await this.app.init({
      ...(shared ? { context: shared.context } : {}),
      canvas: this.gameCanvas,
      preference: 'webgl',
      antialias: true,
      backgroundColor: 0x05060a,
      resolution: res,
      autoDensity: true,
      powerPreference: 'high-performance',
      autoStart: false,
      sharedTicker: false,
      width: this.gameCanvas.clientWidth || 360,
      height: this.gameCanvas.clientHeight || 748,
    });
    this.app.ticker?.stop(); // the game loop drives rendering (render(snapshot, dt))
    this.tex = bakeTextures();
    this.app.stage.addChild(this.cabinet, this.v3root, this.v3hud);
    this.v3root.visible = false;
    this.v3hud.visible = false;
    this.v3root.addChild(this.v3walls, this.v3neon);
    const L = (): Container => new Container();
    this.layers = { world: L(), bg: L(), insert: L(), structure: L(), emissive: L(), ball: L(), overlay: L() };
    const { world } = this.layers;
    this.cabinet.addChild(world);
    world.addChild(this.layers.bg, this.layers.insert, this.apronLayer, this.layers.structure, this.layers.emissive, this.layers.ball, this.layers.overlay);
    this.layers.overlay.addChild(this.popLayer, this.glass, this.hud);
    this.layers.emissive.blendMode = 'add';

    const pc = visualConfig.pixi;
    this.bloom = new AdvancedBloomFilter({
      threshold: pc.bloom.threshold, bloomScale: pc.bloom.bloomScale, brightness: pc.bloom.brightness,
      blur: pc.bloom.blur, quality: pc.bloom.quality,
    });
    this.bloom.blendMode = 'add'; // the bloomed neon adds onto the table instead of covering it
    this.applyFilters();
    this.reducedMotion = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    for (let i = 0; i < 4; i++) this.waves.push({ x: 0, y: 0, t: 0, color: 0xffffff, on: false });
    this.ambient = new Ambient(this.surround, this.gameCanvas);
    this.setupDmd();
    this.faceCanvas.width = FACE_W;
    this.faceCanvas.height = FACE_H;
    this.faceImg = this.faceCanvas.getContext('2d')!.createImageData(FACE_W, FACE_H);
    this.faceTex = Texture.from({ resource: this.faceCanvas, scaleMode: 'nearest' }, true);
    this.faceTex.source.scaleMode = 'nearest'; // crisp face pixels at any size
    this.faceTex.source.autoGenerateMipmaps = false;
    this.setQuality(1, false); // applies the low-power cap if it is on
    const stage = this.gameCanvas.parentElement;
    this.resize(stage?.clientWidth || window.innerWidth, stage?.clientHeight || window.innerHeight);
  }

  // =============================================================================================================
  // contract
  // =============================================================================================================

  render(s: RenderSnapshot, dt: number): void {
    if (!this.layers || this.destroyed) return;
    if (!this.built) this.build(s.layout);
    this.time += dt;
    this.dt = dt;
    daylight(s.sky.dawn, this.day);
    const pal = visualConfig.palette.zones[s.zone] ?? visualConfig.palette.zones[0];
    if (s.zone !== this.zone) this.setZone(s.zone, pal);
    this.applyFilters();

    this.camera(s);
    this.lightShow(s, pal);
    this.events(s, pal);
    this.updateBg(s);
    this.updateInserts(s, pal);
    this.updateApron(s, pal);
    this.updateDoor(s);
    this.updateStructure(s, pal);
    this.updateShotParts(s, pal);
    this.updateEmissive(s, pal);
    this.updateHero(s, pal);
    this.updateBalls(s);
    this.updateOverlay(s, pal);
    this.updateHud(s, pal);
    this.updateFps();
    this.updateSurface(s, pal);
    this.updateGlass(s);
    this.updateGrade();
    if (this.parts3d) this.hide3dParts();
    if (this.shadows3d) {
      for (const v of this.bumpers) v.shadow.visible = false;
      for (const v of this.flippers) v.shadow.visible = false;
      for (const v of this.balls) v.shadow.visible = false;
      if (this.rampShadow) this.rampShadow.visible = false;
    }
    if (this.v3on && this.v3rt) {
      // pass 1: the table into the texture (shifted up by the header); pass 2: the stage (mesh, walls, flat hud)
      this.v3neon.tint = hex(pal.primary);
      this.cabinet.visible = true;
      this.app.renderer.render({ container: this.cabinet, target: this.v3rt, clear: true, clearColor: 0x05060a, transform: this.v3xf });
      this.cabinet.visible = false;
      if (this.ext) {
        this.v3hud.visible = false;
        this.app.render();
        this.ext.between();
        this.app.renderer.resetState();
        this.v3hud.visible = true;
        this.app.renderer.render({ container: this.v3hud, clear: false });
      } else {
        this.app.render();
      }
    } else {
      this.app.render();
    }

    const a = this.ambientState;
    a.zone = s.zone;
    a.bumpers = s.bumpers;
    a.overclock = s.feedback.overclock;
    a.giDip = s.feedback.giDip;
    this.ambient?.draw(a, dt, s.sky.dawn);
  }

  /** Shared-context mode: the 3D renderer now draws the hardware itself. */
  /** Bumper light-pool gain: the 3D renderer lowers it while its baked per-lamp light (lightmaps.webp) is on. */
  bakedPools = 1;

  setParts3d(on: boolean): void { this.parts3d = on; }
  setShadows3d(on: boolean): void { this.shadows3d = on; }

  /** Runs after every update step (they re-show some of these each frame). Property writes only. */
  private hide3dParts(): void {
    if (!this.built) return;
    this.railsGfx!.visible = false;
    if (this.railsMesh) this.railsMesh.visible = false;
    this.tubes.visible = this.tubeCore.visible = false;
    for (const v of this.slings) v.face.visible = v.band.visible = v.flash.visible = v.stripes.visible = false;
    for (const v of this.bumpers) v.capOff.visible = v.capOn.visible = v.label.visible = v.ring.visible = v.hot.visible = v.glow.visible = false;
    for (const v of this.flippers) v.body.visible = v.ring.visible = v.bodyArt.visible = v.ringArt.visible = false;
    const c = this.core;
    c.body.visible = c.outline.visible = false;
    for (const g of c.cracks) g.visible = false;
    for (const g of c.leds) g.visible = false;
    this.lock.body.visible = this.lock.turbine.visible = this.lock.ring.visible = false;
    this.plunger.rod.visible = false;
    const hp = this.heroParts, hg = this.heroGlow;
    if (hp) hp.core.mesh.visible = hp.scoop.mesh.visible = hp.turbine.mesh.visible = hp.plunger.mesh.visible = false;
    if (hg) hg.core.visible = hg.plunger.visible = false;
    if (this.ramp) this.ramp.visible = false;
    const sp = this.shotParts;
    if (sp) {
      sp.spinner.visible = sp.kick.visible = sp.posts.visible = false;
      for (const d of sp.drops) d.face.visible = false;
    }
    for (const fl of this.flashers) fl.dome.visible = fl.lit.visible = false; // the glow and the playfield wash stay
  }

  resize(width: number, height: number): void {
    if (!this.layers || this.destroyed) return;
    this.lastW = width;
    this.lastH = height;
    const s = stageScale(width, height);

    const full = Math.min(window.devicePixelRatio || 1, visualConfig.bloom.maxDpr);
    const res = Math.max(Math.min(full, 1), full * this.quality); // never below one device px per CSS px
    const cw = 90 * s, ch = 187 * s;
    this.app.renderer.resize(cw, ch, res);
    // same CSS box as the Canvas renderer (autoDensity would round it to whole device px), so Input maps
    // pointers onto exactly the same logical playfield on both backends
    this.gameCanvas.style.width = `${cw}px`;
    this.gameCanvas.style.height = `${ch}px`;
    this.cabinet.scale.set(s);
    this.screenRect.width = cw;
    this.screenRect.height = ch;
    this.app.stage.filterArea = this.screenRect;
    this.layers.emissive.filterArea = this.screenRect;
    sizeDomOverlays(s);
    this.view.w = cw; this.view.h = ch; this.view.res = res;
    this.v3root.scale.set(s);
    this.v3hud.scale.set(s);
    if (this.v3on) this.sizeView3d();
    // the playfield was baked for the stage size at startup: after a big resize / rotation repaint it at the new
    // density (debounced, so dragging a window edge doesn't rebake every frame)
    if (this.rebakeTimer) clearTimeout(this.rebakeTimer);
    this.rebakeTimer = setTimeout(() => this.checkPlayfieldDensity(width, height), 250);
  }

  /** Rebake the playfield if the stage now needs a noticeably different density (25% or more either way). */
  private checkPlayfieldDensity(width: number, height: number): void {
    this.rebakeTimer = 0;
    if (this.destroyed || !this.tex) return;
    const want = playfieldDensity(width, height), have = this.tex.meta.pxPerUnit;
    if (Math.max(want, have) / Math.min(want, have) < 1.25) return;
    rebakePlayfield(want);
    this.tex = bakeTextures(); // same set, new playfield + meta
    if (this.playfield) {
      this.playfield.texture = this.tex.playfieldBase;
      this.playfield.setSize(90, 160);
    }
    this.surface?.setBase(this.tex.playfieldBase);
  }

  setQuality(scale: number, lite: boolean): void {
    this.lite = lite || visualConfig.lowPowerMode;
    if (this.ambient) this.ambient.lite = this.lite;
    const q = effectiveQuality(scale);
    if (q === this.quality) return;
    this.quality = q;
    if (this.lastW) this.resize(this.lastW, this.lastH);
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    if (this.rebakeTimer) clearTimeout(this.rebakeTimer);
    this.dmdTex?.destroy(true);
    this.faceTex?.destroy(true);
    // removeView false: #game stays in the DOM (a fallback / HMR reload reuses or replaces it)
    this.v3rt?.destroy(true);
    this.v3rt = null;
    this.destroyHero();
    this.tableParts?.destroy();
    this.tableParts = null;
    if (this.app.renderer) this.app.destroy({ removeView: false }, { children: true, texture: false, textureSource: false });
    this.surface = null; // destroyed with the stage
    this.fxp?.destroy(); this.fxp = null; // its sprites + atlas frames (the atlas source goes with artTex)
    this.ballShade = null; // meshes destroyed with the stage
    this.glassSurf = null;
    if (this.app.stage) this.app.stage.filters = null;
    this.grade?.destroy(); this.grade = null; this.gradeOn = [];
    this.flareTex?.star.destroy(true); this.flareTex?.ghost.destroy(true); this.flareTex = null;
    for (const t of this.surfaceMaps.splice(0)) t.destroy(true);
    for (const t of this.artTex.values()) t.destroy(true);
    this.artTex.clear();
    destroyTextures();
    this.bloom = null;
    this.ambient = null;
    this.built = false;
  }

  // =============================================================================================================
  // filters
  // =============================================================================================================

  private applyFilters(): void {
    const low = visualConfig.lowPowerMode, pc = visualConfig.pixi;
    const wantBloom = pc.bloom.enabled && !!this.bloom;
    if (this.bloom) {
      const q = low ? pc.lowPower.bloomQuality : pc.bloom.quality;
      if (this.bloom.quality !== q) this.bloom.quality = q;
      // light-show pulse: bloomScale jumps and eases back
      this.bloomPulse *= Math.exp(-this.dt * pc.lightShow.bloomDecay);
      if (this.bloomPulse < 0.002) this.bloomPulse = 0;
      this.bloom.bloomScale = pc.bloom.bloomScale * (1 + pc.lightShow.bloomPulse * this.bloomPulse);
      this.bloom.brightness = pc.bloom.brightness * (1 + 0.15 * this.bloomPulse);
    }
    const em = this.layers.emissive;
    if (wantBloom !== (em.filters != null && (em.filters as readonly unknown[]).length > 0)) em.filters = wantBloom ? [this.bloom!] : null;
  }

  // =============================================================================================================
  // scene build (once)
  // =============================================================================================================

  /** The clear-coat playfield quad (see playfieldSurface.ts). Falls back to the plain baked sprite on failure. */
  private buildSurface(L: TableStaticLayout): void {
    const S = visualConfig.pixi.surface;
    if (!S.enabled) return;
    try {
      const detail = bakeDetailTile();
      const ao = bakeOcclusion({
        width: L.width, height: L.height, walls: L.walls,
        polys: [...L.slings.map((sl) => sl.points), L.core.hull],
        discs: [{ x: L.lock.x, y: L.lock.y, r: 5.2 }],
      });
      this.surfaceMaps.push(detail, ao);
      this.surface = new PlayfieldSurface(this.tex.playfieldBase, detail, ao, L.width, L.height, S);
      this.layers.bg.addChildAt(this.surface.mesh, this.layers.bg.getChildIndex(this.playfield) + 1);
      this.playfield.visible = false;
    } catch (err) {
      console.warn('[nnp] playfield surface shader unavailable, using the flat playfield', err);
      this.surface = null;
      this.playfield.visible = true;
    }
  }

  /** Feed this frame's lights to the clear-coat shader: balls, bumpers, flashers, slings, core, lit shot lamps. */
  private updateSurface(s: RenderSnapshot, pal: Palette): void {
    const sf = this.surface;
    if (!sf) return;
    const S = visualConfig.pixi.surface;
    sf.max = visualConfig.lowPowerMode ? S.lowPowerLights : S.maxLights;
    sf.begin();
    // flashers first: the biggest lights in the cabinet
    this.flashers.forEach((fl, i) => {
      if (fl.v > 0.02) sf.add(FLASHERS[i].x, FLASHERS[i].y + 10, 60, 1.6 * fl.v, fl.lit.tint as number, 16);
    });
    s.bumpers.forEach((b, i) => {
      const hot = this.capHot[i] ?? 0, lit = Math.max(b.flash, hot);
      sf.add(b.x, b.y, 22, 0.35 + 1.4 * lit, hot > 0.3 ? mix(hex(b.color), 0xffffff, hot * 0.6) : hex(b.color), 12);
    });
    // the ball's own reflection sits high (5.6 u below it on screen): outside its dark contrast ring (1.15-1.9 r)
    for (const b of s.balls) sf.add(b.x, b.y, 10, 0.45, 0xdfefff, 9);
    s.slings.forEach((sl, i) => {
      const lit = Math.max(sl.flash, this.slingHot[i] ?? 0);
      if (lit > 0.05) sf.add((sl.face[0].x + sl.face[1].x) / 2, (sl.face[0].y + sl.face[1].y) / 2, 18, 1.1 * lit, hex(sl.color), 5);
    });
    const c = s.targets.core;
    sf.add(s.layout.core.x, s.layout.core.y, 18, 0.25 + 1.2 * c.flash, hex(c.progress >= 2 ? '#ff3b5c' : pal.primary), 8);
    // the brightest lit inserts (shot arrows, targets) as small low lights
    for (const v of this.lamps.values()) {
      for (const p of v.parts) if (p.lv > 0.6) sf.add(p.x, p.y, 7, 0.35 * p.lv, p.on.tint as number, 2.5);
    }
    sf.setTrace(hex(pal.primary), visualConfig.pixi.surface.traceGlow);
    const SK = visualConfig.pixi.sky;
    sf.setSun(this.day.sun, this.day.sunI * SK.sun, this.day.dawn);
    sf.commit(this.time);
  }

  /** Live lights the chrome reflects: flashers, bumpers (white-hot on a hit), lit slings, the core. */
  private feedBallLights(s: RenderSnapshot): void {
    const sh = this.ballShade!;
    sh.begin();
    this.flashers.forEach((fl, i) => {
      if (fl.v > 0.02) sh.add(FLASHERS[i].x, FLASHERS[i].y, 3, 2.2 * fl.v, fl.lit.tint as number, 6);
    });
    s.bumpers.forEach((b, i) => {
      const hot = this.capHot[i] ?? 0, lit = Math.max(b.flash, hot);
      sh.add(b.x, b.y, 4.5, 0.25 + 1.6 * lit, hot > 0.3 ? mix(hex(b.color), 0xffffff, hot * 0.6) : hex(b.color), 3);
    });
    s.slings.forEach((sl, i) => {
      const lit = Math.max(sl.flash, this.slingHot[i] ?? 0);
      if (lit > 0.05) sh.add((sl.face[0].x + sl.face[1].x) / 2, (sl.face[0].y + sl.face[1].y) / 2, 4, 1.4 * lit, hex(sl.color), 1.5);
    });
    const c = s.targets.core;
    if (c.flash > 0.05) sh.add(s.layout.core.x, s.layout.core.y, 4, 1.4 * c.flash, 0xffffff, 4);
    sh.commit();
  }

  private build(L: TableStaticLayout): void {
    this.snapLayout = L;
    this.built = true;
    const T = this.tex;
    const { bg, insert, structure, emissive, ball } = this.layers;
    const P = visualConfig.pixi.pools;

    // ---------- bgLayer: baked playfield + static shadows / ambient occlusion
    this.playfield = sprite(T.playfieldBase, bg, { anchor: 0 });
    this.playfield.setSize(L.width, L.height);
    this.buildSurface(L);
    const ao = new Graphics();
    this.aoGfx = ao;
    for (const line of L.walls) { // soft AO along every rail, then the hard cast shadow
      for (const [w, a] of [[3.2, 0.18], [1.8, 0.32]] as const) {
        ao.moveTo(line[0].x + SHADOW.x, line[0].y + SHADOW.y);
        for (let i = 1; i < line.length; i++) ao.lineTo(line[i].x + SHADOW.x, line[i].y + SHADOW.y);
        ao.stroke({ width: w, color: 0x000000, alpha: a, join: 'round', cap: 'round' });
      }
    }
    for (const sl of L.slings) ao.poly(sl.points.flatMap((p) => [p.x + SHADOW.x * 1.5, p.y + SHADOW.y * 1.5])).fill({ color: 0x000000, alpha: 0.45 });
    ao.poly(L.core.hull.flatMap((p) => [p.x + SHADOW.x * 1.6, p.y + SHADOW.y * 1.6])).fill({ color: 0x000000, alpha: 0.5 });
    // plunger lane floor, slightly recessed
    ao.rect(L.playRight, 52, L.width - L.playRight, L.drainY - 52).fill({ color: 0x000000, alpha: 0.35 });
    bg.addChild(ao);
    // the ramp's shadow falls further away (it is higher); its own Graphics so the 3D pass can replace it
    this.rampShadow = new Graphics();
    for (const w of wireNormals(L)) this.rampPath(this.rampShadow, w, 0, 0.5).stroke({ width: 3.6, color: 0x000000, alpha: 0.22 });
    bg.addChild(this.rampShadow);
    bg.addChild(this.poolLayer); // light pools sit on the lacquer, under the bumper shadows and the GI dip
    for (let i = 0; i < 4; i++) {
      const sh = sprite(T.glowSprite, bg);
      sh.tint = 0x000000;
      sh.alpha = 0.7;
      this.bumpers.push({ shadow: sh } as (typeof this.bumpers)[number]);
    }
    this.giDip = new Graphics().rect(0, 0, L.width, L.height).fill({ color: 0x000000 });
    this.giDip.alpha = 0;
    bg.addChild(this.giDip);

    // ---------- insertLayer: static print + multiplier pads (lamps are added as they appear)
    const keysLabel = text('ROOT KEYS', 1.5, '#ffe95c');
    keysLabel.position.set(40, INSERTS.keys.labelY);
    insert.addChild(keysLabel);
    // ROOT ACCESS countdown (replaces the keys while the wizard mode runs)
    const rRoot = new Container();
    const ky = INSERTS.keys.y;
    const rLabel = text('ROOT ACCESS', 2.5, '#ffffff'); rLabel.position.set(40, ky - 3.4);
    const rBack = new Graphics().rect(24, ky, 32, 1.8).fill({ color: 0x05070f, alpha: 0.85 });
    const rBar = new Graphics().rect(0, 0, 1, 1.4).fill({ color: 0xffffff }); rBar.position.set(24.2, ky + 0.2);
    const rTime = text('', 2.4, '#ffffff'); rTime.position.set(40, ky + 4.4);
    rRoot.addChild(rLabel, rBack, rBar, rTime);
    rRoot.visible = false;
    insert.addChild(rRoot);
    const rGlow = sprite(this.tex.glowSprite, emissive, { add: true, visible: false });
    rGlow.position.set(40, ky); rGlow.setSize(48, 30);
    this.root = { keysLabel, root: rRoot, label: rLabel, bar: rBar, time: rTime, timeVal: '', glow: rGlow };
    const mx = INSERTS.ring.x, my = INSERTS.ring.y, R = INSERTS.ring.r, N = 20;
    const ringBack = new Graphics().circle(mx, my, R + 1.1).fill({ color: 0x05070f, alpha: 0.7 });
    insert.addChild(ringBack);
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * Math.PI * 2 - Math.PI / 2 + 0.07, a1 = ((i + 1) / N) * Math.PI * 2 - Math.PI / 2 - 0.07;
      const g = new Graphics().arc(mx, my, R, a0, a1).stroke({ width: 1.1, color: 0xffffff, cap: 'butt' });
      const am = (a0 + a1) / 2;
      this.multPos.push({ x: mx + Math.cos(am) * R, y: my + Math.sin(am) * R });
      insert.addChild(g);
      this.multRing.push(g);
    }
    this.multText = text('x1', 3.4, '#ffffff');
    this.multText.position.set(mx, my - 0.2);
    insert.addChild(this.multText);
    this.buildApron(this.apronLayer);

    // ---------- structureLayer
    // rails: gunmetal body + lit bevel + crisp rim highlight
    const rails = new Graphics();
    for (const line of L.walls) {
      const path = (dx: number, dy: number): Graphics => {
        rails.moveTo(line[0].x + dx, line[0].y + dy);
        for (let i = 1; i < line.length; i++) rails.lineTo(line[i].x + dx, line[i].y + dy);
        return rails;
      };
      // brushed steel rail: dark outer edge, steel body, satin crown, key-light bevel (top left), shade (bottom right)
      path(0, 0).stroke({ width: 2.5, color: 0x07080c, join: 'round', cap: 'round' });
      path(0, 0).stroke({ width: 2.1, color: 0x3b4150, join: 'round', cap: 'round' });
      path(0.16, 0.26).stroke({ width: 1.2, color: 0x232733, join: 'round', cap: 'round' });
      path(-0.12, -0.2).stroke({ width: 1.0, color: 0x8a93a6, join: 'round', cap: 'round' });
      path(-0.3, -0.48).stroke({ width: 0.32, color: 0xf4f7ff, alpha: 0.9, join: 'round', cap: 'round' });
      path(0.42, 0.66).stroke({ width: 0.22, color: 0x000000, alpha: 0.7, join: 'round', cap: 'round' });
    }
    structure.addChild(rails);
    this.railsGfx = rails;

    // slingshots: printed plastic body, chrome posts, rubber band on the kicking face
    for (const sl of L.slings) {
      const body = new Graphics();
      body.poly(sl.points.flatMap((p) => [p.x, p.y])).fill({ color: 0x10152a, alpha: 0.92 }).stroke({ width: 0.25, color: 0x8796bd, alpha: 0.6 });
      const cx = (sl.points[0].x + sl.points[1].x + sl.points[2].x) / 3, cy = (sl.points[0].y + sl.points[1].y + sl.points[2].y) / 3;
      const inset = sl.points.flatMap((p) => [cx + (p.x - cx) * 0.62, cy + (p.y - cy) * 0.62]);
      body.poly(inset).fill({ color: 0x1d2647, alpha: 0.9 }).stroke({ width: 0.18, color: 0xffffff, alpha: 0.18 });
      for (const p of sl.points) body.circle(p.x, p.y, 0.95).fill({ color: 0x9aa6c4 }).circle(p.x - 0.25, p.y - 0.3, 0.35).fill({ color: 0xffffff, alpha: 0.8 });
      structure.addChild(body);
      const band = new Graphics().moveTo(sl.face[0].x, sl.face[0].y).lineTo(sl.face[1].x, sl.face[1].y)
        .stroke({ width: 0.75, color: 0x0a0a10, cap: 'round' });
      structure.addChild(band);
      const flash = new Graphics().moveTo(sl.face[0].x, sl.face[0].y).lineTo(sl.face[1].x, sl.face[1].y)
        .stroke({ width: 0.45, color: 0xffffff, cap: 'round' });
      emissive.addChild(flash);
      // racing stripes on the plastic cap, parallel to the rubber face, lit in the sling colour
      const stripes = new Graphics();
      const [a, b] = sl.face, ux = b.x - a.x, uy = b.y - a.y;
      for (const [off, t0, t1, w] of [[1.3, 0.16, 0.84, 0.32], [2.3, 0.26, 0.74, 0.2]] as const) {
        stripes.moveTo(a.x + ux * t0 - sl.normal.x * off, a.y + uy * t0 - sl.normal.y * off)
          .lineTo(a.x + ux * t1 - sl.normal.x * off, a.y + uy * t1 - sl.normal.y * off)
          .stroke({ width: w, color: 0xffffff, cap: 'round' });
      }
      emissive.addChild(stripes);
      const glow = sprite(T.glowSprite, emissive, { add: true });
      glow.position.set((sl.face[0].x + sl.face[1].x) / 2, (sl.face[0].y + sl.face[1].y) / 2);
      glow.setSize(16, 16);
      this.slings.push({ face: body, band, flash, glow, stripes });
      this.slingHot.push(0);
    }

    // bumpers (pooled x4; positioned per frame because zones swap sets)
    for (const b of this.bumpers) {
      b.capOff = sprite(T.bumperCap.unlit, structure);
      b.capOn = sprite(T.bumperCap.lit, structure);
      b.label = text('56K', 1.3, '#ffffff');
      b.label.alpha = 0.7;
      structure.addChild(b.label);
      b.glow = sprite(T.glowSprite, emissive, { add: true });
      b.ring = new Graphics().circle(0, 0, 3.45).stroke({ width: 0.5, color: 0xffffff }); // LED ring at the glass rim
      emissive.addChild(b.ring);
      b.hot = sprite(T.glowSprite, emissive, { add: true, visible: false }); // white-hot cap flash on a kick
      b.pool = sprite(T.glowSprite, this.poolLayer, { add: true, visible: false });
      this.capHot.push(0);
    }

    // core tower: gunmetal hull, crack stages, LED column
    const hull = L.core.hull.flatMap((p) => [p.x, p.y]);
    const coreBody = new Graphics().poly(hull).fill({ color: 0x141a2b }).stroke({ width: 0.35, color: 0x8d9ab8 });
    const cx = L.core.x, cy = L.core.y, ca = L.core.angle;
    // details in the tower's own frame (it stands rotated by `ca`)
    const det = new Graphics();
    det.rect(-2.8, -1.2, 5.6, 3.6).fill({ color: 0x0a0d18 }).stroke({ width: 0.15, color: 0x3c4766 }); // server bay
    for (let i = 0; i < 4; i++) det.rect(-2.4, -1 + i * 0.85, 4.8, 0.5).fill({ color: 0x232b44 });
    det.moveTo(0, -6.2).lineTo(4.5, -1.7).stroke({ width: 0.25, color: 0xe6eeff, alpha: 0.8 }); // lit rim
    det.position.set(cx, cy); det.rotation = ca;
    coreBody.addChild(det);
    structure.addChild(coreBody);
    const cracks: Graphics[] = [];
    const crackLines = [
      [[-1, -3.4], [-0.2, -2.2], [-1.4, -1], [-0.6, 0.2]],
      [[1.6, -2.6], [0.8, -1.4], [2.2, -0.2], [1.4, 1.4]],
      [[-3.6, -0.8], [-2.4, -0.2], [-3, 1.2], [3.4, -0.6]],
    ];
    for (const pts of crackLines) {
      const g = new Graphics().moveTo(pts[0][0], pts[0][1]);
      for (const [x, y] of pts.slice(1)) g.lineTo(x, y);
      g.stroke({ width: 0.22, color: 0xff3b5c, join: 'miter' });
      g.position.set(cx, cy); g.rotation = ca;
      g.visible = false;
      emissive.addChild(g);
      cracks.push(g);
    }
    const leds: Graphics[] = [];
    for (let i = 0; i < 3; i++) {
      const g = new Graphics().circle(-3.9, -1.2 + i * 1.1, 0.38).fill({ color: 0xffffff });
      g.position.set(cx, cy); g.rotation = ca;
      emissive.addChild(g);
      leds.push(g);
    }
    const outline = new Graphics().poly(hull).stroke({ width: 0.4, color: 0xffffff });
    emissive.addChild(outline);
    const coreGlow = sprite(T.glowSprite, emissive, { add: true });
    coreGlow.position.set(cx, cy);
    coreGlow.setSize(26, 26);
    this.core = { body: coreBody, cracks, leds, outline, glow: coreGlow };

    // memory scoop (lock): chrome lip, dark bore, spinning turbine
    const lk = L.lock;
    const scoop = new Graphics().circle(lk.x, lk.y, 5.2).fill({ color: 0x5d6a8c }).circle(lk.x, lk.y, 4.4).fill({ color: 0x0b0e18 })
      .circle(lk.x, lk.y, 5.2).stroke({ width: 0.3, color: 0xe9efff, alpha: 0.7 });
    structure.addChild(scoop);
    const turbine = new Graphics();
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      turbine.moveTo(0, 0).lineTo(Math.cos(a) * 3.6, Math.sin(a) * 3.6).lineTo(Math.cos(a + 0.45) * 3.2, Math.sin(a + 0.45) * 3.2);
    }
    turbine.stroke({ width: 0.35, color: 0x7d8bb0 });
    turbine.circle(0, 0, 0.9).fill({ color: 0xc9d4ee });
    turbine.position.set(lk.x, lk.y);
    structure.addChild(turbine);
    const lockRing = new Graphics().circle(lk.x, lk.y, 4.8).stroke({ width: 0.5, color: 0xffffff });
    emissive.addChild(lockRing);
    const lockGlow = sprite(T.glowSprite, emissive, { add: true });
    lockGlow.position.set(lk.x, lk.y);
    lockGlow.setSize(30, 30);
    this.lock = { body: scoop, turbine, glow: lockGlow, ring: lockRing };

    // warp portal (zone 0)
    const po = L.portal;
    const portalRoot = new Container();
    portalRoot.addChild(new Graphics().circle(po.x, po.y, po.r + 1.4).fill({ color: 0x03040a }).circle(po.x, po.y, po.r + 1.4)
      .stroke({ width: 0.3, color: 0x5b8cff, alpha: 0.7 }));
    structure.addChild(portalRoot);
    const swirl = new Graphics();
    for (let k = 0; k < 3; k++) {
      const a = (k / 3) * Math.PI * 2;
      swirl.arc(0, 0, po.r * (0.45 + k * 0.22), a, a + 2.2).stroke({ width: 0.45, color: 0xffffff, cap: 'round' });
    }
    swirl.position.set(po.x, po.y);
    emissive.addChild(swirl);
    const portalCore = new Graphics().circle(po.x, po.y, 1.2).fill({ color: 0xffffff });
    emissive.addChild(portalCore);
    const portalGlow = sprite(T.glowSprite, emissive, { add: true });
    portalGlow.position.set(po.x, po.y);
    portalGlow.setSize(28, 28);
    const portalLabel = text('LINK DEAD', 1.4, '#5b8cff');
    portalLabel.position.set(po.x + 9, po.y + 0.2);
    portalRoot.addChild(portalLabel);
    this.portal = { root: portalRoot, swirl, glow: portalGlow, core: portalCore, label: portalLabel };

    // CACHE jackpot target (zone 1)
    const jp = L.jackpot;
    const jRoot = new Container();
    jRoot.addChild(new Graphics().circle(jp.x, jp.y, jp.r + 0.6).fill({ color: 0x0a0d18 }).stroke({ width: 0.3, color: 0xc9d2ea })
      .circle(jp.x, jp.y, jp.r * 0.55).stroke({ width: 0.25, color: 0xffc43a, alpha: 0.6 }));
    structure.addChild(jRoot);
    const jLit = new Graphics().circle(jp.x, jp.y, jp.r * 0.55).fill({ color: 0xffffff });
    emissive.addChild(jLit);
    const jGlow = sprite(T.glowSprite, emissive, { add: true });
    jGlow.position.set(jp.x, jp.y);
    jGlow.setSize(26, 26);
    jGlow.tint = 0xffc43a;
    this.jackpot = { root: jRoot, lit: jLit, glow: jGlow };

    // firewall bar (zone 1)
    const hz = L.hazard;
    const hzBody = new Graphics().roundRect(-hz.halfW - 0.4, -hz.halfH - 0.4, (hz.halfW + 0.4) * 2, (hz.halfH + 0.4) * 2, 0.8)
      .fill({ color: 0x1a0f0c }).stroke({ width: 0.25, color: 0xffb08a, alpha: 0.7 });
    structure.addChild(hzBody);
    const hzCore = new Graphics().roundRect(-hz.halfW + 0.4, -0.35, (hz.halfW - 0.4) * 2, 0.7, 0.35).fill({ color: 0xffffff });
    emissive.addChild(hzCore);
    const hzGlow = sprite(T.glowSprite, emissive, { add: true });
    hzGlow.setSize(hz.halfW * 4, 10);
    hzGlow.tint = 0xff3b1f;
    this.hazard = { body: hzBody, glow: hzGlow, core: hzCore };

    // lane gate
    this.gate = new Graphics().moveTo(L.gate.a.x, L.gate.a.y).lineTo(L.gate.b.x, L.gate.b.y).stroke({ width: 0.5, color: 0xc9d2ea, cap: 'round' });
    structure.addChild(this.gate);

    // plunger: spring + rod/knob (moved by pull) + glow
    const pl = L.plunger;
    const spring = new Graphics(); // geometry drawn in drawSpring() whenever the pull changes (never stretched)
    structure.addChild(spring);
    const rod = new Graphics().roundRect(pl.x - pl.halfW, 0, pl.halfW * 2, pl.halfH * 2, 0.6).fill({ color: 0x2a3146 })
      .stroke({ width: 0.25, color: 0xdfe8ff, alpha: 0.7 }).rect(pl.x - pl.halfW + 0.4, 0.6, pl.halfW * 2 - 0.8, 0.5).fill({ color: 0xffffff });
    structure.addChild(rod);
    const plGlow = sprite(T.glowSprite, emissive, { add: true });
    this.plunger = { rod, spring, glow: plGlow };

    // skill gauge in the lane (serve only)
    const gx = 87.2, gw = 1.7, top = 70, bot = 140;
    const gRoot = new Container();
    gRoot.addChild(new Graphics().rect(gx - 0.4, top - 0.4, gw + 0.8, bot - top + 0.8).fill({ color: 0x04060e, alpha: 0.85 })
      .stroke({ width: 0.15, color: 0xa0b4e6, alpha: 0.4 }));
    const ticks = new Graphics();
    for (let i = 0; i <= 10; i++) ticks.rect(gx - 1.1, bot - (i / 10) * (bot - top) - 0.08, 0.7, 0.16);
    ticks.fill({ color: 0xc8d7ff, alpha: 0.45 });
    gRoot.addChild(ticks);
    const skillLbl = text('SKILL', 1.5, '#39ff6a');
    skillLbl.position.set(84.4, top - 3);
    gRoot.addChild(skillLbl);
    const springLbl = text('STD', 1.35, '#ffffff'); // spring tension, under the gauge
    springLbl.position.set(85, bot + 2.2);
    gRoot.addChild(springLbl);
    const band = new Graphics().rect(0, 0, 1, 1).fill({ color: 0xffffff });
    band.tint = 0x39ff6a;
    const fill = new Graphics().rect(0, 0, 1, 1).fill({ color: 0xffffff });
    gRoot.addChild(band, fill);
    structure.addChild(gRoot);
    const gGlow = sprite(T.glowSprite, emissive, { add: true });
    gGlow.tint = 0x39ff6a;
    this.gauge = { root: gRoot, band, fill, glow: gGlow, spring: springLbl, springVal: '' };

    // translucent upper ramp (the wireform bridge) with crisp rim highlights
    const ramp = new Graphics();
    for (const w of wireNormals(L)) {
      this.rampBand(ramp, w, 1.9).fill({ color: 0x9fc4ff, alpha: 0.09 });
      this.rampPath(ramp, w, -1.9).stroke({ width: 0.22, color: 0xffffff, alpha: 0.75 });
      this.rampPath(ramp, w, 1.9).stroke({ width: 0.22, color: 0xb9c8ea, alpha: 0.55 });
      this.rampPath(ramp, w, 0).stroke({ width: 0.12, color: 0xffffff, alpha: 0.35 });
      // ties every 3.4 u
      for (let next = 1.7, i = 0; i < w.length; i++) {
        const p = w[i];
        if (p.s < next || p.s > w[w.length - 1].s - 1) continue;
        next = p.s + 3.4;
        ramp.moveTo(p.x + p.nx * 2.1, p.y + p.ny * 2.1).lineTo(p.x - p.nx * 2.1, p.y - p.ny * 2.1);
      }
      ramp.stroke({ width: 0.2, color: 0xc9d4ee, alpha: 0.5 });
    }

    // flippers: shadow (bg), pearl bat + rubber ring (structure), held glow (emissive)
    for (const f of L.flippers) {
      const sh = this.bat(new Graphics(), f.length, f.radius, 0.35).fill({ color: 0x000000, alpha: 0.45 });
      bg.addChild(sh);
      const ring = this.bat(new Graphics(), f.length, f.radius, 0.05).fill({ color: 0xffffff });
      structure.addChild(ring);
      const body = this.bat(new Graphics(), f.length, f.radius, -0.32).fill({ color: 0xeef2fb });
      body.moveTo(f.radius * 0.9, -f.radius * 0.35).lineTo(f.length - 1.4, -f.radius * 0.2).stroke({ width: 0.22, color: 0xffffff, alpha: 0.9 });
      body.moveTo(f.radius * 0.9, f.radius * 0.45).lineTo(f.length - 1.4, f.radius * 0.25).stroke({ width: 0.3, color: 0x8f9ab8, alpha: 0.6 });
      body.circle(0, 0, 0.75).fill({ color: 0xc9d4ee }).circle(-0.2, -0.22, 0.28).fill({ color: 0xffffff });
      structure.addChild(body);
      // Blender-rendered bat (pearl body + tintable rubber): 824 x 160 px at 40 px/u, pivot at px (80, 80)
      const ringArt = new Sprite(Texture.EMPTY), bodyArt = new Sprite(Texture.EMPTY);
      for (const a of [ringArt, bodyArt]) { a.anchor.set(80 / 824, 0.5); a.visible = false; }
      structure.addChildAt(ringArt, structure.getChildIndex(ring) + 1);
      structure.addChildAt(bodyArt, structure.getChildIndex(body) + 1);
      const glow = sprite(T.glowSprite, emissive, { add: true });
      glow.setSize(26, 26);
      this.flippers.push({ shadow: sh, body, ring, glow, bodyArt, ringArt });
    }
    structure.addChild(ramp); // above the flippers / bumpers: it is an overhead part
    this.ramp = ramp;
    this.buildShotParts(L);

    // flasher domes
    for (const fl of FLASHERS) {
      const dome = new Graphics().circle(fl.x + SHADOW.x, fl.y + SHADOW.y, 3.7).fill({ color: 0x000000, alpha: 0.55 })
        .circle(fl.x, fl.y, 3.6).fill({ color: 0x8d9ab8 }).stroke({ width: 0.3, color: 0xf4f8ff, alpha: 0.8 })
        .circle(fl.x, fl.y, 3).fill({ color: 0x0b0d18 });
      structure.addChild(dome);
      const lit = new Graphics().circle(fl.x, fl.y, 3).fill({ color: 0xffffff }).ellipse(fl.x - 1.1, fl.y - 1.35, 0.85, 0.45).fill({ color: 0xffffff });
      lit.alpha = 0;
      emissive.addChild(lit);
      const glow = sprite(T.glowSprite, emissive, { add: true });
      glow.position.set(fl.x, fl.y);
      glow.setSize(28, 28);
      const wash = sprite(T.glowSprite, emissive, { add: true });
      wash.position.set(fl.x + (fl.side ? -14 : 14), fl.y + 26);
      wash.setSize(visualConfig.bloom.flasherWashRadius * 2, visualConfig.bloom.flasherWashRadius * 2);
      this.flashers.push({ dome, lit, glow, wash, v: 0, n: 0, t: 0 });
    }

    // ---------- emissiveLayer: neon tubes along every wall (white, tinted per zone)
    this.tubes = new Graphics();
    this.tubeCore = new Graphics();
    for (const line of L.walls) {
      this.tubes.moveTo(line[0].x, line[0].y);
      this.tubeCore.moveTo(line[0].x, line[0].y);
      for (let i = 1; i < line.length; i++) { this.tubes.lineTo(line[i].x, line[i].y); this.tubeCore.lineTo(line[i].x, line[i].y); }
      // soft halo underlay (reads as glow even with the bloom filter off) + the tube itself
      // a thin LED channel set into the rail crown: tight halo, coloured strip, white-hot core
      this.tubes.stroke({ width: 1.3, color: 0xffffff, alpha: 0.1, join: 'round', cap: 'round' });
      this.tubes.stroke({ width: 0.42, color: 0xffffff, join: 'round', cap: 'round' });
      // >= ~1.5 device px on a phone: the bloomed layer renders without MSAA, a thinner core broke into dashes
      this.tubeCore.stroke({ width: 0.2, color: 0xffffff, alpha: 0.85, join: 'round', cap: 'round' });
    }
    emissive.addChildAt(this.tubes, 0);
    emissive.addChildAt(this.tubeCore, 1);

    // pools: shockwaves + sparks (emissive), trails + balls (ball layer)
    for (let i = 0; i < P.shockwaves; i++) this.rings.push({ s: sprite(T.shockRing, emissive, { add: true, visible: false }), life: 0, max: 1, r0: 0, r1: 0, a: 0 });
    for (let i = 0; i < P.sparks; i++) this.sparks.push({ s: sprite(T.sparkParticle, emissive, { add: true, visible: false }), vx: 0, vy: 0, life: 0, max: 1, len: 1 });
    const TR = visualConfig.pixi.trail;
    for (let b = 0; b < P.trailBalls; b++) {
      const segs: Sprite[] = [];
      for (let i = 0; i < TR.max - 1; i++) segs.push(sprite(T.ribbon, ball, { add: true, visible: false }));
      this.trails.push(segs);
      this.hist.push({ id: -1, n: 0, head: 0, xs: new Float32Array(TR.max), ys: new Float32Array(TR.max), sp: new Float32Array(TR.max), fast: 0 });
    }
    for (let b = 0; b < P.trailBalls; b++) {
      const pool = sprite(T.glowSprite, this.poolLayer, { add: true, visible: false });
      const shadow = sprite(T.glowSprite, ball, { visible: false });
      shadow.tint = 0x000000;
      // dark rim right around the ball: keeps it the highest-contrast object over bloom, sparks and flashes
      const halo = sprite(T.glowSprite, ball, { visible: false });
      halo.tint = 0x000000;
      const glow = sprite(T.glowSprite, ball, { add: true, visible: false });
      const bs = sprite(T.chromeBall, ball, { visible: false });
      // rim light: a crisp cool edge, brightest toward the key light (top left), drawn at radius 1 and scaled
      const rim = new Graphics()
        .circle(0, 0, 0.97).stroke({ width: 0.07, color: 0xdff4ff, alpha: 0.45 })
        // moveTo first: without it the arc is joined to the circle's end point by a straight line across the ball
        .moveTo(Math.cos(Math.PI * 0.95) * 0.93, Math.sin(Math.PI * 0.95) * 0.93)
        .arc(0, 0, 0.93, Math.PI * 0.95, Math.PI * 1.65).stroke({ width: 0.1, color: 0xffffff, alpha: 0.95, cap: 'round' });
      rim.visible = false;
      ball.addChild(rim);
      const spec = sprite(T.glowSprite, ball, { add: true, visible: false }); // specular glint toward the key light
      this.balls.push({ shadow, ball: bs, glow, halo, pool, rim, spec });
    }

    structure.addChild(this.smokeLayer);
    this.buildDoor(L);
    this.buildOverlay(L);
    this.buildHud(L);
    onArtLoad(() => this.applyArt());
    this.applyArt();
  }

  /** Bind the current zone's surface tile + tint (zone 2: heat-sink vents, green gunmetal). */
  private applySurfaceZone(): void {
    if (!this.surface) return;
    const S = visualConfig.pixi.surface, z = Math.max(0, this.zone);
    const name = S.tiles[z] ?? S.tiles[0];
    this.surface.setTint(hex(S.tint[z] ?? '#ffffff'));
    if (name === this.surfaceTile) return;
    const img = art(name);
    if (!img) return;
    let t = this.artTex.get(name);
    if (!t) {
      t = Texture.from({ resource: img, label: `nnp.art.${name}`, autoGenerateMipmaps: true, scaleMode: 'linear' }, true);
      this.artTex.set(name, t);
    }
    this.surface.setDetail(t, S.tileUnits[z] ?? S.tileUnits[0], 90, 160);
    this.surfaceTile = name;
  }

  /** Swap in the rendered part sprites that have decoded (flipper bats, bumper caps); safe to call repeatedly. */
  private applyArt(): void {
    if (this.destroyed || !this.built) return;
    const get = (name: string): Texture | null => {
      let t = this.artTex.get(name);
      if (t) return t;
      const img = art(name);
      if (!img) return null;
      t = Texture.from({ resource: img, label: `nnp.art.${name}`, autoGenerateMipmaps: true, scaleMode: 'linear' }, true);
      this.artTex.set(name, t);
      return t;
    };
    this.flippers.forEach((f, i) => {
      const side = i === 0 ? 'left' : 'right';
      const body = get(`flipper-${side}-body`), rubber = get(`flipper-${side}-rubber`);
      if (!body || !rubber || f.bodyArt.visible) return;
      f.bodyArt.texture = body; f.ringArt.texture = rubber;
      for (const a of [f.bodyArt, f.ringArt]) { a.setSize(20.6, 4); a.visible = true; }
      f.body.visible = f.ring.visible = false;
    });
    this.applySurfaceZone();
    const wear = get('surface-wear');
    if (wear && this.surface && !this.surfaceWorn) { this.surfaceWorn = true; this.surface.setWear(wear); }
    this.applyBallArt();
    this.applyGlassArt();
    this.applyFxArt();
    this.applyHeroArt();
    this.applyBackglassArt();
    this.applyTableArt();
    const off = get('bumper-cap-unlit'), on = get('bumper-cap-lit');
    if (off && on && !this.capArt) {
      this.capArt = true; // the rendered caps carry their own printed 56K decal
      for (const b of this.bumpers) { if (b.capOff) b.capOff.texture = off; if (b.capOn) b.capOn.texture = on; }
    }
  }

  /** Swap the baked chrome sprite for the rolling chrome ball shader once its two maps have decoded. */
  private applyBallArt(): void {
    const B = visualConfig.pixi.ball;
    if (this.ballShade || !B.enabled) return;
    const envImg = art('ball-env'), scuffImg = art('ball-scuff');
    if (!envImg || !scuffImg) return;
    // no mipmaps: the reflection is fixed on screen, and an equirect seam would show through the mip selection
    const mk = (img: HTMLImageElement, name: string): Texture => {
      const t = Texture.from({ resource: img, label: `nnp.art.${name}`, autoGenerateMipmaps: false, scaleMode: 'linear' }, true);
      this.artTex.set(name, t);
      return t;
    };
    try {
      const shade = new BallShading(this.balls.length, mk(envImg, 'ball-env'), mk(scuffImg, 'ball-scuff'), B);
      this.balls.forEach((v, i) => {
        const layer = this.layers.ball;
        layer.addChildAt(shade.mesh(i), layer.getChildIndex(v.ball) + 1);
      });
      this.ballShade = shade;
    } catch (e) {
      console.warn('[nnp] chrome ball shader unavailable, keeping the sprite', e);
    }
  }

  /** Swap the flat sheen bands for the glass shader once `glass-dust` + `glass-room` have decoded. */
  private applyGlassArt(): void {
    const G = visualConfig.pixi.glass;
    if (this.glassSurf || !G.enabled) return;
    const dustImg = art('glass-dust'), roomImg = art('glass-room');
    if (!dustImg || !roomImg) return;
    const mk = (img: HTMLImageElement, name: string, mip: boolean): Texture => {
      const t = Texture.from({ resource: img, label: `nnp.art.${name}`, autoGenerateMipmaps: mip, scaleMode: 'linear' }, true);
      this.artTex.set(name, t);
      return t;
    };
    try {
      const gs = new GlassSurface(mk(dustImg, 'glass-dust', true), mk(roomImg, 'glass-room', false), this.tableSize.w, this.tableSize.h, G);
      gs.mesh.blendMode = 'add';
      this.glass.addChildAt(gs.mesh, 0);
      if (this.sheen) this.sheen.visible = false;
      this.glassSurf = gs;
    } catch (e) {
      console.warn('[nnp] glass shader unavailable, keeping the flat sheen', e);
    }
  }

  /** Swap the drawn core tower, scoop, turbine and plunger tip for the lit Blender parts once `hero-*` decode. */
  private applyHeroArt(): void {
    const H = visualConfig.pixi.hero;
    if (this.hero || !H.enabled) return;
    const cImg = art('hero-color'), mImg = art('hero-maps'), gImg = art('hero-glow');
    if (!cImg || !mImg || !gImg) return;
    const mk = (img: HTMLImageElement, name: string): Texture => {
      const t = Texture.from({ resource: img, label: `nnp.art.${name}`, autoGenerateMipmaps: true, scaleMode: 'linear' }, true);
      this.artTex.set(name, t);
      return t;
    };
    const color = mk(cImg, 'hero-color'), maps = mk(mImg, 'hero-maps'), glow = mk(gImg, 'hero-glow');
    try {
      const lp = new LitParts(color, maps, H), A = HERO_ATLAS, st = this.layers.structure;
      const after = (g: Container, part: LitPart): LitPart => { st.addChildAt(part.mesh, st.getChildIndex(g) + 1); g.visible = false; return part; };
      this.heroParts = {
        core: after(this.core.body, lp.part(A.core[0])),
        scoop: after(this.lock.body, lp.part(A.scoop)),
        turbine: after(this.lock.turbine, lp.part(A.turbine)),
        plunger: after(this.plunger.rod, lp.part(A.plunger)),
      };
      const gs = (t: Texture, w: number, h: number): Sprite => {
        const g = new Sprite(t);
        g.anchor.set(0.5);
        g.blendMode = 'add';
        g.setSize(w, h);
        this.layers.emissive.addChild(g);
        return g;
      };
      const coreFrames = A.core.map((f, i) => atlasFrame(glow, f, `nnp.hero.coreGlow${i}`));
      this.heroGlow = {
        core: gs(coreFrames[0], 14, 14),
        coreFrames,
        plunger: gs(atlasFrame(glow, A.plunger, 'nnp.hero.plungerGlow'), 10, 6),
      };
      this.hero = lp;
      this.heroStage = -1;
    } catch (e) {
      console.warn('[nnp] lit part shader unavailable, keeping the drawn parts', e);
      this.destroyHero();
    }
  }

  /** Blender-baked table: the AO map replaces the canvas-baked one (and the drawn rail / sling / core shadows), the
   *  lit rails + posts replace the drawn rails (the neon strip stays on top, in the rails' LED channel). */
  private applyTableArt(): void {
    const T = visualConfig.pixi.table;
    if (!T.enabled) return;
    const L = this.snapLayout;
    if (!this.tableAo && this.surface && L) {
      const img = art('table-ao');
      if (img) {
        const t = Texture.from({ resource: img, label: 'nnp.art.table-ao', autoGenerateMipmaps: false, scaleMode: 'linear' }, true);
        this.artTex.set('table-ao', t);
        this.surface.setAo(t);
        this.tableAo = true;
        // the bake has the rails', slings' and core's shadows: keep only what it doesn't know (wireform, lane recess)
        const ao = this.aoGfx!;
        ao.clear();
        ao.rect(L.playRight, 52, L.width - L.playRight, L.drainY - 52).fill({ color: 0x000000, alpha: 0.35 });
      }
    }
    if (this.tableParts || !this.railsGfx) return;
    const cImg = art('table-rails'), mImg = art('table-rails-maps');
    if (!cImg || !mImg) return;
    const mk = (img: HTMLImageElement, name: string): Texture => {
      const t = Texture.from({ resource: img, label: `nnp.art.${name}`, autoGenerateMipmaps: true, scaleMode: 'linear' }, true);
      this.artTex.set(name, t);
      return t;
    };
    try {
      const lp = new LitParts(mk(cImg, 'table-rails'), mk(mImg, 'table-rails-maps'), visualConfig.pixi.hero, { w: 900, h: 1600, pxPerUnit: 10 });
      const part = lp.part({ x: 0, y: 0, w: 900, h: 1600 });
      part.set(45, 80, 0);
      const st = this.layers.structure;
      st.addChildAt(part.mesh, st.getChildIndex(this.railsGfx) + 1);
      this.railsGfx.visible = false;
      this.railsMesh = part.mesh;
      this.tableParts = lp;
    } catch (e) {
      console.warn('[nnp] baked rails unavailable, keeping the drawn rails', e);
    }
  }

  /** Swap the flat header panel for the animated Blender backglass once `backglass` + `backglass-maps` decode. */
  private applyBackglassArt(): void {
    if (this.backglass || !visualConfig.pixi.backglass.enabled || !this.hudPanel) return;
    const bImg = art('backglass'), mImg = art('backglass-maps');
    if (!bImg || !mImg) return;
    const base = Texture.from({ resource: bImg, label: 'nnp.art.backglass', autoGenerateMipmaps: true, scaleMode: 'linear' }, true);
    // the data map stays exact: a blended texel would mix two lights' phases or the sky with the floor
    const maps = Texture.from({ resource: mImg, label: 'nnp.art.backglass-maps', autoGenerateMipmaps: false, scaleMode: 'nearest' }, true);
    this.artTex.set('backglass', base);
    this.artTex.set('backglass-maps', maps);
    try {
      const bg = new Backglass(base, maps, this.hudPanel.width, this.hudPanel.height);
      this.hud.addChildAt(bg.mesh, this.hud.getChildIndex(this.hudPanel));
      this.hudPanel.visible = false;
      this.backglass = bg;
    } catch (e) {
      console.warn('[nnp] backglass shader unavailable, keeping the flat panel', e);
    }
  }

  private destroyHero(): void {
    const parts = this.heroParts;
    if (parts) {
      this.core.body.visible = this.lock.body.visible = this.lock.turbine.visible = this.plunger.rod.visible = true;
    }
    if (this.heroGlow) {
      for (const t of this.heroGlow.coreFrames) t.destroy(false);
      this.heroGlow.plunger.texture.destroy(false);
      this.heroGlow.core.destroy(); this.heroGlow.plunger.destroy();
    }
    this.hero?.destroy();
    this.hero = null; this.heroParts = null; this.heroGlow = null;
  }

  /** Place the hero parts, pick the core's damage stage and light them with this frame's live lights. */
  private updateHero(s: RenderSnapshot, pal: Palette): void {
    if (this.tableParts) {
      const c = s.targets.core, tp = s.layout.plunger;
      const st = c.progress >= c.hitsPerLock ? 3 : 0, fl = 0.75 + 0.25 * Math.sin(this.time * 23) * Math.sin(this.time * 7.3);
      this.feedPartLights(this.tableParts, s, pal, st, fl, tp.restTop + s.targets.plunger.pull);
    }
    const hp = this.heroParts, hg = this.heroGlow, lp = this.hero;
    if (!hp || !hg || !lp) return;
    const L = s.layout, c = s.targets.core, pg = s.targets.plunger, pl = L.plunger;
    // breached (progress at hitsPerLock) shows the blown-open bay until the lock resets the core
    const stage = Math.max(0, Math.min(3, c.progress >= c.hitsPerLock ? 3 : c.progress));
    if (stage !== this.heroStage) {
      this.heroStage = stage;
      hp.core.frame(HERO_ATLAS.core[stage]);
      hg.core.texture = hg.coreFrames[stage];
      hg.core.setSize(14, 14);
    }
    hp.core.set(L.core.x, L.core.y, L.core.angle);
    hp.scoop.set(L.lock.x, L.lock.y, 0);
    hp.turbine.set(L.lock.x, L.lock.y, this.lock.turbine.rotation);
    const top = pl.restTop + pg.pull;
    hp.plunger.set(pl.x, top + pl.halfH, 0);
    const flicker = 0.75 + 0.25 * Math.sin(this.time * 23) * Math.sin(this.time * 7.3);
    hg.core.position.set(L.core.x, L.core.y);
    hg.core.rotation = L.core.angle;
    hg.core.visible = stage > 0;
    hg.core.tint = stage >= 3 ? mix(0xff3b1f, 0xffd07a, 0.35 + 0.35 * Math.sin(this.time * 6)) : 0xff3b5c;
    hg.core.alpha = Math.min(1, (stage >= 3 ? 0.9 : 0.45 + 0.15 * stage) * flicker + 0.6 * c.flash);
    hg.plunger.position.set(pl.x, top + pl.halfH);
    hg.plunger.tint = hex(pal.secondary);
    hg.plunger.alpha = 0.2 + 0.8 * pg.charge;

    this.feedPartLights(lp, s, pal, stage, flicker, top);
  }

  /** The live lights the Blender-lit parts (hero parts, baked rails) respond to. */
  private feedPartLights(lp: LitParts, s: RenderSnapshot, pal: Palette, stage: number, flicker: number, top: number): void {
    const L = s.layout, c = s.targets.core, lk = s.targets.lock, pg = s.targets.plunger, pl = L.plunger;
    lp.begin();
    this.flashers.forEach((fl, i) => {
      if (fl.v > 0.02) lp.add(FLASHERS[i].x, FLASHERS[i].y, 45, 1.3 * fl.v, fl.lit.tint as number, 14);
    });
    s.bumpers.forEach((b, i) => {
      const hot = this.capHot[i] ?? 0, lit = Math.max(b.flash, hot);
      lp.add(b.x, b.y, 11, 0.3 + 2.2 * lit, hot > 0.3 ? mix(hex(b.color), 0xffffff, hot * 0.6) : hex(b.color), 4);
    });
    if (c.flash > 0.05) lp.add(L.core.x, L.core.y - 2, 9, 1.2 * c.flash, 0xffffff, 6);
    if (stage >= 3) lp.add(L.core.x, L.core.y + 1, 7, 0.8 * flicker, 0xff5a2a, 2.5);
    s.slings.forEach((sl, i) => {
      const lit = Math.max(sl.flash, this.slingHot[i] ?? 0);
      if (lit > 0.05) lp.add((sl.face[0].x + sl.face[1].x) / 2, (sl.face[0].y + sl.face[1].y) / 2, 14, 1.1 * lit, hex(sl.color), 4);
    });
    if (lk.lit || lk.holding) lp.add(L.lock.x, L.lock.y, 8, 0.5 + 0.5 * this.lock.ring.alpha, this.lock.ring.tint as number, 3);
    if (pg.charge > 0.02) lp.add(pl.x, top - 1, 7, 1.2 * pg.charge, hex(pal.secondary), 2);
    // the morning sun from beyond the backglass: a broad warm key on every lit part
    const d = this.day;
    if (d.sunI > 0.01) lp.add(52, -70, 260, visualConfig.pixi.sky.parts * d.sunI, d.sun, 70);
    lp.commit();
  }

  /** Particle atlas: build the ember / smoke / arc pools and give every spark one of the rendered filaments. */
  private applyFxArt(): void {
    if (this.fxp) return;
    const img = art('fx-sheet');
    if (!img) return;
    const t = Texture.from({ resource: img, label: 'nnp.art.fx-sheet', autoGenerateMipmaps: true, scaleMode: 'linear' }, true);
    this.artTex.set('fx-sheet', t);
    const P = visualConfig.pixi.pools;
    this.fxp = new FxParticles(t, this.smokeLayer, this.layers.emissive, { embers: P.embers, smoke: P.smoke, arcs: P.arcs });
    // sparks pick one of the rendered filaments as they spawn (events())
  }

  /** Embers, smoke and arcs for one hit event (sparks / rings are handled by events()). */
  private fxBurst(s: RenderSnapshot, e: HitEvent, hard: number, pal: Palette): void {
    const xp = this.fxp, F = visualConfig.pixi.fx;
    if (!xp || !F.enabled) return;
    const low = visualConfig.lowPowerMode ? 0.5 : 1, out = Math.atan2(e.ny, e.nx), col = hex(e.color ?? '#ffffff');
    const smoke = mix(0xc4cad8, hex(pal.primary), 0.25); // light grey: it shows against the dark playfield
    const core = s.layout.core;
    switch (e.kind) {
      case 'bumper': {
        if (hard > F.emberMinHard) xp.embersAt(e.x, e.y, Math.round(F.bumperEmbers * hard * low), out, 0.9, 22, 58);
        if (hard > F.arcMinHard) { // electricity crawling along the bumper rim around the contact
          const cx = e.cx ?? e.x, cy = e.cy ?? e.y, r = 5.9, a = Math.atan2(e.y - cy, e.x - cx);
          xp.arc(cx + Math.cos(a - 0.7) * r, cy + Math.sin(a - 0.7) * r, cx + Math.cos(a + 0.7) * r, cy + Math.sin(a + 0.7) * r, mix(col, 0xffffff, 0.7), 0.14, 0.8);
        }
        break;
      }
      case 'sling':
        if (hard > F.emberMinHard) xp.embersAt(e.x, e.y, Math.round(F.slingEmbers * hard * low), out, 0.8, 18, 46);
        break;
      case 'core':
        xp.embersAt(e.x, e.y, Math.round(3 * low), out, 1.0, 10, 26);
        xp.puff(e.x, e.y, 5, smoke, 0, -2, 1.1, 0.5);
        break;
      case 'breach':
        for (let i = 0; i < 3; i++) xp.puff(core.x + (i - 1) * 3, core.y - 1 + (i % 2) * 2, 13 + i * 2, smoke, (i - 1) * 4, -4, 2.2, 1);
        xp.embersAt(core.x, core.y, Math.round(14 * low), 0, Math.PI, 14, 40);
        xp.arc(core.x - 5, core.y - 3, core.x + 5, core.y - 4, 0xff6070, 0.16, 0.7);
        xp.arc(core.x - 4, core.y + 3, core.x + 5, core.y + 2, 0xff6070, 0.13, 0.6);
        break;
      case 'lock':
        xp.puff(e.x, e.y, 9, smoke, 0, -3, 1.5, 0.75);
        xp.arc(e.x - 4, e.y, e.x + 4, e.y - 1, mix(col, 0xffffff, 0.4), 0.12, 0.6);
        break;
      case 'jackpot': case 'knock':
        xp.embersAt(e.x, e.y, Math.round(16 * low), -Math.PI / 2, Math.PI, 18, 46, e.kind === 'knock' ? 0xffffff : 0xffe27a);
        break;
      case 'skill':
        xp.embersAt(e.x, e.y, Math.round(10 * low), Math.PI / 2, Math.PI * 0.6, 14, 36, 0xffffff);
        break;
      case 'warp':
        for (let i = 0; i < 3; i++) {
          const a = (i / 3) * Math.PI * 2;
          xp.arc(e.x + Math.cos(a) * 4.5, e.y + Math.sin(a) * 4.5, e.x + Math.cos(a + 1.6) * 4.5, e.y + Math.sin(a + 1.6) * 4.5, mix(col, 0xffffff, 0.4), 0.2, 0.6);
        }
        break;
      case 'tilt':
        if (e.nx) for (const f of s.layout.flippers) { // TILT: the flipper coils cut out and smoke
          xp.puff(f.pivot.x, f.pivot.y - 1, 9, 0x8a8f99, 0, -4, 2.2, 0.8);
          xp.arc(f.pivot.x - 2.5, f.pivot.y - 1.5, f.pivot.x + 2.5, f.pivot.y - 0.5, 0x9fd8ff, 0.15, 0.6);
        }
        break;
      default:
        break;
    }
  }

  /** Flare sprites for both flasher domes (glass layer, additive), hidden until a dome strobes. */
  private buildFlares(): void {
    const ft = (this.flareTex = bakeFlares());
    for (const fl of FLASHERS) {
      const streak = sprite(this.tex.glowSprite, this.glass, { add: true, visible: false });
      const star = sprite(ft.star, this.glass, { add: true, visible: false });
      streak.position.set(fl.x, fl.y); star.position.set(fl.x, fl.y);
      const ghosts = [0, 1, 2].map(() => sprite(ft.ghost, this.glass, { add: true, visible: false }));
      this.flares.push({ star, streak, ghosts });
    }
  }

  /** Lights under the glass (dust glitters only near them) + the room reflection parallax. */
  private updateGlass(s: RenderSnapshot): void {
    const gs = this.glassSurf, G = visualConfig.pixi.glass;
    // flares: star + horizontal streak on the dome, ghosts along the line through the table centre
    this.flares.forEach((f, i) => {
      const fl = this.flashers[i], v = G.flares && !s.door.active ? fl.v : 0, c = fl.lit.tint as number;
      const on = v > 0.03;
      f.star.visible = f.streak.visible = on;
      for (const g of f.ghosts) g.visible = on;
      if (!on) return;
      const k = v * G.flare;
      f.star.tint = mix(c, 0xffffff, 0.5); f.star.alpha = k; f.star.setSize(16 + 10 * v, 16 + 10 * v);
      f.star.rotation = this.time * 0.15;
      f.streak.tint = mix(c, 0xffffff, 0.3); f.streak.alpha = 0.55 * k; f.streak.setSize(70, 1.6);
      const cx = this.tableSize.w * 0.45, cy = this.tableSize.h * 0.5, fx = FLASHERS[i].x, fy = FLASHERS[i].y;
      f.ghosts.forEach((g, j) => {
        const t = [0.7, 1.3, 1.75][j], size = [3.5, 7, 4.5][j];
        g.position.set(fx + (cx - fx) * t, fy + (cy - fy) * t);
        g.setSize(size, size);
        g.tint = j === 1 ? mix(c, 0xffffff, 0.2) : c;
        g.alpha = [0.18, 0.1, 0.14][j] * k;
      });
    });
    if (!gs) return;
    if (!G.enabled) { gs.mesh.visible = false; if (this.sheen) this.sheen.visible = true; return; }
    gs.mesh.visible = true;
    if (this.sheen) this.sheen.visible = false;
    gs.begin();
    if (!s.door.active) { // door: the main table's lights are not under this glass view
      this.flashers.forEach((fl, i) => { if (fl.v > 0.02) gs.add(FLASHERS[i].x, FLASHERS[i].y + 6, 28, 1.3 * fl.v, fl.lit.tint as number); });
      s.bumpers.forEach((b, i) => {
        const hot = this.capHot[i] ?? 0, lit = Math.max(b.flash, hot);
        gs.add(b.x, b.y, 11, 0.12 + 1.0 * lit, hot > 0.3 ? mix(hex(b.color), 0xffffff, hot * 0.6) : hex(b.color));
      });
      s.slings.forEach((sl, i) => {
        const lit = Math.max(sl.flash, this.slingHot[i] ?? 0);
        if (lit > 0.05) gs.add((sl.face[0].x + sl.face[1].x) / 2, (sl.face[0].y + sl.face[1].y) / 2, 9, 0.8 * lit, hex(sl.color));
      });
      const c = s.targets.core;
      if (c.flash > 0.05) gs.add(s.layout.core.x, s.layout.core.y, 10, c.flash, 0xffffff);
      for (const v of this.lamps.values()) for (const p of v.parts) if (p.lv > 0.6) gs.add(p.x, p.y, 4.5, G.lampGain * p.lv, p.on.tint as number);
    }
    gs.setTuning(G);
    gs.commit(this.glassPar.x, this.glassPar.y);
  }

  /** Big-hit colour grade: decays, and is attached to the stage only while visible. */
  private updateGrade(): void {
    const HG = visualConfig.pixi.hitGrade;
    this.gradeK *= Math.exp(-this.dt * HG.decay);
    if (this.gradeK < 0.01) this.gradeK = 0;
    const want = this.gradeK > 0 && HG.enabled && !this.reducedMotion;
    if (want) {
      if (!this.grade) { this.grade = new HitGrade(); this.gradeOn = [this.grade]; }
      const res = this.app.renderer.resolution;
      this.grade.set(this.gradeK, HG.aberration * this.cabinet.scale.x * res / 6, HG.saturation, HG.exposure, HG.lift, this.gradeTint);
    }
    const st = this.app.stage, has = st.filters != null && (st.filters as readonly unknown[]).length > 0;
    if (want !== has) st.filters = want ? this.gradeOn : null;
  }

  private kickGrade(peak: number, tint: number): void {
    if (peak >= this.gradeK) this.gradeTint = tint;
    this.gradeK = Math.max(this.gradeK, peak);
  }

  /** The BBS DOOR GAME table: an ANSI-style dark board with neon walls, mini bumpers, B-B-S, the SYSOP hole, the clock. */
  private buildDoor(L: TableStaticLayout): void {
    const D = L.door, T = this.tex, { bg, structure, emissive } = this.layers;
    const vw = L.width / D.view, vh = (L.height + 0.5) / D.view; // the world area the door camera shows
    const lx = (x: number): number => D.x0 + x, ly = (y: number): number => D.y0 + y;
    const back = new Graphics().rect(D.x0 - 3, D.y0 - 3, vw + 6, vh + 6).fill({ color: 0x0a0d22 });
    for (let x = 0; x <= D.w; x += 2.5) back.rect(lx(x), D.y0, 0.06, vh).fill({ color: 0x19f0ff, alpha: 0.06 });
    for (let y = 0; y <= vh; y += 2.5) back.rect(D.x0, ly(y), D.w, 0.06).fill({ color: 0x19f0ff, alpha: 0.06 });
    back.rect(lx(D.w), D.y0 - 3, vw - D.w + 3, vh + 6).fill({ color: 0x05060f }); // clock column
    back.rect(lx(D.w), D.y0, 0.25, vh).fill({ color: 0x19f0ff, alpha: 0.5 });
    const title = text('THE BACK ROOM BBS', 2.1, '#5ff8ff'); title.alpha = 0.35; title.position.set(lx(25), ly(74));
    const sub = text('DOOR GAME v1.0  (C)1998', 1.3, '#ff2bd6'); sub.alpha = 0.4; sub.position.set(lx(25), ly(77.5));
    const bgPart = new Container();
    bgPart.addChild(back, title, sub);
    bg.addChildAt(bgPart, 1); // above the main playfield sprite, under the light pools (the ball still lights the board)

    const st = new Container();
    const walls = new Graphics().poly(D.walls.flatMap((p) => [p.x, p.y]), false).stroke({ width: 1.3, color: 0x3a4266, join: 'round', cap: 'round' })
      .poly(D.walls.flatMap((p) => [p.x, p.y]), false).stroke({ width: 0.3, color: 0x9fb0e0, join: 'round', cap: 'round' });
    st.addChild(walls);
    const caps: Graphics[] = [], rings: Graphics[] = [];
    for (const b of D.bumpers) {
      const cap = new Graphics().circle(0, 0, b.r).fill({ color: 0x141a36 }).circle(0, 0, b.r * 0.55).fill({ color: 0xffffff });
      cap.position.set(b.x, b.y);
      const ring = new Graphics().circle(0, 0, b.r - 0.3).stroke({ width: 0.6, color: 0xffffff });
      ring.position.set(b.x, b.y);
      st.addChild(cap, ring);
      caps.push(cap); rings.push(ring);
    }
    const plates: Graphics[] = [];
    for (const g of D.targets) {
      const plate = new Graphics().roundRect(-g.r - 0.4, -g.r - 0.4, (g.r + 0.4) * 2, (g.r + 0.4) * 2, 0.6).fill({ color: 0xffffff });
      plate.position.set(g.x, g.y);
      const letter = text(g.letter, 2.4, '#05060c'); letter.position.set(g.x, g.y + 0.1);
      st.addChild(plate, letter);
      plates.push(plate);
    }
    const hole = new Graphics().circle(0, 0, D.hole.r).fill({ color: 0x000000 }).circle(0, 0, D.hole.r).stroke({ width: 0.45, color: 0xffffff });
    hole.position.set(D.hole.x, D.hole.y);
    const holeLabel = text('SYSOP', 1.4, '#ffe95c'); holeLabel.position.set(D.hole.x, D.hole.y + D.hole.r + 1.6);
    st.addChild(hole, holeLabel);
    const flippers: Graphics[] = [];
    for (const f of D.flippers) {
      const fg = this.bat(new Graphics(), f.length, f.radius, 0.05).fill({ color: 0x19f0ff });
      this.bat(fg, f.length, f.radius, -0.25).fill({ color: 0xeef2fb });
      fg.circle(0, 0, 0.55).fill({ color: 0xc9d4ee });
      fg.position.set(f.pivot.x, f.pivot.y);
      st.addChild(fg);
      flippers.push(fg);
    }
    // the clock: a bar in the right-hand column
    const cx = lx(D.w) + (vw - D.w) / 2;
    const rail = new Graphics().roundRect(cx - 1.6, ly(8), 3.2, 84, 0.8).fill({ color: 0x0b0e1e }).stroke({ width: 0.25, color: 0x3a4266 });
    const tl = text('TIME', 1.3, '#8f9ac4'); tl.position.set(cx, ly(5));
    const secs = text('', 2, '#ffffff'); secs.position.set(cx, ly(95));
    st.addChild(rail, tl, secs);
    structure.addChild(st);

    const em = new Container();
    const tubes = new Graphics().poly(D.walls.flatMap((p) => [p.x, p.y]), false).stroke({ width: 1.8, color: 0x19f0ff, alpha: 0.12, join: 'round', cap: 'round' })
      .poly(D.walls.flatMap((p) => [p.x, p.y]), false).stroke({ width: 0.5, color: 0x19f0ff, join: 'round', cap: 'round' });
    em.addChild(tubes);
    const glows = D.bumpers.map((b) => { const g = sprite(T.glowSprite, em, { add: true }); g.position.set(b.x, b.y); g.setSize(b.r * 4.5, b.r * 4.5); g.tint = 0x19f0ff; return g; });
    const tglows = D.targets.map((g) => { const sp = sprite(T.glowSprite, em, { add: true }); sp.position.set(g.x, g.y); sp.setSize(g.r * 6, g.r * 6); sp.tint = 0xffe95c; return sp; });
    const holeGlow = sprite(T.glowSprite, em, { add: true }); holeGlow.position.set(D.hole.x, D.hole.y); holeGlow.setSize(D.hole.r * 7, D.hole.r * 7); holeGlow.tint = 0xffe95c;
    const fill = new Graphics().rect(-1.1, -83, 2.2, 83).fill({ color: 0xffffff });
    fill.position.set(cx, ly(91.5));
    em.addChild(fill);
    emissive.addChild(em);
    const parts = [bgPart, st, em];
    for (const c of parts) c.visible = false;
    this.door = { parts, flippers, rings, caps, glows, plates, tglows, hole, holeGlow, holeLabel, fill, secs, secsVal: '', shown: false };
  }

  private updateDoor(s: RenderSnapshot): void {
    const d = this.door, ds = s.door;
    if (ds.active !== d.shown) { d.shown = ds.active; for (const c of d.parts) c.visible = ds.active; }
    if (!ds.active) return;
    d.flippers.forEach((g, i) => { g.rotation = ds.flipperAngles[i]; });
    for (let i = 0; i < d.caps.length; i++) {
      const f = ds.bumperFlash[i] ?? 0, c = ds.bumperCoil[i] ?? 0;
      d.caps[i].tint = mix(0x19f0ff, 0xffffff, f);
      d.rings[i].scale.set(1 - 0.1 * c);
      d.rings[i].tint = mix(0x19f0ff, 0xffffff, f);
      d.glows[i].alpha = 0.22 + 0.7 * f;
    }
    for (let i = 0; i < d.plates.length; i++) {
      const lit = ds.targets[i], f = ds.targetFlash[i] ?? 0;
      d.plates[i].tint = mix(lit ? 0xffe95c : 0x4a5378, 0xffffff, f);
      d.tglows[i].alpha = (lit ? 0.45 : 0) + 0.6 * f;
    }
    const blink = ds.jackpotLit && Math.floor(this.time * 6) % 2 === 0;
    d.hole.tint = ds.jackpotLit ? (blink ? 0xffffff : 0xffe95c) : 0x4a5378;
    d.holeGlow.alpha = Math.max(ds.jackpotLit ? (blink ? 0.9 : 0.5) : 0, ds.holeFlash * 1.2);
    d.holeLabel.alpha = ds.jackpotLit ? 1 : 0.45;
    const frac = Math.max(0, Math.min(1, ds.timeLeft / s.layout.door.time));
    d.fill.scale.y = frac;
    d.fill.tint = frac > 0.4 ? 0x5ff8ff : frac > 0.2 ? 0xffb400 : 0xff3b30;
    const sv = `${Math.ceil(ds.timeLeft)}`;
    if (sv !== d.secsVal) { d.secsVal = sv; d.secs.text = sv; }
  }

  /** The apron status bar: sunken Win95 cells on gunmetal, with the face window raised between the flipper tips. */
  private buildApron(parent: Container): void {
    const A = visualConfig.apron, b = A.bar, f = A.face;
    const root = new Container();
    parent.addChild(root);
    const sunk = (g: Graphics, x: number, y: number, w: number, h: number, fill: number): Graphics =>
      g.rect(x, y, w, h).fill({ color: fill })
        .moveTo(x, y + h).lineTo(x, y).lineTo(x + w, y).stroke({ width: 0.22, color: 0x05060c })
        .moveTo(x + w, y).lineTo(x + w, y + h).lineTo(x, y + h).stroke({ width: 0.22, color: 0x7d86a8 });
    const bar = new Graphics()
      .roundRect(b.x, b.y, b.w, b.h, 0.8).fill({ color: 0x2a3150 })
      .roundRect(b.x, b.y, b.w, b.h, 0.8).stroke({ width: 0.3, color: 0x8c96c0, alpha: 0.9 })
      .moveTo(b.x + 0.8, b.y + 0.35).lineTo(b.x + b.w - 0.8, b.y + 0.35).stroke({ width: 0.25, color: 0xc8d0f0, alpha: 0.5 });
    const cy = b.y + 0.7, ch = b.h - 1.3;
    sunk(bar, 3, cy, 10.5, ch, 0x0b0d18); // BALL
    sunk(bar, 14.5, cy, 9.5, ch, 0x0b0d18); // MULT
    sunk(bar, 25, cy, 8.6, ch, 0x0b0d18); // TAG
    sunk(bar, 46.4, cy, 14.6, ch, 0x0b0d18); // KEYS
    sunk(bar, 62, cy, 15, ch, 0x0b0d18); // TILT
    root.addChild(bar);
    const lbl = (s: string, x: number): void => { const t = text(s, 1.15, '#8f9ac4'); t.position.set(x, b.y + 1.55); root.addChild(t); };
    lbl('BALL', 8.25); lbl('MULT', 19.25); lbl('P1', 29.3); lbl('ROOT KEYS', 53.7); lbl('TILT', 69.5);
    const balls = text('3', 3.6, A.ballColor); balls.position.set(8.25, b.y + 4.25); root.addChild(balls);
    const mult = text('x1', 2.8, '#ffe95c'); mult.position.set(19.25, b.y + 4.25); root.addChild(mult);
    const tag = text('', 2.4, '#ffffff'); tag.position.set(29.3, b.y + 4.25); root.addChild(tag);
    const keys: Graphics[] = [];
    'LCM'.split('').forEach((k, i) => {
      const x = 48.4 + i * 4.3;
      const g = new Graphics().roundRect(x, b.y + 2.4, 3, 3.1, 0.35).fill({ color: 0xffffff })
        .rect(x + 0.5, b.y + 2.85, 2, 0.5).fill({ color: 0x000000, alpha: 0.35 });
      root.addChild(g);
      keys.push(g);
      const t = text(k, 1.5, '#05060c'); t.position.set(x + 1.5, b.y + 4.35); root.addChild(t);
    });
    const tilt: Graphics[] = [];
    for (let i = 0; i < 6; i++) {
      const g = new Graphics().rect(63.4 + i * 2.2, b.y + 2.5, 1.6, 2.9).fill({ color: 0xffffff });
      root.addChild(g);
      tilt.push(g);
    }
    // face window: a raised bevel in the player's colour, the face scaled up pixel-perfect
    const frame = new Graphics();
    const glow = sprite(this.tex.glowSprite, root, { add: true });
    glow.position.set(f.x + f.w / 2, f.y + f.h / 2);
    glow.setSize(f.w * 2.4, f.h * 1.9);
    glow.alpha = 0.35;
    root.addChild(frame);
    const face = new Sprite(this.faceTex);
    const k = Math.min((f.w - 1) / FACE_W, (f.h - 1) / FACE_H);
    face.scale.set(k);
    face.position.set(f.x + (f.w - FACE_W * k) / 2, f.y + f.h - 0.5 - FACE_H * k);
    face.roundPixels = true;
    root.addChild(face);
    const noSignal = text('NO\nCARRIER', 1.3, '#5f6a90');
    noSignal.position.set(f.x + f.w / 2, f.y + f.h / 2);
    root.addChild(noSignal);
    const dual = new Graphics(); // DUAL LINK meter round the face window, redrawn when its key changes
    root.addChild(dual);
    this.apron = { face, frame, glow, noSignal, key: '-', balls, ballsVal: '', mult, multVal: '', tag, tagVal: '', keys, tilt, dual, dualKey: '', dualPts: [] };
    this.drawFaceFrame('#5f6a90');
  }

  private drawFaceFrame(color: string): void {
    const f = visualConfig.apron.face, c = hex(color);
    this.apron.frame.clear()
      .roundRect(f.x - 0.35, f.y - 0.35, f.w + 0.7, f.h + 0.7, 0.9).fill({ color: 0x1a1f36 })
      .roundRect(f.x, f.y, f.w, f.h, 0.6).fill({ color: 0x070912 })
      .roundRect(f.x - 0.35, f.y - 0.35, f.w + 0.7, f.h + 0.7, 0.9).stroke({ width: 0.35, color: c })
      .moveTo(f.x + 0.3, f.y + f.h).lineTo(f.x + 0.3, f.y + 0.3).lineTo(f.x + f.w - 0.3, f.y + 0.3)
      .stroke({ width: 0.2, color: 0xffffff, alpha: 0.35 });
  }

  /** Apron: repaint the face only when its state changes; numbers only when they change. */
  private updateApron(s: RenderSnapshot, pal: Palette): void {
    const a = this.apron, fb = s.feedback;
    const key = faceKey(s.face);
    if (key !== a.key) {
      a.key = key;
      a.face.visible = !!s.face;
      a.noSignal.visible = !s.face;
      if (s.face && this.faceImg) {
        paintFace(this.faceImg.data, s.face);
        this.faceCanvas.getContext('2d')!.putImageData(this.faceImg, 0, 0);
        this.faceTex.source.update();
      }
      this.drawFaceFrame(s.face?.color ?? '#5f6a90');
      a.glow.tint = hex(s.face?.expr === 'god' ? '#ffe95c' : s.face?.expr === 'dead' ? '#ff2a2a' : s.face?.color ?? pal.primary);
    }
    a.glow.alpha = s.face ? 0.28 + (s.face.expr === 'grin' || s.face.expr === 'god' ? 0.25 : 0) : 0.1;
    const bv = String(Math.max(0, fb.ballsLeft));
    if (bv !== a.ballsVal) { a.ballsVal = bv; a.balls.text = bv; }
    const mv = `x${fb.multiplier}`;
    if (mv !== a.multVal) { a.multVal = mv; a.mult.text = mv; }
    const tv = s.dmd.player?.tag ?? '---';
    if (tv !== a.tagVal) { a.tagVal = tv; a.tag.text = tv; a.tag.tint = hex(s.dmd.player?.color ?? '#ffffff'); }
    const k = fb.root.keys, have = [k.lock, k.core, k.mainframe];
    a.keys.forEach((g, i) => { g.tint = have[i] ? 0xffe95c : 0x3a4060; });
    const lit = Math.min(6, Math.round(fb.tiltLevel * 6));
    a.tilt.forEach((g, i) => { g.tint = i < lit ? (fb.tilted || i >= 4 ? 0xff3b30 : 0xffb400) : 0x2a3150; });
    // DUAL LINK meter: only in a game (not in the menu / door), redrawn when the rounded progress or colour changes
    const d = fb.dual, show = s.phase !== 'menu' && !s.door.active && (d.active || d.progress > 0);
    const dc = dualColor(d.active, d.timeLeft, this.time);
    const dk = show ? `${Math.round(d.progress * 240)}|${dc.color}` : '';
    if (dk !== a.dualKey) {
      a.dualKey = dk;
      a.dual.clear();
      if (show) {
        const f = visualConfig.apron.face, m = 0.85;
        const n = perimeter(f.x - m, f.y - m, f.w + 2 * m, f.h + m, d.progress, a.dualPts);
        a.dual.moveTo(a.dualPts[0], a.dualPts[1]);
        for (let i = 1; i < n; i++) a.dual.lineTo(a.dualPts[i * 2], a.dualPts[i * 2 + 1]);
        a.dual.stroke({ width: 0.55, color: hex(dc.color), cap: 'round', join: 'round' });
      }
    }
    a.dual.alpha = dc.alpha;
  }

  /** The ramp mouth's recess (bg), drop targets, spinner, kickback plate and outlane posts. */
  private buildShotParts(L: TableStaticLayout): void {
    const { bg, structure, emissive } = this.layers;
    const T = this.tex;
    // the ramp's mouth: a dark recess between its guide walls (the walls themselves are rails)
    const m = L.walls.find((w) => w.length === 4 && Math.abs(w[0].x - L.rampMouth.x) < 6 && w[0].y > 70);
    if (m) bg.addChild(new Graphics().poly(m.flatMap((p) => [p.x, p.y])).fill({ color: 0x000000, alpha: 0.55 }));
    const drops = L.drops.map((d) => {
      const slot = new Graphics().rect(-d.halfLen, -0.3, d.halfLen * 2, 0.6).fill({ color: 0x05060c });
      slot.position.set(d.x, d.y); slot.rotation = d.angle;
      bg.addChild(slot);
      const face = new Container();
      face.addChild(new Graphics().rect(-d.halfLen + 0.3, -d.halfThick + 0.5, d.halfLen * 2, d.halfThick * 2).fill({ color: 0x000000, alpha: 0.45 }),
        new Graphics().rect(-d.halfLen, -d.halfThick, d.halfLen * 2, d.halfThick * 2).fill({ color: 0xffe95c })
          .rect(-d.halfLen, -d.halfThick, d.halfLen * 2, 0.25).fill({ color: 0xffffff, alpha: 0.6 }));
      face.position.set(d.x, d.y); face.rotation = d.angle;
      structure.addChild(face);
      const glow = sprite(T.glowSprite, emissive, { add: true, visible: false });
      glow.position.set(d.x, d.y); glow.setSize(12, 12); glow.tint = 0xffe95c;
      return { face, glow };
    });
    const sp = L.spinner;
    structure.addChild(new Graphics().moveTo(sp.x - sp.halfW - 0.4, sp.y).lineTo(sp.x + sp.halfW + 0.4, sp.y).stroke({ width: 0.25, color: 0x9aa6c8 }));
    const spinner = new Graphics().rect(-sp.halfW, -0.9, sp.halfW * 2, 1.8).fill({ color: 0xffffff }).stroke({ width: 0.15, color: 0x04050b });
    spinner.position.set(sp.x, sp.y);
    structure.addChild(spinner);
    const spinGlow = sprite(T.glowSprite, emissive, { add: true, visible: false });
    spinGlow.position.set(sp.x, sp.y); spinGlow.setSize(12, 12);
    const k = L.kickback;
    const kick = new Graphics().rect(-1.6, 0, 3.2, 1.2).fill({ color: 0x2a3050 }).rect(-1.4, -0.6, 2.8, 0.6).fill({ color: 0xc9d2ee });
    kick.position.set(k.x, k.y + 6);
    structure.addChild(kick);
    const kickGlow = sprite(T.glowSprite, emissive, { add: true, visible: false });
    kickGlow.position.set(k.x, k.y + 4); kickGlow.setSize(10, 14);
    const posts = new Graphics();
    for (const p of L.posts) {
      posts.circle(p.x + 0.3, p.y + 0.5, p.r + 0.3).fill({ color: 0x05060c, alpha: 0.8 })
        .circle(p.x, p.y, p.r).fill({ color: 0xc9d2ee }).circle(p.x - 0.3, p.y - 0.3, p.r * 0.35).fill({ color: 0xffffff });
    }
    structure.addChild(posts);
    this.shotParts = { drops, spinner, spinGlow, kick, kickGlow, posts };
  }

  private updateShotParts(s: RenderSnapshot, pal: Palette): void {
    const sp = this.shotParts;
    if (!sp) return;
    const t = s.targets, main = !s.door?.active;
    sp.drops.forEach((d, i) => {
      d.face.visible = main && !t.drops.down[i];
      const f = t.drops.flash[i] ?? 0;
      d.glow.visible = main && f > 0.01;
      d.glow.alpha = 0.7 * f;
    });
    const w = Math.abs(Math.cos(t.spinner.angle));
    sp.spinner.visible = sp.posts.visible = main;
    sp.spinner.scale.y = Math.max(0.08, w);
    sp.spinner.tint = w > 0.5 ? 0xc9d2ee : 0x5a6488;
    const spin = Math.min(1, Math.abs(t.spinner.speed) / 120);
    sp.spinGlow.visible = main && spin > 0.03;
    sp.spinGlow.tint = hex(pal.secondary);
    sp.spinGlow.alpha = 0.5 * spin;
    sp.kick.visible = main;
    sp.kick.position.y = s.layout.kickback.y + 6 - 2 * t.kickback.flash;
    sp.kickGlow.visible = main && t.kickback.flash > 0.01;
    sp.kickGlow.tint = hex(pal.accent);
    sp.kickGlow.alpha = t.kickback.flash;
  }

  /** Flipper bat in local space (pivot at the origin, pointing +x), tapering to 0.6 r at the tip like the collider. */
  private bat(g: Graphics, len: number, r: number, grow: number): Graphics {
    const tipR = r * 0.6, tip = len - tipR;
    return g.moveTo(0, -r - grow).lineTo(tip, -tipR - grow).arc(tip, 0, tipR + grow, -Math.PI / 2, Math.PI / 2)
      .lineTo(0, r + grow).arc(0, 0, r + grow, Math.PI / 2, -Math.PI / 2).closePath();
  }

  /** A wireform rail at offset `off` from its centre line; `shadowK` > 0 drops it as the shadow (offset SHADOW x z x k). */
  private rampPath(g: Graphics, w: readonly WireN[], off: number, shadowK = 0): Graphics {
    w.forEach((p, i) => {
      const x = p.x + p.nx * off + SHADOW.x * p.z * shadowK, y = p.y + p.ny * off + SHADOW.y * p.z * shadowK;
      if (i) g.lineTo(x, y); else g.moveTo(x, y);
    });
    return g;
  }

  private rampBand(g: Graphics, w: readonly WireN[], half: number): Graphics {
    const pts: number[] = [];
    for (const p of w) pts.push(p.x + p.nx * half, p.y + p.ny * half);
    for (let i = w.length - 1; i >= 0; i--) pts.push(w[i].x - w[i].nx * half, w[i].y - w[i].ny * half);
    return g.poly(pts);
  }

  private buildOverlay(L: TableStaticLayout): void {
    const T = this.tex;
    const g = this.glass;
    // diagonal glass sheen: two faint bands
    const sheen = new Graphics()
      .poly([-10, 30, 10, 30, 60, L.height, 40, L.height]).fill({ color: 0xffffff, alpha: 0.03 })
      .poly([18, 0, 24, 0, 84, 120, 78, 120]).fill({ color: 0xffffff, alpha: 0.022 });
    g.addChild(sheen);
    this.sheen = sheen;
    this.tableSize.w = L.width; this.tableSize.h = L.height;
    this.vignette = sprite(T.vignette, g, { anchor: 0 });
    this.vignette.setSize(L.width, L.height);
    this.vignette.alpha = 0.75 * visualConfig.lighting.vignette;
    this.danger = new Graphics().rect(0, 0, L.width, L.height).fill({ color: 0xff1e3c });
    this.danger.alpha = 0;
    g.addChild(this.danger);
    this.buildFlares(); // above the vignette: the domes sit in its darkest corners
    // touch zone glow
    const mk = (x: number, w: number, h: number): Sprite => { const s = sprite(T.glowSprite, g, { add: true }); s.position.set(x, 130); s.setSize(w, h); s.alpha = 0; return s; };
    this.touch = { l: mk(0, 30, 70), r: mk(80, 30, 70), p: mk(85, 14, 30), gl: 0, gr: 0, gp: 0 };
    this.touch.p.position.set(85, 145);
    // score popups (pool)
    for (let i = 0; i < visualConfig.pixi.pools.popups; i++) {
      const p = text('', 3.0);
      p.style.stroke = { color: 0x000000, width: 0.55 * TEXT_SS, join: 'round' }; // dark outline: readable over neon, never a bright blob
      p.visible = false; this.popLayer.addChild(p); this.popups.push(p);
    }
    // launch hint pill
    const hRoot = new Container();
    const pill = new Graphics().roundRect(23, 117.4 - 2.6, 34, 3.4 * 2 + 1.8, 1.6).fill({ color: 0x04050c, alpha: 0.78 })
      .stroke({ width: 0.2, color: 0xffe95c, alpha: 0.45 });
    const l1 = text('', 2.3, '#ffffff'); l1.position.set(40, 117.4);
    const l2 = text('', 2.3, '#ffe95c'); l2.position.set(40, 120.8);
    hRoot.addChild(pill, l1, l2);
    hRoot.alpha = 0;
    g.addChild(hRoot);
    this.hint = { root: hRoot, pill, l1, l2, a: 0, wait: 0, text: '' };
    // warp tunnel
    const wRoot = new Container();
    const dark = new Graphics().rect(-5, -30, L.width + 10, L.height + 35).fill({ color: 0x000000 });
    wRoot.addChild(dark);
    const rings: Sprite[] = [];
    for (let i = 0; i < 9; i++) { const r = sprite(T.shockRing, wRoot, { add: true }); r.position.set(40, 70); rings.push(r); }
    const flash = new Graphics().rect(-5, -30, L.width + 10, L.height + 35).fill({ color: 0xffffff });
    wRoot.addChild(flash);
    const label = text('', 2.6, '#ffffff');
    label.position.set(40, 70);
    wRoot.addChild(label);
    wRoot.visible = false;
    g.addChild(wRoot);
    this.warp = { root: wRoot, dark, rings, flash, label, labelText: '' };
  }

  private buildHud(L: TableStaticLayout): void {
    const h = this.hud;
    const HDR = L.header;
    // backglass panel (header coordinates; the hud container is counter-transformed into canvas space)
    const panel = new Graphics().rect(0, 0, L.width, HDR).fill({ color: 0x0c0f24 });
    for (let x = 0; x < L.width; x += 6) panel.rect(x, 0, 0.3, HDR).fill({ color: 0xffffff, alpha: 0.025 });
    h.addChild(panel);
    this.hudPanel = panel;
    h.addChild(new Graphics().rect(0, HDR - 0.9, L.width, 0.9).fill({ color: 0x02030a }));
    const trim = new Graphics().moveTo(0, HDR - 1.05).lineTo(L.width, HDR - 1.05).stroke({ width: 0.35, color: 0xffffff });
    h.addChild(trim);
    (h as Container & { trim?: Graphics }).trim = trim;
    const bevel = (g: Graphics, x: number, y: number, w: number, hh: number, fill: number, raised: boolean, alpha = 1): Graphics => {
      const lt = raised ? 0xffffff : 0x404040, dk = raised ? 0x404040 : 0xffffff;
      return g.rect(x, y, w, hh).fill({ color: fill, alpha })
        .moveTo(x, y + hh).lineTo(x, y).lineTo(x + w, y).stroke({ width: 0.3, color: lt })
        .moveTo(x + w, y).lineTo(x + w, y + hh).lineTo(x, y + hh).stroke({ width: 0.3, color: dk });
    };
    // NET-LINK.EXE score window
    const x = 2, y = 2, w = 75, hh = 12.5;
    const bx = x + 0.9, by = y + 3.6, bw = w - 1.8, bh = hh - 4.5;
    // the grey window is only a frame around the score box: the box itself is smoked glass over the backglass
    const win = bevel(new Graphics(), x, y, w, hh, 0xc0c0c0, true, 0);
    const grey = { color: 0xc0c0c0 };
    win.rect(x, y, w, by - y).fill(grey).rect(x, by + bh, w, y + hh - by - bh).fill(grey)
      .rect(x, by, bx - x, bh).fill(grey).rect(bx + bw, by, x + w - bx - bw, bh).fill(grey);
    bevel(win, x, y, w, hh, 0xc0c0c0, true, 0); // the bevel lines again, over the grey
    win.rect(x + 0.5, y + 0.5, w - 1, 2.8).fill({ color: 0x0a3a9a });
    bevel(win, bx, by, bw, bh, 0x04070a, false, 0.8);
    h.addChild(win);
    const title = text('NET-LINK.EXE', 1.9, '#ffffff', 0); title.position.set(x + 1.4, y + 1.95); h.addChild(title);
    this.hudPlayer = text('', 1.6, '#ffffff', 0); this.hudPlayer.position.set(x + 17.5, y + 1.95); h.addChild(this.hudPlayer);
    this.hudZone = text('', 1.6, '#bfe4ff', 1); this.hudZone.position.set(x + w - 1.4, y + 1.95); h.addChild(this.hudZone);
    const dim = visualConfig.palette.dim;
    const lbl = (s: string, lx: number, ax = 0): Text => { const t = text(s, 1.5, '#ffffff', ax); t.tint = hex(dim); t.position.set(lx, by + 1.9); h.addChild(t); return t; };
    lbl('SCORE', 4.6);
    lbl('BALL', 31.5);
    const mem = lbl('MEM', 43);
    const tilt = lbl('TILT', 54.5);
    lbl('MULT', bx + bw - 1.2, 1);
    this.hudLabels = { mem, tilt };
    this.hudScore = text('00000000', 5, '#ffffff', 0); this.hudScore.position.set(4.4, by + 5.3); h.addChild(this.hudScore);
    this.hudMult = text('x1', 4.2, '#ffffff', 1); this.hudMult.position.set(bx + bw - 1.2, by + 5.3); h.addChild(this.hudMult);
    for (let i = 0; i < 3; i++) { const g = new Graphics().circle(32.4 + i * 3, by + 5.5, 1.05).fill({ color: 0xffffff }); h.addChild(g); this.hudPips.push(g); }
    for (let i = 0; i < 3; i++) { const g = new Graphics().rect(43.2 + i * 3, by + 4.6, 2.2, 1.9).fill({ color: 0xffffff }); h.addChild(g); this.hudMem.push(g); }
    for (let i = 0; i < 8; i++) { const g = new Graphics().rect(54.5 + i * 1.45, by + 4.2, 1.1, 2.4).fill({ color: 0xffffff }); h.addChild(g); this.hudTilt.push(g); }
    // status LEDs + pause button (a smoked plate keeps the lamps readable over the backglass)
    h.addChild(new Graphics().roundRect(78.7, 9.5, 10.6, 5.8, 0.8).fill({ color: 0x03040a, alpha: 0.85 }).stroke({ width: 0.2, color: 0x8090c0, alpha: 0.35 }));
    for (const [label, yy] of [['LINK', 11], ['SAVE', 13.9]] as const) {
      const dot = new Graphics().circle(80.2, yy, 0.8).fill({ color: 0xffffff });
      const t = text(label, 1.6, '#ffffff', 0); t.position.set(81.9, yy + 0.1);
      h.addChild(dot, t);
      this.hudLeds.push({ dot, label: t });
    }
    const pb = L.pauseButton;
    h.addChild(bevel(new Graphics(), pb.x, pb.y, pb.w, pb.h, 0xc0c0c0, true));
    const pt = text('[||]', 3, '#101018'); pt.position.set(pb.x + pb.w / 2, pb.y + pb.h / 2 + 0.1); h.addChild(pt);
    if (visualConfig.pixi.showFps) {
      const t = text('', 1.2, '#9fb0d8', 1);
      t.position.set(88.6, 26.1);
      h.addChild(t);
      this.fps.text = t;
    }
    // DMD: bezel + a small canvas texture redrawn only when its content changes
    h.addChild(bevel(new Graphics(), DMD_BOX.x, DMD_BOX.y, DMD_BOX.w, DMD_BOX.h, 0x07090f, false, 0.62));
    this.buildReplayUi(L);
    const dmd = new Sprite(this.dmdTex);
    dmd.position.set(DMD_BOX.x + (DMD_BOX.w - DMD_COLS * DMD_PITCH) / 2, DMD_BOX.y + (DMD_BOX.h - DMD_ROWS * DMD_PITCH) / 2);
    dmd.setSize(DMD_COLS * DMD_PITCH, DMD_ROWS * DMD_PITCH);
    h.addChild(dmd);
  }

  private buildReplayUi(L: TableStaticLayout): void {
    const HDR = L.header, root = new Container();
    root.visible = false;
    const fade = new Graphics().rect(0, HDR, L.width, L.height).fill({ color: 0x000000 });
    const track = new Graphics().rect(0, 0, L.width, 1.4).fill({ color: 0xffffff, alpha: 0.06 })
      .rect(0, 0.5, L.width, 0.25).fill({ color: 0xffffff, alpha: 0.08 });
    const band = new Graphics().rect(0, HDR, L.width, 8.6).fill({ color: 0x000000, alpha: 0.62 })
      .rect(0, HDR + 8.3, L.width, 0.3).fill({ color: 0xffffff, alpha: 0.18 });
    const bar = new Graphics().rect(0, 0, 1, 0.3).fill({ color: 0xff3b30 });
    bar.position.set(0, HDR + 8.3);
    const dot = new Graphics().circle(3.2, HDR + 2.4, 0.95).fill({ color: 0xff2a2a });
    const label = text('INSTANT REPLAY', 1.7, '#ffffff', 0); label.position.set(5, HDR + 2.45);
    label.tint = 0xff6a6a;
    const count = text('', 1.7, '#ffffff', 1); count.position.set(88, HDR + 2.45);
    const slow = text('SLOW-MO', 1.7, '#5ff8ff', 1); slow.position.set(80, HDR + 2.45);
    const title = text('', 2.7, '#ffe95c'); title.position.set(L.width / 2, HDR + 5.9);
    const skip = text('TAP TO SKIP', 1.15, '#8f9ac4', 1); skip.position.set(88, HDR + 6.3);
    root.addChild(fade, track, band, bar, dot, label, count, slow, title, skip);
    this.hud.addChild(root);
    this.rp = { root, fade, band, bar, dot, track, count, countVal: '', slow, title, titleVal: '', skip, label, labelVal: 'INSTANT REPLAY' };
  }

  private updateReplay(s: RenderSnapshot): void {
    const r = s.replay, v = this.rp;
    v.root.visible = !!r;
    if (!r) return;
    const HDR = s.layout.header;
    v.fade.alpha = r.fade;
    v.bar.scale.x = s.layout.width * r.progress;
    const attract = r.kind === 'attract';
    const lv = attract ? (r.label ?? 'HALL OF FAME') : 'INSTANT REPLAY';
    if (lv !== v.labelVal) {
      v.labelVal = lv;
      v.label.text = lv;
      v.label.tint = attract ? 0x5ff8ff : 0xff6a6a;
      v.skip.text = attract ? 'TAP TO PLAY' : 'TAP TO SKIP';
    }
    v.dot.visible = !attract && Math.floor(this.time * 2.4) % 2 === 0;
    v.skip.alpha = attract ? 0.6 + 0.4 * Math.sin(this.time * 4) : 1;
    const slowMo = !attract && r.speed < 0.9;
    v.slow.visible = slowMo && Math.floor(this.time * 3) % 2 === 0;
    const cv = attract ? '' : `${r.index + 1}/${r.count}`;
    if (cv !== v.countVal) { v.countVal = cv; v.count.text = cv; }
    const tv = r.points > 0 ? `${r.title}  +${r.points.toLocaleString('en-US')}` : r.title;
    if (tv !== v.titleVal) { v.titleVal = tv; v.title.text = tv; }
    v.title.alpha = 0.85 + 0.15 * Math.sin(this.time * 6);
    v.track.position.set(0, HDR + ((this.time * 38) % s.layout.height));
  }

  private setupDmd(): void {
    const w = DMD_COLS * DMD_PX, h = DMD_ROWS * DMD_PX;
    for (const cv of [this.dmdCanvas, this.dmdBase]) { cv.width = w; cv.height = h; }
    const b = this.dmdBase.getContext('2d')!;
    b.fillStyle = 'rgba(255,255,255,0.06)';
    for (let j = 0; j < DMD_ROWS; j++) for (let i = 0; i < DMD_COLS; i++) b.fillRect(i * DMD_PX, j * DMD_PX, DMD_PX - 1, DMD_PX - 1);
    this.dmdCanvas.getContext('2d')!.drawImage(this.dmdBase, 0, 0);
    this.dmdTex = Texture.from({ resource: this.dmdCanvas, scaleMode: 'linear' }, true);
  }

  // =============================================================================================================
  // per-frame updates (no allocation of display objects below this line, except first-seen lamps)
  // =============================================================================================================

  private setZone(zone: number, pal: Palette): void {
    this.zone = zone;
    this.tubes.tint = hex(pal.wall);
    this.tubeCore.tint = mix(hex(pal.wall), 0xffffff, 0.55); // hot core, still reads as the zone colour after bloom
    this.playfield.tint = zone === 1 ? 0xd2f0d8 : 0xffffff;
    if (this.built) this.applySurfaceZone();
    this.portal.root.visible = this.portal.swirl.visible = this.portal.glow.visible = this.portal.core.visible = zone === 0;
    const z1 = zone === 1;
    this.jackpot.root.visible = this.jackpot.lit.visible = this.jackpot.glow.visible = z1;
    this.hazard.body.visible = this.hazard.core.visible = this.hazard.glow.visible = z1;
    (this.hud as Container & { trim?: Graphics }).trim!.tint = hex(pal.wall);
    for (const [id, v] of this.lamps) if (v.group === 'target' && v.label) this.setLabel(v, zone === 0 ? '123'[+id.slice(-1)] : 'DAT'[+id.slice(-1)]);
  }

  private camera(s: RenderSnapshot): void {
    const f = s.feedback;
    const osc = Math.cos(this.time * 75);
    const sx = f.cameraShake.dx * f.cameraShake.amp * osc, sy = f.cameraShake.dy * f.cameraShake.amp * osc;
    const fk = 1 - Math.exp(-this.dt * 8);
    const fx0 = f.zoom.active ? f.zoom.x : 40, fy0 = f.zoom.active ? f.zoom.y : 80;
    this.zf.x += (fx0 - this.zf.x) * fk;
    this.zf.y += (fy0 - this.zf.y) * fk;
    // in the BBS DOOR GAME the camera cuts to the mini table: world x0.. shown at `view` x, no lock zoom
    const D = s.layout.door, inDoor = s.door.active, k = inDoor ? D.view : 1;
    const zs = inDoor ? 1 : 1 + Math.min(1.2, f.zoom.amount) * 0.06;
    const world = this.layers.world;
    world.scale.set(zs * k);
    this.stepMicro();
    this.glassPar.x = -(sx + this.micro.x) * 0.5 / s.layout.width;
    this.glassPar.y = -(sy + this.micro.y) * 0.5 / s.layout.height;
    world.position.set(
      sx + this.micro.x + (inDoor ? -D.x0 * k : (1 - zs) * this.zf.x),
      s.layout.header + sy + this.micro.y + (inDoor ? -D.y0 * k : (1 - zs) * this.zf.y),
    );
    // table-space layers (glass, status bar) undo the door mapping, so they stay put on screen in both tables
    // (on the main table this is the identity: they shake and zoom with it, as before)
    for (const l of [this.glass, this.apronLayer]) { l.scale.set(1 / k); l.position.set(inDoor ? D.x0 : 0, inDoor ? D.y0 : 0); }
    // the backglass is not part of the table: undo the whole camera for the hud so it never shakes or zooms
    if (this.v3on) { this.hud.scale.set(1); this.hud.position.set(0, 0); return; } // flat in v3hud
    const ws = world.scale.x;
    this.hud.scale.set(1 / ws);
    this.hud.position.set(-world.position.x / ws, -world.position.y / ws);
  }

  /** Optional tilted "3D view" of the table (the backglass, input and gameplay are unchanged). */
  setView3d(on: boolean): void {
    if (on === this.v3on || !this.layers || this.destroyed) return;
    this.v3on = on;
    const overlay = this.layers.overlay;
    if (on) {
      this.hudIndex = overlay.getChildIndex(this.hud);
      this.v3hud.addChild(this.hud);
      this.sizeView3d();
      this.v3root.visible = true;
      this.v3hud.visible = true;
    } else {
      if (this.ext) { this.v3on = true; return; } // shared mode is always the warped view (Three picks the camera)
      overlay.addChildAt(this.hud, Math.min(this.hudIndex < 0 ? overlay.children.length : this.hudIndex, overlay.children.length));
      this.v3root.visible = false;
      this.v3hud.visible = false;
      this.cabinet.visible = true;
    }
  }

  /** Shared mode: the table quad's corners (canvas world units: TL, TR, BR, BL) from Three's camera. */
  setCamera3d(corners: number[]): void {
    this.extCorners = corners;
    if (this.v3mesh) this.v3mesh.setCorners(corners[0], corners[1], corners[2], corners[3], corners[4], corners[5], corners[6], corners[7]);
    this.v3walls.visible = this.v3neon.visible = false;
  }

  /** Canvas size (CSS px) and resolution, for the shared Three renderer. */
  get viewSize(): { readonly w: number; readonly h: number; readonly res: number } { return this.view; }

  /** Renderer-side light state the 3D pass lights its parts with (flasher strobes, white-hot bumper / sling flashes).
   *  Filled into `out` (no allocation): flashers [x, y, level, colour] x 2, hot levels per bumper / sling slot. */
  partLights(out: { fl: Float64Array; cap: number[]; sling: number[] }): void {
    this.flashers.forEach((fl, i) => {
      const k = i * 4;
      out.fl[k] = FLASHERS[i].x; out.fl[k + 1] = FLASHERS[i].y; out.fl[k + 2] = fl.v; out.fl[k + 3] = fl.lit.tint as number;
    });
    for (let i = 0; i < out.cap.length; i++) out.cap[i] = this.capHot[i] ?? 0;
    for (let i = 0; i < out.sling.length; i++) out.sling[i] = this.slingHot[i] ?? 0;
  }

  /** The table camera this frame (shake, lock zoom, door cut): world point (x, y) -> canvas units (x * s + x0, y * s + y0). */
  worldXf(out: { s: number; x: number; y: number }): void {
    const w = this.layers.world;
    out.s = w.scale.x; out.x = w.position.x; out.y = w.position.y;
  }

  /** (Re)build the render texture at the stage size and place the perspective quad + side walls. */
  private sizeView3d(): void {
    const V = visualConfig.pixi.view3d, sc = this.cabinet.scale.x || 1, res = this.app.renderer.resolution;
    const W = 90, H = 160, top = 27; // table width / height, header height (world units)
    const w = Math.max(1, Math.round(W * sc)), h = Math.max(1, Math.round(H * sc));
    let old: RenderTexture | null = null;
    if (!this.v3rt || this.v3rt.width !== w || this.v3rt.height !== h || this.v3rt.source.resolution !== res) {
      old = this.v3rt;
      this.v3rt = RenderTexture.create({ width: w, height: h, resolution: res, antialias: true });
    }
    // the render transform replaces the cabinet's own (scale = CSS px per unit), so it carries the scale too
    this.v3xf.identity().scale(sc, sc).translate(0, -top * sc);
    const inset = W * (1 - V.topScale) / 2, y0 = top + V.drop;
    if (!this.v3mesh) {
      this.v3mesh = new PerspectiveMesh({ texture: this.v3rt, verticesX: V.mesh[0], verticesY: V.mesh[1] });
      this.v3root.addChildAt(this.v3mesh, 0);
    } else {
      this.v3mesh.texture = this.v3rt;
    }
    const k = this.extCorners;
    if (k) this.v3mesh.setCorners(k[0], k[1], k[2], k[3], k[4], k[5], k[6], k[7]);
    else this.v3mesh.setCorners(inset, y0, W - inset, y0, W, top + H, 0, top + H);
    this.v3walls.visible = this.v3neon.visible = !k; // Three draws real cabinet walls
    old?.destroy(true); // after the mesh let go of it
    // the cabinet's inner side walls in the wedges beside the tilted playfield: dark panels, a lit chrome lip
    const g = this.v3walls.clear(), n = this.v3neon.clear();
    for (const side of [0, 1]) {
      const x = (v: number): number => (side ? W - v : v);
      g.poly([x(0), top, x(inset), y0, x(0), top + H]).fill({ color: 0x07080d });
      for (let i = 1; i <= 4; i++) { // a soft falloff from the lip into the dark wall
        const k = i / 4 * 0.9;
        g.poly([x(inset * (1 - k)), top + V.drop * (1 - k), x(inset), y0, x(0), top + H, x(-0.01), top + H]).fill({ color: 0x1a2030, alpha: 0.12 });
      }
      g.moveTo(x(inset), y0).lineTo(x(0), top + H).stroke({ width: 0.7, color: 0x9aa4b8, alpha: 0.85 });
      g.moveTo(x(inset) + (side ? 0.45 : -0.45), y0).lineTo(x(0) + (side ? 0.45 : -0.45), top + H).stroke({ width: 0.25, color: 0xffffff, alpha: 0.5 });
      n.moveTo(x(inset * 0.55), top + V.drop * 0.55).lineTo(x(-0.2), top + H).stroke({ width: 0.35, color: 0xffffff, alpha: 0.55 });
    }
    if (V.drop > 0) g.rect(inset, top, W - 2 * inset, V.drop).fill({ color: 0x07080d });
  }

  /**
   * Plunger coil from y0 (under the knob) to the lane floor. Redrawn (Graphics.clear, no new object) when the pull
   * moves it, so the stroke width stays constant: a stretched Graphics would thicken the coils into a slab at rest.
   */
  private drawSpring(x: number, y0: number, floorY: number, k = 1): void {
    const top = Math.round(y0 * 20) / 20 + k * 1000; // 0.05 u steps (+ the tension): a held plunger doesn't redraw every frame
    if (top === this.springTop) return;
    this.springTop = top;
    const S = visualConfig.spring, y = top - k * 1000;
    const g = this.plunger.spring, n = S.coils[k] ?? 8, len = Math.max(0.4, floorY - y);
    g.clear().moveTo(x, y);
    for (let i = 1; i <= n; i++) g.lineTo(x + (i === n ? 0 : i % 2 ? 3 : -3), y + (i / n) * len);
    g.stroke({ width: S.width[k] ?? 0.45, color: hex(S.colors[k] ?? '#9b4dff'), join: 'round' });
  }

  /** Damped spring for the impact micro-shake (substepped so long frames stay stable). */
  private stepMicro(): void {
    const S = visualConfig.pixi.impact.shake, m = this.micro;
    const w = S.freq, c = 2 * S.zeta * w;
    let left = this.dt;
    while (left > 1e-6) {
      const h = Math.min(left, 1 / 240);
      m.vx += (-w * w * m.x - c * m.vx) * h;
      m.vy += (-w * w * m.y - c * m.vy) * h;
      m.x += m.vx * h;
      m.y += m.vy * h;
      left -= h;
    }
    const d = Math.hypot(m.x, m.y);
    if (d > S.max) { m.x *= S.max / d; m.y *= S.max / d; }
    if (d < 1e-4 && Math.hypot(m.vx, m.vy) < 1e-3) m.x = m.y = m.vx = m.vy = 0;
  }

  /** The table recoils along the ball's travel into the part (opposite the outward normal). */
  private kickMicro(nx: number, ny: number, amp: number): void {
    if (this.reducedMotion) return;
    const w = visualConfig.pixi.impact.shake.freq;
    this.micro.vx -= nx * amp * w;
    this.micro.vy -= ny * amp * w;
  }

  /** Start an LED wave across the inserts (and pulse the bloom). */
  private wave(x: number, y: number, color: number, pulse: number): void {
    const w = this.waves.find((q) => !q.on) ?? this.waves.reduce((a, b) => (a.t > b.t ? a : b));
    w.x = x; w.y = y; w.t = 0; w.color = color; w.on = true;
    this.bloomPulse = Math.min(1, Math.max(this.bloomPulse, pulse));
  }

  /** Brightness the light-show waves add at (x, y), and their colour. */
  private waveAt(x: number, y: number): { lv: number; color: number } {
    const L = visualConfig.pixi.lightShow;
    let lv = 0, color = 0xffffff;
    for (const w of this.waves) {
      if (!w.on) continue;
      const r = w.t * L.speed, d = Math.hypot(x - w.x, y - w.y);
      const k = Math.exp(-(((d - r) / L.width) ** 2)) * (1 - w.t / L.life);
      if (k > lv) { lv = k; color = w.color; }
    }
    if (this.patOn) { // scripted attract show (menu / game over), on top of the waves
      const t = this.patT, P = this.patIdx;
      let k = 0;
      if (P === 1) { const yb = 172 - ((t * 70) % 200); k = Math.exp(-(((y - yb) / 7) ** 2)); } // sweep up the table
      else if (P === 2) { const a = Math.atan2(y - 80, x - 40); k = Math.pow(0.5 + 0.5 * Math.cos(a * 3 - t * 5), 6); } // chase round the centre
      else if (P === 3) { // heartbeat: lub-dub from the centre out
        const ph = t % 1.1, d = Math.hypot(x - 40, y - 80) / 90;
        k = (Math.exp(-(((ph - 0.08 - d * 0.25) / 0.07) ** 2)) + 0.7 * Math.exp(-(((ph - 0.34 - d * 0.25) / 0.07) ** 2)));
      } else if (P === 4) { // sparkle: every lamp twinkles on its own hash
        const h = Math.sin(Math.floor(t * 7) * 12.9898 + x * 78.233 + y * 37.719) * 43758.5453;
        k = h - Math.floor(h) > 0.82 ? 1 : 0;
      }
      if (k > lv) { lv = Math.min(1, k); color = this.patCol; }
    }
    WAVE_OUT.lv = lv; WAVE_OUT.color = color;
    return WAVE_OUT;
  }

  /** Triggers for the light show: multiplier steps, multiball / ROOT start, jackpots; attract waves in menus. */
  private lightShow(s: RenderSnapshot, pal: Palette): void {
    const L = visualConfig.pixi.lightShow, f = s.feedback;
    for (const w of this.waves) if (w.on && (w.t += this.dt) >= L.life) w.on = false;
    const live = s.phase === 'play' || s.phase === 'serve';
    if (this.lastMult >= 0 && live && f.multiplier > this.lastMult) this.wave(INSERTS.ring.x, INSERTS.ring.y, hex(pal.primary), 0.55);
    this.lastMult = f.multiplier;
    if (this.lastMode && f.mode !== this.lastMode) {
      const P = visualConfig.pixi.hitGrade.peaks;
      if (f.mode === 'mb') { this.wave(s.layout.lock.x, s.layout.lock.y, hex(pal.accent), 1); this.kickGrade(P.mb, hex(pal.accent)); }
      if (f.mode === 'root') { this.wave(40, 19, hex(visualConfig.palette.shot.root), 1); this.kickGrade(P.root, hex(visualConfig.palette.shot.root)); }
    }
    this.lastMode = f.mode;
    for (const e of f.recentHitEvents) {
      const peak = (visualConfig.pixi.hitGrade.peaks as Partial<Record<string, number>>)[e.kind];
      if (peak && !(e.kind === 'tilt' && !e.nx)) this.kickGrade(peak, e.kind === 'tilt' ? 0xff1e3c : e.kind === 'knock' ? 0xffffff : hex(e.color ?? '#ffffff'));
      if (e.kind === 'jackpot' || e.kind === 'knock') this.wave(e.x, e.y, hex(e.kind === 'knock' ? '#ffffff' : visualConfig.palette.gold), 1);
    }
    // attract mode: a script of light shows (corner waves, a sweep, a chase, a heartbeat, a sparkle), ~6 s each
    this.overT = s.phase === 'over' ? this.overT + this.dt : 0;
    this.patOn = (s.phase === 'menu' || (s.phase === 'over' && this.overT > visualConfig.power.drain + 0.3)) && !s.replay;
    if (this.patOn) {
      this.patT += this.dt;
      if (this.patT > 6.2) { this.patT = 0; this.patIdx = (this.patIdx + 1) % 5; this.patCol = hex([pal.primary, pal.secondary, pal.accent, '#ffe95c'][this.patIdx % 4]); }
    }
    if ((s.phase === 'menu' || (s.phase === 'over' && this.overT > visualConfig.power.drain + 0.3)) && this.patIdx === 0) {
      this.attractT -= this.dt;
      if (this.attractT <= 0) {
        this.attractT = L.attractEvery;
        const o = ATTRACT_FROM[this.attractN % ATTRACT_FROM.length];
        const cols = [pal.primary, pal.secondary, pal.accent];
        this.wave(o.x, o.y, hex(cols[this.attractN % 3]), 0.3);
        this.attractN++;
      }
    } else this.attractT = 0.4;
  }

  /** Hit events -> sparks, shockwaves, flasher strobes, police lights. */
  private events(s: RenderSnapshot, pal: Palette): void {
    const B = visualConfig.bloom;
    const IM = visualConfig.pixi.impact;
    for (const e of s.feedback.recentHitEvents) {
      const impact = e.kind === 'bumper' || e.kind === 'sling';
      // how hard the ball hit: speed of the nearest ball (0..1 of the speed cap)
      let hard = 0.5;
      if (impact) {
        let best = Infinity;
        for (const b of s.balls) { const d = Math.hypot(b.x - e.x, b.y - e.y); if (d < best) { best = d; hard = Math.min(1, b.speed / (PHYS.maxSpeed * 0.7)); } }
        this.impact(s, e, hard);
      }
      this.fxBurst(s, e, hard, pal);
      const n = impact ? Math.round(IM.sparksMin + (IM.sparksMax - IM.sparksMin) * hard) : SPARKS_PER[e.kind] ?? 0;
      const base = Math.atan2(e.ny, e.nx); // outward: sparks fly away from the surface, against the impact
      const spread = impact ? IM.sparkSpread : Math.PI;
      for (let i = 0; i < n; i++) {
        const sp = this.sparks.find((p) => p.life <= 0);
        if (!sp) break;
        const a = base + (Math.random() - 0.5) * spread * 2;
        const v = impact ? 45 + Math.random() * 75 * (0.5 + hard) : 30 + Math.random() * 70 * (0.6 + e.intensity);
        sp.vx = Math.cos(a) * v; sp.vy = Math.sin(a) * v;
        sp.max = sp.life = 0.25 + Math.random() * 0.3;
        sp.len = 1.4 + Math.random() * 1.4;
        sp.s.position.set(e.x, e.y);
        sp.s.texture = this.fxp && visualConfig.pixi.fx.enabled ? this.fxp.frames.spark[(i + this.sparkVar++) % 8] : this.tex.sparkParticle;
        sp.s.tint = hex(i % 3 ? e.color : '#ffffff');
        sp.s.visible = true;
      }
      if (e.kind !== 'tilt' && e.kind !== 'orbit') {
        this.ring(e.cx ?? e.x, e.cy ?? e.y, e.kind === 'bumper' ? 5.5 : 1, (e.kind === 'bumper' ? 12 : 7) + 10 * e.intensity, e.color, 0.3 + 0.3 * e.intensity);
        if (e.intensity >= 0.85) this.ring(e.x, e.y, 2, 22, '#ffffff', 0.25); // a second, wider ring for the big moments
      }
      if (e.kind === 'tilt') { this.police = Math.max(this.police, e.nx ? B.policeTilt : B.policeWarn); this.policeT = 0; }
      const f = FLASH_CUE[e.kind];
      if (f) this.flashers.forEach((fl, i) => { if (f[i]) { fl.n = Math.max(fl.n, f[i]); fl.t = Math.min(fl.t, 0); } });
    }
    if (this.police > 0) {
      this.police -= this.dt;
      this.policeT -= this.dt;
      if (this.policeT <= 0) { this.policeT = B.policeStrobe; this.flashers[Math.floor(this.police / B.policeStrobe) & 1].v = 1; }
    }
    this.flashers.forEach((fl, i) => {
      fl.t -= this.dt;
      if (fl.n > 0 && fl.t <= 0) { fl.v = 1; fl.n--; fl.t = B.flasherStrobe; }
      fl.v = Math.max(0, fl.v - this.dt * B.flasherDecay);
      const col = this.police > 0 ? (i ? visualConfig.palette.police.right : visualConfig.palette.police.left) : (i ? pal.primary : pal.secondary);
      const c = hex(col);
      fl.lit.tint = fl.glow.tint = fl.wash.tint = c;
      fl.lit.alpha = fl.v;
      fl.glow.alpha = 0.15 + 0.85 * fl.v;
      fl.wash.alpha = B.flasherWashAlpha * 0.7 * fl.v;
      fl.wash.visible = fl.v > 0.01;
    });
    // particles
    const dt = this.dt;
    for (const p of this.sparks) {
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) { p.s.visible = false; continue; }
      p.vx *= Math.exp(-dt * 4); p.vy = p.vy * Math.exp(-dt * 4) + 40 * dt;
      p.s.x += p.vx * dt; p.s.y += p.vy * dt;
      const k = p.life / p.max;
      p.s.rotation = Math.atan2(p.vy, p.vx);
      if (p.s.texture !== this.tex.sparkParticle) { const w = p.len * (0.5 + k) * 1.2; p.s.setSize(w, w * 0.25 * (0.5 + 0.5 * k)); } // rendered filament (4:1 cell)
      else p.s.setSize(p.len * (0.5 + k), 0.5 * (0.4 + 0.6 * k));
      p.s.alpha = Math.min(1, k * 1.6);
    }
    this.fxp?.update(dt, visualConfig.pixi.fx);
    const hotDecay = dt / visualConfig.pixi.impact.capFlash;
    for (let i = 0; i < this.capHot.length; i++) this.capHot[i] = Math.max(0, this.capHot[i] - hotDecay);
    for (let i = 0; i < this.slingHot.length; i++) this.slingHot[i] = Math.max(0, this.slingHot[i] - hotDecay);
    for (const r of this.rings) {
      if (r.life <= 0) continue;
      r.life -= dt;
      if (r.life <= 0) { r.s.visible = false; continue; }
      const k = 1 - r.life / r.max, e = 1 - (1 - k) * (1 - k);
      const d = (r.r0 + (r.r1 - r.r0) * e) * 2;
      r.s.setSize(d, d);
      r.s.alpha = r.a * (1 - k);
    }
  }

  /** Bumper / sling kick: white-hot flash on that part and the table's micro-recoil. */
  private impact(s: RenderSnapshot, e: HitEvent, hard: number): void {
    const S = visualConfig.pixi.impact.shake;
    if (e.kind === 'bumper') {
      let bi = -1, best = Infinity;
      s.bumpers.forEach((b, i) => { const d = Math.hypot(b.x - (e.cx ?? e.x), b.y - (e.cy ?? e.y)); if (d < best) { best = d; bi = i; } });
      if (bi >= 0 && bi < this.capHot.length) this.capHot[bi] = 1;
      this.kickMicro(e.nx, e.ny, S.bumper * (0.5 + 0.5 * hard));
    } else {
      let si = -1, best = Infinity;
      s.slings.forEach((sl, i) => {
        const d = Math.hypot((sl.face[0].x + sl.face[1].x) / 2 - e.x, (sl.face[0].y + sl.face[1].y) / 2 - e.y);
        if (d < best) { best = d; si = i; }
      });
      if (si >= 0 && si < this.slingHot.length) this.slingHot[si] = 1;
      this.kickMicro(e.nx, e.ny, S.sling * (0.5 + 0.5 * hard));
    }
  }

  private ring(x: number, y: number, r0: number, r1: number, color: string, a: number): void {
    const r = this.rings.find((q) => q.life <= 0) ?? this.rings[0];
    r.life = r.max = 0.45;
    r.r0 = r0; r.r1 = r1; r.a = a;
    r.s.position.set(x, y);
    r.s.tint = hex(color);
    r.s.setSize(r0 * 2, r0 * 2);
    r.s.visible = true;
  }

  private updateBg(s: RenderSnapshot): void {
    this.giDip.alpha = s.feedback.giDip * 0.35 * (0.85 + 0.15 * Math.sin(this.time * 188));
    s.bumpers.forEach((b, i) => {
      const v = this.bumpers[i];
      if (!v) return;
      v.shadow.visible = true;
      v.shadow.position.set(b.x + SHADOW.x * 1.4, b.y + SHADOW.y * 1.4);
      v.shadow.setSize(b.r * 3, b.r * 3);
    });
    for (let i = s.bumpers.length; i < this.bumpers.length; i++) this.bumpers[i].shadow.visible = false;
    s.flippers.forEach((f, i) => {
      const v = this.flippers[i];
      v.shadow.position.set(f.x + SHADOW.x, f.y + SHADOW.y);
      v.shadow.rotation = f.angle;
    });
  }

  private updateInserts(s: RenderSnapshot, pal: Palette): void {
    const dt = this.dt;
    for (const v of this.lamps.values()) for (const p of v.parts) p.off.visible = p.on.visible = p.glow.visible = p.pool.visible = false;
    const poolA = visualConfig.pixi.lightPools.insert;
    for (const l of s.lamps) {
      const v = this.lamps.get(l.id) ?? this.addLamp(l, s);
      const col = hex(l.color);
      const N = v.parts.length;
      v.parts.forEach((p, i) => {
        let target = l.level;
        if (v.group === 'shot' && N > 1) { // chase toward the shot (i = 0 is the arrow nearest the flippers)
          const M = N + 1;
          target = l.state === 'off' ? 0 : l.state === 'on' ? 1 : Math.max(0, 1 - Math.abs(i - l.phase * M) * 0.55);
          if (l.id === 'shot-RO' && l.state === 'off') target = i < Math.min(N, Math.floor(s.feedback.combo / 2)) ? 0.9 : 0;
        }
        p.lv = lampEase(p.lv, target, dt);
        const w = this.waveAt(p.x, p.y);
        const lv = Math.max(p.lv, w.lv);
        const c = w.lv > p.lv ? mix(col, w.color, Math.min(1, (w.lv - p.lv) * 1.5)) : col;
        p.off.visible = p.on.visible = p.glow.visible = true;
        p.off.tint = col;
        p.glow.tint = p.pool.tint = c;
        p.on.tint = mix(c, 0xffffff, 0.45 * lv); // filament core runs white-hot at full power
        p.on.alpha = lv;
        p.glow.alpha = lv * 0.75;
        p.pool.visible = lv > 0.02;
        p.pool.alpha = lv * poolA;
      });
      if (v.label) v.label.tint = v.parts[0].lv > 0.5 ? 0x06130a : hex(l.state === 'off' ? visualConfig.palette.dim : l.color);
      if (v.label) v.label.visible = true;
    }
    for (const v of this.lamps.values()) if (v.label && !v.parts[0].off.visible) v.label.visible = false;

    // ROOT keys print / ROOT ACCESS countdown
    const f = s.feedback, R = this.root, rootOn = f.mode === 'root';
    R.root.visible = R.glow.visible = rootOn;
    R.keysLabel.visible = !rootOn;
    for (const id of ['rootkey-L', 'rootkey-C', 'rootkey-M']) {
      const v = this.lamps.get(id);
      if (v && rootOn) { for (const p of v.parts) p.off.visible = p.on.visible = p.glow.visible = p.pool.visible = false; if (v.label) v.label.visible = false; }
    }
    if (rootOn) {
      const k = Math.max(0, f.root.timeLeft / ROOT.duration);
      const col = hex(k < 0.25 ? '#ff3b5c' : visualConfig.palette.shot.root);
      R.label.tint = R.bar.tint = R.glow.tint = col;
      R.bar.scale.x = Math.max(0.001, 31.6 * k);
      R.glow.alpha = 0.18 + 0.1 * Math.sin(this.time * 9);
      const tv = `${f.root.timeLeft.toFixed(1)}S`;
      if (tv !== R.timeVal) { R.timeVal = tv; R.time.text = tv; }
    } else {
      const nOn = +f.root.keys.lock + +f.root.keys.core + +f.root.keys.mainframe;
      R.keysLabel.alpha = nOn === 3 ? 0.75 + 0.25 * Math.sin(this.time * 8) : nOn ? 0.75 : 0.45;
    }

    // multiplier pads (combo ring)
    const N = this.multRing.length;
    const litN = f.overclock ? N : Math.min(N, Math.round((f.combo / COMBO.overclockAt) * N));
    const ringCol = f.overclock ? 0xffffff : hex(pal.primary);
    this.multRing.forEach((g, i) => {
      let lv = i < litN ? 1 : 0;
      if (f.overclock) lv = 0.5 + 0.5 * Math.sin(this.time * 9 - i * 0.7);
      const w = this.waveAt(this.multPos[i].x, this.multPos[i].y);
      if (w.lv > lv) { lv = w.lv; g.tint = mix(hex(pal.primary), w.color, Math.min(1, w.lv * 1.5)); }
      else g.tint = lv > 0.05 ? ringCol : hex(pal.primary);
      g.alpha = lv > 0.05 ? 0.4 + 0.6 * lv : 0.14 + 0.08 * Math.sin(this.time * 2.4 + i * 0.3);
    });
    const m = `x${f.multiplier}`;
    if (m !== this.multTextVal) { this.multTextVal = m; this.multText.text = m; }
    this.multText.tint = f.overclock ? 0xffffff : litN > 0 ? hex(pal.primary) : 0x9fb0d8;
  }

  /** First sight of a lamp id: build its shapes (once). */
  private addLamp(l: LampSnapshot, s: RenderSnapshot): LampView {
    const { insert, emissive } = this.layers;
    const T = this.tex;
    const v: LampView = { group: l.group, parts: [], label: null, labelText: '' };
    const part = (draw: (g: Graphics) => Graphics, gx: number, gy: number, gr: number): void => {
      // unlit insert: dim coloured plastic over a dark backing (tinted per lamp), chrome trim ring
      const off = draw(new Graphics()).fill({ color: 0x05060c, alpha: 0.9 });
      draw(off).fill({ color: 0x3a3a3a, alpha: 0.55 });
      draw(off).stroke({ width: 0.2, color: 0xffffff, alpha: 0.45 });
      const on = draw(new Graphics()).fill({ color: 0xffffff });
      on.alpha = 0;
      insert.addChild(off, on);
      const glow = sprite(T.glowSprite, emissive, { add: true });
      glow.position.set(gx, gy);
      glow.setSize(gr * 3.4, gr * 3.4);
      const pool = sprite(T.glowSprite, this.poolLayer, { add: true, visible: false });
      pool.position.set(gx, gy);
      pool.setSize(gr * 10, gr * 10);
      v.parts.push({ off, on, glow, pool, x: gx, y: gy, lv: 0 });
    };
    const arrow = (x: number, y: number, sz: number) => (g: Graphics) =>
      g.poly([x, y - sz * 0.62, x - sz * 0.58, y + sz * 0.5, x + sz * 0.58, y + sz * 0.5]);
    const label = (str: string, x: number, y: number, size: number): void => {
      const t = text(str, size, '#ffffff');
      t.position.set(x, y + 0.1);
      insert.addChild(t);
      v.label = t;
      v.labelText = str;
    };
    const decal = (str: string): void => {
      const w = str.length * 1.25 + 1.8, h = 2.6;
      part((g) => g.roundRect(l.x - w / 2, l.y - h / 2, w, h, 0.5), l.x, l.y, w / 3);
      label(str, l.x, l.y, 1.6);
    };
    switch (l.group) {
      case 'shot': {
        const a = SHOT_LAMPS[l.id.slice(5) as keyof typeof SHOT_LAMPS];
        const n = a?.n ?? 1, dx = a?.dx ?? 0, dy = a?.dy ?? -1, rot = Math.atan2(dx, -dy);
        const cs = Math.cos(rot), sn = Math.sin(rot);
        for (let i = 0; i < n; i++) { // i = 0 furthest from the shot; the anchor is the arrow nearest the shot
          const k = n - 1 - i, x = l.x - dx * 5.5 * k, y = l.y - dy * 5.5 * k, sz = n > 1 ? 3 : 2.4;
          const q = (px: number, py: number): [number, number] => [x + px * cs - py * sn, y + px * sn + py * cs];
          part((g) => g.poly([...q(0, -sz * 0.62), ...q(-sz * 0.58, sz * 0.5), ...q(sz * 0.58, sz * 0.5)]), x, y, 2.2);
        }
        break;
      }
      case 'lane': part((g) => g.ellipse(l.x, l.y, 1.7, 2.3), l.x, l.y, 1.8); label('W', l.x, l.y, 1.9); break;
      case 'target': {
        part((g) => g.circle(l.x, l.y, 2.9), l.x, l.y, 2.9);
        const i = +l.id.slice(-1);
        label(s.zone === 0 ? '123'[i] : 'DAT'[i], l.x, l.y, 2.3);
        break;
      }
      case 'rootkey': part((g) => g.circle(l.x, l.y, 2), l.x, l.y, 2); label(l.id.slice(-1), l.x, l.y, 1.9); break;
      case 'lock': part((g) => g.rect(l.x - 1.1, l.y - 0.95, 2.2, 1.9), l.x, l.y, 1.4); break;
      case 'save': decal('SAVE'); break;
      case 'kickback': part(arrow(l.x, l.y, 2.6), l.x, l.y, 1.8); break;
      case 'drop': part((g) => g.circle(l.x, l.y, 1.1), l.x, l.y, 1.2); break;
      case 'mode': {
        const name: Record<string, string> = { 'mode-warp': 'WARP', 'mode-jackpot': 'JACKPOT', 'mode-mult': 'MULT', 'mode-root': 'ROOT' };
        if (l.id === 'mode-root') break; // drawn by the ROOT ACCESS countdown (this.root)
        if (l.id === 'mode-jackpot') { // the decal sits under the CACHE target, not on top of it
          const w = 7 * 1.25 + 1.8;
          part((g) => g.roundRect(l.x - w / 2, l.y + 6.5 - 1.3, w, 2.6, 0.5), l.x, l.y + 6.5, w / 3);
          label('JACKPOT', l.x, l.y + 6.5, 1.6);
        } else decal(name[l.id] ?? l.id.toUpperCase());
        break;
      }
    }
    this.lamps.set(l.id, v);
    return v;
  }

  private setLabel(v: LampView, str: string): void {
    if (v.label && v.labelText !== str) { v.labelText = str; v.label.text = str; }
  }

  private updateStructure(s: RenderSnapshot, pal: Palette): void {
    const L = s.layout;
    // bumpers
    s.bumpers.forEach((b, i) => {
      const v = this.bumpers[i];
      if (!v) return;
      const d = L.zones[0] ? (b.r * 2 * 1.02) : b.r * 2;
      const pull = 1 - 0.07 * b.coil;
      for (const sp of [v.capOff, v.capOn]) { sp.visible = true; sp.position.set(b.x, b.y); sp.setSize(d * pull, d * pull); }
      const hot = this.capHot[i] ?? 0;
      v.capOn.alpha = Math.min(1, Math.max(b.flash * 1.4, hot));
      v.capOn.tint = hot > 0 ? mix(0xffffff, hex(b.color), 1 - hot) : 0xffffff;
      v.label.visible = !this.capArt;
      v.label.position.set(b.x, b.y + 0.1);
    });
    for (let i = s.bumpers.length; i < this.bumpers.length; i++) {
      const v = this.bumpers[i];
      v.capOff.visible = v.capOn.visible = v.label.visible = false;
    }
    // slings: the rubber band flexes along its normal on a kick
    s.slings.forEach((sl, i) => {
      const v = this.slings[i];
      v.band.position.set(-sl.normal.x * sl.flash * 0.7, -sl.normal.y * sl.flash * 0.7);
    });
    // flippers
    s.flippers.forEach((f, i) => {
      const v = this.flippers[i];
      for (const g of [v.body, v.ring, v.bodyArt, v.ringArt]) { g.position.set(f.x, f.y); g.rotation = f.angle; }
      v.ring.tint = v.ringArt.tint = f.isPressed ? 0xffffff : hex(pal.primary);
    });
    // core tower
    const c = s.targets.core;
    this.core.cracks.forEach((g, i) => { g.visible = !this.heroParts && c.progress > i; }); // the rendered tower has its own
    const ledCol = hex(c.progress >= 2 ? '#ff3b5c' : c.progress >= 1 ? '#ffb000' : pal.accent);
    this.core.leds.forEach((g, i) => { g.tint = ledCol; g.alpha = 0.35 + 0.65 * Number(i < c.progress || Math.sin(this.time * 4 + i) > 0.6); });
    // scoop turbine
    const lk = s.targets.lock;
    this.lock.turbine.rotation += this.dt * (lk.holding ? 22 : lk.lit ? 6 : 1.2);
    // firewall + gate + plunger + skill gauge
    if (s.zone === 1) {
      const hz = s.targets.hazard;
      this.hazard.body.position.set(hz.x, L.hazard.y);
      this.hazard.core.position.set(hz.x, L.hazard.y);
      this.hazard.glow.position.set(hz.x, L.hazard.y);
    }
    this.gate.visible = s.targets.gate.closed;
    const pl = L.plunger, pg = s.targets.plunger;
    const top = pl.restTop + pg.pull;
    this.plunger.rod.position.set(0, top);
    this.drawSpring(pl.x, top + pl.halfH * 2, pl.floorY, pg.spring);
    const showGauge = s.phase === 'serve' || pg.charge > 0;
    this.gauge.root.visible = this.gauge.glow.visible = showGauge;
    if (showGauge) {
      const gx = 87.2, gw = 1.7, gtop = 70, bot = 140;
      const yAt = (p: number) => bot - p * (bot - gtop);
      const pulse = 0.5 + 0.5 * Math.sin(this.time * 8);
      const inBand = pg.charge >= pg.skillBand.lo && pg.charge <= pg.skillBand.hi;
      this.gauge.band.position.set(gx - 0.9, yAt(pg.skillBand.hi));
      this.gauge.band.scale.set(gw + 1.8, yAt(pg.skillBand.lo) - yAt(pg.skillBand.hi));
      this.gauge.band.alpha = 0.45 + 0.4 * pulse;
      this.gauge.fill.visible = pg.charge > 0;
      this.gauge.fill.position.set(gx, yAt(pg.charge));
      this.gauge.fill.scale.set(gw, Math.max(0.01, bot - yAt(pg.charge)));
      this.gauge.fill.tint = inBand ? 0xffffff : hex(pal.primary);
      this.gauge.glow.position.set(gx + gw / 2, (yAt(pg.skillBand.lo) + yAt(pg.skillBand.hi)) / 2);
      this.gauge.glow.setSize(20, 20);
      this.gauge.glow.alpha = 0.25 + 0.3 * pulse;
      if (pg.springName !== this.gauge.springVal) {
        this.gauge.springVal = pg.springName;
        this.gauge.spring.text = pg.springName;
        this.gauge.spring.tint = hex(visualConfig.spring.colors[pg.spring] ?? '#ffffff');
      }
    }
  }

  private updateEmissive(s: RenderSnapshot, pal: Palette): void {
    const f = s.feedback;
    // ducking: in busy moments (multiball, overclock, a light-show pulse) the neon backs off a little so the
    // chrome ball stays the highest-contrast thing on screen (measured in the Playwright contrast check)
    const busy = Math.min(1, Math.max(0, s.balls.length - 1) * 0.45 + (f.overclock ? 0.4 : 0) + this.bloomPulse * 0.5);
    // by morning the neon competes with daylight: it reads a little softer
    this.layers.emissive.alpha = (1 - visualConfig.pixi.duck * busy) * (1 - visualConfig.pixi.sky.neonDim * this.day.dawn);
    this.tubes.alpha = (0.9 + 0.1 * Math.sin(this.time * 1.7)) * (1 - 0.5 * f.giDip);
    this.tubeCore.alpha = 0.85 * (1 - 0.5 * f.giDip);
    // bumper rings + glow
    s.bumpers.forEach((b, i) => {
      const v = this.bumpers[i];
      if (!v) return;
      const c = hex(b.color);
      v.ring.visible = v.glow.visible = true;
      v.ring.position.set(b.x, b.y);
      v.ring.tint = c;
      v.ring.alpha = 0.7 + 0.3 * b.flash;
      v.ring.scale.set((1 - 0.07 * b.coil) * (b.r / 5.5));
      v.glow.position.set(b.x, b.y);
      v.glow.tint = c;
      v.glow.alpha = 0.42 + 0.4 * b.flash; // coloured light inside the smoked dome: each bumper keeps its colour
      const gs = b.r * (1.9 + 0.8 * b.flash);
      v.glow.setSize(gs, gs);
      // white-hot cap flash right after a kick
      const hot = this.capHot[i] ?? 0;
      v.hot.visible = hot > 0.01;
      if (v.hot.visible) {
        v.hot.position.set(b.x, b.y);
        const hs = b.r * 2 * (0.8 + 0.2 * hot);
        v.hot.setSize(hs, hs);
        v.hot.alpha = hot;
        v.ring.tint = mix(c, 0xffffff, hot);
      }
      // light pool on the playfield under the bumper
      const lit = Math.max(b.flash, hot);
      v.pool.visible = true;
      v.pool.position.set(b.x, b.y + 1);
      v.pool.tint = c;
      v.pool.alpha = visualConfig.pixi.lightPools.bumper * (0.35 + 0.65 * lit) * this.bakedPools;
      v.pool.setSize(b.r * 5.5, b.r * 5.5);
    });
    for (let i = s.bumpers.length; i < this.bumpers.length; i++) {
      const v = this.bumpers[i];
      v.ring.visible = v.glow.visible = v.hot.visible = v.pool.visible = false;
    }
    // sling face flash
    s.slings.forEach((sl, i) => {
      const v = this.slings[i];
      const hot = this.slingHot[i] ?? 0, sc = hex(sl.color);
      v.glow.tint = v.stripes.tint = sc;
      v.flash.tint = hot > 0 ? mix(sc, 0xffffff, hot) : sc;
      v.stripes.alpha = 0.45 + 0.55 * Math.max(sl.flash, hot);
      v.flash.alpha = Math.min(1, 0.35 + 0.65 * sl.flash + hot);
      v.flash.position.set(-sl.normal.x * sl.flash * 0.7, -sl.normal.y * sl.flash * 0.7);
      v.glow.alpha = 0.5 * sl.flash;
    });
    // flipper held glow
    s.flippers.forEach((fl, i) => {
      const v = this.flippers[i];
      v.glow.visible = fl.isPressed;
      v.glow.tint = hex(pal.primary);
      v.glow.alpha = 0.35;
      v.glow.position.set(fl.x + Math.cos(fl.angle) * fl.length * 0.5, fl.y + Math.sin(fl.angle) * fl.length * 0.5);
    });
    // core: outline in the shot colour, flash on hits
    const c = s.targets.core;
    const shotCol = f.shots.CORE !== 'none' ? s.lamps.find((l) => l.id === 'shot-CORE')?.color ?? pal.primary : pal.primary;
    this.core.outline.tint = this.core.glow.tint = hex(c.progress >= 2 ? '#ff3b5c' : shotCol);
    this.core.outline.alpha = 0.35 + 0.65 * c.flash + (f.shots.CORE !== 'none' ? 0.25 * (0.5 + 0.5 * Math.sin(this.time * 7)) : 0);
    this.core.glow.alpha = 0.12 + 0.6 * c.flash;
    // scoop
    const lk = s.targets.lock;
    const lockCol = hex(lk.lit ? pal.accent : f.shots.SCOOP !== 'none' ? (s.lamps.find((l) => l.id === 'shot-SCOOP')?.color ?? pal.primary) : pal.primary);
    const pulse = 0.5 + 0.5 * Math.sin(this.time * 7);
    this.lock.ring.tint = this.lock.glow.tint = lockCol;
    this.lock.ring.alpha = lk.lit || f.shots.RO !== 'none' ? 0.55 + 0.45 * pulse : 0.25;
    this.lock.glow.alpha = (lk.lit || f.shots.RO !== 'none' ? 0.2 + 0.15 * pulse : 0.05) + 0.5 * lk.holdProgress;
    // portal (zone 0)
    if (s.zone === 0) {
      const po = s.targets.portal;
      const acc = hex(pal.accent);
      this.portal.swirl.rotation -= this.dt * (po.lit ? 6 : 1.5);
      this.portal.swirl.tint = this.portal.glow.tint = this.portal.core.tint = po.lit ? acc : 0x5b8cff;
      this.portal.swirl.alpha = po.lit ? 0.9 : 0.35 + 0.4 * (po.charge / Math.max(1, po.need));
      this.portal.glow.alpha = po.lit ? 0.45 + 0.25 * pulse : 0.1;
      this.portal.core.alpha = po.lit ? 0.9 : 0.25;
      const lbl = po.lit ? 'ENTER LINK' : 'LINK DEAD';
      if (this.portal.label.text !== lbl) this.portal.label.text = lbl;
      this.portal.label.tint = po.lit ? acc : 0x5b8cff;
    } else {
      const jp = s.targets.jackpot;
      this.jackpot.lit.alpha = jp.lit ? 0.6 + 0.4 * pulse : 0.1 + 0.2 * (jp.hits / jp.hitsToLight);
      this.jackpot.lit.tint = jp.lit ? 0xffffff : 0xffc43a;
      this.jackpot.glow.alpha = jp.lit ? 0.5 + 0.3 * pulse : 0.08;
      this.hazard.core.tint = 0xff6a3d;
      this.hazard.core.alpha = 0.8 + 0.2 * Math.sin(this.time * 20);
      this.hazard.glow.alpha = 0.35;
    }
    // plunger glow follows the charge
    const pl = s.layout.plunger;
    this.plunger.glow.position.set(pl.x, pl.restTop + s.targets.plunger.pull + 1);
    this.plunger.glow.setSize(14, 8);
    this.plunger.glow.tint = hex(pal.secondary);
    this.plunger.glow.alpha = 0.25 + 0.6 * s.targets.plunger.charge;
  }

  private updateBalls(s: RenderSnapshot): void {
    const T = this.tex, TR = visualConfig.pixi.trail, LP = visualConfig.pixi.lightPools;
    const slow0 = hex(TR.slow[0]), slow1 = hex(TR.slow[1]), fast0 = hex(TR.fast[0]), fast1 = hex(TR.fast[1]);
    const warping = s.warp.active && !s.warp.swapped;
    const cap = PHYS.maxSpeed;
    let shade = this.ballShade;
    if (shade && !visualConfig.pixi.ball.enabled) { // switched off at runtime (dev A/B): back to the baked sprite
      for (let i = 0; i < this.balls.length; i++) shade.hide(i);
      shade = null;
    }
    if (shade) this.feedBallLights(s);
    const pxPerUnit = this.layers.world.worldTransform.a * this.app.renderer.resolution;
    this.balls.forEach((v, bi) => {
      const b = s.balls[bi];
      const segs = this.trails[bi], h = this.hist[bi];
      if (!b) {
        v.ball.visible = v.shadow.visible = v.glow.visible = v.halo.visible = v.pool.visible = v.rim.visible = v.spec.visible = false;
        shade?.hide(bi);
        for (const seg of segs) seg.visible = false;
        h.n = 0; h.id = -1;
        return;
      }
      let scale = 1 + b.z * 0.025; // up on a wireform the ball sits closer to the glass
      if (warping) scale = Math.max(0, 1 - s.warp.progress * 2.2);
      const d = T.meta.ballSpan * scale;
      const lift = 0.8 + b.z * 0.5;
      v.ball.visible = scale > 0.02;
      v.ball.position.set(b.x, b.y);
      v.ball.setSize(d, d);
      v.shadow.visible = v.ball.visible && !warping;
      v.shadow.position.set(b.x + SHADOW.x * lift, b.y + SHADOW.y * lift);
      v.shadow.setSize(b.radius * 3.2, b.radius * 3.2);
      v.shadow.alpha = 0.55;
      // tight dark rim: whatever blooms behind it, the ball's silhouette stays crisp
      v.halo.visible = v.ball.visible;
      v.halo.position.set(b.x, b.y);
      // by morning the daylit playfield brightens the ring round the ball: the dark halo grows to keep the contrast
      const hs = b.radius * (3.8 + 1.4 * this.day.dawn) * scale;
      v.halo.setSize(hs, hs);
      v.halo.alpha = 1;
      v.rim.visible = v.ball.visible;
      v.rim.position.set(b.x, b.y);
      v.rim.scale.set(b.radius * scale);
      v.spec.visible = v.ball.visible;
      v.spec.position.set(b.x - b.radius * 0.36 * scale, b.y - b.radius * 0.42 * scale);
      v.spec.setSize(b.radius * 0.95 * scale, b.radius * 0.95 * scale);
      v.spec.alpha = 0.9;
      // a faint cool sheen so the ball separates from any neon behind it
      v.glow.visible = v.ball.visible;
      v.glow.position.set(b.x, b.y);
      v.glow.setSize(b.radius * 4.2 * scale, b.radius * 4.2 * scale);
      v.glow.tint = 0xbfe6ff;
      v.glow.alpha = 0.14;
      // the chrome throws light on the dark metal it rolls over
      v.pool.visible = v.ball.visible && !warping && !b.riding;
      v.pool.position.set(b.x, b.y + 0.6);
      v.pool.setSize(b.radius * 7.5, b.radius * 7.5);
      v.pool.tint = 0xcfeaff;
      v.pool.alpha = LP.ball;
      if (shade) {
        // the shader draws the chrome, its glints and the key highlight: the sprite and the glint sprite step aside
        if (v.ball.visible) shade.update(bi, b.id, b.x, b.y, b.radius, scale, pxPerUnit, 1);
        else shade.hide(bi);
        v.ball.visible = false;
        v.spec.visible = false;
      }
      if (this.ext) { // Three draws the ball (halo, shadow, light pool and trail stay here, on the playfield)
        shade?.hide(bi);
        v.ball.visible = v.spec.visible = v.rim.visible = v.glow.visible = false;
      }

      // ---- renderer-side trail history (one sample per drawn frame; reset on a new ball or a teleport)
      const N = TR.max;
      const last = h.n ? (h.head + N - 1) % N : -1;
      if (h.id !== b.id || b.held > 0 || warping || (last >= 0 && Math.hypot(b.x - h.xs[last], b.y - h.ys[last]) > 8)) { h.n = 0; h.id = b.id; }
      if (this.dt > 0 && !(b.held > 0) && !warping) {
        h.xs[h.head] = b.x; h.ys[h.head] = b.y; h.sp[h.head] = b.speed;
        h.head = (h.head + 1) % N;
        h.n = Math.min(N, h.n + 1);
      }
      // above fastAt x the speed cap the ribbon grows longer, wider and brighter (eased so it never snaps)
      const fastT = Math.max(0, Math.min(1, (b.speed / cap - TR.fastAt) / (1 - TR.fastAt)));
      h.fast += (fastT - h.fast) * (1 - Math.exp(-this.dt * (fastT > h.fast ? 14 : 4)));
      const maxLen = TR.length + (TR.fastLength - TR.length) * h.fast; // world units
      let acc = 0;
      for (let j = 0; j < segs.length; j++) {
        const seg = segs[j];
        if (j >= h.n - 1 || acc >= maxLen) { seg.visible = false; continue; }
        const i0 = (h.head - 1 - j + 2 * N) % N, i1 = (h.head - 2 - j + 2 * N) % N; // newer, older
        const x0 = h.xs[i0], y0 = h.ys[i0];
        let x1 = h.xs[i1], y1 = h.ys[i1];
        let dx = x0 - x1, dy = y0 - y1, sl = Math.hypot(dx, dy);
        if (sl < 0.05) { seg.visible = false; continue; }
        if (acc + sl > maxLen) { // cut the last segment at the length limit
          const f = (maxLen - acc) / sl;
          x1 = x0 - dx * f; y1 = y0 - dy * f; dx *= f; dy *= f; sl *= f;
        }
        const k = 1 - (acc + sl * 0.5) / maxLen; // taper by distance: 1 at the ball .. 0 at the tail
        acc += sl;
        const sp = Math.min(1, h.sp[i0] / cap);
        seg.visible = true;
        seg.position.set((x0 + x1) / 2, (y0 + y1) / 2);
        seg.rotation = Math.atan2(dy, dx);
        seg.setSize(sl + 0.08, b.radius * 2 * (0.12 + 0.78 * k) * (0.55 + 0.6 * sp) * (1 + 0.3 * h.fast));
        // violet -> magenta while slow, magenta -> electric cyan through ~0.6-0.75, cyan -> white near the cap
        seg.tint = sp < 0.6 ? mix(slow0, slow1, sp / 0.6)
          : sp < 0.75 ? mix(slow1, fast0, (sp - 0.6) / 0.15)
            : mix(fast0, fast1, ((sp - 0.75) / 0.25) ** 2);
        seg.alpha = Math.min(1, k * (0.3 + 0.6 * sp) * (1 + 0.5 * h.fast));
      }
    });
  }

  /** `?fps`: frames per second, quality scale and low-power state, twice a second. */
  private updateFps(): void {
    const F = this.fps;
    if (!F.text) return;
    const now = performance.now();
    if (F.last) { F.acc += now - F.last; F.n++; }
    F.last = now;
    if (F.acc >= 500) {
      const v = `${Math.round((1000 * F.n) / F.acc)} FPS  Q${this.quality.toFixed(2)}${visualConfig.lowPowerMode ? '  LOW PWR' : ''}`;
      F.acc = 0; F.n = 0;
      if (v !== F.val) { F.val = v; F.text.text = v; }
    }
  }

  private updateOverlay(s: RenderSnapshot, pal: Palette): void {
    const f = s.feedback, dt = this.dt;
    this.danger.alpha = f.dangerPulse * 0.22 * 0.5;
    // touch zone glow
    const ease = 1 - Math.exp(-dt * 18), t = this.touch;
    t.gl += ((s.controls.left ? 1 : 0) - t.gl) * ease;
    t.gr += ((s.controls.right ? 1 : 0) - t.gr) * ease;
    t.gp += ((s.controls.plunger ? 1 : 0) - t.gp) * ease;
    t.l.alpha = t.gl * 0.3; t.l.tint = hex(pal.primary);
    t.r.alpha = t.gr * 0.3; t.r.tint = hex(pal.secondary);
    t.p.alpha = t.gp * 0.45; t.p.tint = hex(pal.accent);
    // popups
    this.popups.forEach((p, i) => {
      const src = s.popups[i];
      if (!src) { p.visible = false; return; }
      const k = src.age / 1.2;
      p.visible = true;
      if (p.text !== src.text) p.text = src.text;
      p.tint = hex(src.color);
      p.position.set(src.x + ((i % 3) - 1) * 2.2, src.y - k * 10); // fan out popups born on the same spot
      p.alpha = 1 - k * k;
    });
    // launch hint
    const h = this.hint;
    if (s.hint) {
      if (!h.text) h.wait = 0.45;
      if (h.text !== s.hint) {
        h.text = s.hint;
        const [a, b] = s.hint.split('\n');
        h.l1.text = a ?? '';
        h.l2.text = b ?? '';
      }
    }
    h.wait = Math.max(0, h.wait - dt);
    const target = s.hint && !s.controls.plunger && h.wait <= 0 ? 1 : 0;
    h.a += (target - h.a) * (1 - Math.exp(-dt * (target ? 6 : 16)));
    if (!s.hint && h.a < 0.02) { h.text = ''; h.a = 0; }
    h.root.alpha = h.a;
    h.root.visible = h.a >= 0.02;
    // warp tunnel
    const w = this.warp;
    w.root.visible = s.warp.active;
    if (s.warp.active) {
      const p = s.warp.progress;
      const into = 1 - Math.abs(p - 0.5) * 2; // 0 -> 1 at the swap -> 0
      w.dark.alpha = 0.25 + 0.7 * into;
      w.rings.forEach((r, i) => {
        const k = ((this.time * 0.9 + i / w.rings.length) % 1);
        const dd = 4 + k * k * 160;
        r.setSize(dd, dd);
        r.tint = i % 2 ? hex(pal.primary) : hex(pal.secondary);
        r.alpha = into * (1 - k) * 0.9;
      });
      w.flash.alpha = Math.max(0, 1 - Math.abs(p - 0.5) * 12) * 0.9;
      const msg = s.warp.message || (s.warp.target === 1 ? 'DIALING THE VOID...' : 'RECONNECTING...');
      if (w.labelText !== msg) { w.labelText = msg; w.label.text = msg; }
      w.label.alpha = into;
    }
  }

  private updateHud(s: RenderSnapshot, pal: Palette): void {
    this.updateReplay(s);
    const f = s.feedback;
    const bgl = this.backglass;
    if (bgl) {
      bgl.mesh.visible = visualConfig.pixi.backglass.enabled;
      if (this.hudPanel) this.hudPanel.visible = !bgl.mesh.visible;
      let hot = 0;
      for (const v of this.capHot) hot = Math.max(hot, v);
      const flare = Math.min(1, Math.max(this.gradeK, hot * 0.35, f.overclock ? 0.25 : 0));
      const B = visualConfig.pixi.backglass;
      bgl.update(this.reducedMotion ? 0 : this.time, s.zone === 1 ? 1 : 0, flare, this.bloomPulse, B.gain * (1 - B.giDip * f.giDip), this.day);
    }
    if (f.score !== this.hudScoreVal) { this.hudScoreVal = f.score; this.hudScore.text = String(f.score).padStart(8, '0'); }
    this.hudScore.tint = hex(pal.primary);
    const m = `x${f.multiplier}`;
    if (m !== this.hudMultVal) { this.hudMultVal = m; this.hudMult.text = m; }
    this.hudMult.tint = f.overclock ? 0xffffff : hex(pal.accent);
    const pName = s.dmd.player ? `P1 ${s.dmd.player.handle}` : '';
    if (pName !== this.hudPlayerVal) { this.hudPlayerVal = pName; this.hudPlayer.text = pName; }
    if (s.dmd.player) this.hudPlayer.tint = hex(s.dmd.player.color);
    if (s.zone !== this.hudZoneVal) { this.hudZoneVal = s.zone; this.hudZone.text = s.layout.zones[s.zone]?.name ?? ''; }
    const dimC = 0xffffff, off = 0.12;
    const ballNo = Math.max(1, Math.min(3, 4 - f.ballsLeft));
    this.hudPips.forEach((g, i) => { const on = i < ballNo; g.tint = on ? hex(pal.secondary) : dimC; g.alpha = on ? 1 : off; });
    const lk = s.targets.lock;
    const mbFlash = f.mode === 'mb' && Math.floor(this.time * 6) % 2 === 0;
    this.hudMem.forEach((g, i) => {
      const lit = i < lk.locks || mbFlash || (lk.lit && i === lk.locks && Math.floor(this.time * 5) % 2 === 0);
      g.tint = lit ? hex(pal.accent) : dimC; g.alpha = lit ? 1 : off;
    });
    if (this.hudLabels) {
      this.hudLabels.mem.tint = hex(lk.lit ? pal.accent : visualConfig.palette.dim);
      this.hudLabels.tilt.tint = hex(f.tiltWarning || f.tilted ? '#ff3b5c' : visualConfig.palette.dim);
    }
    const filled = Math.round(Math.min(1, f.tiltLevel) * 8);
    this.hudTilt.forEach((g, i) => { const on = i < filled; g.tint = on ? (i >= 5 ? 0xff3b5c : 0xffb000) : dimC; g.alpha = on ? 1 : off; });
    const linkOn = s.zone === 0 ? s.targets.portal.lit : s.targets.jackpot.lit;
    const saveOn = s.zone === 0 && f.ballSave.active;
    [[linkOn, pal.accent], [saveOn, '#ffe95c']].forEach(([on, col], i) => {
      const led = this.hudLeds[i];
      led.dot.tint = on ? hex(col as string) : dimC; led.dot.alpha = on ? 1 : 0.14;
      led.label.tint = on ? hex(col as string) : hex(visualConfig.palette.dim);
    });
    this.updateDmd(s, pal);
  }

  /** Redraw the DMD canvas only when what it shows changes (text, scroll column, blink, anim frame). */
  private updateDmd(s: RenderSnapshot, pal: Palette): void {
    const colors: Record<string, string> = {
      idle: pal.secondary, info: pal.primary, good: pal.primary, jackpot: pal.accent, warn: '#ff3b5c', warp: pal.accent, sysop: '#39ff6a',
    };
    let txt: string, col: string, off: number, visible = true, invert = false;
    const anim = s.dmd.anim;
    if (anim) {
      const k = anim.t / Math.max(0.01, anim.dur);
      const labels: Record<string, string> = {
        lock: `MEM BANK ${anim.n}/3`, mb: k < 0.35 ? 'OVERCLOCK' : 'MULTIBALL!', skill: 'SKILL SHOT', breach: k < 0.4 ? 'FIREWALL' : 'BREACHED!',
        knock: k < 0.5 ? 'REPLAY!' : 'EXTRA BALL', jackpot: anim.n > 0 ? `JACKPOT ${Math.round(anim.n * Math.min(1, k * 1.6))}` : 'JACKPOT!',
        root: k < 0.45 ? '> SUDO SU' : 'ROOT ACCESS', rootend: `ROOT BONUS ${Math.round(anim.n * Math.min(1, k * 1.4))}`,
      };
      txt = labels[anim.kind] ?? anim.kind.toUpperCase();
      col = anim.kind === 'breach' || anim.kind === 'root' ? '#ff3b5c' : anim.kind === 'lock' ? pal.primary : '#ffe95c';
      invert = (anim.kind === 'knock' || anim.kind === 'root' || anim.kind === 'jackpot') && k > 0.45 && Math.floor(this.time * 8) % 2 === 0;
      visible = s.paused || Math.floor(this.time * 10) % 4 !== 0 || anim.kind === 'lock';
    } else {
      const line = s.dmd.line;
      txt = line.text;
      col = line.color ?? colors[line.kind] ?? pal.secondary;
      visible = !line.flash || s.paused || Math.floor(this.time * 7) % 2 === 0;
    }
    if (this.dmdCols.text !== txt) this.dmdCols = { text: txt, cols: dmdColumns(txt) };
    const cols = this.dmdCols.cols;
    const scrollT = anim ? -1 : s.dmd.line.scrollT;
    off = cols.length <= DMD_COLS
      ? Math.floor((DMD_COLS - cols.length) / 2)
      : scrollT >= 0 ? DMD_COLS - Math.floor(scrollT * MARQUEE_SPEED)
        : DMD_COLS - (Math.floor(this.time * MARQUEE_SPEED * 0.7) % (cols.length + DMD_COLS));
    const key = `${txt}|${off}|${visible}|${col}|${invert}`;
    if (key === this.dmdKey) return;
    this.dmdKey = key;
    const c = this.dmdCanvas.getContext('2d')!;
    c.clearRect(0, 0, this.dmdCanvas.width, this.dmdCanvas.height);
    c.drawImage(this.dmdBase, 0, 0);
    if (visible) {
      c.fillStyle = col;
      c.shadowColor = col;
      c.shadowBlur = 4;
      for (let i = 0; i < DMD_COLS; i++) {
        const m = cols[i - off] ?? 0;
        for (let j = 0; j < 7; j++) {
          const on = !!(m & (1 << j)) !== invert;
          if (on) c.fillRect(i * DMD_PX, (j + 1) * DMD_PX, DMD_PX - 1, DMD_PX - 1);
        }
        if (invert) { c.fillRect(i * DMD_PX, 0, DMD_PX - 1, DMD_PX - 1); c.fillRect(i * DMD_PX, 8 * DMD_PX, DMD_PX - 1, DMD_PX - 1); }
      }
      c.shadowBlur = 0;
    }
    this.dmdTex.source.update();
  }

  /** Dev / test hook. */
  get debug(): { app: Application; layers: PixiLayers } {
    return { app: this.app, layers: this.layers };
  }
}

