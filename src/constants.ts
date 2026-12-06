// World units: 90 wide x 160 tall (9:16). +y is DOWN (same as canvas).
export const W = 90;
export const H = 160;

// Backglass header strip stacked above the playfield. Pure layout: physics coordinates (0..W, 0..H) are
// unchanged; the renderer offsets the table down by HEADER and input maps pointer y back to table space.
export const HEADER = 27;
export const CANVAS_H = H + HEADER;
export const PAUSE_BTN = { x: 79.2, y: 2.2, w: 8.8, h: 6.2 }; // header coordinates

/**
 * Real-machine reference (standard-body Stern / Williams geometry). The table is built to the ball:
 * a 27 mm (1-1/16") steel ball is 4.4 world units, so 1 unit = 6.14 mm and the 80-unit play area is
 * ~49 cm wide, close to a real 20.25" (51.4 cm) playfield. Gravity is the component along a 6.5 deg pitch,
 * slowed by `timeScale` (the game clock runs at ~0.69x real time so a phone-sized table stays readable).
 */
export const REAL = {
  ballMm: 27,
  ballGrams: 80,
  pitchDeg: 6.5,
  g: 9.81,
  timeScale: 0.685,
  flipperKickMs: 40, // full-power flipper kick before the hold (EOS switch / modern PWM)
  holdPwmHz: 1000 / 12, // modern PWM hold: ~1 ms of 50 V every 12 ms -> the faint 83 Hz buzz of a held flipper
  coilVolts: 50,
};
export const MM_PER_UNIT = REAL.ballMm / 4.4;
/** g * sin(pitch), in units/s^2 of game time (= 85). */
const G_EFF = Math.round(
  ((REAL.g * Math.sin((REAL.pitchDeg * Math.PI) / 180)) / (MM_PER_UNIT / 1000)) * REAL.timeScale * REAL.timeScale,
);

export const PHYS = {
  gravity: G_EFF,
  dt: 1 / 120,
  ballRadius: 2.2,
  // Steel on steel is very elastic (~0.9: multiball balls clack off each other); the ball uses the Min combine
  // rule, so against any other part the *part's* restitution applies (walls 0.3, flippers 0.275, ...).
  ballRestitution: 0.92,
  ballFriction: 0.1,
  ballLinearDamping: 0.04,
  wallRestitution: 0.3,
  maxSpeed: 230,
  ccd: true,
};

export const FLIPPER = {
  length: 18,
  radius: 1.4, // rounded edge radius (half thickness)
  leftPivot: { x: 20, y: 142 },
  rightPivot: { x: 60, y: 142 },
  restAngle: 0.559, // ~32 deg below horizontal (rad)
  upAngle: 0.384, // ~22 deg above horizontal (rad)
  upSpeed: 24, // rad/s, crisp upward swing (the 54 deg stroke takes ~40 ms, like a real full-power kick pulse)
  downSpeed: 14, // rad/s
  restitution: 0.275,
  /** While held up (not rising) the rubber is pressed against the bat: a ball landing on it dies (live catch). */
  heldRestitution: 0.12,
  // Solenoid pull rises as the plunger seats in the coil, so the flipper accelerates through its stroke:
  // angular speed goes from kickStart to kickEnd x upSpeed (average ~ upSpeed).
  kickStart: 0.7,
  kickEnd: 1.25,
  // Weak hold: once up, a flipper is held by the low-power hold winding / PWM. A ball slamming into a held
  // flipper pushes it down a little; the hold re-kicks it back. That give soaks up energy and makes catches easier.
  giveSpeed: 70, // u/s into the flipper face before it gives
  giveK: 0.0016, // rad of dip per u/s above giveSpeed
  giveMax: 0.12, // rad (~7 deg)
  giveDecay: 1.6, // rad/s: how fast the hold pulls the dip back out
};

