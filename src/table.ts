import { makeTrack, trackAt, type WireTrack } from './wirePath';
import type RAPIERType from '@dimforge/rapier2d-compat';
import {
  BUMPER, CHAIN, COMBO, CORE, FEEL, FLIPPER, GAME, GATE, HAZARD, JACKPOT, LOCK, MIRROR_X, MULTI, NUDGE, PHYS, PLUNGER, REPLAY, ROOT,
  SHOT_ORDER, SKILL, SLING, WALLS, WARP, ZONES, type ShotId, DOOR, doorWalls, DUAL, POSTS, DROPS, KICKBACK, SPINNER, RIGHT_ORBIT, ORBIT_GATE,
  RAMP, SHOT_COMBO, MB_SHOTS,
} from './constants';
import type { Sfx } from './audio';
import type { PlayerProfile } from './characters';
import { pick, quipDuration, type SysopKey } from './sysop';

type Rapier = typeof RAPIERType;
export type Phase = 'menu' | 'serve' | 'play' | 'drained' | 'warp' | 'over';
export type AlertKind = 'info' | 'good' | 'jackpot' | 'warn' | 'warp' | 'sysop';
export type AnimKind = 'lock' | 'mb' | 'skill' | 'root' | 'rootend' | 'breach' | 'knock' | 'jackpot';
/** Full-DMD takeover animation (rendered by the backglass; purely visual). */
export interface DmdAnim { kind: AnimKind; t: number; dur: number; n: number }
export type Multi = 'none' | 'mb' | 'root' | 'dual';
export type ShotState = 'none' | 'chain' | 'jackpot' | 'super' | 'lock' | 'root';

export interface BumperState { x: number; y: number; r: number; color: string; flash: number; coil: number; cd: number }
export interface SlingState {
  pts: { x: number; y: number }[];
  a: { x: number; y: number }; // rubber face start
  b: { x: number; y: number }; // rubber face end
  nx: number; ny: number; flash: number; cd: number;
}
export interface Popup { x: number; y: number; text: string; color: string; t: number }
export interface TrailPoint { x: number; y: number; speed: number }
export interface Alert { text: string; kind: AlertKind; t: number; dur: number; prio: number; scroll: boolean; color?: string }
/** Visual-only event feed (sparks, ripples). Never read by game logic. */
export interface FxEvent {
  kind: 'bumper' | 'sling' | 'warp' | 'jackpot' | 'orbit' | 'core' | 'breach' | 'lock' | 'release' | 'skill' | 'knock' | 'tilt'
    | 'drop' | 'kickback' | 'ramp';
  x: number; y: number; // impact point
  nx: number; ny: number; // outward direction
  color: string;
  cx?: number; cy?: number; // source centre (bumpers)
}
export interface Ball {
  id: number;
  body: RAPIERType.RigidBody;
  collider: RAPIERType.Collider;
  trail: TrailPoint[];
  x: number; y: number; vx: number; vy: number; // refreshed every update
  px: number; // previous x (lane rollover crossings)
  ox: number; oy: number; // position before the latest physics step (render interpolation)
  rx: number; ry: number; // where to DRAW the ball this frame: lerp(o, x, Table.alpha)
  still: number;
  cradling: boolean;
  held: number; // > 0: held in the scoop (suspense / award), seconds left
  heldDur: number;
  /** The scoop hold locks this ball (true) or kicks it back out onto the habitrail (false). */
  holdLock: boolean;
  /** On a wireform (ramp / scoop habitrail): off the physics, moved along the path. Null on the playfield. */
  ride: Ride | null;
  /** Height of the ball centre above its resting height (0 on the playfield), now / before the step / drawn. */
  z: number; oz: number; rz: number;
  py: number; // previous y (shot lines)
}
/** A ball riding a wireform: `track` 0 = ramp lead-in, 1 = scoop lead-in, 2 = the shared run to the left inlane. */
export interface Ride { track: 0 | 1 | 2; s: number; v: number; dx: number; dy: number; blend: number }

const TRACKS: WireTrack[] = [makeTrack(RAMP.lead), makeTrack(RAMP.scoopLead), makeTrack(RAMP.merge)];
/**
 * Rule deadlines are `clock + duration + HALF_STEP`: the game clock is a running float sum, so a deadline that is an
 * exact multiple of the step would fire one step earlier or later depending on how long the Table has run (a saved
 * replay plays back on a fresh Table). Half a step keeps every comparison far from that rounding edge.
 */
const HALF_STEP = PHYS.dt / 2;
const RIDE_P = { x: 0, y: 0, z: 0, dx: 0, dy: 0 };
/**
 * `plunger` = hold-to-charge (keyboard, old touch). `pull` (0..1, touch / mouse drag in the lane) sets the plunger's pull
 * directly while it is >= 0; leave it out (or < 0) when nobody is dragging.
 */
export interface TableInput { left: boolean; right: boolean; plunger: boolean; pull?: number }
/** Per-game counters for the career layer (ranks, exploits, daily missions). Reset by start(). Never read by rules. */
export interface GameStats {
  warps: number; skills: number; locks: number; multiballs: number; mbJackpots: number; supers: number;
  cacheJackpots: number; breaches: number; roots: number; replays: number; overclocks: number;
  wwwSets: number; maxChain: number; maxStreak: number; bumpers: number; tilts: number;
  /** BBS DOOR GAME: times entered, SYSOP jackpots collected. */
  doors: number; miniJackpots: number;
  /** DUAL LINK two-ball rounds started. */
  duals: number;
  /** Drop banks cleared, kickback saves, ramps made, best shot combo. */
  dropBanks: number; kickbacks: number; ramps: number; maxCombo: number;
}
export const emptyStats = (): GameStats => ({
  warps: 0, skills: 0, locks: 0, multiballs: 0, mbJackpots: 0, supers: 0, cacheJackpots: 0, breaches: 0, roots: 0,
  replays: 0, overclocks: 0, wwwSets: 0, maxChain: 0, maxStreak: 1, bumpers: 0, tilts: 0, doors: 0, miniJackpots: 0, duals: 0,
  dropBanks: 0, kickbacks: 0, ramps: 0, maxCombo: 0,
});

/** Max distance a ball can cover in one 120 Hz step at the speed cap is ~1.9u: anything further is a teleport. */
const TELEPORT = 8;

/** Physics + game rules. DOM-free so it can run headless. */
export class Table {
  phase: Phase = 'menu';
  score = 0;
  multiplier = 1;
  ballsLeft: number = GAME.balls;
  bumperHits = 0;
  charge = 0;
  plungerPull = 0;
  /**
   * The rules' only source of randomness (feed jitter, skill band, nudge wobble, ball search, quip chances). main.ts
   * seeds it per game so a whole game can be replayed from its seed + input log (src/ghost.ts).
   */
  rng: () => number = Math.random;
  /** Spring tension index into PLUNGER.springs (0 SOFT, 1 STD, 2 STIFF); main.ts restores the saved one. */
  spring = 1;
  /** DUAL LINK: s of single-ball play on this ball, s needed for the next one, ball save end, rounds this game. */
  dualT = 0;
  dualNeed: number = DUAL.first;
  dualSaveUntil = 0;
  private dualRuns = 0;
  /** The last plunger stroke came from a drag (a too-small drag release doesn't fire). */
  private dragPull = false;
  stats: GameStats = emptyStats();
  leftAngle = FLIPPER.restAngle;
  rightAngle = Math.PI - FLIPPER.restAngle;
  /**
   * Fixed-tick simulation + interpolated rendering (how remasters decouple frame rate from game logic): physics
   * always runs at 120 Hz, and the renderer draws each moving part between its last two physics states, `alpha`
   * of the way along. Without it, 90/144 Hz displays alternate 1 and 2 steps per frame and the ball judders.
   */
  alpha = 0;
  leftDraw = FLIPPER.restAngle;
  rightDraw = Math.PI - FLIPPER.restAngle;
  private prevLeft = FLIPPER.restAngle;
  private prevRight = Math.PI - FLIPPER.restAngle;
  bumpers: BumperState[] = [];
  slings: SlingState[] = [];
  popups: Popup[] = [];
  balls: Ball[] = [];
  onPhase: (p: Phase) => void = () => {};

  // --- Net-Warp state ---
  zone = 0;
  warpCharge = 0;
  warpLit = false;
  warpsThisBall = 0; // each further warp on the same ball needs more bumper hits
  warpTimer = 0;
  warpDur = 0;
  warpTarget = 0;
  warpMsg = '';
  warpSwapped = false;
  bank = 0;
  zoneMult = 1;
  jackpotHits = 0;
  jackpotLit = false;
  hazardX = 40;

  // --- BBS DOOR GAME (mini-playfield, see DOOR in constants.ts) ---
  doorLit = false;
  /** The ball is in the DOOR GAME (set at the middle of the transition in, cleared at the middle of the way out). */
  inDoor = false;
  doorT = 0; // s left
  doorTargets: boolean[] = [false, false, false];
  doorJackpotLit = false;
  doorJackpots = 0; // collected in this visit (each pays jackpotStep more)
  doorFlash: number[] = [0, 0, 0, 0, 0, 0]; // 3 bumpers, 3 targets
  doorCoil: number[] = [0, 0, 0];
  doorHoleFlash = 0;
  private doorLitAt = 0;
  private doorCd: number[] = [0, 0, 0];
  private doorLeft!: RAPIERType.RigidBody;
  private doorRight!: RAPIERType.RigidBody;

  // --- shots, core tower, lock, multiball, root access ---
  litShot: ShotId = 'LO'; // the flashing "shoot this next" shot
  chain = 0;
  chainT = 0; // s left to make the next shot of the chain
  coreProgress = 0; // direct hits toward breaching the core (zone 1 / lock)
  coreFlash = 0;
  coreHits = 0; // visual: total hits this ball (drives crack pattern seed)
  lockLit = false;
  locks = 0; // memory banks filled (0..3)
  multi: Multi = 'none';
  mbDone: boolean[] = [false, false, false]; // jackpot shots collected this round (LO, RO, CORE)
  mbSuper = false;
  mbLevel = 0;
  mbPlayed = 0; // key 1 of 3
  breaches = 0; // key 2 of 3
  zoneJackpots = 0; // key 3 of 3
  rootT = 0; // s left of ROOT ACCESS
  rootRuns = 0;
  /** Drop targets (down = true), their hit flash, when the cleared bank pops back up (0 = not pending). */
  drops: boolean[] = [false, false, false];
  dropFlash: number[] = [0, 0, 0];
  private dropResetAt = 0;
  /** Firewall kickback in the left outlane: lit (fires once), flash after a save. */
  kickbackLit = false;
  kickbackFlash = 0;
  /** Spinner on the left orbit: angle (rad) and speed (rad/s), visual + scoring. */
  spinnerAngle = 0;
  spinnerOmega = 0;
  /** Shot combo: major shots in a row (each within SHOT_COMBO.window s of the last). */
  shotCombo = 0;
  private shotComboAt = -99;
  /** Plumb-bob warnings on this ball (the NUDGE.warnings-th tilts). */
  tiltWarnings = 0;
  /** When the next ball may drop off the wireform into the left inlane. */
  private dropReadyAt = 0;
  private loCd = 0;
  private coreResetAt = 0;
  lanes: boolean[] = [false, false, false]; // WWW rollovers
  laneFlash: number[] = [0, 0, 0];
  skillBand = { lo: 0.5, hi: 0.65 };
  skillArmed = false;
  skillFlash = 0;
  extraBalls = 0;
  replayIdx = 0;
  anim: DmdAnim | null = null;
  zoom = 0; // 0..1 camera push (lock suspense, big moments)
  zoomX = 40;
  zoomY = 60;
  dangerPulse = 0;
  giDip = 0; // general illumination sags when a big coil fires (knocker, scoop eject, multiball)
  /** Flipper solenoid state, [left, right]: current angular speed (rad/s, + = rising), weak-hold dip (rad). */
  flipOmega = [0, 0];
  flipDip = [0, 0];
  private flipEos = [false, false];

  // --- feel state ---
  combo = 0;
  overclockUntil = 0;
  tilt = 0;
  tilted = false;
  /** The game ended on a tilt drain (BUSTED screen). Presentation only. */
  busted = false;
  alert: Alert | null = null;
  /** Who is playing (select screen). Only changes DMD text and the HUD; rules, physics and scoring are identical for everyone. */
  player: PlayerProfile | null = null;
  shakeAmp = 0;
  shakeDx = 0;
  shakeDy = -1;
  hitStop = 0;
  clock = 0;
  leftHeld = false;
  rightHeld = false;
  gateClosed = false;
  fx: FxEvent[] = []; // drained by the renderer
  ballSearches = 0; // diagnostics: should stay ~0 in normal play (tests assert this)
  ballSaveUntil = 0;
  saveUsed = false;

