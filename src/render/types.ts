/**
 * Renderer contract: everything a renderer needs to draw one frame, as plain read-only data.
 *
 * The game (Rapier physics + rules in `Table`) produces a `RenderSnapshot` every frame through
 * `SnapshotBuilder` (src/render/snapshot.ts); a `PinballRenderer` turns it into pixels. Nothing in here
 * can reach back into the simulation, so a renderer (Canvas 2D today, PixiJS next) can never change the game.
 *
 * Units: world units (1u = 6.14 mm, ball diameter 4.4u). +y is DOWN. The table is `layout.width` x
 * `layout.height` (90 x 160); the backglass header (`layout.header` units) sits above it on screen.
 * Angles are radians in screen space (+ = clockwise). Times are game-clock milliseconds (`timeMs`): the
 * game clock stops while paused and during hit-stop / warp freezes, so hit flashes freeze with it.
 */

import type { FaceSnapshot } from '../face';
export type { FaceSnapshot } from '../face';

export interface Vec2 { readonly x: number; readonly y: number }
export type Polyline = readonly Vec2[];

// ---------------------------------------------------------------------------------------------------------
// Static layout: built once (see `buildStaticLayout`), shared by reference by every snapshot.
// ---------------------------------------------------------------------------------------------------------

export interface ZoneLayout {
  readonly id: number;
  readonly name: string;
  readonly tag: string;
  readonly bumpers: readonly { readonly id: string; readonly x: number; readonly y: number; readonly r: number; readonly color: string }[];
}

/** A wireform's path: the ball centre's track (z = height of the ball centre above the playfield). */
/** An elevated wireform, already smoothed (about one point per 0.5 u); z = height of the ball centre on it. */
export interface WirePath { readonly id: 'ramp' | 'scoop' | 'merge'; readonly points: readonly { readonly x: number; readonly y: number; readonly z: number }[] }

/** Static geometry of the cabinet. Rails are the walls; the ramp and the scoop's habitrail are elevated wireforms. */
export interface TableStaticLayout {
  readonly width: number; // 90
  readonly height: number; // 160
  /** Backglass strip above the table, in world units (27). The full canvas is width x (header + height). */
  readonly header: number;
  /** Right edge of the play area (80); the plunger lane is x in [playRight, width]. */
  readonly playRight: number;
  readonly ballRadius: number;
  /** Physics wall polylines (outer wall + arch + lane, right inlane guide). */
  readonly walls: readonly Polyline[];
  /** The ramp and the scoop's habitrail (each lead-in plus the shared run down to the left inlane). */
  readonly wires: readonly WirePath[];
  /** The ramp's entrance pocket (its walls are in `walls`): centre of the mouth and the lift line. */
  readonly rampMouth: { readonly x: number; readonly y: number };
  /** Rubber posts on the outlane dividers. */
  readonly posts: readonly { readonly x: number; readonly y: number; readonly r: number }[];
  /** Drop targets (centre, angle of the face along the wall, half length / thickness). */
  readonly drops: readonly { readonly x: number; readonly y: number; readonly angle: number; readonly halfLen: number; readonly halfThick: number }[];
  /** Left outlane kickback (kicker x, sensor y). */
  readonly kickback: { readonly x: number; readonly y: number };
  /** Left orbit spinner (centre, half width across the lane). */
  readonly spinner: { readonly x: number; readonly y: number; readonly halfW: number };
  readonly flippers: readonly {
    readonly id: 'left' | 'right';
    readonly pivot: Vec2;
    readonly length: number;
    readonly radius: number; // half thickness
    readonly restAngle: number;
    readonly upAngle: number;
  }[];
  readonly slings: readonly {
    readonly id: 'sling-left' | 'sling-right';
    readonly points: Polyline; // triangle
    readonly face: readonly [Vec2, Vec2]; // rubber kicking face
    readonly normal: Vec2; // outward face normal
  }[];
  /** Centre "server tower" bash toy: convex hull in absolute coordinates, turned `angle` deg (clockwise). */
  /** The tower: centre, hull (world coordinates, already rotated), rotation of its art (rad, clockwise on screen). */
  readonly core: { readonly x: number; readonly y: number; readonly hull: Polyline; readonly angle: number };
  /** Memory-bank scoop (right of the core). */
  readonly lock: { readonly x: number; readonly y: number; readonly r: number; readonly feed: Vec2; readonly banks: number };
  /** Warp portal at the left orbit exit (zone 0). */
  readonly portal: { readonly x: number; readonly y: number; readonly r: number };
  /** CACHE jackpot target (zone 1). */
  readonly jackpot: { readonly x: number; readonly y: number; readonly r: number };
  /** Zone-1 sweeping firewall bar: centre x moves within x0 +/- amp at height y. */
  readonly hazard: { readonly x0: number; readonly y: number; readonly halfW: number; readonly halfH: number; readonly amp: number };
  /** One-way lane gate segment. */
  readonly gate: { readonly a: Vec2; readonly b: Vec2 };
  readonly plunger: {
    readonly x: number; readonly restTop: number; readonly halfW: number; readonly halfH: number;
    readonly maxPull: number; readonly laneLeft: number; readonly floorY: number;
  };
  /** WWW rollover lanes at the top of the arch. */
  readonly lanes: { readonly y: number; readonly xs: readonly number[] };
  /** Drain line (y) below the flippers. */
  readonly drainY: number;
  /** Per-zone bumper sets and names (the table swaps zone on a warp). */
  readonly zones: readonly ZoneLayout[];
  /** Backglass pause button hotspot, header coordinates. */
  readonly pauseButton: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
  /** The BBS DOOR GAME mini-playfield (its own island in world space). */
  readonly door: DoorLayout;
}

