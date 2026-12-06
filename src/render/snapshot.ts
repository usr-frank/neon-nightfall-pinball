/**
 * Builds the read-only `RenderSnapshot` from the live `Table` once per frame. DOM-free (runs in the Node tests).
 *
 * Read-only towards the simulation: the only thing it touches is the Table's visual event queue (`Table.fx`),
 * which it drains into the snapshot so that every event reaches the renderer exactly once (the Canvas renderer
 * used to drain it itself). No physics body, collider or rule state is read through Rapier or written.
 */
import { smoothPath } from '../wirePath';
import {
  BUMPER, CORE, DOOR, doorWalls, FLIPPER, GAME, GATE, H, HAZARD, HEADER, JACKPOT, LOCK, MIRROR_X, NUDGE, PAUSE_BTN, PHYS, PLUNGER, ROOT, SKILL,
  W, WALLS, WARP, ZONES, type Palette, type ShotId, RAMP, POSTS, DROPS, KICKBACK, SPINNER, SHOT_COMBO,
} from '../constants';
import type { FxEvent, ShotState, Table, TableInput } from '../table';
import { visualConfig } from './visualConfig';
import { FaceDirector } from '../face';
import { quipDuration } from '../sysop';
import type {
  BallSnapshot, BumperSnapshot, HitEvent, HitKind, LampSnapshot, LampState, RenderSnapshot, SlingSnapshot,
  TableStaticLayout, Vec2,
} from './types';

const v = (p: { x: number; y: number }): Vec2 => ({ x: p.x, y: p.y });
const freeze = <T>(o: T): T => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const k of Object.keys(o as object)) freeze((o as Record<string, unknown>)[k]);
  }
  return o;
};

/** The cabinet's static geometry. Sling triangles come from the Table (it mirrors them when it builds the colliders). */
export function buildStaticLayout(table: Table): TableStaticLayout {
  const fl = (id: 'left' | 'right') => ({
    id, pivot: v(id === 'left' ? FLIPPER.leftPivot : FLIPPER.rightPivot),
    length: FLIPPER.length, radius: FLIPPER.radius, restAngle: FLIPPER.restAngle, upAngle: FLIPPER.upAngle,
  });
  const wire = (id: 'ramp' | 'scoop' | 'merge', ctrl: [number, number, number][]) => ({
    id, points: smoothPath(ctrl).map(([x, y, z]) => ({ x, y, z })),
  });
  return freeze({
    width: W,
    height: H,
    header: HEADER,
    playRight: MIRROR_X,
    ballRadius: PHYS.ballRadius,
    walls: WALLS.map((line) => line.map(([x, y]) => ({ x, y }))),
    wires: [wire('ramp', RAMP.lead), wire('scoop', RAMP.scoopLead), wire('merge', RAMP.merge)],
    rampMouth: { x: (RAMP.mouth.x0 + RAMP.mouth.x1) / 2, y: RAMP.mouth.enterY },
    posts: POSTS.map((p) => ({ ...p })),
    drops: DROPS.targets.map((d) => ({ x: d.x, y: d.y, angle: d.angle, halfLen: DROPS.halfLen, halfThick: DROPS.halfThick })),
    kickback: { x: KICKBACK.x, y: KICKBACK.sensorY },
    spinner: { x: SPINNER.x, y: SPINNER.y, halfW: SPINNER.halfW },
    flippers: [fl('left'), fl('right')],
    slings: table.slings.map((s, i) => ({
      id: i === 0 ? 'sling-left' as const : 'sling-right' as const,
      points: s.pts.map(v),
      face: [v(s.a), v(s.b)] as const,
      normal: { x: s.nx, y: s.ny },
    })),
    core: { x: CORE.x, y: CORE.y, hull: CORE.hull.map((p) => ({ x: CORE.x + p.x, y: CORE.y + p.y })), angle: (CORE.angle * Math.PI) / 180 },
    lock: { x: LOCK.x, y: LOCK.y, r: LOCK.r, feed: v(LOCK.feed), banks: LOCK.banks },
    portal: { x: WARP.hole.x, y: WARP.hole.y, r: WARP.hole.r },
    jackpot: { x: JACKPOT.x, y: JACKPOT.y, r: JACKPOT.r },
    hazard: { x0: 40, y: HAZARD.y, halfW: HAZARD.halfW, halfH: HAZARD.halfH, amp: HAZARD.amp },
    gate: { a: v(GATE.a), b: v(GATE.b) },
    plunger: {
      x: PLUNGER.x, restTop: PLUNGER.restTop, halfW: PLUNGER.halfW, halfH: PLUNGER.halfH,
      maxPull: PLUNGER.maxPull, laneLeft: PLUNGER.laneLeft, floorY: PLUNGER.floorY,
    },
    lanes: { y: SKILL.laneY, xs: [...SKILL.laneX] },
    drainY: GAME.drainY,
    zones: ZONES.map((z) => ({
      id: z.id, name: z.name, tag: z.tag,
      bumpers: z.bumpers.map((b, i) => ({ id: `bumper-${z.id}-${i}`, x: b.x, y: b.y, r: BUMPER.radius, color: b.color })),
    })),
    pauseButton: { ...PAUSE_BTN },
    door: {
      x0: DOOR.x0, y0: DOOR.y0, w: DOOR.w, h: DOOR.h, view: DOOR.view, time: DOOR.time,
      walls: doorWalls().map(([x, y]) => ({ x: DOOR.x0 + x, y: DOOR.y0 + y })),
      flippers: (['left', 'right'] as const).map((id) => ({
        id, pivot: { x: DOOR.x0 + DOOR.flipper[id].x, y: DOOR.y0 + DOOR.flipper[id].y }, length: DOOR.flipper.length, radius: DOOR.flipper.radius,
      })),
      bumpers: DOOR.bumpers.map((b) => ({ x: DOOR.x0 + b.x, y: DOOR.y0 + b.y, r: DOOR.bumperR })),
      targets: DOOR.targets.map((g, i) => ({ x: DOOR.x0 + g.x, y: DOOR.y0 + g.y, r: DOOR.targetR, letter: DOOR.letters[i] })),
      hole: { x: DOOR.x0 + DOOR.hole.x, y: DOOR.y0 + DOOR.hole.y, r: DOOR.hole.r },
    },
  });
}