  private world!: RAPIERType.World;
  private events!: RAPIERType.EventQueue;
  private leftBody!: RAPIERType.RigidBody;
  private rightBody!: RAPIERType.RigidBody;
  private plungerBody!: RAPIERType.RigidBody;
  private hazardBody!: RAPIERType.RigidBody;
  private hazardCollider!: RAPIERType.Collider;
  private fixed!: RAPIERType.RigidBody;
  private bumperColliders: RAPIERType.Collider[] = [];
  private dropColliders: RAPIERType.Collider[] = [];
  private flipColliders: RAPIERType.Collider[] = [];
  private flipSoft = [false, false];
  private kickers = new Map<number, { kind: 'bumper' | 'sling' | 'core' | 'door' | 'drop'; i: number }>();
  private byHandle = new Map<number, Ball>();
  private hooks!: RAPIERType.PhysicsHooks;
  private nextId = 1;
  private acc = 0;
  private timer = 0;
  private prevL = false;
  private prevR = false;
  private lPress = -9;
  private rPress = -9;
  private wasCharging = false;
  private lastHit = -9;
  private nudgeCd = 0;
  private warned = false;
  private gateCollider!: RAPIERType.Collider;
  private roCd = 0;
  private coreCd = 0;
  private warpLitAt = 0;
  private queue = 0; // balls waiting to be released from the scoop
  private queueT = 0;
  private mbSaveUntil = 0;
  private quipCd = 0;
  private skillUntil = 0;
  private launchedAt = 0;
  private laneResetAt = 0;
  private rootStartScore = 0;
  private pendingSay: { key: SysopKey; t: number; prio: number } | null = null;

  constructor(private R: Rapier, private sfx: (s: Sfx, n?: number) => void) {
    this.buildWorld();
  }

  /**
   * A brand-new physics world with every collider. Called by the constructor and by every start(): Rapier resolves
   * simultaneous contacts in an order that depends on the world's history (bodies added / removed before), so a game
   * is only bit-for-bit repeatable (saved replays, attract mode) when it starts from a fresh world.
   */
  private buildWorld(): void {
    const R = this.R;
    if (this.world) { this.world.free(); this.events.free(); }
    this.kickers.clear();
    this.byHandle.clear();
    this.balls = [];
    this.bumperColliders = [];
    this.dropColliders = [];
    this.flipSoft = [false, false];
    this.leftAngle = FLIPPER.restAngle;
    this.rightAngle = Math.PI - FLIPPER.restAngle;
    this.flipOmega = [0, 0];
    this.flipDip = [0, 0];
    this.hazardX = 40;
    this.world = new R.World({ x: 0, y: PHYS.gravity });
    this.world.timestep = PHYS.dt;
    this.events = new R.EventQueue(true);
    this.fixed = this.world.createRigidBody(R.RigidBodyDesc.fixed());
    this.buildStatic();
    this.buildBumpers(0);
    this.leftBody = this.makeFlipper(FLIPPER.leftPivot, this.leftAngle);
    this.rightBody = this.makeFlipper(FLIPPER.rightPivot, this.rightAngle);
    this.flipColliders = [this.leftBody.collider(0), this.rightBody.collider(0)];
    this.plungerBody = this.world.createRigidBody(
      R.RigidBodyDesc.kinematicPositionBased().setTranslation(PLUNGER.x, PLUNGER.restTop + PLUNGER.halfH),
    );
    this.world.createCollider(
      R.ColliderDesc.cuboid(PLUNGER.halfW, PLUNGER.halfH).setRestitution(0.2),
      this.plungerBody,
    );
    // Zone 2 "firewall" hazard: kinematic bar, disabled in zone 1
    this.hazardBody = this.world.createRigidBody(
      R.RigidBodyDesc.kinematicPositionBased().setTranslation(40, HAZARD.y),
    );
    this.hazardCollider = this.world.createCollider(
      R.ColliderDesc.roundCuboid(HAZARD.halfW - 0.8, HAZARD.halfH - 0.8, 0.8).setRestitution(HAZARD.restitution),
      this.hazardBody,
    );
    this.hazardCollider.setEnabled(false);
    this.gateCollider = this.world.createCollider(
      R.ColliderDesc.segment(GATE.a, GATE.b).setRestitution(0.25).setFriction(0.05),
      this.fixed,
    );
    // the left orbit's one-way gate: contacts are filtered per ball by `hooks` (see ORBIT_GATE)
    const og = this.world.createCollider(
      R.ColliderDesc.segment(ORBIT_GATE.a, ORBIT_GATE.b).setRestitution(0.3).setFriction(0.05)
        .setActiveHooks(R.ActiveHooks.FILTER_CONTACT_PAIRS),
      this.fixed,
    );
    const ga = ORBIT_GATE.a, gdx = ORBIT_GATE.b.x - ga.x, gdy = ORBIT_GATE.b.y - ga.y, gl = Math.hypot(gdx, gdy);
    const gnx = gdy / gl, gny = -gdx / gl; // normal toward the playfield above the flap
    this.hooks = {
      filterContactPair: (c1, c2) => {
        const b = this.byHandle.get(c1 === og.handle ? c2 : c1);
        if (!b) return R.SolverFlags.COMPUTE_IMPULSE;
        // the ball's position from the last step (a body can't be read while the world steps)
        return (b.x - ga.x) * gnx + (b.y - ga.y) * gny > 0 ? R.SolverFlags.COMPUTE_IMPULSE : null;
      },
      filterIntersectionPair: () => true,
    };
    this.buildDoor();
    this.spawnBall();
  }

  // ---------- construction ----------
  /** The DOOR GAME island: walls, mini bumpers, BBS targets and two mini flippers, far from the main table. */
  private buildDoor(): void {
    const R = this.R, X = DOOR.x0, Y = DOOR.y0;
    const v = new Float32Array(doorWalls().flatMap(([x, y]) => [X + x, Y + y]));
    this.world.createCollider(R.ColliderDesc.polyline(v).setRestitution(PHYS.wallRestitution).setFriction(0.05), this.fixed);
    DOOR.bumpers.forEach((b, i) => {
      const c = this.world.createCollider(
        R.ColliderDesc.ball(DOOR.bumperR).setTranslation(X + b.x, Y + b.y).setRestitution(BUMPER.restitution)
          .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
        this.fixed,
      );
      this.kickers.set(c.handle, { kind: 'door', i });
    });
    DOOR.targets.forEach((t, i) => {
      const c = this.world.createCollider(
        R.ColliderDesc.ball(DOOR.targetR).setTranslation(X + t.x, Y + t.y).setRestitution(0.45)
          .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
        this.fixed,
      );
      this.kickers.set(c.handle, { kind: 'door', i: 3 + i });
    });
    const F = DOOR.flipper;
    this.doorLeft = this.makeFlipper({ x: X + F.left.x, y: Y + F.left.y }, this.leftAngle, F.length, F.radius);
    this.doorRight = this.makeFlipper({ x: X + F.right.x, y: Y + F.right.y }, this.rightAngle, F.length, F.radius);
  }

  private buildStatic(): void {
    const R = this.R;
    for (const line of WALLS) {
      const v = new Float32Array(line.flatMap(([x, y]) => [x, y]));
      this.world.createCollider(R.ColliderDesc.polyline(v).setRestitution(PHYS.wallRestitution).setFriction(0.05), this.fixed);
    }
    // Slingshots (left + mirrored right)
    const left = SLING.left;
    const right = left.map((p) => ({ x: MIRROR_X - p.x, y: p.y })).reverse();
    [left, right].forEach((pts, i) => {
      // hitting face = edge from pts[0] to pts[2] on the left tri; normal points into the playfield
      const a = i === 0 ? pts[0] : pts[2];
      const b = i === 0 ? pts[2] : pts[0];
      const dx = b.x - a.x, dy = b.y - a.y;
      const n = Math.hypot(dx, dy);
      let nx = dy / n, ny = -dx / n;
      const sign = i === 0 ? 1 : -1;
      if (Math.sign(nx) !== sign) { nx = -nx; ny = -ny; }
      const verts = new Float32Array(pts.flatMap((p) => [p.x, p.y]));
      const desc = R.ColliderDesc.convexHull(verts);
      if (!desc) return;
      const c = this.world.createCollider(
        desc.setRestitution(SLING.restitution).setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
        this.fixed,
      );
      this.kickers.set(c.handle, { kind: 'sling', i });
      this.slings.push({ pts, a, b, nx, ny, flash: 0, cd: 0 });
    });
    // Rubber posts on the outlane dividers
    for (const p of POSTS) {
      this.world.createCollider(R.ColliderDesc.ball(p.r).setTranslation(p.x, p.y).setRestitution(0.55).setFriction(0.1), this.fixed);
    }
    // Drop targets: thin blocks in front of the left funnel bump; a hit drops one (its collider is switched off)
    DROPS.targets.forEach((d, i) => {
      const c = this.world.createCollider(
        R.ColliderDesc.cuboid(DROPS.halfLen, DROPS.halfThick).setTranslation(d.x, d.y).setRotation(d.angle)
          .setRestitution(0.3).setFriction(0.1).setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
        this.fixed,
      );
      this.kickers.set(c.handle, { kind: 'drop', i });
      this.dropColliders.push(c);
    });
    // Centre "server tower": pointed hull so nothing can rest on top of it
    const hv = new Float32Array(CORE.hull.flatMap((p) => [CORE.x + p.x, CORE.y + p.y]));
    const hd = R.ColliderDesc.convexHull(hv);
    if (hd) {
      const c = this.world.createCollider(
        hd.setRestitution(0.35).setFriction(0.05).setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
        this.fixed,
      );
      this.kickers.set(c.handle, { kind: 'core', i: 0 });
    }
  }

  /** (Re)build the bumper cluster for a zone. */
  private buildBumpers(z: number): void {
    const R = this.R;
    for (const c of this.bumperColliders) {
      this.kickers.delete(c.handle);
      this.world.removeCollider(c, false);
    }
    this.bumperColliders = [];
    this.bumpers = [];
    ZONES[z].bumpers.forEach((p, i) => {
      const c = this.world.createCollider(
        R.ColliderDesc.ball(BUMPER.radius)
          .setTranslation(p.x, p.y)
          .setRestitution(BUMPER.restitution)
          .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
        this.fixed,
      );
      this.kickers.set(c.handle, { kind: 'bumper', i });
      this.bumperColliders.push(c);
      this.bumpers.push({ x: p.x, y: p.y, r: BUMPER.radius, color: p.color, flash: 0, coil: 0, cd: 0 });
    });
  }

  private makeFlipper(pivot: { x: number; y: number }, angle: number, length = FLIPPER.length, r = FLIPPER.radius): RAPIERType.RigidBody {
    const R = this.R;
    const body = this.world.createRigidBody(
      R.RigidBodyDesc.kinematicPositionBased().setTranslation(pivot.x, pivot.y).setRotation(angle),
    );
    // Capsule-like collider whose base cap is centred ON the pivot (so it doesn't move as the flipper swings)
    // and whose tip reaches FLIPPER.length.
    const hx = (length - r) / 2;
    this.world.createCollider(
      R.ColliderDesc.roundCuboid(hx, 0.1, r)
        .setTranslation(hx, 0)
        .setRestitution(FLIPPER.restitution)
        .setFriction(0.3),
      body,
    );
    return body;
  }