export const PLUNGER = {
  x: 85,
  restTop: 149.5,
  halfW: 4.4,
  halfH: 2,
  maxPull: 6,
  chargeTime: 0.9, // s to full charge
  minPower: 175,
  maxPower: 225,
  laneLeft: 80,
  floorY: 158,
  /**
   * Spring tension the player picks in the lane (tap the lane / T): launch speed = min + (max - min) x pull. SOFT can
   * dribble back down the lane (a gentle plunge never clears the gate), STIFF tops out at the speed cap.
   */
  springs: [
    { name: 'SOFT', min: 140, max: 195 },
    { name: 'STD', min: 175, max: 225 },
    { name: 'STIFF', min: 200, max: 230 },
  ],
  /** Touch pull-back: a drag of this fraction of the table's on-screen height = a full pull. */
  pullSpan: 0.16,
  /** A drag release below this pull does not fire (the plunger just slides back). */
  minFire: 0.04,
};

export const BUMPER = {
  radius: 5.5,
  restitution: 0.65, // passive bounce while the coil recharges (the kick overrides it otherwise)
  recharge: 0.05, // s: a pop-bumper coil can't refire instantly (two balls hitting it together: only the first is kicked)
  coilPulse: 0.06, // s the ring is pulled down (visual)
  minKick: 80,
  score: 100,
  hitsPerMultiplier: 5,
  maxMultiplier: 8,
};

export const SLING = {
  score: 10,
  restitution: 0.4,
  kick: 70,
  cooldown: 0.08, // s between kicks of the same sling
  faceMin: 1.3, // ball centre must be this far in front of the rubber face to fire
  // triangle vertices for the LEFT sling; the right one is mirrored about x=40. Short and steep: the face kicks the
  // ball across toward the far outlane instead of up the middle.
  left: [
    { x: 13, y: 103 },
    { x: 13, y: 121 },
    { x: 22.5, y: 127 },
  ],
};
export const MIRROR_X = 80; // x' = 80 - x for right-hand mirrored parts

export const GAME = {
  balls: 3,
  drainY: 158,
  respawnDelay: 1.0,
  ballSave: 6, // s after a plunger launch in which a drain gives the ball back (once per ball)
  ballSearchAfter: 3.5, // s of a motionless ball (not cradled) before a free "ball search" kick
};

/** One-way lane gate: seals the plunger lane (divider top -> outer wall) once the ball has left it. */
export const GATE = { a: { x: 80, y: 62 }, b: { x: 90, y: 52 }, closeAboveY: 47 };

// ---------- Net-Warp zones ----------
export interface Palette {
  bg: string;
  wall: string; // outer rails
  primary: string; // flippers, HUD accents
  secondary: string; // slings, rails
  accent: string; // acid highlights, lit states
  violet: string;
  grid: string;
  rain: string;
}

export interface ZoneConfig {
  id: number;
  name: string;
  tag: string;
  baseMult: number;
  palette: Palette;
  bumpers: { x: number; y: number; color: string }[];
}

const P0: Palette = {
  bg: '#070812', wall: '#19f0ff', primary: '#19f0ff', secondary: '#ff2bd6',
  accent: '#b6ff00', violet: '#9b4dff', grid: '#19f0ff', rain: 'rgba(120,200,255,0.16)',
};
const P1: Palette = {
  bg: '#030a06', wall: '#b6ff00', primary: '#b6ff00', secondary: '#ff9d00',
  accent: '#19f0ff', violet: '#ff2bd6', grid: '#39ff6a', rain: 'rgba(120,255,140,0.4)',
};

export const ZONES: ZoneConfig[] = [
  {
    id: 0, name: 'NEON STREET GRID', tag: 'ZONE 1', baseMult: 1, palette: P0,
    bumpers: [ // pop bumpers under the WWW lanes (gaps 5.0 / 5.1: wider than the ball)
      { x: 32, y: 26, color: P0.secondary },
      { x: 48, y: 26, color: P0.primary },
      { x: 40, y: 40, color: P0.violet },
    ],
  },
  {
    id: 1, name: 'MAINFRAME CORE', tag: 'ZONE 2', baseMult: 2, palette: P1,
    bumpers: [ // clear of the ramp mouth, the core and the scoop
      { x: 22, y: 34, color: P1.secondary },
      { x: 58, y: 34, color: P1.accent },
      { x: 31, y: 48, color: P1.violet },
      { x: 49, y: 48, color: P1.primary },
    ],
  },
];