/** How big each kind of moment is (0..1), for bloom / shake / particle budgets in the renderer. */
const INTENSITY: Record<HitKind, number> = {
  sling: 0.3, orbit: 0.35, bumper: 0.5, core: 0.6, release: 0.5, lock: 0.75, skill: 0.85, warp: 0.9,
  breach: 0.9, tilt: 0.8, jackpot: 1, knock: 1, drop: 0.45, kickback: 0.8, ramp: 0.6,
};

function shotColor(st: ShotState, pal: Palette): string {
  const c = visualConfig.palette.shot;
  switch (st) {
    case 'chain': return c.chain;
    case 'jackpot': return c.jackpot;
    case 'super': return c.super;
    case 'lock': return pal.accent;
    case 'root': return c.root;
    default: return pal.primary;
  }
}

const SHOT_NAME: Record<ShotId, string> = { LO: 'LEFT ORBIT', RAMP: 'THE RAMP', RO: 'RIGHT ORBIT', SCOOP: 'THE SCOOP', CORE: 'THE CORE' };

/**
 * Centre inserts below the core, shared by both renderers: the multiplier / combo ring, its MULT decal, the ROOT KEYS
 * row (label under the keys) and the 1-2-3 / D-A-T badge row. The upper arch is taken by the bumpers and the habitrail.
 */
export const INSERTS = {
  ring: { x: 40, y: 89, r: 6.4 },
  mult: { x: 40, y: 99.4 },
  keys: { x: [34.5, 40, 45.5], y: 104.2, labelY: 108.2 },
  badges: { x: [31, 40, 49], y: 114 },
} as const;

/** Shot arrow strips: anchor (the arrow nearest the shot), arrow count, direction the arrows point. */
export const SHOT_LAMPS: Record<ShotId, { x: number; y: number; n: number; dx: number; dy: number }> = {
  LO: { x: 15.5, y: 88, n: 3, dx: -0.45, dy: -0.89 },
  RAMP: { x: 25.4, y: 79, n: 3, dx: -0.1, dy: -1 },
  CORE: { x: 40, y: 77.5, n: 1, dx: 0, dy: -1 },
  SCOOP: { x: 59, y: 66, n: 2, dx: 0.45, dy: -0.89 },
  RO: { x: 64.5, y: 88, n: 3, dx: 0.45, dy: -0.89 },
};