  // ---------- balls ----------
  private createBall(p: { x: number; y: number }): Ball {
    const R = this.R;
    const body = this.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(p.x, p.y)
        .setCcdEnabled(PHYS.ccd)
        .setLinearDamping(PHYS.ballLinearDamping),
    );
    const collider = this.world.createCollider(
      R.ColliderDesc.ball(PHYS.ballRadius)
        .setRestitution(PHYS.ballRestitution)
        .setRestitutionCombineRule(R.CoefficientCombineRule.Min)
        .setFriction(PHYS.ballFriction)
        .setDensity(1)
        .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
      body,
    );
    const b: Ball = {
      id: this.nextId++, body, collider, trail: [], x: p.x, y: p.y, vx: 0, vy: 0, px: p.x, py: p.y,
      ox: p.x, oy: p.y, rx: p.x, ry: p.y, still: 0, cradling: false, held: 0, heldDur: 0, holdLock: false,
      ride: null, z: 0, oz: 0, rz: 0,
    };
    this.byHandle.set(collider.handle, b);
    this.balls.push(b);
    return b;
  }

  private removeBall(b: Ball): void {
    this.byHandle.delete(b.collider.handle);
    this.world.removeRigidBody(b.body);
    this.balls = this.balls.filter((o) => o !== b);
  }

  private clearBalls(): void {
    for (const b of [...this.balls]) this.removeBall(b);
  }

  /** Replace every ball with one fresh ball (in the plunger lane unless `at` is given). */
  private spawnBall(at?: { x: number; y: number }): void {
    this.clearBalls();
    const p = at ?? { x: PLUNGER.x, y: PLUNGER.restTop - PHYS.ballRadius - 0.2 };
    this.createBall(p);
    this.setGate(false);
    if (!at) this.newSkillBand();
  }

  /**
   * Add a ball to a running game (multiball release, saves, root re-fires, DUAL LINK): it is kicked up out of the scoop
   * onto the habitrail and rides it down to the left inlane (the merge queue spaces it from any other ball).
   */
  private addFeedBall(): void {
    const b = this.createBall({ x: LOCK.feed.x, y: LOCK.feed.y });
    this.startRide(b, 1, RAMP.speed.scoop);
    this.setGate(true);
    this.pushFx({ kind: 'release', x: LOCK.feed.x, y: LOCK.feed.y, nx: 0, ny: -1, color: '#ffffff' });
    this.sfx('release');
    this.giDip = Math.max(this.giDip, 0.5);
    this.shake(-1, 0, 1);
  }

  // ---------- wireforms ----------
  /** Lift a ball off the playfield onto a track (its body is switched off; stepRide moves it). */
  private startRide(b: Ball, track: 0 | 1, v: number): void {
    const t = TRACKS[track], p0 = [t.x[0], t.y[0], t.z[0]];
    b.held = 0;
    b.holdLock = false;
    b.cradling = false;
    b.body.setLinvel({ x: 0, y: 0 }, true);
    b.body.setEnabled(false);
    b.body.setLinearDamping(PHYS.ballLinearDamping);
    // start from where the ball really is and blend onto the path over the first few units (no visible jump)
    b.ride = { track, s: 0, v, dx: b.x - p0[0], dy: b.y - p0[1], blend: Math.min(8, t.len) };
    b.z = Math.max(0, p0[2] - PHYS.ballRadius);
  }

  /** The point a ball sits at when it drops off the shared run into the left inlane. */
  private get dropPoint(): [number, number, number] {
    return RAMP.merge[RAMP.merge.length - 1];
  }

  /** The inlane under the drop is clear and the last drop was long enough ago. */
  private dropClear(): boolean {
    if (this.clock < this.dropReadyAt) return false;
    const [x, y] = this.dropPoint;
    for (const o of this.balls) {
      if (o.ride || o.held > 0) continue;
      if (Math.hypot(o.x - x, o.y - y) < RAMP.dropClear) return false;
    }
    return true;
  }

  /**
   * Move a riding ball along its track. Lead-ins join the shared run only when its first `spacing` units are free;
   * on the shared run a ball never closes to within `spacing` of the one ahead; the last one waits at the end until
   * `dropClear()`. So two balls can never touch on the wires or land on each other in the inlane.
   */
  private stepRide(b: Ball, dt: number): void {
    const r = b.ride as Ride;
    let t = TRACKS[r.track];
    if (r.track === 2) r.v = Math.max(r.v, RAMP.speed.merge);
    let next = r.s + r.v * dt;
    // never close to within `spacing` of a ball ahead on the same track (two feeds at once: the later one waits)
    const bi = this.balls.indexOf(b);
    this.balls.forEach((o, oi) => {
      const or = o.ride;
      if (o !== b && or && or.track === r.track && (or.s > r.s || (or.s === r.s && oi < bi))) next = Math.min(next, or.s - RAMP.spacing);
    });
    next = Math.max(r.s, next);
    if (r.track !== 2 && next >= t.len) {
      const blocked = this.balls.some((o) => o !== b && o.ride?.track === 2 && o.ride.s < RAMP.spacing);
      if (blocked) next = t.len;
      else {
        r.track = 2;
        next -= t.len;
        r.dx = 0; r.dy = 0;
        t = TRACKS[2];
      }
    }
    if (r.track === 2) {
      for (const o of this.balls) {
        if (o !== b && o.ride?.track === 2 && o.ride.s > r.s) next = Math.min(next, o.ride.s - RAMP.spacing);
      }
      if (next >= t.len) {
        next = t.len;
        if (this.dropClear()) { this.endRide(b); return; }
      }
    }
    r.s = Math.max(r.s, next);
    trackAt(t, r.s, RIDE_P);
    const k = r.blend > 0 ? Math.max(0, 1 - r.s / r.blend) : 0;
    const x = RIDE_P.x + r.dx * k, y = RIDE_P.y + r.dy * k;
    b.body.setTranslation({ x, y }, false);
    b.x = x; b.y = y; b.px = x; b.py = y; b.vx = 0; b.vy = 0;
    b.z = Math.max(0, RIDE_P.z - PHYS.ballRadius);
  }

  /** Off the end of the shared run: back on the playfield, rolling down the left inlane. */
  private endRide(b: Ball): void {
    const [x, y] = this.dropPoint;
    trackAt(TRACKS[2], TRACKS[2].len, RIDE_P);
    const dx = RIDE_P.dx, dy = RIDE_P.dy, d = 1;
    b.ride = null;
    b.z = 0;
    b.body.setTranslation({ x, y }, true);
    b.body.setEnabled(true);
    b.body.setLinvel({ x: (dx / d) * 45, y: (dy / d) * 45 }, true);
    b.x = x; b.y = y; b.px = x; b.py = y; b.still = 0;
    this.dropReadyAt = this.clock + RAMP.dropGap + HALF_STEP;
    this.sfx('lane', 0);
  }

  private setGate(closed: boolean): void {
    this.gateClosed = closed;
    this.gateCollider?.setEnabled(closed);
  }

  private newSkillBand(): void {
    const c = 0.38 + this.rng() * 0.52;
    this.skillBand = { lo: c - SKILL.bandW / 2, hi: c + SKILL.bandW / 2 };
    this.skillArmed = false;
  }

  // ---------- public API ----------
  /** The ball the HUD and tests follow (the oldest one in play). */
  private get ball(): RAPIERType.RigidBody {
    return this.balls[0].body;
  }
  get ballPos(): { x: number; y: number } {
    const b = this.balls[0];
    return { x: b.x, y: b.y };
  }
  get ballVel(): { x: number; y: number } {
    const b = this.balls[0];
    return { x: b.vx, y: b.vy };
  }
  get overclock(): boolean {
    return this.clock < this.overclockUntil;
  }
  get totalMult(): number {
    return this.multiplier * this.zoneMult * (this.overclock ? COMBO.overclockMult : 1) * (this.multi === 'root' ? ROOT.mult : 1) * (this.multi === 'dual' ? DUAL.mult : 1);
  }
  /** Bumper hits needed to light the portal for the next warp of this ball. */
  get warpNeed(): number {
    return WARP.chargeHits + WARP.chargeStep * this.warpsThisBall;
  }
  get warpProgress(): number {
    return this.warpDur > 0 ? 1 - this.warpTimer / this.warpDur : 0;
  }
  get rootKeys(): { lock: boolean; core: boolean; mainframe: boolean } {
    return { lock: this.mbPlayed > 0, core: this.breaches >= ROOT.coreBreaches, mainframe: this.zoneJackpots > 0 };
  }
  get rootReady(): boolean {
    const k = this.rootKeys;
    return k.lock && k.core && k.mainframe;
  }
  get jackpotValue(): number {
    return MULTI.jackpot + MULTI.jackpotStep * this.mbLevel;
  }
  /** 0..1: how far the longest-held ball is through its lock suspense. */
  get holdProgress(): number {
    let best = 0;
    for (const b of this.balls) if (b.held > 0) best = Math.max(best, 1 - b.held / b.heldDur);
    return best;
  }
  get holding(): boolean {
    return this.balls.some((b) => b.held > 0);
  }
  /** How a shot should be lit right now. */
  shotState(id: ShotId): ShotState {
    if (this.multi === 'mb') {
      if (this.mbSuper) return id === 'SCOOP' ? 'super' : 'none';
      const i = MB_SHOTS.indexOf(id);
      return i >= 0 && !this.mbDone[i] ? 'jackpot' : 'none';
    }
    if (this.multi === 'root') return id === 'CORE' ? 'none' : 'root';
    if (id === 'SCOOP' && this.lockReady) return 'lock';
    return this.litShot === id ? 'chain' : 'none';
  }

  /** The scoop will lock the next ball (lit by the drop bank, single-ball zone-0 play, banks left). */
  get lockReady(): boolean {
    return this.zone === 0 && this.lockLit && this.multi === 'none' && this.locks < LOCK.banks;
  }

  /** The combo multiplier the next major shot in the window would get (1 = none running). */
  get comboMult(): number {
    return this.clock - this.shotComboAt < SHOT_COMBO.window + HALF_STEP ? Math.min(SHOT_COMBO.max, this.shotCombo) : 1;
  }

  start(): void {
    // every game starts from the same physics state and time 0 (see buildWorld)
    this.buildWorld();
    this.clock = 0;
    this.ballSaveUntil = 0; this.coreResetAt = 0; this.doorLitAt = 0; this.dropReadyAt = 0; this.dropResetAt = 0;
    this.dualSaveUntil = 0; this.lPress = -9; this.rPress = -9; this.laneResetAt = 0; this.lastHit = -9; this.launchedAt = 0;
    this.loCd = 0; this.roCd = 0; this.mbSaveUntil = 0; this.overclockUntil = 0; this.shotComboAt = -99; this.skillUntil = 0;
    this.warpLitAt = 0; this.pendingSay = null;
    this.score = 0;
    this.stats = emptyStats();
    this.ballsLeft = GAME.balls;
    this.popups = [];
    this.alert = null;
    this.anim = null;
    this.warpCharge = 0; // link progress carries over between balls, but not between games
    this.warpLit = false;
    this.locks = 0;
    this.lockLit = false;
    this.coreProgress = 0;
    this.multi = 'none';
    this.queue = 0;
    this.mbLevel = 0;
    this.mbPlayed = 0;
    this.breaches = 0;
    this.zoneJackpots = 0;
    this.rootRuns = 0;
    this.extraBalls = 0;
    this.replayIdx = 0;
    this.chain = 0;
    this.chainT = 0;
    this.litShot = 'LO';
    this.doorLit = false;
    this.dualNeed = DUAL.first;
    this.dualRuns = 0;
    this.kickbackLit = false;
    this.raiseDrops();
    this.coreResetAt = 0;
    this.dropReadyAt = 0;
    this.resetBallState();
    this.setPhase('serve');
    this.spawnBall();
    if (!this.callout('launch', 'info', 2)) this.say('start', 2, true);
  }

  /** The player's own DMD line (launch / combo / tilt warning), in their colour. False when nobody is selected. */
  private callout(key: 'launch' | 'combo' | 'tilt', kind: AlertKind, prio: number, dur = 0): boolean {
    const p = this.player;
    if (!p) return false;
    const text = p.callouts[key].toUpperCase();
    this.showAlert(text, kind, Math.max(dur, quipDuration(text)), prio, text.length * 6 > 106);
    if (this.alert?.text === text) this.alert.color = p.color;
    return true;
  }

  /** Per-ball reset (new ball or new game). */
  private resetBallState(): void {
    this.setZone(0);
    this.inDoor = false;
    this.doorT = 0;
    this.multiplier = 1;
    this.bumperHits = 0;
    this.warpsThisBall = 0;
    this.bank = 0;
    this.combo = 0;
    this.overclockUntil = 0;
    this.tilt = 0;
    this.tilted = false;
    this.busted = false;
    this.warned = false;
    this.saveUsed = false;
    this.ballSaveUntil = 0;
    this.multi = 'none';
    this.queue = 0;
    this.mbSuper = false;
    this.mbDone = [false, false, false];
    this.lanes = [false, false, false];
    this.laneResetAt = 0;
    this.skillArmed = false;
    this.chain = 0;
    this.chainT = 0;
    this.zoom = 0;
    this.dualT = 0;
    this.dualSaveUntil = 0;
    this.tiltWarnings = 0;
    this.shotCombo = 0;
    this.shotComboAt = -99;
  }

  /** Pop the drop targets back up. */
  private raiseDrops(): void {
    this.drops = [false, false, false];
    this.dropResetAt = 0;
    for (const c of this.dropColliders) c.setEnabled(true);
  }

  private setZone(z: number): void {
    this.zone = z;
    this.zoneMult = ZONES[z].baseMult;
    this.jackpotHits = 0;
    this.jackpotLit = false;
    this.buildBumpers(z);
    this.hazardCollider.setEnabled(z === 1);
  }

  private setPhase(p: Phase): void {
    this.phase = p;
    this.onPhase(p);
  }

  showAlert(text: string, kind: AlertKind, dur = 1.6, prio = 1, scroll = false): void {
    if (this.alert && this.alert.t < this.alert.dur && this.alert.prio > prio) return;
    this.alert = { text, kind, t: 0, dur, prio, scroll };
  }

  /** A SysOp one-liner on the DMD. Rate-limited unless forced; never overrides a higher-priority alert. */
  private say(key: SysopKey, prio = 1, force = false, extra = ''): void {
    if (!force && this.quipCd > 0) return;
    const text = (pick(key) + extra).toUpperCase();
    const dur = quipDuration(text);
    this.quipCd = Math.max(3, dur + 1);
    this.showAlert(text, 'sysop', dur, prio, text.length * 6 > 106);
  }

  playAnim(kind: AnimKind, dur: number, n = 0): void {
    this.anim = { kind, t: 0, dur, n };
  }

  private pushFx(e: FxEvent): void {
    this.fx.push(e);
    if (this.fx.length > 48) this.fx.shift(); // headless runs never drain it
  }

  private shake(dx: number, dy: number, amp: number): void {
    const n = Math.hypot(dx, dy) || 1;
    this.shakeDx = dx / n;
    this.shakeDy = dy / n;
    this.shakeAmp = Math.min(FEEL.shakeMax, Math.max(this.shakeAmp, amp));
  }

  private inLane(b: Ball): boolean {
    return b.x > PLUNGER.laneLeft + 1 && b.y > 125;
  }
  private ballInLane(): boolean {
    return this.balls.length > 0 && this.inLane(this.balls[0]);
  }

  private launch(power01: number): void {
    if (!this.ballInLane()) return;
    const sp = PLUNGER.springs[this.spring] ?? PLUNGER.springs[1];
    const v = sp.min + (sp.max - sp.min) * power01;
    this.ball.setLinvel({ x: 0, y: -v }, true);
    if (!this.saveUsed && this.zone === 0) this.ballSaveUntil = this.clock + GAME.ballSave;
    if (this.phase === 'serve') this.judgeSkill(power01);
    this.launchedAt = this.clock;
    this.setPhase('play');
    this.shake(0, 1, 0.6 + power01 * 1.1); // recoil: the cabinet kicks back as the plunger fires
    this.sfx('plunger', Math.round(power01 * 10));
  }

  private judgeSkill(p: number): void {
    const { lo, hi } = this.skillBand;
    if (p >= lo && p <= hi) {
      this.skillArmed = true;
      this.skillUntil = this.clock + SKILL.window;
    } else {
      this.skillArmed = false;
      if (this.rng() < 0.5) this.say('skillMiss', 1);
    }
  }

  /** Nudge the table. dir: +1 from left (ball goes right), -1 from right, 0 straight up. */
  nudge(dir: number): void {
    if (this.phase !== 'play' || this.nudgeCd > 0 || this.tilted || this.balls.every((b) => this.inLane(b) || b.held > 0 || b.ride)) return;
    this.nudgeCd = NUDGE.cooldown;
    for (const b of this.balls) {
      if (b.held > 0 || b.ride || this.inLane(b)) continue;
      const v = b.body.linvel();
      b.body.setLinvel({ x: v.x + dir * NUDGE.vx + (this.rng() - 0.5) * 4, y: v.y - NUDGE.vy }, true);
    }
    this.shake(dir, -1, 1.1);
    this.sfx('nudge');
    // the plumb bob: a nudge while it still swings from the last one touches the ring (a warning); the 3rd tilts
    this.tilt += NUDGE.tiltPer;
    if (this.tilt >= NUDGE.warnAt) this.tiltWarnings++;
    if (this.tiltWarnings >= NUDGE.warnings) {
      this.tilted = true;
      this.stats.tilts++;
      this.showAlert('SYSTEM TILT', 'warn', 3, 4);
      this.say('tilt', 4, true);
      this.sfx('tilt');
      this.pushFx({ kind: 'tilt', x: 45, y: 9, nx: 1, ny: 0, color: '#ff2a2a' });
    } else if (this.tilt >= NUDGE.warnAt) {
      const first = !this.warned;
      this.warned = true;
      if (!(first && this.callout('tilt', 'warn', 3, 1.6))) this.showAlert(this.tiltWarnings >= 2 ? 'DANGER  DANGER' : 'DANGER', 'warn', 1.6, 3);
      this.sfx('warn');
      this.pushFx({ kind: 'tilt', x: 45, y: 9, nx: 0, ny: 0, color: '#ff2a2a' });
    } else if (this.rng() < 0.35) this.say('nudge', 1);
  }

  /** Next spring tension (SOFT -> STD -> STIFF -> SOFT). Only while a ball waits in the lane and nobody is pulling. */
  cycleSpring(): boolean {
    if (!(this.phase === 'serve' || this.phase === 'play') || !this.ballInLane() || this.charge > 0) return false;
    this.spring = (this.spring + 1) % PLUNGER.springs.length;
    this.showAlert(`SPRING ${PLUNGER.springs[this.spring].name}`, 'info', 1.1, 2);
    this.sfx('select');
    return true;
  }

  get springName(): string {
    return PLUNGER.springs[this.spring]?.name ?? 'STD';
  }

  /** 0..1 progress of the DUAL LINK clock (1 = ready, waiting for single-ball zone-0 play). */
  get dualProgress(): number {
    return this.multi === 'dual' ? 1 : Math.min(1, this.dualT / this.dualNeed);
  }

  update(frameDt: number, input: TableInput): void {
    this.clockless(frameDt);
    if (this.phase === 'warp') {
      this.updateWarp(frameDt);
      this.syncBalls();
      this.interp(true);
      return;
    }
    let snap = false;
    if (this.hitStop > 0) {
      this.hitStop -= frameDt; // freeze physics for a few ms on big moments
    } else {
      this.acc += Math.min(frameDt, 0.05);
      while (this.acc >= PHYS.dt) {
        this.acc -= PHYS.dt;
        this.snapshot();
        this.step(PHYS.dt, input);
        // a warp or hit-stop started mid-frame: don't keep simulating the rest of this frame
        if ((this.phase as Phase) === 'warp' || this.hitStop > 0) {
          this.acc = 0;
          snap = true;
          break;
        }
      }
    }
    this.syncBalls();
    this.interp(snap);
    for (const b of this.balls) {
      b.trail.push({ x: b.rx, y: b.ry, speed: Math.hypot(b.vx, b.vy) });
      if (b.trail.length > 18) b.trail.shift();
    }

    // Balls waiting in the scoop feed (multiball / root access / saves) come out one at a time
    if (this.queue > 0 && this.phase === 'play') {
      this.queueT -= frameDt;
      if (this.queueT <= 0) {
        this.addFeedBall();
        this.queue--;
        this.queueT = MULTI.releaseGap;
      }
    }

    // Timers / game flow (frame rate)
    if (this.phase === 'drained') {
      this.timer -= frameDt;
      if (this.timer <= 0) {
        if (this.ballsLeft > 0) {
          this.spawnBall();
          this.resetBallState();
          this.setPhase('serve');
        } else {
          this.sfx('over');
          // a BUSTED game keeps its (long, scrolling) busted line instead of the game-over quip
          if (!this.busted) this.say('over', 3, true);
          this.setPhase('over');
        }
      }
    }
  }

  /** Remember where everything was before a physics step (the "from" end of the render interpolation). */
  private snapshot(): void {
    for (const b of this.balls) {
      const p = b.body.translation();
      b.ox = p.x; b.oy = p.y; b.oz = b.z;
    }
    this.prevLeft = this.leftAngle;
    this.prevRight = this.rightAngle;
  }

  /** Render positions for this frame. `snap`: no interpolation (warp, hit-stop, frozen frames). */
  private interp(snap: boolean): void {
    const a = snap ? 1 : Math.min(1, this.acc / PHYS.dt);
    this.alpha = a;
    for (const b of this.balls) {
      // a ball that jumped (spawn, warp, lock feed) is drawn where it is, never smeared across the table
      if (snap || Math.abs(b.x - b.ox) + Math.abs(b.y - b.oy) > TELEPORT) { b.ox = b.x; b.oy = b.y; b.oz = b.z; }
      b.rx = b.ox + (b.x - b.ox) * a;
      b.ry = b.oy + (b.y - b.oy) * a;
      b.rz = b.oz + (b.z - b.oz) * a;
    }
    this.leftDraw = this.prevLeft + (this.leftAngle - this.prevLeft) * a;
    this.rightDraw = this.prevRight + (this.rightAngle - this.prevRight) * a;
  }

  private syncBalls(): void {
    for (const b of this.balls) {
      const p = b.body.translation();
      const v = b.body.linvel();
      b.x = p.x; b.y = p.y; b.vx = v.x; b.vy = v.y;
    }
  }

  /** Visual-only decay that runs every frame regardless of phase. */
  private clockless(dt: number): void {
    for (const b of this.bumpers) {
      b.flash = Math.max(0, b.flash - dt * 4);
      b.coil = Math.max(0, b.coil - dt / BUMPER.coilPulse);
    }
    this.giDip = Math.max(0, this.giDip - dt * 3.2);
    for (let i = 0; i < 6; i++) this.doorFlash[i] = Math.max(0, this.doorFlash[i] - dt * 4);
    for (let i = 0; i < 3; i++) this.doorCoil[i] = Math.max(0, this.doorCoil[i] - dt / BUMPER.coilPulse);
    this.doorHoleFlash = Math.max(0, this.doorHoleFlash - dt * 1.5);
    for (const s of this.slings) s.flash = Math.max(0, s.flash - dt * 5);
    for (let i = 0; i < 3; i++) this.dropFlash[i] = Math.max(0, this.dropFlash[i] - dt * 3);
    this.kickbackFlash = Math.max(0, this.kickbackFlash - dt * 1.5);
    this.spinnerOmega *= Math.exp(-dt * 1.4);
    if (Math.abs(this.spinnerOmega) < 0.3) this.spinnerOmega = 0;
    this.spinnerAngle = (this.spinnerAngle + this.spinnerOmega * dt) % (Math.PI * 2);
    for (const p of this.popups) p.t += dt;
    this.popups = this.popups.filter((p) => p.t < 1.2);
    this.shakeAmp *= Math.exp(-dt * FEEL.shakeDecay);
    this.coreFlash = Math.max(0, this.coreFlash - dt * 3.5);
    this.skillFlash = Math.max(0, this.skillFlash - dt * 1.6);
    this.dangerPulse = Math.max(0, this.dangerPulse - dt * 2);
    for (let i = 0; i < 3; i++) this.laneFlash[i] = Math.max(0, this.laneFlash[i] - dt * 2.2);
    this.quipCd = Math.max(0, this.quipCd - dt);
    if (this.alert) {
      this.alert.t += dt;
      if (this.alert.t > this.alert.dur) this.alert = null;
    }
    if (this.anim) {
      this.anim.t += dt;
      if (this.anim.t > this.anim.dur) this.anim = null;
    }
    // camera push: tension builds while a ball is being locked in the scoop, then relaxes with a pulse
    const hb = this.balls.find((b) => b.held > 0 && b.holdLock);
    const target = hb ? 0.35 + 0.65 * (1 - hb.held / hb.heldDur) : 0;
    this.zoom += (target - this.zoom) * (1 - Math.exp(-dt * (hb ? 9 : 5)));
    if (hb) { this.zoomX = hb.x; this.zoomY = hb.y; }
    this.nudgeCd = Math.max(0, this.nudgeCd - dt);
    this.tilt = Math.max(0, this.tilt - NUDGE.tiltDecay * dt);
  }

  // ---------- warp transitions ----------
  private beginWarp(target: number, msg: string): void {
    this.warpTarget = target;
    this.warpDur = target === 0 ? WARP.backDuration : WARP.duration;
    this.warpTimer = this.warpDur;
    this.warpMsg = msg;
    this.warpSwapped = false;
    this.hitStop = 0;
    this.ball.setLinvel({ x: 0, y: 0 }, true);
    this.setPhase('warp');
  }

  private updateWarp(dt: number): void {
    this.warpTimer -= dt;
    // swap zone layout under cover of the tunnel effect
    if (!this.warpSwapped && this.warpProgress >= 0.5) {
      this.warpSwapped = true;
      if (this.warpTarget === 2) this.openDoor();
      else this.setZone(this.warpTarget);
      if (this.warpTarget === 2) {
        // the door: the ball drops in at the top of the mini table
      } else if (this.warpTarget === 1) {
        const dir = this.rng() < 0.5 ? -1 : 1;
        this.spawnBall(WARP.entry);
        this.ball.setLinvel({ x: dir * 14, y: 22 }, true);
        this.showAlert('GEOCITIES VOID 2X', 'warp', 2.2, 2);
      } else {
        this.inDoor = false;
        this.spawnBall();
      }
    }
    if (this.warpTimer <= 0) {
      this.warpDur = 0;
      if (this.warpTarget !== 0) {
        this.setPhase('play');
      } else {
        this.setPhase('serve');
      }
    }
  }

  // ---------- simulation ----------
  private step(dt: number, input: TableInput): void {
    this.clock += dt;
    if (this.pendingSay && this.clock >= this.pendingSay.t) {
      const ps = this.pendingSay;
      this.pendingSay = null;
      this.say(ps.key, ps.prio, true);
    }
    const playable = this.phase === 'serve' || this.phase === 'play';
    const live = playable && !this.tilted; // tilt kills the flippers
    const L = live && input.left;
    const Rt = live && input.right;
    if (L && !this.prevL) { this.lPress = this.clock; this.sfx('flip'); this.shake(0, 1, 0.22); }
    if (Rt && !this.prevR) { this.rPress = this.clock; this.sfx('flip'); this.shake(0, 1, 0.22); }
    this.prevL = L;
    this.prevR = Rt;
    this.leftHeld = L;
    this.rightHeld = Rt;

    // Flippers: kinematic, driven by a solenoid model (accelerating kick, end-of-stroke stop, weak hold)
    this.leftAngle = this.moveFlipper(0, this.leftAngle, L, dt);
    this.rightAngle = this.moveFlipper(1, this.rightAngle, Rt, dt);
    this.leftBody.setNextKinematicRotation(this.leftAngle);
    this.rightBody.setNextKinematicRotation(this.rightAngle);
    // a bat held up (not rising) has its rubber pressed flat: a ball landing on it dies there (live catch)
    for (let i = 0; i < 2; i++) {
      const soft = (i === 0 ? L : Rt) && this.flipOmega[i] <= 0.5;
      if (soft !== this.flipSoft[i]) {
        this.flipSoft[i] = soft;
        this.flipColliders[i].setRestitution(soft ? FLIPPER.heldRestitution : FLIPPER.restitution);
      }
    }
    this.doorLeft.setNextKinematicRotation(this.leftAngle); // the mini flippers share the buttons and the angles
    this.doorRight.setNextKinematicRotation(this.rightAngle);

    // Plunger
    const drag = input.pull !== undefined && input.pull >= 0;
    const charging = playable && (input.plunger || drag) && this.ballInLane();
    if (charging) {
      this.dragPull = drag;
      this.charge = drag ? Math.min(1, Math.max(0, input.pull as number)) : Math.min(1, this.charge + dt / PLUNGER.chargeTime);
      this.plungerPull = this.charge * PLUNGER.maxPull;
    } else {
      if (this.wasCharging) {
        if (!this.dragPull || this.charge >= PLUNGER.minFire) this.launch(this.charge);
        this.charge = 0;
        this.dragPull = false;
      }
      this.plungerPull = Math.max(0, this.plungerPull - 500 * dt);
    }
    this.wasCharging = charging;
    this.plungerBody.setNextKinematicTranslation({
      x: PLUNGER.x,
      y: PLUNGER.restTop + PLUNGER.halfH + this.plungerPull,
    });

    // Zone 2 firewall sweeps side to side
    if (this.zone === 1) {
      this.hazardX = 40 + HAZARD.amp * Math.sin(this.clock * HAZARD.speed);
      this.hazardBody.setNextKinematicTranslation({ x: this.hazardX, y: HAZARD.y });
    }

    // Forgiving flipper assist (coyote window) + cradling, per ball
    const F = DOOR.flipper;
    const lp = this.inDoor ? { x: DOOR.x0 + F.left.x, y: DOOR.y0 + F.left.y } : FLIPPER.leftPivot;
    const rp = this.inDoor ? { x: DOOR.x0 + F.right.x, y: DOOR.y0 + F.right.y } : FLIPPER.rightPivot;
    const fl = this.inDoor ? F.length : FLIPPER.length, fr = this.inDoor ? F.radius : FLIPPER.radius;
    for (const b of this.balls) {
      if (b.held > 0 || b.ride) continue;
      const c1 = this.assist(b, 0, lp, this.leftAngle, L && this.flipOmega[0] > 0.5, this.clock - this.lPress, L, fl, fr);
      const c2 = this.assist(b, 1, rp, this.rightAngle, Rt && this.flipOmega[1] > 0.5, this.clock - this.rPress, Rt, fl, fr);
      const cradle = c1 || c2;
      if (cradle !== b.cradling) {
        b.cradling = cradle;
        b.body.setLinearDamping(cradle ? FEEL.cradleDamping : PHYS.ballLinearDamping);
      }
    }

    this.world.step(this.events, this.hooks);
    this.events.drainCollisionEvents((h1, h2, started) => {
      if (!started) return;
      const b1 = this.byHandle.get(h1), b2 = this.byHandle.get(h2);
      const b = b1 ?? b2;
      if (!b || (b1 && b2)) return; // ball-ball contacts are ignored
      const k = this.kickers.get(b1 ? h2 : h1);
      if (k && b.held <= 0) this.kick(k.kind, k.i, b);
    });

    for (const sl of this.slings) sl.cd = Math.max(0, sl.cd - dt);
    for (const bu of this.bumpers) bu.cd = Math.max(0, bu.cd - dt);
    for (let i = 0; i < 3; i++) this.doorCd[i] = Math.max(0, this.doorCd[i] - dt);
    if (this.inDoor && this.phase === 'play') {
      this.doorT -= dt;
      if (this.doorT <= 0) { this.leaveDoor(false); return; }
    }
    this.coreCd = Math.max(0, this.coreCd - dt);
    if (this.coreResetAt > 0 && this.clock > this.coreResetAt) { this.coreResetAt = 0; this.coreProgress = 0; }
    if (this.dropResetAt > 0 && this.clock > this.dropResetAt) {
      // pop the bank back up only when no ball sits where a target rises
      const blocked = this.balls.some((b) => !b.ride && DROPS.targets.some((d) => Math.hypot(b.x - d.x, b.y - d.y) < DROPS.halfLen + PHYS.ballRadius + 0.6));
      if (!blocked) { this.raiseDrops(); this.sfx('relay'); }
    }

    // chain clock + root access clock
    if (this.chainT > 0) {
      this.chainT -= dt;
      if (this.chainT <= 0) { this.chain = 0; this.chainT = 0; }
    }
    if (this.multi === 'root' && this.phase === 'play') {
      this.rootT -= dt;
      if (this.rootT <= 0) { this.endRoot(); }
    }
    if (this.laneResetAt > 0 && this.clock > this.laneResetAt) {
      this.lanes = [false, false, false];
      this.laneResetAt = 0;
    }
    if (this.skillArmed && this.clock > this.skillUntil) this.skillArmed = false;

    for (const b of [...this.balls]) {
      if (this.ballStep(b, dt)) return; // a warp started
    }
    // ROOT ACCESS: all three keys turned, one ball in normal zone-0 play
    if (this.phase === 'play' && this.multi === 'none' && this.zone === 0 && this.rootReady && this.balls.length === 1 && !this.holding &&
      !this.balls[0].cradling && !this.balls[0].ride) {
      this.startRoot();
    }
    this.stepDual(dt);
  }

  /** DUAL LINK clock: single-ball play fills it; full + a plain zone-0 single-ball moment kicks out a second ball. */
  private stepDual(dt: number): void {
    if (this.phase !== 'play' || this.multi !== 'none' || this.tilted || this.inDoor || this.queue > 0) return;
    if (this.balls.length !== 1 || this.holding || this.inLane(this.balls[0])) return;
    const before = this.dualT;
    this.dualT = Math.min(this.dualNeed, this.dualT + dt);
    const left = this.dualNeed - this.dualT;
    if (left <= 10 && this.dualNeed - before > 10) this.showAlert('DUAL LINK IN 10S', 'warp', 1.6, 2);
    if (left <= 0 && this.zone === 0) this.startDual();
  }

  private startDual(): void {
    this.multi = 'dual';
    this.dualT = 0;
    this.dualRuns++;
    this.dualNeed = DUAL.first + DUAL.step * this.dualRuns;
    this.dualSaveUntil = this.clock + DUAL.save;
    this.stats.duals++;
    this.addFeedBall();
    this.showAlert('DUAL LINK  X2', 'jackpot', 2.4, 5);
    this.sfx('mbstart');
    this.zoom = 0.6;
    this.dangerPulse = 1;
    this.sayAfter('dual', 2.5, 4);
  }

  private endDual(): void {
    this.multi = 'none';
    this.dualSaveUntil = 0;
    this.sfx('mbend');
    this.showAlert('DUAL LINK OVER', 'warn', 1.6, 3);
    this.sayAfter('dualEnd', 1.7, 2);
  }

  /** Per-ball rules. Returns true when a warp has started (stop simulating this frame). */
  private ballStep(b: Ball, dt: number): boolean {
    if (!this.byHandle.has(b.collider.handle)) return false; // removed earlier this tick (e.g. root access ended)
    if (b.ride) {
      if (this.phase === 'play') this.stepRide(b, dt);
      return false;
    }
    if (b.held > 0) {
      b.held -= dt;
      if (b.held <= 0) this.finishHold(b);
      return false;
    }
    const v = b.body.linvel();
    const sp = Math.hypot(v.x, v.y);
    if (sp > PHYS.maxSpeed) b.body.setLinvel({ x: (v.x / sp) * PHYS.maxSpeed, y: (v.y / sp) * PHYS.maxSpeed }, true);
    const p = b.body.translation();
    b.x = p.x; b.y = p.y; b.vx = v.x; b.vy = v.y;
    const prevX = b.px, prevY = b.py;
    b.px = p.x;
    b.py = p.y;

    // Close the one-way gate once the ball is clear of the lane
    if (!this.gateClosed && this.phase === 'play' && p.y < GATE.closeAboveY) this.setGate(true);
    // Ball search: a motionless ball that isn't being cradled gets a free kick
    if (this.phase === 'play' && sp < 2 && !b.cradling && !this.inLane(b)) {
      b.still += dt;
      if (b.still > GAME.ballSearchAfter) {
        b.still = 0;
        this.ballSearches++;
        b.body.setLinvel({ x: (this.rng() - 0.5) * 40, y: -60 }, true);
        this.showAlert('BALL SEARCH', 'info', 1.4, 1);
        this.sfx('nudge');
      }
    } else b.still = 0;
    if (this.phase !== 'play') return false;
    if (this.inDoor) return this.doorStep(p);

    const single = this.balls.length === 1 && this.multi === 'none' && this.queue === 0;
    // Lit portal at the top of the left orbit: vortex pull, then capture (single-ball zone 0 only)
    const hd = Math.hypot(p.x - WARP.hole.x, p.y - WARP.hole.y);
    const armed = this.zone === 0 && single && this.warpLit && this.clock - this.warpLitAt > WARP.litGrace;
    if (armed && hd < WARP.vortexR && hd > 0.01) {
      const k = WARP.vortexAccel * (1 - hd / WARP.vortexR) * dt;
      const vv = b.body.linvel();
      b.body.setLinvel({ x: vv.x + ((WARP.hole.x - p.x) / hd) * k, y: vv.y + ((WARP.hole.y - p.y) / hd) * k }, true);
    }
    if (armed && hd < WARP.hole.r) {
      this.warpLit = false;
      this.warpsThisBall++;
      this.stats.warps++;
      this.warpCharge = 0;
      b.body.setTranslation({ x: WARP.hole.x, y: WARP.hole.y }, true); // sucked into the portal
      this.shake(0, -1, 2);
      this.showAlert('WARP!', 'warp', 1.2, 3);
      this.pushFx({ kind: 'warp', x: WARP.hole.x, y: WARP.hole.y, nx: 0, ny: -1, color: ZONES[0].palette.accent });
      this.sfx('warp');
      this.beginWarp(1, 'GEOCITIES VOID');
      return true;
    }

    // Left orbit spinner: every pass spins it; a pass going UP is the left orbit shot (and charges the link)
    if (p.x < SPINNER.laneMaxX && (prevY - SPINNER.y) * (p.y - SPINNER.y) < 0) {
      const spin = Math.abs(v.y) / 2.4;
      this.spinnerOmega = (v.y < 0 ? -1 : 1) * Math.max(Math.abs(this.spinnerOmega), spin);
      const turns = Math.max(1, Math.round(Math.abs(v.y) / 40));
      this.addScore(SPINNER.score * turns, SPINNER.x + 6, SPINNER.y, '#9fb4ff');
      this.sfx('spinner', turns);
      if (v.y < -30 && this.clock > this.loCd) {
        this.loCd = this.clock + 0.6 + HALF_STEP;
        if (this.zone === 0 && !this.warpLit) {
          this.addScore(WARP.orbitScore, SPINNER.x + 6, SPINNER.y - 5, '#5b8cff');
          this.chargeLink();
        }
        this.pushFx({ kind: 'orbit', x: SPINNER.x, y: SPINNER.y, nx: 0, ny: -1, color: '#5b8cff' });
        this.shot('LO', SPINNER.x + 8, SPINNER.y + 4);
      }
    }
    // Right orbit: a pass going up its lane
    if (p.x > RIGHT_ORBIT.minX && p.x < PLUNGER.laneLeft && v.y < -30 && prevY >= RIGHT_ORBIT.y && p.y < RIGHT_ORBIT.y && this.clock > this.roCd) {
      this.roCd = this.clock + 0.6 + HALF_STEP;
      this.pushFx({ kind: 'orbit', x: 76.8, y: RIGHT_ORBIT.y, nx: 0, ny: -1, color: ZONES[this.zone].palette.primary });
      this.shot('RO', 70, RIGHT_ORBIT.y + 4);
    }
    // Ramp: a ball going up the mouth fast enough is lifted onto the wireform
    const M = RAMP.mouth;
    if (p.x > M.x0 && p.x < M.x1 && prevY >= M.enterY && p.y < M.enterY && v.y < -RAMP.minUp && sp >= RAMP.minSpeed) {
      this.startRide(b, 0, Math.min(RAMP.speed.max, Math.max(RAMP.speed.min, sp * 0.75)));
      this.stats.ramps++;
      this.addScore(RAMP.score, 25, 70, '#ffe95c');
      this.pushFx({ kind: 'ramp', x: p.x, y: p.y, nx: 0, ny: -1, color: ZONES[this.zone].palette.primary });
      this.sfx('ramp');
      this.shot('RAMP', 25, 74);
      return false;
    }
    // Firewall kickback: a ball falling past the left outlane sensor is fired straight back up
    if (this.kickbackLit && p.x < KICKBACK.maxX && p.y >= KICKBACK.sensorY && p.y <= GAME.drainY && v.y > 0) {
      this.fireKickback(b, p.y);
      return false;
    }

    // Scoop: the dish draws a passing ball in; inside the capture radius it drops in and is held
    const ld = Math.hypot(p.x - LOCK.x, p.y - LOCK.y);
    if (ld < LOCK.pullR && ld > 0.01) {
      const k = LOCK.pullAccel * (1 - ld / LOCK.pullR) * dt;
      const vv = b.body.linvel();
      b.body.setLinvel({ x: vv.x + ((LOCK.x - p.x) / ld) * k, y: vv.y + ((LOCK.y - p.y) / ld) * k }, true);
    }
    if (ld < LOCK.r) {
      this.captureScoop(b);
      return false;
    }

    // WWW rollover lanes across the top of the arch; a lit DOOR takes the ball through the middle W
    if (p.y < SKILL.laneY + 3) {
      const mid = SKILL.laneX[1];
      if (this.doorLit && single && this.zone === 0 && !this.tilted && this.clock - this.doorLitAt > DOOR.litGrace &&
        (prevX - mid) * (p.x - mid) < 0) {
        this.enterDoor(b, mid);
        return true;
      }
      SKILL.laneX.forEach((lx, i) => {
        if ((prevX - lx) * (p.x - lx) < 0) this.rollLane(i, lx);
      });
    }

    // Jackpot data-cache (zone 2 only, when lit)
    if (this.zone === 1 && this.jackpotLit && Math.hypot(p.x - JACKPOT.x, p.y - JACKPOT.y) < JACKPOT.r) {
      this.jackpotLit = false;
      this.jackpotHits = 0;
      this.hitStop = JACKPOT.hitStop;
      this.shake(0, -1, 2);
      this.addScore(JACKPOT.value, JACKPOT.x, JACKPOT.y - 8, '#b6ff00'); // paid at the current multiplier...
      this.zoneMult = JACKPOT.zoneMultAfter; // ...then the zone steps up to 3x
      this.zoneJackpots++;
      this.stats.cacheJackpots++;
      this.showAlert('JACKPOT', 'jackpot', 2.4, 3);
      this.pushFx({ kind: 'jackpot', x: JACKPOT.x, y: JACKPOT.y, nx: 0, ny: -1, color: ZONES[1].palette.accent });
      this.sfx('jackpot');
      this.playAnim('jackpot', 1.8);
      this.zoom = Math.max(this.zoom, 0.7);
    }
    // Drain
    if (p.y > GAME.drainY && p.x < PLUNGER.laneLeft) {
      this.drainBall(b);
    } else if (this.inLane(b) && sp < 3 && this.balls.length === 1) {
      // Ball rolled back down the lane and rests: back to serve
      this.setPhase('serve');
    }
    return false;
  }

  /** The kickback fires: the ball is centred on the kicker (clear of the outlane post) and shot straight up. */
  private fireKickback(b: Ball, y: number): void {
    this.kickbackLit = false;
    this.kickbackFlash = 1;
    this.stats.kickbacks++;
    b.body.setTranslation({ x: KICKBACK.x, y }, true);
    b.body.setLinvel({ x: 0, y: -KICKBACK.speed }, true);
    b.x = KICKBACK.x; b.px = KICKBACK.x;
    this.showAlert('FIREWALL KICKBACK', 'good', 1.6, 4);
    this.pushFx({ kind: 'kickback', x: KICKBACK.x, y, nx: 0, ny: -1, color: ZONES[this.zone].palette.accent });
    this.sfx('kickback');
    this.shake(0, -1, 1.8);
    this.giDip = Math.max(this.giDip, 0.5);
  }

  /**
   * Flipper solenoid model. Rising: the coil's pull grows as its plunger seats, so the flipper accelerates through
   * the stroke (kickStart -> kickEnd x upSpeed). At the top it hits the end-of-stroke stop ('eos' clack) and is held
   * by the weak hold; a hard hit pushes it down (`flipDip`) and the hold re-kicks it back up. Released: the return
   * spring drops it back onto the rest stop ('flipdown').
   */
  private moveFlipper(side: 0 | 1, cur: number, held: boolean, dt: number): number {
    const restA = side === 0 ? FLIPPER.restAngle : Math.PI - FLIPPER.restAngle;
    const upA = side === 0 ? -FLIPPER.upAngle : Math.PI + FLIPPER.upAngle;
    const dir = Math.sign(upA - restA); // the "up" direction in angle space
    if (held) this.flipDip[side] = Math.max(0, this.flipDip[side] - FLIPPER.giveDecay * dt);
    else this.flipDip[side] = 0;
    const target = held ? upA - dir * this.flipDip[side] : restA;
    const p = Math.min(1, Math.max(0, (cur - restA) / (upA - restA)));
    const d = target - cur;
    const rising = d * dir > 0;
    const speed = rising ? FLIPPER.upSpeed * (FLIPPER.kickStart + (FLIPPER.kickEnd - FLIPPER.kickStart) * p) : FLIPPER.downSpeed;
    const step = speed * dt;
    const next = Math.abs(d) <= step ? target : cur + Math.sign(d) * step;
    this.flipOmega[side] = ((next - cur) / dt) * dir;
    if (held && next === target && !this.flipEos[side] && this.flipDip[side] < 0.005) {
      this.flipEos[side] = true;
      this.sfx('eos');
    }
    if (!held) {
      if (next === restA && cur !== restA) this.sfx('flipdown');
      this.flipEos[side] = false;
    }
    return next;
  }

  /** Forgiving flippers. While a flipper is rising, a ball hovering just above it (a little beyond
   *  physical contact, wider within the coyote window after the press) is pulled toward the flipper's
   *  tip speed so near-misses still become shots. Returns true when the ball should be cradled. */
  private assist(
    b: Ball, side: 0 | 1, pivot: { x: number; y: number }, angle: number, rising: boolean, pressAge: number, held: boolean,
    length = FLIPPER.length, radius = FLIPPER.radius,
  ): boolean {
    const p = b.body.translation();
    const dx = p.x - pivot.x, dy = p.y - pivot.y;
    const c = Math.cos(angle), s = Math.sin(angle);
    const along = dx * c + dy * s;
    if (along < 0 || along > length) return false;
    let nx = s, ny = -c;
    if (ny > 0) { nx = -nx; ny = -ny; } // normal on the top side of the flipper
    const dist = dx * nx + dy * ny;
    if (dist < 0) return false;
    const contact = PHYS.ballRadius + radius;
    const v = b.body.linvel();
    const vn = v.x * nx + v.y * ny;
    if (rising && dist > contact + 0.1) {
      const reach = pressAge < FEEL.coyote ? FEEL.assistMarginCoyote : FEEL.assistMargin;
      if (dist < contact + reach) {
        const target = FLIPPER.upSpeed * along * FEEL.assistGain;
        if (vn < target) {
          const dv = (target - vn) * FEEL.assistFrac;
          b.body.setLinvel({ x: v.x + nx * dv, y: v.y + ny * dv }, true);
        }
      }
    }
    // weak hold: a ball slamming into a held flipper pushes it down a few degrees (look-ahead covers fast balls)
    if (held && !rising && vn < -FLIPPER.giveSpeed && dist < contact + Math.max(0.8, -vn * PHYS.dt * 1.5)) {
      const dip = Math.min(FLIPPER.giveMax, (-vn - FLIPPER.giveSpeed) * FLIPPER.giveK);
      if (dip > this.flipDip[side]) this.flipDip[side] = dip;
    }
    return held && !rising && dist < contact + 0.7 && Math.hypot(v.x, v.y) < FEEL.cradleSpeed;
  }

  private registerHit(): number {
    if (this.clock - this.lastHit < COMBO.window) this.combo++;
    else this.combo = 1;
    this.lastHit = this.clock;
    if (this.combo >= COMBO.overclockAt && !this.overclock) {
      this.overclockUntil = this.clock + COMBO.overclockTime;
      this.stats.overclocks++;
      if (!this.callout('combo', 'good', 2, 2.6)) this.showAlert('DIAL-UP OVERCLOCK', 'good', 2.6, 2);
      this.sfx('overclock');
    }
    return this.combo;
  }

  private kick(kind: 'bumper' | 'sling' | 'core' | 'door' | 'drop', i: number, b: Ball): void {
    const p = b.body.translation();
    const v = b.body.linvel();
    const boost = this.overclock ? COMBO.overclockKick : 1;
    if (kind === 'door') { this.doorKick(i, b, p, v, boost); return; }
    if (kind === 'drop') { this.hitDrop(i); return; }
    if (kind === 'core') {
      if (this.coreCd > 0) return;
      this.coreCd = CORE.cooldown;
      this.hitCore(b, p, v, boost);
      return;
    }
    if (kind === 'bumper') {
      const bu = this.bumpers[i];
      if (bu.cd > 0) return; // coil still recharging: this contact is just a passive bounce
      bu.cd = BUMPER.recharge;
      bu.coil = 1;
      const combo = this.registerHit();
      let dx = p.x - bu.x, dy = p.y - bu.y;
      const d = Math.hypot(dx, dy) || 1;
      dx /= d; dy /= d;
      const sp = Math.min(PHYS.maxSpeed, Math.max(BUMPER.minKick, Math.hypot(v.x, v.y) * 0.9 + 35) * boost);
      b.body.setLinvel({ x: dx * sp, y: dy * sp }, true);
      bu.flash = 1;
      this.pushFx({ kind: 'bumper', x: bu.x + dx * bu.r, y: bu.y + dy * bu.r, nx: dx, ny: dy, color: bu.color, cx: bu.x, cy: bu.y });
      this.shake(dx, dy, 0.9 + sp / 150);
      this.bumperHits++;
      if (this.bumperHits % BUMPER.hitsPerMultiplier === 0 && this.multiplier < BUMPER.maxMultiplier) this.multiplier++;
      this.stats.bumpers++;
      this.stats.maxStreak = Math.max(this.stats.maxStreak, this.multiplier);
      this.addScore(BUMPER.score, bu.x, bu.y - bu.r - 2, bu.color);
      this.sfx('bumper', combo);
      if (this.multi === 'root') this.rootT = Math.min(ROOT.duration, this.rootT + ROOT.bumperBonus);
      this.chargeObjectives();
    } else {
      const s = this.slings[i];
      // only the rubber face fires: ignore contacts on the back/top/bottom edges and re-triggers
      const rx = p.x - s.a.x, ry = p.y - s.a.y;
      const ex = s.b.x - s.a.x, ey = s.b.y - s.a.y;
      const along = (rx * ex + ry * ey) / (ex * ex + ey * ey);
      const front = rx * s.nx + ry * s.ny;
      if (s.cd > 0 || front < SLING.faceMin || along < 0.05 || along > 0.95) return;
      s.cd = SLING.cooldown;
      const combo = this.registerHit();
      const vn = v.x * s.nx + v.y * s.ny;
      let vx = v.x, vy = v.y;
      if (vn < 0) { vx -= vn * s.nx; vy -= vn * s.ny; }
      b.body.setLinvel({ x: vx + s.nx * SLING.kick * boost, y: vy + s.ny * SLING.kick * boost }, true);
      s.flash = 1;
      this.pushFx({ kind: 'sling', x: p.x - s.nx * front, y: p.y - s.ny * front, nx: s.nx, ny: s.ny, color: ZONES[this.zone].palette.secondary });
      this.shake(s.nx, s.ny, 0.8);
      const c = s.pts;
      this.addScore(SLING.score, (c[0].x + c[2].x) / 2 + s.nx * 6, (c[0].y + c[2].y) / 2, '#ff2bd6');
      this.sfx('sling', combo);
    }
  }

  /** Bumper hits charge the warp (zone 1) or the jackpot cache (zone 2). */
  private chargeObjectives(): void {
    if (this.zone === 0) {
      this.chargeLink();
    } else if (this.zone === 1 && !this.jackpotLit) {
      this.jackpotHits++;
      if (this.jackpotHits >= JACKPOT.hitsToLight) {
        this.jackpotLit = true;
        this.showAlert('CACHE OPEN', 'good', 1.8, 2);
        this.sfx('ready');
      }
    }
  }

  private chargeLink(): void {
    if (this.warpLit) return;
    this.warpCharge++;
    if (this.warpCharge >= this.warpNeed) {
      this.warpLit = true;
      this.warpLitAt = this.clock;
      this.showAlert('WARP READY', 'warp', 2.4, 2);
      this.sfx('ready');
    }
  }

  // ---------- drop targets ----------
  /** A drop target goes down; the whole bank lights the lock + kickback and steps the multiplier up. */
  private hitDrop(i: number): void {
    if (this.drops[i]) return;
    this.drops[i] = true;
    this.dropFlash[i] = 1;
    this.dropColliders[i].setEnabled(false);
    const d = DROPS.targets[i];
    const combo = this.registerHit();
    this.addScore(DROPS.score, d.x + 5, d.y - 2, '#ffe95c');
    this.pushFx({ kind: 'drop', x: d.x, y: d.y, nx: 0.894, ny: 0.447, color: ZONES[this.zone].palette.accent });
    this.sfx('drop', combo);
    this.shake(0.9, 0.45, 0.7);
    if (!this.drops.every(Boolean)) return;
    // bank cleared
    this.stats.dropBanks++;
    this.dropResetAt = this.clock + DROPS.resetDelay + HALF_STEP;
    if (this.multiplier < BUMPER.maxMultiplier) this.multiplier++;
    this.stats.maxStreak = Math.max(this.stats.maxStreak, this.multiplier);
    this.addScore(DROPS.bankScore, 14, 92, '#ffe95c');
    this.kickbackLit = true;
    const lock = this.zone === 0 && this.multi === 'none' && this.locks < LOCK.banks && !this.lockLit;
    if (lock) this.lockLit = true;
    this.showAlert(lock ? 'FIREWALL DOWN  LOCK IS LIT' : 'FIREWALL DOWN  KICKBACK LIT', 'jackpot', 2.4, 3, true);
    this.sfx('dropbank');
    this.giDip = Math.max(this.giDip, 0.4);
    this.pushFx({ kind: 'breach', x: d.x, y: d.y, nx: 0.894, ny: 0.447, color: ZONES[this.zone].palette.accent });
  }

  // ---------- core tower ----------
  private hitCore(b: Ball, p: { x: number; y: number }, v: { x: number; y: number }, boost: number): void {
    let dx = p.x - CORE.x, dy = p.y - CORE.y;
    const d = Math.hypot(dx, dy) || 1;
    dx /= d; dy /= d;
    const sp = Math.min(PHYS.maxSpeed, Math.max(CORE.minKick, Math.hypot(v.x, v.y) * 0.8 + 25) * boost);
    b.body.setLinvel({ x: dx * sp, y: dy * sp }, true);
    this.coreFlash = 1;
    this.coreHits++;
    const combo = this.registerHit();
    this.pushFx({ kind: 'core', x: p.x - dx * 2.2, y: p.y - dy * 2.2, nx: dx, ny: dy, color: ZONES[this.zone].palette.accent, cx: CORE.x, cy: CORE.y });
    this.shake(dx, dy, 1.1 + sp / 200);
    this.addScore(CORE.score, CORE.x, CORE.y - 8, ZONES[this.zone].palette.accent);
    this.sfx('core', combo);
    if (this.multi === 'root') this.rootT = Math.min(ROOT.duration, this.rootT + ROOT.bumperBonus);
    if (this.zone === 0) this.advanceCore();
    else this.chargeObjectives();
    this.shot('CORE', CORE.x, CORE.y - 10);
  }

  /** One more hit toward breaching the core (ROOT key C, lights the kickback). */
  private advanceCore(): void {
    if (this.multi === 'mb' || this.multi === 'root' || this.coreProgress >= CORE.hitsPerLock) return;
    this.coreProgress++;
    if (this.coreProgress >= CORE.hitsPerLock) {
      this.coreResetAt = this.clock + 4 + HALF_STEP; // stays blown open for a moment, then the cracks start over
      this.breaches++;
      this.stats.breaches++;
      this.kickbackLit = true;
      this.addScore(CORE.breachScore, CORE.x, CORE.y - 10, '#ffe95c');
      this.showAlert('CORE BREACHED  KICKBACK LIT', 'jackpot', 2.4, 3, true);
      this.playAnim('breach', 1.6);
      this.sfx('breach');
      this.giDip = Math.max(this.giDip, 0.6);
      this.pushFx({ kind: 'breach', x: CORE.x, y: CORE.y, nx: 0, ny: -1, color: ZONES[0].palette.accent, cx: CORE.x, cy: CORE.y });
      this.shake(0, -1, 2);
      this.zoom = Math.max(this.zoom, 0.55);
      this.sayAfter('breach', 1.7, 2);
    } else {
      this.sfx('crack', this.coreProgress);
      if (this.coreProgress === 1) this.say('core1', 1);
    }
  }

  // ---------- shots + combo chain ----------
  private shot(id: ShotId, x: number, y: number): void {
    if (this.multi === 'mb') {
      const mi = MB_SHOTS.indexOf(id);
      if (this.mbSuper) {
        if (id === 'SCOOP') this.superJackpot(x, y);
      } else if (mi >= 0 && !this.mbDone[mi]) {
        this.mbDone[mi] = true;
        this.stats.mbJackpots++;
        const val = this.jackpotValue;
        this.addScore(val, x, y, '#ffe95c');
        this.showAlert(`JACKPOT ${val * this.totalMult}`, 'jackpot', 2, 4);
        this.playAnim('jackpot', 1.6, val);
        this.sfx('jackpot');
        this.hitStop = JACKPOT.hitStop;
        this.shake(0, -1, 2);
        this.zoom = Math.max(this.zoom, 0.6);
        this.pushFx({ kind: 'jackpot', x, y: y + 6, nx: 0, ny: -1, color: '#ffe95c' });
        this.say('jackpot', 4, true);
        if (this.mbDone.every(Boolean)) {
          this.mbSuper = true;
          this.showAlert('SUPER JACKPOT: SHOOT THE SCOOP', 'jackpot', 2.4, 4, true);
          this.sayAfter('superJp', 2.5, 4);
        }
      }
    } else if (this.multi === 'root') {
      this.addScore(ROOT.shot, x, y, '#ff2bd6');
      this.sfx('chain', 6);
    }
    if (id !== 'CORE') this.comboShot(x, y);
    // the chain: shoot the flashing light, then the next one, before the clock runs out
    if (this.chainT <= 0) this.chain = 0;
    if (id === this.litShot) {
      const idx = SHOT_ORDER.indexOf(id);
      this.chain++;
      this.stats.maxChain = Math.max(this.stats.maxChain, this.chain);
      this.litShot = SHOT_ORDER[(idx + 1) % SHOT_ORDER.length];
      this.chainT = CHAIN.window;
      const step = Math.min(this.chain, CHAIN.maxStep);
      this.addScore(CHAIN.base * step, x, y - 3.5, '#ffe95c');
      if ((this.multi === 'none' || this.multi === 'dual') && this.shotCombo < 2) this.showAlert(`CHAIN X${this.chain}`, 'good', 1.3, 2);
      this.sfx('chain', this.chain);
      if (this.chain >= 3 && this.chain % 3 === 0) this.say('chain', 1);
    } else {
      this.addScore(100, x, y - 3.5, '#9fb4ff');
    }
  }

  /** Major shots back to back (each within SHOT_COMBO.window s) build a combo: x2 .. x5 of the combo award. */
  private comboShot(x: number, y: number): void {
    this.shotCombo = this.clock - this.shotComboAt < SHOT_COMBO.window + HALF_STEP ? this.shotCombo + 1 : 1;
    this.shotComboAt = this.clock;
    if (this.shotCombo < 2) return;
    const n = Math.min(SHOT_COMBO.max, this.shotCombo);
    this.stats.maxCombo = Math.max(this.stats.maxCombo, this.shotCombo);
    this.addScore(SHOT_COMBO.base * n, x, y - 7, '#ff2bd6');
    this.showAlert(this.shotCombo >= SHOT_COMBO.max ? `MEGA COMBO X${n}` : `COMBO X${n}`, 'jackpot', 1.5, 3);
    this.sfx('combo', this.shotCombo);
    this.shake(0, -1, 0.6 + 0.2 * n);
  }

  private superJackpot(x: number, y: number): void {
    this.mbSuper = false;
    this.stats.supers++;
    this.mbDone = [false, false, false];
    const val = MULTI.superJackpot + MULTI.jackpotStep * this.mbLevel * 2;
    this.mbLevel++;
    this.addScore(val, x, y, '#ffffff');
    this.showAlert(`SUPER JACKPOT ${val * this.totalMult}`, 'jackpot', 2.6, 5);
    this.playAnim('jackpot', 2.2, val);
    this.sfx('mbstart');
    this.hitStop = JACKPOT.hitStop * 1.5;
    this.shake(0, -1, 2.2);
    this.zoom = 1;
    this.pushFx({ kind: 'jackpot', x, y: y + 6, nx: 0, ny: -1, color: '#ffffff' });
  }

  private rollLane(i: number, lx: number): void {
    if (this.lanes[i]) return;
    this.lanes[i] = true;
    this.laneFlash[i] = 1;
    this.addScore(50, lx, SKILL.laneY + 6, '#9fb4ff');
    this.sfx('lane', i);
    if (this.skillArmed) this.awardSkill();
    if (this.lanes.every(Boolean)) {
      this.laneResetAt = this.clock + 0.9;
      this.stats.wwwSets++;
      this.addScore(1000, 40, SKILL.laneY + 8, '#ffe95c');
      if (this.zone === 0 && !this.doorLit && !this.inDoor) {
        this.doorLit = true;
        this.doorLitAt = this.clock;
        this.showAlert('DOOR OPEN: ROLL THE MIDDLE W', 'warp', 2.6, 3, true);
        this.sfx('ready');
      }
    }
  }

  private awardSkill(): void {
    this.skillArmed = false;
    this.stats.skills++;
    this.skillFlash = 1;
    this.addScore(SKILL.score, 40, SKILL.laneY + 12, '#ffe95c');
    this.showAlert('SKILL SHOT', 'jackpot', 2.2, 4);
    this.playAnim('skill', 1.9);
    this.sfx('skill');
    this.shake(0, 1, 1.6);
    this.zoom = Math.max(this.zoom, 0.5);
    this.pushFx({ kind: 'skill', x: 40, y: SKILL.laneY + 4, nx: 0, ny: 1, color: '#ffe95c' });
    this.advanceCore();
    this.sayAfter('skill', 1.9, 3);
  }

  // ---------- scoop: lock -> SYSTEM BREACH multiball, awards ----------
  /** A ball drops into the scoop: held for the lock suspense (lit) or a short award, then kicked out onto the habitrail. */
  private captureScoop(b: Ball): void {
    b.body.setTranslation({ x: LOCK.x, y: LOCK.y }, true);
    b.body.setLinvel({ x: 0, y: 0 }, true);
    b.body.setEnabled(false);
    b.x = LOCK.x; b.y = LOCK.y; b.vx = 0; b.vy = 0;
    b.cradling = false;
    const lock = this.lockReady && this.balls.length === 1 && this.queue === 0;
    b.holdLock = lock;
    if (lock) {
      const third = this.locks + 1 >= LOCK.banks;
      b.held = b.heldDur = third ? LOCK.hold + 0.2 : LOCK.hold;
      this.sfx('lockhold', this.locks + 1);
      this.playAnim('lock', b.heldDur + 0.9, this.locks + 1);
      this.pushFx({ kind: 'lock', x: LOCK.x, y: LOCK.y, nx: -1, ny: 0, color: ZONES[0].palette.accent });
      this.shake(-1, 0, 1.4);
      this.zoomX = LOCK.x; this.zoomY = LOCK.y;
      this.alert = null;
      this.shot('SCOOP', LOCK.x - 6, LOCK.y - 4);
      return;
    }
    const quick = this.multi !== 'none' || this.zone !== 0;
    b.held = b.heldDur = quick ? LOCK.quickHold : LOCK.awardHold;
    this.sfx('scoop');
    this.pushFx({ kind: 'lock', x: LOCK.x, y: LOCK.y, nx: -1, ny: 0, color: ZONES[this.zone].palette.primary });
    this.shake(-1, 0, 0.9);
    this.shot('SCOOP', LOCK.x - 6, LOCK.y - 4);
    if (!quick) this.scoopAward();
  }

  /** The mystery award for an unlit scoop (single ball, zone 0). Seeded, like every rule. */
  private scoopAward(): void {
    const options: (() => string | null)[] = [
      () => { this.addScore(5000, LOCK.x - 6, LOCK.y - 9, '#ffe95c'); return 'DATA PACKET 5000'; },
      () => (this.kickbackLit ? null : ((this.kickbackLit = true), 'KICKBACK LIT')),
      () => (this.multiplier >= BUMPER.maxMultiplier ? null : (this.multiplier++, `MULTIPLIER X${this.multiplier}`)),
      () => (this.zone !== 0 || this.warpLit ? null : (this.chargeLink(), this.warpLit ? null : (this.chargeLink(), 'LINK +2'))),
      () => { this.ballSaveUntil = Math.max(this.ballSaveUntil, this.clock + 8 + HALF_STEP); return 'BALL SAVE 8S'; },
    ];
    const start = Math.floor(this.rng() * options.length);
    for (let k = 0; k < options.length; k++) {
      const text = options[(start + k) % options.length]();
      if (text) { this.showAlert(`SCOOP: ${text}`, 'good', 1.8, 3); return; }
    }
  }

  private finishHold(b: Ball): void {
    if (!b.holdLock) { // award / multiball scoop: out onto the habitrail
      this.startRide(b, 1, RAMP.speed.scoop);
      this.pushFx({ kind: 'release', x: LOCK.x, y: LOCK.y, nx: 0, ny: -1, color: '#ffffff' });
      this.sfx('release');
      this.shake(0, -1, 0.8);
      return;
    }
    b.holdLock = false;
    this.locks++;
    this.stats.locks++;
    this.lockLit = false;
    this.addScore(LOCK.score, LOCK.x - 6, LOCK.y - 4, ZONES[0].palette.accent);
    this.sfx('lock');
    this.giDip = Math.max(this.giDip, 0.7);
    this.shake(-1, 0, 2);
    this.zoom = Math.max(this.zoom, 0.9);
    if (this.locks >= LOCK.banks) {
      this.startMultiball(b);
    } else {
      this.showAlert(`BANK ${this.locks}/${LOCK.banks} LOCKED`, 'good', 2, 3);
      this.sayAfter('lock', 2, 1);
      this.spawnBall(); // clears the scoop ball, serves a fresh one to the plunger
      this.tilt = 0; // a fresh ball is never born tilted
      this.tilted = false;
      this.warned = false;
      this.tiltWarnings = 0;
      this.setPhase('serve');
    }
  }

  /** SYSTEM BREACH MULTIBALL: the locked ball and two more come out of the scoop, one after another, down the habitrail. */
  private startMultiball(held: Ball): void {
    this.multi = 'mb';
    this.mbDone = [false, false, false];
    this.mbSuper = false;
    this.mbPlayed++;
    this.stats.multiballs++;
    this.mbSaveUntil = this.clock + MULTI.saveTime;
    this.startRide(held, 1, RAMP.speed.scoop);
    this.pushFx({ kind: 'release', x: LOCK.x, y: LOCK.y, nx: 0, ny: -1, color: '#ffffff' });
    this.sfx('release');
    this.setGate(true);
    this.queue = LOCK.banks - 1;
    this.queueT = MULTI.releaseGap;
    this.showAlert('SYSTEM BREACH MULTIBALL', 'jackpot', 2.8, 5, true);
    this.playAnim('mb', 2.8);
    this.sfx('mbstart');
    this.zoom = 1;
    this.shake(-1, 0, 2.2);
    this.sayAfter('mb', 2.9, 4);
  }

  private endMultiball(): void {
    this.multi = 'none';
    this.mbSuper = false;
    this.mbDone = [false, false, false];
    this.locks = 0;
    this.lockLit = false;
    this.coreProgress = 0;
    this.queue = 0;
    this.sfx('mbend');
    this.showAlert('MULTIBALL OVER', 'warn', 1.8, 3);
    this.sayAfter('mbEnd', 1.9, 2);
  }

  // ---------- ROOT ACCESS wizard mode ----------
  private startRoot(): void {
    this.multi = 'root';
    this.rootT = ROOT.duration;
    this.rootRuns++;
    this.stats.roots++;
    this.rootStartScore = this.score;
    this.mbPlayed = 0; // the three keys are spent
    this.breaches = 0;
    this.zoneJackpots = 0;
    this.lockLit = false;
    this.coreProgress = 0;
    this.queue = 2;
    this.queueT = 0.6;
    this.showAlert('ROOT ACCESS', 'jackpot', 3, 5);
    this.playAnim('root', 3);
    this.sfx('root');
    this.giDip = 1;
    this.zoom = 1;
    this.shake(0, -1, 2.2);
    this.dangerPulse = 1;
    this.sayAfter('root', 3.1, 5);
  }

  private endRoot(): void {
    this.multi = 'none';
    this.queue = 0;
    for (const b of [...this.balls.slice(1)]) this.removeBall(b);
    const bonus = ROOT.bonus * this.rootRuns;
    this.gain(bonus);
    const got = this.score - this.rootStartScore;
    this.showAlert(`ROOT SECURED +${got}`, 'jackpot', 3, 5, true);
    this.playAnim('rootend', 2.6, got);
    this.sfx('rootend');
    this.zoom = 0.8;
    this.sayAfter('rootEnd', 3, 2);
  }

  /** A SysOp line that appears after a full-DMD animation has finished. */
  private sayAfter(key: SysopKey, delay: number, prio: number): void {
    this.pendingSay = { key, t: this.clock + delay, prio };
  }

  // ---------- scoring ----------
  private gain(pts: number): void {
    this.score += pts;
    while (this.replayIdx < REPLAY.scores.length && this.score >= REPLAY.scores[this.replayIdx]) {
      this.replayIdx++;
      this.awardReplay();
    }
  }

  /** Replay knocker: an extra ball. */
  private awardReplay(): void {
    this.ballsLeft++;
    this.extraBalls++;
    this.stats.replays++;
    this.showAlert('REPLAY! EXTRA BALL', 'jackpot', 3, 5);
    this.playAnim('knock', 2.4);
    this.sfx('knock');
    this.giDip = 1;
    this.shake(0, 1, 2.2);
    this.zoom = Math.max(this.zoom, 0.7);
    this.pushFx({ kind: 'knock', x: 40, y: 80, nx: 0, ny: -1, color: '#ffffff' });
    this.sayAfter('replay', 2.5, 4);
  }

  private addScore(base: number, x: number, y: number, color: string): void {
    const pts = base * this.totalMult;
    this.gain(pts);
    if (this.zone === 1 || this.inDoor) this.bank += pts;
    this.popups.push({ x, y, text: `+${pts}`, color, t: 0 });
  }

  // ---------- BBS DOOR GAME ----------
  /** Through the lit middle W: dial into the door (warp-style transition, physics frozen). */
  private enterDoor(b: Ball, lx: number): void {
    this.doorLit = false;
    this.stats.doors++;
    b.body.setTranslation({ x: lx, y: SKILL.laneY }, true);
    this.shake(0, -1, 2);
    this.showAlert('BBS DOOR GAME', 'warp', 1.6, 3);
    this.pushFx({ kind: 'warp', x: lx, y: SKILL.laneY, nx: 0, ny: -1, color: '#ffe95c' });
    this.sfx('warp');
    this.beginWarp(2, 'BBS DOOR GAME');
  }

  /** Middle of the transition in: the ball appears at the top of the mini table. */
  private openDoor(): void {
    this.inDoor = true;
    this.doorT = DOOR.time;
    this.doorTargets = [false, false, false];
    this.doorJackpotLit = false;
    this.doorJackpots = 0;
    this.doorHoleFlash = 0;
    this.bank = 0;
    this.zoneMult = DOOR.mult;
    this.spawnBall({ x: DOOR.x0 + DOOR.entry.x, y: DOOR.y0 + DOOR.entry.y });
    this.ball.setGravityScale(DOOR.gravityScale, true);
    this.ball.setLinvel({ x: (this.rng() < 0.5 ? -1 : 1) * 8, y: 10 }, true);
    this.showAlert(`DOOR GAME ${DOOR.mult}X  ${DOOR.time}S`, 'warp', 2.2, 2);
  }

  get doorJackpotValue(): number {
    return DOOR.jackpot + DOOR.jackpotStep * this.doorJackpots;
  }

  /** Mini bumpers (i 0..2) kick like the real ones, a bit softer; the B-B-S targets (i 3..5) light their letter. */
  private doorKick(i: number, b: Ball, p: { x: number; y: number }, v: { x: number; y: number }, boost: number): void {
    if (i < 3) {
      if (this.doorCd[i] > 0) return;
      this.doorCd[i] = BUMPER.recharge;
      const c = DOOR.bumpers[i], cx = DOOR.x0 + c.x, cy = DOOR.y0 + c.y;
      const combo = this.registerHit();
      let dx = p.x - cx, dy = p.y - cy;
      const d = Math.hypot(dx, dy) || 1;
      dx /= d; dy /= d;
      const sp = Math.min(PHYS.maxSpeed, Math.max(BUMPER.minKick, Math.hypot(v.x, v.y) * 0.9 + 35) * boost * DOOR.kickScale);
      b.body.setLinvel({ x: dx * sp, y: dy * sp }, true);
      this.doorFlash[i] = 1;
      this.doorCoil[i] = 1;
      this.pushFx({ kind: 'bumper', x: cx + dx * DOOR.bumperR, y: cy + dy * DOOR.bumperR, nx: dx, ny: dy, color: '#19f0ff', cx, cy });
      this.shake(dx, dy, 0.7 + sp / 200);
      this.stats.bumpers++;
      this.addScore(DOOR.bumperScore, cx, cy - DOOR.bumperR - 2, '#19f0ff');
      this.sfx('bumper', combo);
      return;
    }
    const k = i - 3, t = DOOR.targets[k], tx = DOOR.x0 + t.x, ty = DOOR.y0 + t.y;
    this.doorFlash[i] = 1;
    this.pushFx({ kind: 'core', x: tx, y: ty, nx: 0, ny: -1, color: '#ffe95c' });
    if (this.doorTargets[k]) { this.addScore(50, tx, ty - 4, '#9fb4ff'); this.sfx('lane', k); return; }
    this.doorTargets[k] = true;
    this.addScore(DOOR.targetScore, tx, ty - 4, '#ffe95c');
    this.sfx('chain', this.doorTargets.filter(Boolean).length);
    if (this.doorTargets.every(Boolean)) {
      this.doorJackpotLit = true;
      this.showAlert('SYSOP ONLINE: SHOOT THE TOP', 'jackpot', 2.4, 3);
      this.sfx('ready');
    }
  }

  /** Per-ball rules inside the door: the SYSOP hole and the drain. */
  private doorStep(p: { x: number; y: number }): boolean {
    const lx = p.x - DOOR.x0, ly = p.y - DOOR.y0;
    const h = DOOR.hole;
    if (this.doorJackpotLit && Math.hypot(lx - h.x, ly - h.y) < h.r) {
      this.doorJackpotLit = false;
      this.doorTargets = [false, false, false];
      this.hitStop = JACKPOT.hitStop;
      this.doorHoleFlash = 1;
      const hx = DOOR.x0 + h.x, hy = DOOR.y0 + h.y;
      this.addScore(this.doorJackpotValue, hx, hy + 6, '#ffe95c');
      this.doorJackpots++;
      this.stats.miniJackpots++;
      this.shake(0, -1, 2);
      this.showAlert('SYSOP JACKPOT', 'jackpot', 2.4, 4);
      this.pushFx({ kind: 'jackpot', x: hx, y: hy, nx: 0, ny: 1, color: '#ffe95c' });
      this.sfx('jackpot');
      this.playAnim('jackpot', 1.8);
    }
    if (ly > DOOR.drainY) { this.leaveDoor(true); return true; }
    return false;
  }

  /**
   * Out of the door (drained, or the time ran out): the bank pays out like the warp return and the ball goes back
   * to the plunger, not lost. A tilted drain forfeits the bank and the ball, like the GEOCITIES VOID.
   */
  private leaveDoor(drained: boolean): void {
    if (drained && this.tilted) {
      this.inDoor = false;
      for (const b of this.balls) b.body.setGravityScale(1, true);
      this.drainBall(this.balls[0]);
      return;
    }
    const bonus = WARP.returnBonus + Math.floor(this.bank * WARP.bankShare);
    this.gain(bonus);
    this.bank = 0;
    this.multiplier = 1;
    this.combo = 0;
    this.overclockUntil = 0;
    this.sfx(drained ? 'drain' : 'warpback');
    this.showAlert(drained ? `NO CARRIER  +${bonus}` : `TIME UP  +${bonus}`, 'good', 2.4, 3);
    this.beginWarp(0, drained ? `NO CARRIER +${bonus}` : `TIME UP +${bonus}`);
  }

  // ---------- draining ----------
  private drainBall(b: Ball): void {
    this.sfx('drain');
    this.shake(0, 1, 1.2);
    // ROOT ACCESS: every drain costs time, the ball is fired straight back in
    if (this.multi === 'root') {
      this.addFeedBall();
      this.removeBall(b);
      this.rootT -= ROOT.drainPenalty;
      this.showAlert(`DRAIN -${ROOT.drainPenalty}S`, 'warn', 1.2, 4);
      this.dangerPulse = 1;
      if (this.rootT <= 0) this.endRoot();
      return;
    }
    if (this.multi === 'mb') {
      if (this.clock < this.mbSaveUntil) { // early multiball drains are saved
        this.addFeedBall();
        this.removeBall(b);
        this.showAlert('BALL SAVED', 'good', 1.4, 3);
        return;
      }
      if (this.balls.length + this.queue > 1) {
        this.removeBall(b);
        if (this.balls.length + this.queue === 1) this.endMultiball();
        return;
      }
      this.endMultiball(); // last ball: falls through to a normal loss
    }
    if (this.multi === 'dual') {
      if (this.clock < this.dualSaveUntil && !this.tilted) { // early drains in the first seconds are re-fed
        this.addFeedBall();
        this.removeBall(b);
        this.showAlert('BALL SAVED', 'good', 1.4, 3);
        return;
      }
      if (this.balls.length > 1) { // the first of the pair to drain is free
        this.removeBall(b);
        this.endDual();
        return;
      }
      this.endDual();
    }
    b.body.setLinvel({ x: 0, y: 0 }, true);
    // Ball save: an early drain gives the ball straight back (once per ball, not when tilted)
    if (this.zone === 0 && !this.tilted && this.clock < this.ballSaveUntil) {
      this.saveUsed = true;
      this.ballSaveUntil = 0;
      this.showAlert('BALL SAVED', 'good', 2, 3);
      this.say('save', 1);
      this.spawnBall();
      this.setPhase('serve');
      return;
    }
    // Tilt forfeits everything, including the warp-zone bank: the ball is simply lost
    if (this.zone === 1 && !this.tilted) {
      // Drain in the warp zone: bank the bonus and return to the main table; the ball is NOT lost.
      const bonus = WARP.returnBonus + Math.floor(this.bank * WARP.bankShare);
      this.gain(bonus);
      this.bank = 0;
      this.warpCharge = 0;
      this.warpLit = false;
      this.multiplier = 1;
      this.combo = 0;
      this.overclockUntil = 0;
      this.showAlert(`BANK +${bonus}`, 'good', 2.4, 3);
      this.sfx('warpback');
      this.beginWarp(0, `BANK +${bonus}`);
      return;
    }
    if (this.tilted && this.ballsLeft === 1) {
      this.busted = true;
      this.say('busted', 5, true); // the last word of the game: above jackpot / skill / tilt alerts (4)
    } else this.say(this.clock - this.launchedAt < 6 ? 'drainFast' : 'drain', 2, true);
    this.ballsLeft--;
    this.timer = GAME.respawnDelay;
    this.setPhase('drained');
  }
}