// Warp state machine: ZONE 0 --(3 bumper hits)--> warpLit --(ball enters hole)--> 'warp' phase
// --(midpoint: zone swap)--> ZONE 1 --(drain)--> 'warp' phase back --> ZONE 0 serve + bank bonus
export const WARP = {
  orbitScore: 50, // an orbit pass by the unlit portal also charges the link (+1) and scores this
  chargeHits: 3, // bumper hits / orbit passes to light the portal for the first warp of a ball...
  chargeStep: 3, // ...plus this many more for every further warp on the same ball (3, 6, 9...)
  hole: { x: 5, y: 30, r: 4.2 }, // top of the left orbit: a left orbit shot (or a ball round the arch) drops in
  litGrace: 1.2, // s after lighting before the portal can capture (lets the WARP READY telegraph land)
  vortexR: 11, // lit portal pulls the ball in within this radius...
  vortexAccel: 420, // ...with up to this acceleration (u/s^2) near the centre
  entry: { x: 40, y: 36 }, // where the ball re-appears in zone 2 (below the HUD window)
  duration: 1.8,
  backDuration: 1.3,
  returnBonus: 1000,
  bankShare: 0.5,
  hitStop: 0.02,
};

/**
 * BBS DOOR GAME: a mini-playfield ("door games" were the little games you played inside a 1998 BBS). Completing the
 * WWW lanes lights the DOOR; rolling the middle W while it's lit drops the ball in. It is its own physics island,
 * far from the main table (world x0, y0), 50 x 100 local units, shown full-screen at `view` x (local x 0..50 ->
 * table x 0..80; the table's plunger-lane strip shows the countdown). Mini flippers move with the main ones (same
 * angles). It ends on a drain or when `time` runs out: the ball is never lost (unless tilted), the bank pays out like
 * the warp return. Everything below is in LOCAL units; add (x0, y0) for world coordinates.
 */
export const DOOR = {
  x0: 300, y0: 0, w: 50, h: 100, view: 1.6,
  arch: { cx: 25, cy: 25, r: 25 },
  flipper: { length: 9.5, radius: 1.1, left: { x: 13, y: 85 }, right: { x: 37, y: 85 } },
  /** Inlane guides end just above the pivots (like the main table), so no ball can rest between guide and flipper. */
  guideLeft: { x: 12.4, y: 83.2 }, guideTop: 70,
  bumpers: [{ x: 14, y: 32 }, { x: 36, y: 32 }, { x: 25, y: 47 }], bumperR: 3.4,
  /** Round standup targets (round, so nothing can rest on them), spelling the door's name. */
  targets: [{ x: 12, y: 60 }, { x: 25, y: 63 }, { x: 38, y: 60 }], targetR: 1.7, letters: 'BBS',
  /** The SYSOP hole at the top: lit once B-B-S are all down; the ball passing over it pays the mini-jackpot. */
  hole: { x: 25, y: 14, r: 3.2 },
  entry: { x: 25, y: 22 },
  drainY: 99,
  time: 25,
  mult: 3,
  gravityScale: 0.66, // shown 1.6x: the ball falls about as fast on screen as on the main table
  kickScale: 0.8,
  litGrace: 1, // s after the DOOR lights before the middle lane takes the ball
  bumperScore: 100,
  targetScore: 250,
  jackpot: 7500,
  jackpotStep: 2500, // each further SYSOP jackpot in the same door is worth this much more
};

/** The DOOR GAME wall polyline in local units: left inlane guide, left wall, the arch, right wall, right guide. */
export function doorWalls(): [number, number][] {
  const { arch: A, guideLeft: g, guideTop, w } = DOOR;
  const pts: [number, number][] = [[g.x, g.y], [0, guideTop], [0, A.cy]];
  for (let i = 1; i < 18; i++) {
    const a = Math.PI + (i / 18) * Math.PI;
    pts.push([A.cx + A.r * Math.cos(a), A.cy + A.r * Math.sin(a)]);
  }
  pts.push([w, A.cy], [w, guideTop], [w - g.x, g.y]);
  return pts;
}

