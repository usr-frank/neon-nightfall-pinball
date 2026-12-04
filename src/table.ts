import type RAPIERType from '@dimforge/rapier2d-compat';
import { BUMPER, FLIPPER, GAME, MIRROR_X, PHYS, PLUNGER, SLING, WALLS } from './constants';
import type { Sfx } from './audio';

type Rapier = typeof RAPIERType;
export type Phase = 'menu' | 'serve' | 'play' | 'drained' | 'over';

export interface BumperState { x: number; y: number; r: number; color: string; flash: number }
export interface SlingState { pts: { x: number; y: number }[]; nx: number; ny: number; flash: number }
export interface Popup { x: number; y: number; text: string; color: string; t: number }
export interface TableInput { left: boolean; right: boolean; plunger: boolean }

/** Physics + game rules. DOM-free so it can run headless. */
export class Table {
  phase: Phase = 'menu';
  score = 0;
  multiplier = 1;
  ballsLeft: number = GAME.balls;
  bumperHits = 0;
  charge = 0;
  plungerPull = 0;
  leftAngle = FLIPPER.restAngle;
  rightAngle = Math.PI - FLIPPER.restAngle;
  bumpers: BumperState[] = [];
  slings: SlingState[] = [];
  popups: Popup[] = [];
  trail: { x: number; y: number }[] = [];
  onPhase: (p: Phase) => void = () => {};

  private world: RAPIERType.World;
  private events: RAPIERType.EventQueue;
  private ball!: RAPIERType.RigidBody;
  private leftBody: RAPIERType.RigidBody;
  private rightBody: RAPIERType.RigidBody;
  private plungerBody: RAPIERType.RigidBody;
  private kickers = new Map<number, { kind: 'bumper' | 'sling'; i: number }>();
  private ballCollider!: RAPIERType.Collider;
  private acc = 0;
  private timer = 0;
  private prevL = false;
  private prevR = false;
  private wasCharging = false;

  constructor(private R: Rapier, private sfx: (s: Sfx) => void) {
    this.world = new R.World({ x: 0, y: PHYS.gravity });
    this.world.timestep = PHYS.dt;
    this.events = new R.EventQueue(true);
    this.buildStatic();
    this.leftBody = this.makeFlipper(FLIPPER.leftPivot, this.leftAngle);
    this.rightBody = this.makeFlipper(FLIPPER.rightPivot, this.rightAngle);
    this.plungerBody = this.world.createRigidBody(
      R.RigidBodyDesc.kinematicPositionBased().setTranslation(PLUNGER.x, PLUNGER.restTop + PLUNGER.halfH),
    );
    this.world.createCollider(
      R.ColliderDesc.cuboid(PLUNGER.halfW, PLUNGER.halfH).setRestitution(0.1),
      this.plungerBody,
    );
    this.spawnBall();
  }