/**
 * BBS DOOR GAME geometry, all in WORLD units: the mini table sits far from the main one, its local (0, 0) at
 * (x0, y0). While the ball is in it the camera shows world x0..x0 + 90 / view, y0..y0 + 160 / view full-screen, so
 * local x 0..w lands on table x 0..w x view (0..80) and the strip right of it (the plunger-lane column) shows the clock.
 */
export interface DoorLayout {
  readonly x0: number; readonly y0: number; readonly w: number; readonly h: number;
  readonly view: number;
  readonly walls: Polyline;
  readonly flippers: readonly { readonly id: 'left' | 'right'; readonly pivot: Vec2; readonly length: number; readonly radius: number }[];
  readonly bumpers: readonly { readonly x: number; readonly y: number; readonly r: number }[];
  readonly targets: readonly { readonly x: number; readonly y: number; readonly r: number; readonly letter: string }[];
  readonly hole: { readonly x: number; readonly y: number; readonly r: number };
  readonly time: number;
}

// ---------------------------------------------------------------------------------------------------------
// Per-frame dynamic state
// ---------------------------------------------------------------------------------------------------------

export type GamePhase = 'menu' | 'serve' | 'play' | 'drained' | 'warp' | 'over';
export type ShotLight = 'none' | 'chain' | 'jackpot' | 'super' | 'lock' | 'root';
export type ShotName = 'LO' | 'RAMP' | 'RO' | 'SCOOP' | 'CORE';

export interface TrailSample { readonly x: number; readonly y: number; readonly speed: number }

export interface BallSnapshot {
  readonly id: number;
  /** Interpolated DRAW position (between the last two 120 Hz physics states). Rules use physics positions; draw this. */
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly radius: number;
  readonly speed: number;
  /** Lock-scoop suspense: 0 = free, else 0..1 through the hold (ball is frozen in the scoop). */
  readonly held: number;
  /** Height of the ball above the playfield (0 = rolling on it; > 0 on a wireform). */
  readonly z: number;
  /** On a wireform (no physics contact). */
  readonly riding: boolean;
  /** Oldest first, newest last; at most `visualConfig.trail.length` samples. */
  readonly trail: readonly TrailSample[];
}

export interface FlipperSnapshot {
  readonly id: 'left' | 'right';
  /** Pivot. */
  readonly x: number;
  readonly y: number;
  /** Interpolated draw angle of the bat (left: rest 0.559 down .. -0.384 up; right = PI - left). */
  readonly angle: number;
  readonly length: number;
  readonly radius: number;
  /** Button held (also true while tilted: the button is down but the coil is dead, see `feedback.tilted`). */
  readonly isPressed: boolean;
  /** Coil is driving the bat upward this frame. */
  readonly isRising: boolean;
}