// zone 2 "firewall": the sweep stays >= 5 u clear of the funnel bumps at its ends
export const HAZARD = { restitution: 0.6, y: 84, halfW: 7, halfH: 1.2, amp: 19, speed: 1.3 };
export const JACKPOT = { x: 40, y: 52, r: 4.8, hitsToLight: 4, value: 2500, zoneMultAfter: 3, hitStop: 0.02 };

export const COMBO = { window: 1.6, overclockAt: 8, overclockTime: 8, overclockMult: 2, overclockKick: 1.25 };

/**
 * Nudging swings the plumb bob (`tilt`, + tiltPer per nudge, decaying). A nudge while the bob is still swinging from the
 * last one (meter >= warnAt) touches the ring: a warning. DANGER, DANGER DANGER, and the `warnings`-th is TILT. Warnings
 * last for the ball.
 */
export const NUDGE = {
  cooldown: 0.25,
  vx: 12,
  vy: 18,
  tiltPer: 0.4,
  tiltDecay: 0.15, // per second
  warnAt: 0.7,
  warnings: 3, // the third warning tilts
  tiltAt: 1.0,
  swipeMinPx: 60,
  swipeMaxMs: 350,
  topStrip: 0.1, // top 10% of the table = nudge strip
};

export const FEEL = {
  shakeDecay: 14, // 1/s
  shakeMax: 2.2, // world units
  coyote: 0.09, // s after a flip press in which near-misses still count
  assistMargin: 0.9, // extra reach (units) while a flipper is rising
  assistMarginCoyote: 2.6,
  assistGain: 0.7,
  assistFrac: 0.3,
  cradleSpeed: 45,
  cradleDamping: 3,
};

const arc: [number, number][] = [];
for (let i = 0; i <= 36; i++) {
  const a = Math.PI + (Math.PI * i) / 36;
  arc.push([45 + 45 * Math.cos(a), 45 + 45 * Math.sin(a)]);
}

/**
 * Static wall polylines (shared between physics and rendering). Every gap the ball must pass is > 4.4 u (its
 * diameter) with margin; the dead-spot sweep in tests/table.test.ts checks the whole table.
 */
export const WALLS: [number, number][][] = [
  // left outlane wall -> the left funnel bump (it carries the drop targets) -> left orbit's outer wall -> arch ->
  // plunger lane outer wall -> lane floor -> lane divider
  [[0, 158], [0, 100], [9, 82], [0, 62], [0, 45], ...arc, [90, 45], [90, 158], [80, 158], [80, 62]],
  // right funnel bump on the lane divider (mirror of the left one)
  [[80, 100], [71, 82], [80, 62]],
  // left orbit inner wall: a 7 u channel parallel to the bump, then a 6.4 u lane up the side (spinner at y 55)
  [[15.4, 79.1], [6.4, 59.1], [6.4, 48]],
  [[64.6, 79.1], [73.6, 59.1], [73.6, 48]],
  // inlane guide + outlane divider (its top post at y 108). The guides end just above the flipper pivot (the bat's
  // rounded base is centred on it), so there is no pocket to rest in. Outlane 5.6 u, inlane 5.4 u wide.
  [[19.4, 140], [6.6, 122], [6.6, 108]],
  [[6.6, 122], [6.6, 158]],
  [[60.6, 140], [73.4, 122], [73.4, 108]],
  [[73.4, 122], [73.4, 158]],
  // ramp mouth: a pocket closed at the top. A fast ball is lifted onto the wireform (RAMP); a slow one rolls back out.
  [[22, 74], [20.5, 60], [27.5, 58], [29, 72]],
  // WWW lane guides under the arch (lanes centred on SKILL.laneX)
  [[28, 9.5], [28, 15]],
  [[36, 9.5], [36, 15]],
  [[44, 9.5], [44, 15]],
  [[52, 9.5], [52, 15]],
];

/** Rubber posts (round colliders) on the outlane dividers' tops. */
export const POSTS = [{ x: 6.6, y: 108, r: 1 }, { x: 73.4, y: 108, r: 1 }];