/** The DMD status line (same rules as the Canvas renderer's dmdText; idle lines cycle on the game clock). */
function dmdLine(t: Table): RenderSnapshot['dmd']['line'] {
  if (t.alert) {
    const flash = t.alert.kind !== 'info' && t.alert.kind !== 'sysop' && t.alert.t < Math.min(1.6, t.alert.dur);
    return { text: t.alert.text, kind: t.alert.kind, flash, scrollT: t.alert.scroll ? t.alert.t : -1, color: t.alert.color };
  }
  const o = (text: string, kind: RenderSnapshot['dmd']['line']['kind'], flash = false) => ({ text, kind, flash, scrollT: -1 });
  if (t.phase === 'menu') return o('NET-LINK 56K  INSERT COIN', 'idle');
  if (t.phase === 'serve') {
    const k = Math.floor(t.clock / 1.4) % 3;
    return o(k === 0 ? 'PULL PLUNGER' : k === 1 ? 'HIT THE GREEN BAND' : `SPRING ${t.springName}`, 'idle', true);
  }
  if (t.tilted) return o('SYSTEM TILT', 'warn', true);
  if (t.inDoor) {
    const n = t.doorTargets.filter(Boolean).length;
    return t.doorJackpotLit
      ? o(`SYSOP ONLINE: SHOOT THE TOP  ${t.doorT.toFixed(0)}S`, 'jackpot', true)
      : o(`DOOR GAME ${t.doorT.toFixed(1)}S  BBS ${n}/3`, 'warp', t.doorT < 6);
  }
  if (t.multi === 'root') return o(`ROOT ACCESS ${t.rootT.toFixed(1)}S`, 'jackpot', t.rootT < 8);
  if (t.multi === 'mb') {
    return t.mbSuper
      ? o('SUPER JACKPOT: SHOOT THE SCOOP', 'jackpot', true)
      : o(`JACKPOT ${t.jackpotValue * t.totalMult}  SHOOT LIT ARROWS`, 'jackpot');
  }
  if (t.multi === 'dual') return o('DUAL LINK X2  TWO BALLS', 'jackpot');
  if (t.lockReady) return o('>> SCOOP: LOCK IS LIT', 'warp');
  if (t.zone === 0 && t.warpLit) return o('<< SHOOT LEFT ORBIT', 'warp');
  if (t.zone === 0 && t.doorLit && t.multi === 'none') return o('DOOR OPEN: ROLL THE MIDDLE W', 'warp');
  if (t.overclock) return o('OVERCLOCK X2', 'good');
  if (t.zone === 1) return o(`GEOCITIES VOID X${t.zoneMult}  BANK ${t.bank}`, 'idle');
  const keys = t.rootKeys;
  const nKeys = Number(keys.lock) + Number(keys.core) + Number(keys.mainframe);
  const items = [
    t.chain > 0 ? `CHAIN X${t.chain} NEXT ${SHOT_NAME[t.litShot]}` : `SHOOT ${SHOT_NAME[t.litShot]}`,
    `LINK ${t.warpCharge}/${t.warpNeed}  CORE ${t.coreProgress}/3  MEM ${t.locks}/3`,
    t.kickbackLit ? 'KICKBACK ARMED' : `DROPS ${t.drops.filter(Boolean).length}/3: LIGHT LOCK`,
    nKeys ? `ROOT KEYS ${nKeys}/3` : 'NET-LINK 56K',
    `DUAL LINK IN ${Math.ceil(Math.max(0, t.dualNeed - t.dualT))}S`,
  ];
  return o(items[Math.floor(t.clock / 2.4) % items.length], 'idle');
}

export interface SnapshotOptions {
  hint?: string;
  paused?: boolean;
  /** Overlay to show (the attract mode's HALL OF FAME band; instant replays carry their own). */
  replay?: RenderSnapshot['replay'];
  /** Lines the DMD cycles through in the menu / game over when nothing else is on it (top scores, daily mission...). */
  dmdLines?: readonly string[];
  /** Show `dmdLines` in any phase, over alerts too (the attract mode's own game must not talk on the DMD). */
  dmdForce?: boolean;
  /** The player's local time of day in hours (0..24): the menu's sky follows it. Passed in, so this stays DOM-free. */
  localHour?: number;
}