export interface BumperSnapshot {
  readonly id: string; // `bumper-<zone>-<i>`
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly color: string;
  /** 0..1 light level after a kick (decays). */
  readonly flash: number;
  /** 0..1 ring pull-down while the coil fires. */
  readonly coil: number;
  /** Game-clock ms of the last kick; -Infinity if never hit (so `timeMs - lastHitMs` is always safe). */
  readonly lastHitMs: number;
}

export interface SlingSnapshot {
  readonly id: 'sling-left' | 'sling-right';
  readonly points: Polyline;
  readonly face: readonly [Vec2, Vec2];
  readonly normal: Vec2;
  readonly color: string;
  readonly flash: number;
  readonly lastHitMs: number;
}

/** Stateful targets and toys (one of each on this table). */
export interface TargetsSnapshot {
  readonly core: {
    readonly id: 'core';
    readonly x: number; readonly y: number; readonly hull: Polyline;
    /** Direct hits toward the next breach (0..hitsPerLock). */
    readonly progress: number;
    readonly hitsPerLock: number;
    readonly flash: number;
    readonly lastHitMs: number;
  };
  readonly lock: {
    readonly id: 'lock';
    readonly lit: boolean; // open for a lock
    readonly locks: number; // banks filled (0..3)
    readonly holding: boolean;
    readonly holdProgress: number; // 0..1
  };
  readonly portal: { readonly id: 'portal'; readonly active: boolean; readonly lit: boolean; readonly charge: number; readonly need: number };
  readonly jackpot: { readonly id: 'jackpot'; readonly active: boolean; readonly lit: boolean; readonly hits: number; readonly hitsToLight: number };
  readonly hazard: { readonly id: 'firewall'; readonly active: boolean; readonly x: number };
  readonly gate: { readonly id: 'gate'; readonly closed: boolean };
  readonly plunger: { readonly id: 'plunger'; readonly pull: number; readonly charge: number; readonly skillBand: { readonly lo: number; readonly hi: number }; /** Spring tension: 0 SOFT, 1 STD, 2 STIFF. */ readonly spring: number; readonly springName: string };
  readonly lanes: readonly { readonly id: string; readonly lit: boolean; readonly flash: number }[];
  /** Drop targets: down, hit flash 0..1. */
  readonly drops: { readonly down: readonly boolean[]; readonly flash: readonly number[] };
  /** Left outlane kickback: lit (armed), flash 0..1 after it fired. */
  readonly kickback: { readonly lit: boolean; readonly flash: number };
  /** Left orbit spinner: angle (rad, about the axis across the lane), angular speed (rad/s). */
  readonly spinner: { readonly angle: number; readonly speed: number };
}

export type LampState = 'off' | 'on' | 'blink';
export type LampGroup = 'shot' | 'lane' | 'target' | 'rootkey' | 'lock' | 'mode' | 'save' | 'kickback' | 'drop';

/**
 * A playfield lamp (insert, lane light, mission lamp). `level` is the intended brightness this frame (0..1,
 * already including the blink); renderers may smooth it into a filament fade. For a blinking lamp, `phase`
 * (0..1) and `rateHz` describe the blink so chases can be staggered.
 */
export interface LampSnapshot {
  readonly id: string;
  readonly group: LampGroup;
  readonly x: number;
  readonly y: number;
  readonly color: string;
  readonly state: LampState;
  readonly rateHz: number;
  readonly phase: number;
  readonly level: number;
}

export type HitKind =
  | 'bumper' | 'sling' | 'warp' | 'jackpot' | 'orbit' | 'core' | 'breach' | 'lock' | 'release' | 'skill' | 'knock' | 'tilt'
  | 'drop' | 'kickback' | 'ramp';

/** A visual hit event this frame (spark / ripple / flasher cue). Each is delivered in exactly one snapshot. */
export interface HitEvent {
  readonly kind: HitKind;
  readonly x: number;
  readonly y: number;
  /** Outward direction of the impact (for sparks); for 'tilt', nx = 1 is a full TILT, 0 a warning. */
  readonly nx: number;
  readonly ny: number;
  readonly color: string;
  /** 0..1 how big the moment is (sling 0.3 .. knocker 1). */
  readonly intensity: number;
  /** Source centre (bumpers). */
  readonly cx?: number;
  readonly cy?: number;
}