// ---------- Ruleset (shots, core, drops, scoop lock -> SYSTEM BREACH multiball, root access, skill shot, replay) ----------
/** Major shots: left orbit, ramp, right orbit, the scoop; the core is a bash toy that also counts as a shot. */
export type ShotId = 'LO' | 'RAMP' | 'RO' | 'SCOOP' | 'CORE';
/** The chain's order (ORBIT, RAMP, ORBIT, SCOOP). */
export const SHOT_ORDER: ShotId[] = ['LO', 'RAMP', 'RO', 'SCOOP'];
/** Multiball jackpot shots (index = mbDone); all three light the super jackpot at the scoop. */
export const MB_SHOTS: ShotId[] = ['LO', 'RAMP', 'RO'];

const rot = (p: { x: number; y: number }, deg: number) => {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
};

/**
 * The centre "Server Tower" bash toy. A tall hexagonal crystal turned 12 deg: pointed top (nothing rests on it) and a
 * V bottom whose faces sit ~39 and ~64 deg off horizontal, so a bricked shot from either flipper leaves sideways
 * toward a sling or the other flipper instead of straight down the middle (no SDTM).
 */
export const CORE = {
  x: 40, y: 66,
  angle: 12, // deg, clockwise on screen
  hull: [ // relative to (x, y)
    { x: 0, y: -6.6 }, { x: 4.8, y: -1.8 }, { x: 4.8, y: 1 }, { x: 0, y: 7 }, { x: -4.8, y: 1 }, { x: -4.8, y: -1.8 },
  ].map((p) => rot(p, 12)),
  hitsPerLock: 3, // direct hits that breach the core (ROOT key C, lights the kickback)
  score: 250,
  breachScore: 5000,
  minKick: 70,
  cooldown: 0.1,
};

/** Memory-bank scoop (a saucer right of the core, a left-flipper shot). Every ball that drops in is held and kicked out. */
export const LOCK = {
  x: 63, y: 58, r: 3.2, // capture radius
  pullR: 6, pullAccel: 160, // the dish draws a passing ball in a little
  hold: 1.0, // s of "stop-and-go" suspense with a ball being locked
  awardHold: 0.85, // s for a mystery award
  quickHold: 0.45, // s during multiball / ROOT / DUAL
  banks: 3,
  score: 1000,
  feed: { x: 63, y: 58 }, // where fed balls start their ride (they come out of the scoop onto the wireform)
};

/** Drop target bank on the left funnel bump's lower face, facing the right flipper. Wall (9, 82) -> (0, 100). */
const DROP_WALL = { a: { x: 9, y: 82 }, b: { x: 0, y: 100 } };
const dropAt = (s: number) => {
  const dx = DROP_WALL.b.x - DROP_WALL.a.x, dy = DROP_WALL.b.y - DROP_WALL.a.y, L = Math.hypot(dx, dy);
  const ux = dx / L, uy = dy / L, nx = -uy, ny = ux; // normal (0.894, 0.447): out into the playfield
  return { x: DROP_WALL.a.x + ux * s + nx * 0.8, y: DROP_WALL.a.y + uy * s + ny * 0.8, angle: Math.atan2(uy, ux) };
};
export const DROPS = {
  targets: [dropAt(5.5), dropAt(10.5), dropAt(15.5)],
  halfLen: 2, halfThick: 0.5,
  score: 250,
  bankScore: 2500,
  resetDelay: 1.1, // s after the bank is cleared before the targets pop back up (waits for a clear spot)
};

/**
 * Firewall kickback in the left outlane. Lit by clearing the drops (or breaching the core), it fires once: a ball
 * falling past the sensor is centred on the kicker (x 3.0) and fired straight up the outlane. At x 3.0 the ball
 * (r 2.2) clears the outlane post (x 6.6, r 1) by 0.4 u and the outer wall by 0.8 u; the sensor band (y 146..156)
 * ends 2 u above the drain line, so even a ball at the speed cap (1.9 u per step) is caught before it drains.
 */
export const KICKBACK = { x: 3.0, sensorY: 146, maxX: 6.2, speed: 215 };

/** Spinner across the left orbit lane: spins on every pass; a pass going UP is the left orbit shot. */
export const SPINNER = { x: 3.2, y: 55, halfW: 3, score: 25, laneMaxX: 6.4 };
/**
 * One-way gate at the top of the left orbit (a sloped flap from the arch wall to the top of the orbit's inner wall).
 * A ball going UP the orbit passes (contacts are ignored while its centre is below the flap); a ball coming DOWN off
 * the arch (every plunge, a right-orbit shot) is turned into the upper playfield instead of running down the orbit at
 * the flippers, right under the pop bumpers. The 24 deg slope rolls it off to the right, so nothing rests on it.
 */
