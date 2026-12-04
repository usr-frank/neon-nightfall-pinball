// World units: 90 wide x 160 tall (9:16). +y is DOWN (same as canvas).
export const W = 90;
export const H = 160;

export const PHYS = {
  gravity: 85,
  dt: 1 / 120,
  ballRadius: 2.2,
  ballRestitution: 0.3,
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
  upSpeed: 24, // rad/s, crisp upward swing
  downSpeed: 14, // rad/s
  restitution: 0.25,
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
};

export const BUMPER = {
  radius: 5.5,
  restitution: 1.0,
  minKick: 80,
  score: 100,
  hitsPerMultiplier: 5,
  maxMultiplier: 8,
};

export const SLING = {
  score: 10,
  kick: 70,
  // triangle vertices for the LEFT sling; the right one is mirrored about x=40
  left: [
    { x: 8, y: 98 },
    { x: 8, y: 122 },
    { x: 22, y: 124 },
  ],
};
export const MIRROR_X = 80; // x' = 80 - x for right-hand mirrored parts

export const GAME = {
  balls: 3,
  drainY: 158,
  respawnDelay: 1.0,
};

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
    bumpers: [
      { x: 27, y: 40, color: P0.secondary },
      { x: 53, y: 40, color: P0.primary },
      { x: 40, y: 60, color: P0.violet },
    ],
  },
  {
    id: 1, name: 'MAINFRAME CORE', tag: 'ZONE 2', baseMult: 2, palette: P1,
    bumpers: [
      { x: 20, y: 40, color: P1.secondary },
      { x: 60, y: 40, color: P1.accent },
      { x: 28, y: 64, color: P1.violet },
      { x: 52, y: 64, color: P1.primary },
    ],
  },
];

// Warp state machine: ZONE 0 --(3 bumper hits)--> warpLit --(ball enters hole)--> 'warp' phase
// --(midpoint: zone swap)--> ZONE 1 --(drain)--> 'warp' phase back --> ZONE 0 serve + bank bonus
export const WARP = {
  chargeHits: 3,
  hole: { x: 17, y: 30, r: 4.2 },
  entry: { x: 40, y: 27 }, // where the ball re-appears in zone 2
  duration: 1.8,
  backDuration: 1.3,
  returnBonus: 1000,
  bankShare: 0.5,
  hitStop: 0.02,
};

export const HAZARD = { y: 84, halfW: 7, halfH: 1.2, amp: 26, speed: 1.3 }; // zone 2 "firewall"
export const JACKPOT = { x: 40, y: 52, r: 4.8, hitsToLight: 4, value: 2500, zoneMultAfter: 3, hitStop: 0.02 };

export const COMBO = { window: 1.6, overclockAt: 8, overclockTime: 8, overclockMult: 2, overclockKick: 1.25 };

export const NUDGE = {
  cooldown: 0.25,
  vx: 12,
  vy: 18,
  tiltPer: 0.4,
  tiltDecay: 0.15, // per second
  warnAt: 0.7,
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

// Static wall polylines (shared between physics and rendering)
export const WALLS: [number, number][][] = [
  // left wall -> upper arch -> right outer wall -> lane floor -> divider (with deflector nub)
  [[18, 140], [0, 120], [0, 45], ...arc, [90, 45], [90, 158], [80, 158], [80, 70], [75, 62]],
  // right inlane guide
  [[62, 140], [80, 120]],
];