export interface FeedbackSnapshot {
  readonly score: number;
  /** The multiplier actually applied to scoring (streak x zone x overclock x root). */
  readonly multiplier: number;
  readonly streakMultiplier: number;
  readonly zoneMultiplier: number;
  readonly combo: number;
  readonly overclock: boolean;
  readonly ballsLeft: number;
  /** Tilt bob 0..1+ (warning at 0.7, TILT at 1). */
  readonly tiltLevel: number;
  readonly tiltWarning: boolean;
  /** Plumb-bob warnings on this ball (the third tilts). */
  readonly tiltWarnings: number;
  readonly tilted: boolean;
  readonly busted: boolean;
  /** Camera micro-shake: offset = dir * amp * cos(t * 75). */
  readonly cameraShake: { readonly dx: number; readonly dy: number; readonly amp: number };
  /** Camera push-in (lock suspense): amount 0..1.2 about focus (x, y); `active` while a ball is held. */
  readonly zoom: { readonly amount: number; readonly x: number; readonly y: number; readonly active: boolean };
  /** General illumination brown-out 0..1 when a big coil fires. */
  readonly giDip: number;
  /** Danger heartbeat (lock suspense / last-ball tension) 0..1. */
  readonly dangerPulse: number;
  readonly recentHitEvents: readonly HitEvent[];
  readonly chain: { readonly count: number; readonly timeLeft: number; readonly litShot: ShotName };
  readonly shots: { readonly LO: ShotLight; readonly RAMP: ShotLight; readonly RO: ShotLight; readonly SCOOP: ShotLight; readonly CORE: ShotLight };
  /** Shot combo: major shots in a row (`count`), the multiplier it pays (x1..x5) and the s left to extend it. */
  readonly shotCombo: { readonly count: number; readonly mult: number; readonly timeLeft: number };
  readonly ballSave: { readonly active: boolean; readonly timeLeft: number };
  readonly skill: { readonly armed: boolean; readonly flash: number };
  readonly mode: 'none' | 'mb' | 'root' | 'dual';
  /** DUAL LINK clock: `progress` 0..1 of the single-ball time needed (`need` s, `timeLeft` s), `active` while two balls play. */
  readonly dual: { readonly active: boolean; readonly progress: number; readonly timeLeft: number; readonly need: number };
  readonly multiball: { readonly superLit: boolean; readonly jackpotValue: number };
  readonly root: { readonly timeLeft: number; readonly keys: { readonly lock: boolean; readonly core: boolean; readonly mainframe: boolean } };
  /** Zone-1 points banked for the return. */
  readonly bank: number;
}

export type DmdAlertKind = 'info' | 'good' | 'jackpot' | 'warn' | 'warp' | 'sysop';
export type DmdAnimKind = 'lock' | 'mb' | 'skill' | 'root' | 'rootend' | 'breach' | 'knock' | 'jackpot';

/** Backglass dot-matrix display + HUD. */
export interface DmdSnapshot {
  readonly alert: {
    readonly text: string; readonly kind: DmdAlertKind; readonly t: number; readonly dur: number;
    readonly scroll: boolean; readonly color?: string;
  } | null;
  /** Full-display takeover animation. */
  readonly anim: { readonly kind: DmdAnimKind; readonly t: number; readonly dur: number; readonly n: number } | null;
  readonly player: { readonly handle: string; readonly tag: string; readonly color: string } | null;
  /**
   * What the DMD shows when no animation runs: the alert, else a status line. `flash` = blink it (7 Hz);
   * `scrollT` >= 0 = scroll from its own start (seconds into the marquee), -1 = centre it or loop it if too long.
   */
  readonly line: { readonly text: string; readonly kind: DmdAlertKind | 'idle'; readonly flash: boolean; readonly scrollT: number; readonly color?: string };
}

export interface WarpSnapshot {
  readonly active: boolean;
  readonly progress: number; // 0..1
  readonly target: number; // destination zone
  readonly swapped: boolean; // the zone already switched (past the midpoint)
  readonly message: string;
}

export interface PopupSnapshot { readonly x: number; readonly y: number; readonly text: string; readonly color: string; readonly age: number }