/** Sky (0 night .. 1 morning) for a local hour: night, a dawn 4:30-9, day, a dusk 17-20:30 back through pre-dawn. */
export function skyAtHour(h: number): number {
  const ramp = (a: number, b: number) => Math.min(1, Math.max(0, (h - a) / (b - a)));
  if (h < 12) return h < 6 ? 0.45 * ramp(4.5, 6) : h < 7.5 ? 0.45 + 0.35 * ramp(6, 7.5) : 0.8 + 0.2 * ramp(7.5, 9);
  return h < 19 ? 1 - 0.55 * ramp(17, 19) : 0.45 * (1 - ramp(19, 20.5));
}

/** The menu / game-over DMD: the host's attract lines, one every 2.4 s of game clock (alerts still win). */
function attractLine(t: Table, lines?: readonly string[], force = false): RenderSnapshot['dmd']['line'] | null {
  if (!lines?.length || (!force && (t.alert || (t.phase !== 'menu' && t.phase !== 'over')))) return null;
  // each line stays 2.4 s, or as long as its marquee takes to scroll through
  const dur = (s: string) => Math.max(2.4, s.length * 6 > 106 ? quipDuration(s) : 0);
  let total = 0;
  for (const l of lines) total += dur(l);
  let at = t.clock % total;
  for (const text of lines) {
    const d = dur(text);
    if (at < d) return { text, kind: 'idle', flash: false, scrollT: text.length * 6 > 106 ? at : -1 };
    at -= d;
  }
  return null;
}

/**
 * Per-frame snapshot factory. Keeps a little history of its own (previous flash levels) to derive `lastHitMs`
 * from the rising edge of each part's flash, so no collision handler had to change.
 */
export class SnapshotBuilder {
  readonly layout: TableStaticLayout;
  private frame = 0;
  private zone = -1;
  private prevBumper: number[] = [];
  private bumperHit: number[] = [];
  private prevSling = [0, 0];
  private slingHit = [-Infinity, -Infinity];
  private prevCore = 0;
  private coreHit = -Infinity;
  private lastNow = 0;
  /** Night -> morning cycle state (see visualConfig.sky). */
  private sky = { dawn: 0, lost: 0, ballT: 0, phase: '' };
  /** Dev / screenshot override of the sky (visualTest `dawn(v)`); null = the cycle runs. */
  forceDawn: number | null = null;
  /** Seconds since a game started (lamp banks power on) and since it ended (the lamps drain toward the face). */
  private powerT = 99;
  private overT = 99;
  private lastPhase = '';
  /** The player's status face (presentation only; never calls Math.random). */
  readonly face = new FaceDirector();

  /** `layout`: share another builder's layout (the attract mode's second Table has the same geometry). */
  constructor(table: Table, layout?: TableStaticLayout) {
    this.layout = layout ?? buildStaticLayout(table);
  }

  /** Advance the night -> morning cycle: chapters per lost ball, a creep during play, eased (game clock only). */
  private stepSky(phase: string, dt: number, rewound: boolean, localHour?: number): void {
    const k = this.sky, S = visualConfig.sky;
    if (phase === 'menu' && localHour !== undefined) { // the menu's sky follows the player's own clock
      k.phase = phase; k.lost = 0; k.ballT = 0;
      k.dawn += (skyAtHour(localHour) - k.dawn) * (1 - Math.exp(-dt / S.ease));
      if (this.forceDawn !== null) k.dawn = this.forceDawn;
      return;
    }
    if (phase === 'menu' || rewound || (k.phase === 'over' && phase !== 'over') || (k.phase === 'menu' && phase !== 'menu')) { k.dawn = 0; k.lost = 0; k.ballT = 0; }
    if (phase === 'drained' && k.phase !== 'drained') { k.lost++; k.ballT = 0; }
    k.phase = phase;
    if (phase === 'play') k.ballT += dt;
    const i = k.lost, C = S.chapters;
    const target = i >= C.length ? 1
      : C[i] + ((i + 1 < C.length ? C[i + 1] : 1) - C[i]) * S.creep[i] * Math.min(1, k.ballT / S.creepS);
    k.dawn += (target - k.dawn) * (1 - Math.exp(-dt / S.ease));
    if (this.forceDawn !== null) k.dawn = this.forceDawn;
  }