export const ORBIT_GATE = { a: { x: 0, y: 38 }, b: { x: 6.6, y: 41 } };
/** The right orbit's shot line (a pass going up its lane). */
export const RIGHT_ORBIT = { y: 60, minX: 73.6 };

type P3 = [number, number, number];
/**
 * The ramp and the scoop's habitrail: elevated wireforms (Rapier is 2D, so a ball on a wire leaves the physics and
 * rides the path; points are the ball's centre, z = height). Both lead-ins join at (4.6, 47) and share the last run
 * down to the left inlane, so they never cross. The merge keeps balls `spacing` apart and the drop at the end waits
 * until the inlane under it is clear and `dropGap` has passed since the last ball, so no two balls collide or jam.
 */
export const RAMP = {
  mouth: { x0: 20.8, x1: 28.6, enterY: 67 }, // a ball crossing enterY upward between x0..x1 ...
  minSpeed: 75, // ... at least this fast is lifted onto the ramp; slower ones roll back out of the pocket
  minUp: 50,
  lead: [[25.2, 67, 2.2], [23.4, 57, 3.8], [19, 49.5, 5.6], [12.5, 45.6, 7], [7, 45.2, 7.4], [4.6, 47, 7.5]] as P3[],
  scoopLead: [[63, 58, 1.2], [65, 50, 4.2], [66, 40, 6.6], [64, 28, 7.6], [57, 19.5, 7.8], [46, 16.5, 7.8], [34, 16.5, 7.8],
    [22, 19, 7.8], [13, 24, 7.8], [7, 31, 7.6], [4.6, 40, 7.5], [4.6, 47, 7.5]] as P3[],
  merge: [[4.6, 47, 7.5], [4.3, 58, 7.3], [4.3, 72, 6.8], [4.6, 86, 6], [6.6, 97, 4.8], [9.8, 105, 3.4], [9.8, 110, 2.2]] as P3[],
  speed: { min: 70, max: 135, scoop: 75, merge: 85 },
  spacing: 7.5, // u between balls on the shared run
  dropGap: 0.5, // s between drops into the inlane
  dropClear: 6, // no free ball this close to the drop point
  score: 1000,
};

/** Shot combo: major shots (orbits, ramp, scoop) made within `window` s of each other raise the combo (x2 .. x5). */
export const SHOT_COMBO = { window: 4, max: 5, base: 1000 };

export const MULTI = {
  releaseGap: 0.8, // s between balls kicked out of the scoop at the start of multiball
  saveTime: 12, // s of ball save at the start of multiball
  jackpot: 5000, // base jackpot (x totalMult)
  jackpotStep: 2500, // added per completed round
  superJackpot: 25000,
};

/**
 * DUAL LINK: keep one ball alive `first` s (then `first + step`, `first + 2 step`... per game) and a second ball is
 * kicked out of the scoop. Both play at x`mult` until one drains (that drain costs nothing); the first `save` s are
 * covered by a ball save. The clock counts single-ball play only (zone 0 and 1, not in the door, not tilted, not
 * during multiball / ROOT) and restarts with every new ball; it only fires on the main table, zone 0.
 */
export const DUAL = { first: 60, step: 30, save: 8, mult: 2 };

export const ROOT = {
  duration: 35, // s of frenzy
  drainPenalty: 3, // s lost per drained ball (it is re-fired automatically)
  bumperBonus: 0.35, // s gained per bumper hit
  mult: 3, // score multiplier while ROOT ACCESS is live
  shot: 2000, // every orbit / core shot pays this (x totalMult)
  bonus: 10000, // x number of ROOT runs
  coreBreaches: 3, // key 3 of 3: breach the core this many times
};

export const CHAIN = { window: 7, base: 500, maxStep: 8 };

export const SKILL = { bandW: 0.15, score: 5000, laneY: 9, laneX: [32, 40, 48], window: 5 };

export const REPLAY = { scores: [25000, 100000] };
