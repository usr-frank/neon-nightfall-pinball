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
  positions: [
    { x: 27, y: 40, color: '#ff2bd6' },
    { x: 53, y: 40, color: '#19f0ff' },
    { x: 40, y: 60, color: '#9b4dff' },
  ],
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