  build(t: Table, controls: TableInput, opts: SnapshotOptions = {}): RenderSnapshot {
    const now = t.clock * 1000;
    const pal = ZONES[t.zone].palette;

    // ---- hit timing from flash rising edges (bumpers are rebuilt per zone, so their history resets with it)
    if (t.zone !== this.zone || this.prevBumper.length !== t.bumpers.length) {
      this.zone = t.zone;
      this.prevBumper = t.bumpers.map(() => 0);
      this.bumperHit = t.bumpers.map(() => -Infinity);
    }
    if (now < this.lastNow) { // the game clock never runs backwards today; if it ever does, forget old hits
      this.slingHit = [-Infinity, -Infinity];
      this.coreHit = -Infinity;
      this.bumperHit = this.bumperHit.map(() => -Infinity);
    }
    const skyDt = now >= this.lastNow ? (now - this.lastNow) / 1000 : 0;
    this.stepSky(t.phase, skyDt, now < this.lastNow, opts.localHour);
    this.lastNow = now;
    // power-on (a new game) and the game-over drain: game clock, so a paused game holds them
    const started = (this.lastPhase === 'menu' || this.lastPhase === 'over' || this.lastPhase === '') && (t.phase === 'serve' || t.phase === 'play');
    if (started) this.powerT = 0; else this.powerT += skyDt;
    if (t.phase === 'over' && this.lastPhase !== 'over') this.overT = 0; else this.overT += skyDt;
    this.lastPhase = t.phase;
    t.bumpers.forEach((b, i) => {
      if (b.flash > this.prevBumper[i] + 1e-6) this.bumperHit[i] = now;
      this.prevBumper[i] = b.flash;
    });
    t.slings.forEach((s, i) => {
      if (s.flash > this.prevSling[i] + 1e-6) this.slingHit[i] = now;
      this.prevSling[i] = s.flash;
    });
    if (t.coreFlash > this.prevCore + 1e-6) this.coreHit = now;
    this.prevCore = t.coreFlash;

    // ---- visual events: drained here, delivered once
    const fx: HitEvent[] = t.fx.map((e: FxEvent) => ({ ...e, intensity: INTENSITY[e.kind] ?? 0.5 }));
    t.fx.length = 0;

    const trailLen = visualConfig.trail.length;
    const balls: BallSnapshot[] = t.balls.map((b) => ({
      id: b.id,
      x: b.rx, y: b.ry, vx: b.vx, vy: b.vy,
      radius: PHYS.ballRadius,
      speed: Math.hypot(b.vx, b.vy),
      held: b.held > 0 ? 1 - b.held / b.heldDur : 0,
      z: b.rz,
      riding: b.ride !== null,
      trail: b.trail.slice(-trailLen).map((p) => ({ x: p.x, y: p.y, speed: p.speed })),
    }));

    const flip = (id: 'left' | 'right') => {
      const left = id === 'left';
      const p = left ? FLIPPER.leftPivot : FLIPPER.rightPivot;
      return {
        id, x: p.x, y: p.y,
        angle: left ? t.leftDraw : t.rightDraw,
        length: FLIPPER.length, radius: FLIPPER.radius,
        isPressed: left ? t.leftHeld : t.rightHeld,
        isRising: t.flipOmega[left ? 0 : 1] > 0.5,
      };
    };

    const bumpers: BumperSnapshot[] = t.bumpers.map((b, i) => ({
      id: `bumper-${t.zone}-${i}`, x: b.x, y: b.y, r: b.r, color: b.color, flash: b.flash, coil: b.coil,
      lastHitMs: this.bumperHit[i],
    }));
    const slings: SlingSnapshot[] = this.layout.slings.map((s, i) => ({
      ...s, color: pal.secondary, flash: t.slings[i]?.flash ?? 0, lastHitMs: this.slingHit[i],
    }));

    const shots = {
      LO: t.shotState('LO'), RAMP: t.shotState('RAMP'), RO: t.shotState('RO'), SCOOP: t.shotState('SCOOP'), CORE: t.shotState('CORE'),
    } as const;
    const saveLeft = Math.max(0, t.ballSaveUntil - t.clock);

    const snap: RenderSnapshot = {
      frame: this.frame++,
      timeMs: now,
      alpha: t.alpha,
      paused: !!opts.paused,
      phase: t.phase,
      zone: t.zone,
      layout: this.layout,
      balls,
      flippers: [flip('left'), flip('right')],
      bumpers,
      slings,
      targets: {
        core: {
          id: 'core', x: CORE.x, y: CORE.y, hull: this.layout.core.hull,
          progress: t.coreProgress, hitsPerLock: CORE.hitsPerLock, flash: t.coreFlash, lastHitMs: this.coreHit,
        },
        lock: { id: 'lock', lit: t.lockReady, locks: t.locks, holding: t.holding, holdProgress: t.holdProgress },
        portal: { id: 'portal', active: t.zone === 0, lit: t.warpLit, charge: t.warpCharge, need: t.warpNeed },
        jackpot: { id: 'jackpot', active: t.zone === 1, lit: t.jackpotLit, hits: t.jackpotHits, hitsToLight: JACKPOT.hitsToLight },
        hazard: { id: 'firewall', active: t.zone === 1, x: t.hazardX },
        gate: { id: 'gate', closed: t.gateClosed },
        plunger: { id: 'plunger', pull: t.plungerPull, charge: t.charge, skillBand: { lo: t.skillBand.lo, hi: t.skillBand.hi }, spring: t.spring, springName: t.springName },
        lanes: SKILL.laneX.map((_, i) => ({ id: `lane-${i}`, lit: t.lanes[i], flash: t.laneFlash[i] })),
        drops: { down: [...t.drops], flash: [...t.dropFlash] },
        kickback: { lit: t.kickbackLit, flash: t.kickbackFlash },
        spinner: { angle: t.spinnerAngle, speed: t.spinnerOmega },
      },
      lamps: this.gateLamps(this.lamps(t, pal, shots, saveLeft), t.phase),
      feedback: {
        score: t.score,
        multiplier: t.totalMult,
        streakMultiplier: t.multiplier,
        zoneMultiplier: t.zoneMult,
        combo: t.combo,
        overclock: t.overclock,
        ballsLeft: t.ballsLeft,
        tiltLevel: t.tilt,
        tiltWarning: !t.tilted && t.tilt >= NUDGE.warnAt,
        tiltWarnings: t.tiltWarnings,
        tilted: t.tilted,
        busted: t.busted,
        cameraShake: { dx: t.shakeDx, dy: t.shakeDy, amp: t.shakeAmp },
        zoom: { amount: t.zoom, x: t.zoomX, y: t.zoomY, active: t.holding },
        giDip: Math.max(t.giDip, this.powerT < visualConfig.power.dur ? 1 - this.powerT / visualConfig.power.dur : 0),
        dangerPulse: t.dangerPulse,
        recentHitEvents: fx,
        chain: { count: t.chain, timeLeft: t.chainT, litShot: t.litShot },
        shots,
        shotCombo: { count: t.shotCombo, mult: t.comboMult, timeLeft: Math.max(0, SHOT_COMBO.window - (t.clock - (t as unknown as { shotComboAt: number }).shotComboAt)) },
        ballSave: { active: saveLeft > 0, timeLeft: saveLeft },
        skill: { armed: t.skillArmed, flash: t.skillFlash },
        mode: t.multi,
        dual: { active: t.multi === 'dual', progress: t.dualProgress, timeLeft: Math.max(0, t.dualNeed - t.dualT), need: t.dualNeed },
        multiball: { superLit: t.mbSuper, jackpotValue: t.jackpotValue },
        root: { timeLeft: t.rootT, keys: t.rootKeys },
        bank: t.bank,
      },
      dmd: {
        alert: t.alert && !opts.dmdForce ? { text: t.alert.text, kind: t.alert.kind, t: t.alert.t, dur: t.alert.dur, scroll: t.alert.scroll, color: t.alert.color } : null,
        anim: t.anim ? { kind: t.anim.kind, t: t.anim.t, dur: t.anim.dur, n: t.anim.n } : null,
        player: t.player ? { handle: t.player.handle, tag: t.player.tag, color: t.player.color } : null,
        line: attractLine(t, opts.dmdLines, opts.dmdForce) ?? dmdLine(t),
      },
      warp: {
        active: t.phase === 'warp', progress: t.warpProgress, target: t.warpTarget, swapped: t.warpSwapped, message: t.warpMsg,
      },
      popups: t.popups.map((p) => ({ x: p.x, y: p.y, text: p.text, color: p.color, age: p.t })),
      controls: { left: controls.left, right: controls.right, plunger: controls.plunger || (controls.pull ?? -1) >= 0 },
      hint: opts.hint ?? '',
      face: null,
      sky: { dawn: this.sky.dawn, ball: this.sky.lost },
      door: {
        active: t.inDoor, lit: t.doorLit, timeLeft: Math.max(0, t.doorT), targets: [...t.doorTargets],
        jackpotLit: t.doorJackpotLit, jackpotValue: t.doorJackpotValue * t.totalMult,
        bumperFlash: t.doorFlash.slice(0, 3), bumperCoil: [...t.doorCoil], targetFlash: t.doorFlash.slice(3, 6),
        holeFlash: t.doorHoleFlash, flipperAngles: [t.leftDraw, t.rightDraw],
      },
    };
    // in the door the face follows the ball in screen terms (local x 0..50 shown as table x 0..80)
    const faceBalls = t.inDoor
      ? balls.map((b) => ({ ...b, x: (b.x - DOOR.x0) * DOOR.view, y: (b.y - DOOR.y0) * DOOR.view, vy: b.vy * DOOR.view }))
      : balls;
    if (opts.replay) (snap as { replay?: RenderSnapshot['replay'] }).replay = opts.replay;
    (snap as { face: RenderSnapshot['face'] }).face = this.face.update({
      timeMs: now, phase: t.phase, player: t.player, balls: faceBalls, ballsLeft: t.ballsLeft, tilted: t.tilted,
      tiltWarning: snap.feedback.tiltWarning, tiltLevel: t.tilt, overclock: t.overclock, mode: t.multi,
      ballSave: saveLeft > 0, events: fx,
    });
    return snap;
  }