  // ---------- construction ----------
  private buildStatic(): void {
    const R = this.R;
    const fixed = this.world.createRigidBody(R.RigidBodyDesc.fixed());
    for (const line of WALLS) {
      const v = new Float32Array(line.flatMap(([x, y]) => [x, y]));
      this.world.createCollider(R.ColliderDesc.polyline(v).setRestitution(PHYS.wallRestitution).setFriction(0.05), fixed);
    }
    // Bumpers
    BUMPER.positions.forEach((p, i) => {
      const c = this.world.createCollider(
        R.ColliderDesc.ball(BUMPER.radius)
          .setTranslation(p.x, p.y)
          .setRestitution(BUMPER.restitution)
          .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
        fixed,
      );
      this.kickers.set(c.handle, { kind: 'bumper', i });
      this.bumpers.push({ x: p.x, y: p.y, r: BUMPER.radius, color: p.color, flash: 0 });
    });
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
        desc.setRestitution(0.5).setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
        fixed,
      );
      this.kickers.set(c.handle, { kind: 'sling', i });
      this.slings.push({ pts, nx, ny, flash: 0 });
    });
  }

  private makeFlipper(pivot: { x: number; y: number }, angle: number): RAPIERType.RigidBody {
    const R = this.R;
    const body = this.world.createRigidBody(
      R.RigidBodyDesc.kinematicPositionBased().setTranslation(pivot.x, pivot.y).setRotation(angle),
    );
    const r = FLIPPER.radius;
    this.world.createCollider(
      R.ColliderDesc.roundCuboid(FLIPPER.length / 2 - r, 0.1, r)
        .setTranslation(FLIPPER.length / 2, 0)
        .setRestitution(FLIPPER.restitution)
        .setFriction(0.3),
      body,
    );
    return body;
  }

  private spawnBall(): void {
    const R = this.R;
    if (this.ball) this.world.removeRigidBody(this.ball);
    this.ball = this.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(PLUNGER.x, PLUNGER.restTop - PHYS.ballRadius - 0.2)
        .setCcdEnabled(PHYS.ccd)
        .setLinearDamping(PHYS.ballLinearDamping),
    );
    this.ballCollider = this.world.createCollider(
      R.ColliderDesc.ball(PHYS.ballRadius)
        .setRestitution(PHYS.ballRestitution)
        .setFriction(PHYS.ballFriction)
        .setDensity(1)
        .setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
      this.ball,
    );
    this.trail = [];
  }

  // ---------- public API ----------
  get ballPos(): { x: number; y: number } {
    return this.ball.translation();
  }
  get ballVel(): { x: number; y: number } {
    return this.ball.linvel();
  }

  start(): void {
    this.score = 0;
    this.multiplier = 1;
    this.bumperHits = 0;
    this.ballsLeft = GAME.balls;
    this.popups = [];
    this.setPhase('serve');
    this.spawnBall();
    this.launch(0.55); // auto-launch the first ball from the overlay button
  }

  private setPhase(p: Phase): void {
    this.phase = p;
    this.onPhase(p);
  }

  private ballInLane(): boolean {
    const p = this.ball.translation();
    return p.x > PLUNGER.laneLeft + 1 && p.y > 125;
  }

  private launch(power01: number): void {
    if (!this.ballInLane()) return;
    const v = PLUNGER.minPower + (PLUNGER.maxPower - PLUNGER.minPower) * power01;
    this.ball.setLinvel({ x: 0, y: -v }, true);
    this.setPhase('play');
    this.sfx('plunger');
  }

  update(frameDt: number, input: TableInput): void {
    this.acc += Math.min(frameDt, 0.05);
    while (this.acc >= PHYS.dt) {
      this.acc -= PHYS.dt;
      this.step(PHYS.dt, input);
    }
    for (const b of this.bumpers) b.flash = Math.max(0, b.flash - frameDt * 4);
    for (const s of this.slings) s.flash = Math.max(0, s.flash - frameDt * 5);
    for (const p of this.popups) p.t += frameDt;
    this.popups = this.popups.filter((p) => p.t < 1.2);
    const bp = this.ball.translation();
    this.trail.push({ x: bp.x, y: bp.y });
    if (this.trail.length > 12) this.trail.shift();

    // Timers / game flow (frame rate)
    if (this.phase === 'drained') {
      this.timer -= frameDt;
      if (this.timer <= 0) {
        if (this.ballsLeft > 0) {
          this.spawnBall();
          this.multiplier = 1;
          this.bumperHits = 0;
          this.setPhase('serve');
        } else {
          this.sfx('over');
          this.setPhase('over');
        }
      }
    }
  }

  private step(dt: number, input: TableInput): void {
    const playable = this.phase === 'serve' || this.phase === 'play';
    const L = playable && input.left;
    const Rt = playable && input.right;
    if ((L && !this.prevL) || (Rt && !this.prevR)) this.sfx('flip');
    this.prevL = L;
    this.prevR = Rt;

    // Flippers: kinematic, crisp upward angular velocity
    const lt = L ? -FLIPPER.upAngle : FLIPPER.restAngle;
    const rt = Rt ? Math.PI + FLIPPER.upAngle : Math.PI - FLIPPER.restAngle;
    this.leftAngle = this.approach(this.leftAngle, lt, dt);
    this.rightAngle = this.approach(this.rightAngle, rt, dt);
    this.leftBody.setNextKinematicRotation(this.leftAngle);
    this.rightBody.setNextKinematicRotation(this.rightAngle);

    // Plunger
    const charging = playable && input.plunger && this.ballInLane();
    if (charging) {
      this.charge = Math.min(1, this.charge + dt / PLUNGER.chargeTime);
      this.plungerPull = this.charge * PLUNGER.maxPull;
    } else {
      if (this.wasCharging) {
        this.launch(this.charge);
        this.charge = 0;
      }
      this.plungerPull = Math.max(0, this.plungerPull - 500 * dt);
    }
    this.wasCharging = charging;
    this.plungerBody.setNextKinematicTranslation({
      x: PLUNGER.x,
      y: PLUNGER.restTop + PLUNGER.halfH + this.plungerPull,
    });

    this.world.step(this.events);
    this.events.drainCollisionEvents((h1, h2, started) => {
      if (!started) return;
      const other = h1 === this.ballCollider.handle ? h2 : h2 === this.ballCollider.handle ? h1 : -1;
      const k = this.kickers.get(other);
      if (k) this.kick(k.kind, k.i);
    });

    // Speed cap
    const v = this.ball.linvel();
    const sp = Math.hypot(v.x, v.y);
    if (sp > PHYS.maxSpeed) this.ball.setLinvel({ x: (v.x / sp) * PHYS.maxSpeed, y: (v.y / sp) * PHYS.maxSpeed }, true);

    // Drain
    const p = this.ball.translation();
    if (this.phase === 'play' && p.y > GAME.drainY && p.x < PLUNGER.laneLeft) this.drain();
    // Ball rolled back down the lane and rests: back to serve
    if (this.phase === 'play' && this.ballInLane() && sp < 3) this.setPhase('serve');
  }

  private approach(cur: number, target: number, dt: number): number {
    // Rising = moving toward the "up" angle; falling = back to rest
    const goingUp = target === -FLIPPER.upAngle || target === Math.PI + FLIPPER.upAngle;
    const s = (goingUp ? FLIPPER.upSpeed : FLIPPER.downSpeed) * dt;
    const d = target - cur;
    return Math.abs(d) <= s ? target : cur + Math.sign(d) * s;
  }

  private kick(kind: 'bumper' | 'sling', i: number): void {
    const p = this.ball.translation();
    const v = this.ball.linvel();
    if (kind === 'bumper') {
      const b = this.bumpers[i];
      let dx = p.x - b.x, dy = p.y - b.y;
      const d = Math.hypot(dx, dy) || 1;
      dx /= d; dy /= d;
      const sp = Math.min(PHYS.maxSpeed, Math.max(BUMPER.minKick, Math.hypot(v.x, v.y) * 0.9 + 35));
      this.ball.setLinvel({ x: dx * sp, y: dy * sp }, true);
      b.flash = 1;
      this.bumperHits++;
      if (this.bumperHits % BUMPER.hitsPerMultiplier === 0 && this.multiplier < BUMPER.maxMultiplier) this.multiplier++;
      this.addScore(BUMPER.score, b.x, b.y - b.r - 2, b.color);
      this.sfx('bumper');
    } else {
      const s = this.slings[i];
      const vn = v.x * s.nx + v.y * s.ny;
      let vx = v.x, vy = v.y;
      if (vn < 0) { vx -= vn * s.nx; vy -= vn * s.ny; }
      this.ball.setLinvel({ x: vx + s.nx * SLING.kick, y: vy + s.ny * SLING.kick }, true);
      s.flash = 1;
      const c = s.pts;
      this.addScore(SLING.score, (c[0].x + c[2].x) / 2 + s.nx * 6, (c[0].y + c[2].y) / 2, '#ff2bd6');
      this.sfx('sling');
    }
  }

  private addScore(base: number, x: number, y: number, color: string): void {
    const pts = base * this.multiplier;
    this.score += pts;
    this.popups.push({ x, y, text: `+${pts}`, color, t: 0 });
  }

  private drain(): void {
    this.sfx('drain');
    this.ballsLeft--;
    this.timer = GAME.respawnDelay;
    this.ball.setLinvel({ x: 0, y: 0 }, true);
    this.setPhase('drained');
  }
}