export interface RenderSnapshot {
  /** Increments every snapshot. */
  readonly frame: number;
  /** Game clock (ms). Use it for hit flashes and lamp phases. */
  readonly timeMs: number;
  /** Interpolation factor the ball/flipper draw positions were computed with (0..1). */
  readonly alpha: number;
  /** The game is paused (the host also passes dt = 0): freeze animation, keep the frame up. */
  readonly paused: boolean;
  readonly phase: GamePhase;
  readonly zone: number;
  readonly layout: TableStaticLayout;
  readonly balls: readonly BallSnapshot[];
  readonly flippers: readonly [FlipperSnapshot, FlipperSnapshot];
  readonly bumpers: readonly BumperSnapshot[];
  readonly slings: readonly SlingSnapshot[];
  readonly targets: TargetsSnapshot;
  readonly lamps: readonly LampSnapshot[];
  readonly feedback: FeedbackSnapshot;
  readonly dmd: DmdSnapshot;
  readonly warp: WarpSnapshot;
  readonly popups: readonly PopupSnapshot[];
  /** Controls currently held (touch-zone glow, launch hint). */
  readonly controls: { readonly left: boolean; readonly right: boolean; readonly plunger: boolean };
  /** Launch hint text ('' = none; '\n' separates lines). */
  readonly hint: string;
  /** The player's reactive status face on the apron (src/face.ts); null when nobody is playing. */
  readonly face: FaceSnapshot | null;
  /** The BBS DOOR GAME mini-playfield. While `active` the camera shows it instead of the main table. */
  readonly door: DoorSnapshot;
  /** Night -> morning cycle (SnapshotBuilder): `dawn` 0 = night .. 1 = morning, eased; `ball` = balls lost so far. */
  readonly sky: { readonly dawn: number; readonly ball: number };
  /** Set only on frames of an instant replay (src/replay.ts): what the REPLAY overlay shows. */
  readonly replay?: ReplayOverlay;
}

export interface DoorSnapshot {
  /** The ball is in the mini table (draw it, not the main table). */
  readonly active: boolean;
  /** The DOOR is lit on the main table: the middle WWW lane takes the ball. */
  readonly lit: boolean;
  readonly timeLeft: number;
  /** B, B, S down. */
  readonly targets: readonly boolean[];
  readonly jackpotLit: boolean;
  readonly jackpotValue: number;
  /** 0..1 after a hit: the three mini bumpers, the three targets; coil pull for the bumpers; the SYSOP hole. */
  readonly bumperFlash: readonly number[];
  readonly bumperCoil: readonly number[];
  readonly targetFlash: readonly number[];
  readonly holeFlash: number;
  /** Interpolated mini flipper angles (the same as the main flippers', they share the buttons). */
  readonly flipperAngles: readonly [number, number];
}

/** The instant-replay overlay (game-over highlight reel). */
export interface ReplayOverlay {
  /** The moment's name (e.g. SUPER JACKPOT) and the points it was worth. */
  readonly title: string;
  readonly points: number;
  /** Clip index (0-based) and count. */
  readonly index: number;
  readonly count: number;
  /** 0..1 through this clip. */
  readonly progress: number;
  /** Playback speed right now (1 = real time; < 1 = slow motion around the moment). */
  readonly speed: number;
  /** 0..1 fade to black between clips. */
  readonly fade: number;
  /** 'attract': the menu's saved best game (or the demo): HALL OF FAME band, TAP TO PLAY, no slow-motion tag. */
  readonly kind?: 'replay' | 'attract';
  /** Attract only: the band's label (HALL OF FAME / DEMO GAME). */
  readonly label?: string;
}

/** A renderer backend (Canvas 2D now, PixiJS later). The host owns the loop and calls these. */
export interface PinballRenderer {
  /** Create GPU / canvas resources. Resolves when the first frame can be drawn. */
  init(): Promise<void>;
  /** Draw one frame. `dt` is the real frame time in seconds (0 while paused). */
  render(snapshot: RenderSnapshot, dt: number): void;
  /** The stage (CSS px) changed size. */
  resize(width: number, height: number): void;
  /** Dynamic resolution from the frame governor (1 = full) and whether to drop decorative animation. */
  setQuality(scale: number, lite: boolean): void;
  /** Optional tilted perspective view of the table (Pixi only; touch mapping and gameplay unchanged). */
  setView3d?(on: boolean): void;
  /** Free everything. The renderer must not be used afterwards. */
  destroy(): void;
}