  /**
   * Power-on: the lamps come up in three relay banks (by lamp order) with a short filament flicker while the GI dip
   * lifts. Game over: a dark front closes in on the apron face, the lamps just inside it flare white as it passes.
   */
  private gateLamps(lamps: LampSnapshot[], phase: string): LampSnapshot[] {
    const P = visualConfig.power;
    if (this.powerT < P.dur) {
      return lamps.map((l, i) => {
        const on = this.powerT - (P.first + (i % 3) * P.bankGap);
        if (on >= P.flicker) return l;
        const lv = on < 0 ? 0 : (Math.floor(on * 40) % 2 === 0 ? 1 : 0.2);
        return { ...l, state: lv ? 'on' : 'off', level: lv };
      });
    }
    if (phase === 'over' && this.overT < P.drain + 0.2) {
      const r = P.drainFrom * (1 - Math.min(1, this.overT / P.drain)); // front radius round the face window
      return lamps.map((l) => {
        const d = Math.hypot(l.x - P.face.x, l.y - P.face.y);
        if (d > r + 6) return { ...l, state: 'off', level: 0 };
        if (d > r) return { ...l, color: '#ffffff', state: 'on', level: 1 };
        return l;
      });
    }
    return lamps;
  }

  /** Playfield lamps: shot arrows, WWW lanes, target badges, ROOT keys, lock banks, mode callouts, ball save. */
  private lamps(t: Table, pal: Palette, shots: Record<ShotId, ShotState>, saveLeft: number): LampSnapshot[] {
    const clock = t.clock;
    const out: LampSnapshot[] = [];
    const lamp = (
      id: string, group: LampSnapshot['group'], x: number, y: number, color: string, state: LampState, rateHz = 0, level?: number,
    ): void => {
      const phase = rateHz > 0 ? (clock * rateHz) % 1 : 0;
      const lv = level ?? (state === 'off' ? 0 : state === 'on' ? 1 : phase < 0.5 ? 1 : 0);
      out.push({ id, group, x, y, color, state, rateHz, phase, level: lv });
    };
    const gold = visualConfig.palette.gold;

    // shot arrows (anchor = the arrow nearest the shot, see SHOT_LAMPS); the left orbit also chases for a lit portal / cache
    const leftLit = t.zone === 0 ? t.warpLit : t.jackpotLit;
    const shotLamp = (id: ShotId, extra: boolean, rate: number): void => {
      const a = SHOT_LAMPS[id];
      lamp(`shot-${id}`, 'shot', a.x, a.y, shots[id] !== 'none' ? shotColor(shots[id], pal) : id === 'LO' ? pal.secondary : pal.primary,
        shots[id] !== 'none' || extra ? 'blink' : 'off', shots[id] !== 'none' ? 3.2 / a.n : rate);
    };
    shotLamp('LO', leftLit, 3.2 / 3);
    shotLamp('RAMP', false, 1);
    shotLamp('RO', t.overclock, 1);
    shotLamp('SCOOP', false, 1);
    shotLamp('CORE', false, 2);

    // WWW rollover lanes: lit when rolled, all blinking while the skill shot is armed
    SKILL.laneX.forEach((x, i) => {
      const col = t.skillArmed || t.skillFlash > 0 ? gold : pal.primary;
      if (t.skillArmed) lamp(`lane-${i}`, 'lane', x, SKILL.laneY, col, 'blink', 16 / (Math.PI * 2));
      else if (i === 1 && t.doorLit && t.zone === 0) lamp('lane-1', 'lane', x, SKILL.laneY, '#19f0ff', 'blink', 4); // the DOOR
      else lamp(`lane-${i}`, 'lane', x, SKILL.laneY, col, t.lanes[i] || t.laneFlash[i] > 0.5 ? 'on' : 'off', 0,
        Math.max(t.lanes[i] ? 0.85 : 0, t.laneFlash[i], t.skillFlash));
    });

    // target badges: LINK charge (zone 0) / DATA cache (zone 1)
    const filled = t.zone === 0
      ? (t.warpLit ? 3 : Math.floor((t.warpCharge / t.warpNeed) * 3))
      : (t.jackpotLit ? 3 : Math.floor((t.jackpotHits / JACKPOT.hitsToLight) * 3));
    INSERTS.badges.x.forEach((x, i) => lamp(`target-${i}`, 'target', x, INSERTS.badges.y, i < filled ? pal.accent : pal.violet, i < filled ? 'on' : 'off'));

    // ROOT keys (L / C / M), or the ROOT ACCESS timer lamp while the mode runs
    const k = t.rootKeys;
    [k.lock, k.core, k.mainframe].forEach((on, i) => lamp(`rootkey-${'LCM'[i]}`, 'rootkey', INSERTS.keys.x[i], INSERTS.keys.y, gold, on ? 'on' : 'off'));

    // memory banks: filled ones on, the next one blinks while the lock is open
    const lockOpen = t.lockReady;
    for (let i = 0; i < LOCK.banks; i++) {
      const st: LampState = i < t.locks ? 'on' : lockOpen && i === t.locks ? 'blink' : 'off';
      lamp(`lock-${i}`, 'lock', LOCK.x + 5.5, LOCK.y - 3 + i * 3, pal.accent, st, 7 / (Math.PI * 2));
    }

    // mode callouts
    if (t.zone === 0) lamp('mode-warp', 'mode', 14, 40, pal.accent, t.warpLit ? 'blink' : 'off', 5 / (Math.PI * 2));
    else lamp('mode-jackpot', 'mode', JACKPOT.x, JACKPOT.y, visualConfig.palette.shot.jackpot, t.jackpotLit ? 'blink' : 'off', 1);
    lamp('mode-mult', 'mode', INSERTS.mult.x, INSERTS.mult.y, pal.primary, t.overclock ? 'blink' : t.totalMult > 1 ? 'on' : 'off', 9 / (Math.PI * 2));
    lamp('mode-root', 'mode', 40, INSERTS.keys.y, visualConfig.palette.shot.root, t.multi === 'root' ? (t.rootT / ROOT.duration < 0.25 ? 'blink' : 'on') : 'off', 9 / (Math.PI * 2));

    // the kickback's lamp in the left outlane (blinks once armed), the drop bank's three lamps in front of the targets
    lamp('kickback', 'kickback', KICKBACK.x + 0.2, 136, pal.accent, t.kickbackLit ? 'blink' : t.kickbackFlash > 0 ? 'on' : 'off', 2.5,
      t.kickbackLit ? undefined : t.kickbackFlash);
    DROPS.targets.forEach((d, i) => lamp(`drop-${i}`, 'drop', d.x + 4.2, d.y + 2.1, gold, t.drops[i] ? 'on' : 'off'));
    // ball save (zone 0): blinks, faster in its last 2 s
    if (t.zone === 0) lamp('save', 'save', 40, 146.5, gold, saveLeft > 0 ? 'blink' : 'off', saveLeft < 2 ? 5 : 2);
    return out;
  }
}

