import type RAPIERType from '@dimforge/rapier2d-compat';
import {
  BUMPER, COMBO, FEEL, FLIPPER, GAME, GATE, HAZARD, JACKPOT, MIRROR_X, NUDGE, PHYS, PLUNGER, SLING, WALLS, WARP, ZONES,
} from './constants';
import type { Sfx } from './audio';

type Rapier = typeof RAPIERType;
export type Phase = 'menu' | 'serve' | 'play' | 'drained' | 'warp' | 'over';
export type AlertKind = 'info' | 'good' | 'jackpot' | 'warn' | 'warp';

export interface BumperState { x: number; y: number; r: number; color: string; flash: number }
export interface SlingState {
  pts: { x: number; y: number }[];
  a: { x: number; y: number }; // rubber face start
  b: { x: number; y: number }; // rubber face end
  nx: number; ny: number; flash: number; cd: number;
}
export interface Popup { x: number; y: number; text: string; color: string; t: number }
export interface TrailPoint { x: number; y: number; speed: number }
export interface Alert { text: string; kind: AlertKind; t: number; dur: number; prio: number }
/** Visual-only event feed (sparks, ripples). Never read by game logic. */
export interface FxEvent {
  kind: 'bumper' | 'sling' | 'warp' | 'jackpot' | 'orbit';
  x: number; y: number; // impact point
  nx: number; ny: number; // outward direction
  color: string;
  cx?: number; cy?: number; // source centre (bumpers)
}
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
  trail: TrailPoint[] = [];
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

  // --- feel state ---
  combo = 0;
  overclockUntil = 0;
  tilt = 0;
  tilted = false;
  alert: Alert | null = null;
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

  private world: RAPIERType.World;
  private events: RAPIERType.EventQueue;
  private ball!: RAPIERType.RigidBody;
  private leftBody: RAPIERType.RigidBody;
  private rightBody: RAPIERType.RigidBody;
  private plungerBody: RAPIERType.RigidBody;
  private hazardBody: RAPIERType.RigidBody;
  private hazardCollider: RAPIERType.Collider;
  private fixed: RAPIERType.RigidBody;
  private bumperColliders: RAPIERType.Collider[] = [];
  private kickers = new Map<number, { kind: 'bumper' | 'sling'; i: number }>();
  private ballCollider!: RAPIERType.Collider;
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
  private cradling = false;
  private gateCollider!: RAPIERType.Collider;
  private stillTime = 0;
  private orbitCd = 0;
  private warpLitAt = 0;

  constructor(private R: Rapier, private sfx: (s: Sfx, n?: number) => void) {
    this.world = new R.World({ x: 0, y: PHYS.gravity });
    this.world.timestep = PHYS.dt;
    this.events = new R.EventQueue(true);
    this.fixed = this.world.createRigidBody(R.RigidBodyDesc.fixed());
    this.buildStatic();
    this.buildBumpers(0);
    this.leftBody = this.makeFlipper(FLIPPER.leftPivot, this.leftAngle);
    this.rightBody = this.makeFlipper(FLIPPER.rightPivot, this.rightAngle);
    this.plungerBody = this.world.createRigidBody(
      R.RigidBodyDesc.kinematicPositionBased().setTranslation(PLUNGER.x, PLUNGER.restTop + PLUNGER.halfH),
    );
    this.world.createCollider(
      R.ColliderDesc.cuboid(PLUNGER.halfW, PLUNGER.halfH).setRestitution(0.1),
      this.plungerBody,
    );
    // Zone 2 "firewall" hazard: kinematic bar, disabled in zone 1
    this.hazardBody = this.world.createRigidBody(
      R.RigidBodyDesc.kinematicPositionBased().setTranslation(40, HAZARD.y),
    );
    this.hazardCollider = this.world.createCollider(
      R.ColliderDesc.roundCuboid(HAZARD.halfW - 0.8, HAZARD.halfH - 0.8, 0.8).setRestitution(0.9),
      this.hazardBody,
    );
    this.hazardCollider.setEnabled(false);
    this.gateCollider = this.world.createCollider(
      R.ColliderDesc.segment(GATE.a, GATE.b).setRestitution(0.2).setFriction(0.05),
      this.fixed,
    );
    this.spawnBall();
  }

  // ---------- construction ----------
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
        desc.setRestitution(0.5).setActiveEvents(R.ActiveEvents.COLLISION_EVENTS),
        this.fixed,
      );
      this.kickers.set(c.handle, { kind: 'sling', i });
      this.slings.push({ pts, a, b, nx, ny, flash: 0, cd: 0 });
    });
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
      this.bumpers.push({ x: p.x, y: p.y, r: BUMPER.radius, color: p.color, flash: 0 });
    });
  }

  private makeFlipper(pivot: { x: number; y: number }, angle: number): RAPIERType.RigidBody {
    const R = this.R;
    const body = this.world.createRigidBody(
      R.RigidBodyDesc.kinematicPositionBased().setTranslation(pivot.x, pivot.y).setRotation(angle),
    );
    // Capsule-like collider whose base cap is centred ON the pivot (so it doesn't move as the flipper swings)
    // and whose tip reaches FLIPPER.length.
    const r = FLIPPER.radius;
    const hx = (FLIPPER.length - r) / 2;
    this.world.createCollider(
      R.ColliderDesc.roundCuboid(hx, 0.1, r)
        .setTranslation(hx, 0)
        .setRestitution(FLIPPER.restitution)
        .setFriction(0.3),
      body,
    );
    return body;
  }

  private spawnBall(at?: { x: number; y: number }): void {
    const R = this.R;
    if (this.ball) this.world.removeRigidBody(this.ball);
    const p = at ?? { x: PLUNGER.x, y: PLUNGER.restTop - PHYS.ballRadius - 0.2 };
    this.ball = this.world.createRigidBody(
      R.RigidBodyDesc.dynamic()
        .setTranslation(p.x, p.y)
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
    this.cradling = false;
    this.stillTime = 0;
    this.setGate(false);
  }

  private setGate(closed: boolean): void {
    this.gateClosed = closed;
    this.gateCollider?.setEnabled(closed);
  }

  // ---------- public API ----------
  get ballPos(): { x: number; y: number } {
    return this.ball.translation();
  }
  get ballVel(): { x: number; y: number } {
    return this.ball.linvel();
  }
  get overclock(): boolean {
    return this.clock < this.overclockUntil;
  }
  get totalMult(): number {
    return this.multiplier * this.zoneMult * (this.overclock ? COMBO.overclockMult : 1);
  }
  /** Bumper hits needed to light the portal for the next warp of this ball. */
  get warpNeed(): number {
    return WARP.chargeHits + WARP.chargeStep * this.warpsThisBall;
  }
  get warpProgress(): number {
    return this.warpDur > 0 ? 1 - this.warpTimer / this.warpDur : 0;
  }

  start(): void {
    this.score = 0;
    this.ballsLeft = GAME.balls;
    this.popups = [];
    this.alert = null;
    this.warpCharge = 0; // link progress carries over between balls, but not between games
    this.warpLit = false;
    this.resetBallState();
    this.setPhase('serve');
    this.spawnBall();
    this.launch(0.55); // auto-launch the first ball from the overlay button
  }

  /** Per-ball reset (new ball or new game). */
  private resetBallState(): void {
    this.setZone(0);
    this.multiplier = 1;
    this.bumperHits = 0;
    this.warpsThisBall = 0;
    this.bank = 0;
    this.combo = 0;
    this.overclockUntil = 0;
    this.tilt = 0;
    this.tilted = false;
    this.warned = false;
    this.saveUsed = false;
    this.ballSaveUntil = 0;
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

  showAlert(text: string, kind: AlertKind, dur = 1.6, prio = 1): void {
    if (this.alert && this.alert.t < this.alert.dur && this.alert.prio > prio) return;
    this.alert = { text, kind, t: 0, dur, prio };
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

  private ballInLane(): boolean {
    const p = this.ball.translation();
    return p.x > PLUNGER.laneLeft + 1 && p.y > 125;
  }

  private launch(power01: number): void {
    if (!this.ballInLane()) return;
    const v = PLUNGER.minPower + (PLUNGER.maxPower - PLUNGER.minPower) * power01;
    this.ball.setLinvel({ x: 0, y: -v }, true);
    if (!this.saveUsed && this.zone === 0) this.ballSaveUntil = this.clock + GAME.ballSave;
    this.setPhase('play');
    this.sfx('plunger');
  }

  /** Nudge the table. dir: +1 from left (ball goes right), -1 from right, 0 straight up. */
  nudge(dir: number): void {
    if (this.phase !== 'play' || this.nudgeCd > 0 || this.tilted || this.ballInLane()) return;
    this.nudgeCd = NUDGE.cooldown;
    const v = this.ball.linvel();
    this.ball.setLinvel(
      { x: v.x + dir * NUDGE.vx + (Math.random() - 0.5) * 4, y: v.y - NUDGE.vy },
      true,
    );
    this.shake(dir, -1, 1.1);
    this.sfx('nudge');
    this.tilt += NUDGE.tiltPer;
    if (this.tilt >= NUDGE.tiltAt) {
      this.tilted = true;
      this.showAlert('SYSTEM TILT', 'warn', 3, 4);
      this.sfx('tilt');
    } else if (this.tilt >= NUDGE.warnAt && !this.warned) {
      this.warned = true;
      this.showAlert('TILT WARNING', 'warn', 1.6, 3);
      this.sfx('warn');
    }
  }

  update(frameDt: number, input: TableInput): void {
    this.clockless(frameDt);
    if (this.phase === 'warp') {
      this.updateWarp(frameDt);
      return;
    }
    if (this.hitStop > 0) {
      this.hitStop -= frameDt; // freeze physics for a few ms on big moments
    } else {
      this.acc += Math.min(frameDt, 0.05);
      while (this.acc >= PHYS.dt) {
        this.acc -= PHYS.dt;
        this.step(PHYS.dt, input);
        // a warp or hit-stop started mid-frame: don't keep simulating the rest of this frame
        if ((this.phase as Phase) === 'warp' || this.hitStop > 0) {
          this.acc = 0;
          break;
        }
      }
    }
    const bp = this.ball.translation();
    const bv = this.ball.linvel();
    this.trail.push({ x: bp.x, y: bp.y, speed: Math.hypot(bv.x, bv.y) });
    if (this.trail.length > 18) this.trail.shift();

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
          this.setPhase('over');
        }
      }
    }
  }

  /** Visual-only decay that runs every frame regardless of phase. */
  private clockless(dt: number): void {
    for (const b of this.bumpers) b.flash = Math.max(0, b.flash - dt * 4);
    for (const s of this.slings) s.flash = Math.max(0, s.flash - dt * 5);
    for (const p of this.popups) p.t += dt;
    this.popups = this.popups.filter((p) => p.t < 1.2);
    this.shakeAmp *= Math.exp(-dt * FEEL.shakeDecay);
    if (this.alert) {
      this.alert.t += dt;
      if (this.alert.t > this.alert.dur) this.alert = null;
    }
    this.nudgeCd = Math.max(0, this.nudgeCd - dt);
    this.tilt = Math.max(0, this.tilt - NUDGE.tiltDecay * dt);
    if (this.tilt < NUDGE.warnAt * 0.5) this.warned = false;
  }

  // ---------- warp transitions ----------
  private beginWarp(target: number, msg: string): void {
    this.warpTarget = target;
    this.warpDur = target === 1 ? WARP.duration : WARP.backDuration;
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
      this.setZone(this.warpTarget);
      if (this.warpTarget === 1) {
        const dir = Math.random() < 0.5 ? -1 : 1;
        this.spawnBall(WARP.entry);
        this.ball.setLinvel({ x: dir * 14, y: 22 }, true);
        this.showAlert('GEOCITIES VOID 2X', 'warp', 2.2, 2);
      } else {
        this.spawnBall();
      }
    }
    if (this.warpTimer <= 0) {
      this.warpDur = 0;
      if (this.warpTarget === 1) {
        this.setPhase('play');
      } else {
        this.setPhase('serve');
      }
    }
  }

  // ---------- simulation ----------
  private step(dt: number, input: TableInput): void {
    this.clock += dt;
    const playable = this.phase === 'serve' || this.phase === 'play';
    const live = playable && !this.tilted; // tilt kills the flippers
    const L = live && input.left;
    const Rt = live && input.right;
    if (L && !this.prevL) { this.lPress = this.clock; this.sfx('flip'); }
    if (Rt && !this.prevR) { this.rPress = this.clock; this.sfx('flip'); }
    this.prevL = L;
    this.prevR = Rt;
    this.leftHeld = L;
    this.rightHeld = Rt;

    // Flippers: kinematic, crisp upward angular velocity
    const lt = L ? -FLIPPER.upAngle : FLIPPER.restAngle;
    const rt = Rt ? Math.PI + FLIPPER.upAngle : Math.PI - FLIPPER.restAngle;
    this.leftAngle = this.approach(this.leftAngle, lt, dt);
    this.rightAngle = this.approach(this.rightAngle, rt, dt);
    this.leftBody.setNextKinematicRotation(this.leftAngle);
    this.rightBody.setNextKinematicRotation(this.rightAngle);

    // Forgiving flipper assist (coyote window) + cradling
    const c1 = this.assist(FLIPPER.leftPivot, this.leftAngle, L && this.leftAngle > -FLIPPER.upAngle + 1e-3, this.clock - this.lPress, L);
    const c2 = this.assist(FLIPPER.rightPivot, this.rightAngle, Rt && this.rightAngle < Math.PI + FLIPPER.upAngle - 1e-3, this.clock - this.rPress, Rt);
    const cradle = c1 || c2;
    if (cradle !== this.cradling) {
      this.cradling = cradle;
      this.ball.setLinearDamping(cradle ? FEEL.cradleDamping : PHYS.ballLinearDamping);
    }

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

    // Zone 2 firewall sweeps side to side
    if (this.zone === 1) {
      this.hazardX = 40 + HAZARD.amp * Math.sin(this.clock * HAZARD.speed);
      this.hazardBody.setNextKinematicTranslation({ x: this.hazardX, y: HAZARD.y });
    }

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

    const p = this.ball.translation();
    for (const sl of this.slings) sl.cd = Math.max(0, sl.cd - dt);
    // Close the one-way gate once the ball is clear of the lane
    if (!this.gateClosed && this.phase === 'play' && p.y < GATE.closeAboveY) this.setGate(true);
    // Ball search: a motionless ball that isn't being cradled gets a free kick
    if (this.phase === 'play' && sp < 2 && !this.cradling && !this.ballInLane()) {
      this.stillTime += dt;
      if (this.stillTime > GAME.ballSearchAfter) {
        this.stillTime = 0;
        this.ballSearches++;
        this.ball.setLinvel({ x: (Math.random() - 0.5) * 40, y: -60 }, true);
        this.showAlert('BALL SEARCH', 'info', 1.4, 1);
        this.sfx('nudge');
      }
    } else this.stillTime = 0;
    if (this.phase === 'play') {
      // Lit portal: vortex pull, then capture
      const hd = Math.hypot(p.x - WARP.hole.x, p.y - WARP.hole.y);
      const armed = this.zone === 0 && this.warpLit && this.clock - this.warpLitAt > WARP.litGrace;
      if (armed && hd < WARP.vortexR && hd > 0.01) {
        const k = WARP.vortexAccel * (1 - hd / WARP.vortexR) * dt;
        const vv = this.ball.linvel();
        this.ball.setLinvel({ x: vv.x + ((WARP.hole.x - p.x) / hd) * k, y: vv.y + ((WARP.hole.y - p.y) / hd) * k }, true);
      }
      // Orbit pass by the unlit portal (ball travelling down the left orbit) charges the link
      if (this.zone === 0 && !this.warpLit && hd < WARP.vortexR * 0.7 && this.clock > this.orbitCd) {
        const vv = this.ball.linvel();
        if (vv.y > 40) {
          this.orbitCd = this.clock + 1;
          this.addScore(WARP.orbitScore, WARP.hole.x + 6, WARP.hole.y - 5, '#5b8cff');
          this.showAlert('LINK +1', 'info', 0.9, 1);
          this.pushFx({ kind: 'orbit', x: WARP.hole.x, y: WARP.hole.y, nx: 1, ny: 0, color: '#5b8cff' });
          this.chargeLink();
        }
      }
      if (armed && hd < WARP.hole.r) {
        this.warpLit = false;
        this.warpsThisBall++;
        this.warpCharge = 0;
        this.ball.setTranslation({ x: WARP.hole.x, y: WARP.hole.y }, true); // sucked into the portal
        this.shake(0, -1, 2);
        this.showAlert('WARP!', 'warp', 1.2, 3);
        this.pushFx({ kind: 'warp', x: WARP.hole.x, y: WARP.hole.y, nx: 0, ny: -1, color: ZONES[0].palette.accent });
        this.sfx('warp');
        this.beginWarp(1, 'GEOCITIES VOID');
        return;
      }
      // Jackpot data-cache (zone 2 only, when lit)
      if (this.zone === 1 && this.jackpotLit && Math.hypot(p.x - JACKPOT.x, p.y - JACKPOT.y) < JACKPOT.r) {
        this.jackpotLit = false;
        this.jackpotHits = 0;
        this.hitStop = JACKPOT.hitStop;
        this.shake(0, -1, 2);
        this.addScore(JACKPOT.value, JACKPOT.x, JACKPOT.y - 8, '#b6ff00'); // paid at the current multiplier...
        this.zoneMult = JACKPOT.zoneMultAfter; // ...then the zone steps up to 3x
        this.showAlert('JACKPOT', 'jackpot', 2.4, 3);
        this.pushFx({ kind: 'jackpot', x: JACKPOT.x, y: JACKPOT.y, nx: 0, ny: -1, color: ZONES[1].palette.accent });
        this.sfx('jackpot');
      }
      // Drain
      if (p.y > GAME.drainY && p.x < PLUNGER.laneLeft) this.drain();
      // Ball rolled back down the lane and rests: back to serve
      else if (this.ballInLane() && sp < 3) this.setPhase('serve');
    }
  }

  private approach(cur: number, target: number, dt: number): number {
    // Rising = moving toward the "up" angle; falling = back to rest
    const goingUp = target === -FLIPPER.upAngle || target === Math.PI + FLIPPER.upAngle;
    const s = (goingUp ? FLIPPER.upSpeed : FLIPPER.downSpeed) * dt;
    const d = target - cur;
    return Math.abs(d) <= s ? target : cur + Math.sign(d) * s;
  }

  /** Forgiving flippers. While a flipper is rising, a ball hovering just above it (a little beyond
   *  physical contact, wider within the coyote window after the press) is pulled toward the flipper's
   *  tip speed so near-misses still become shots. Returns true when the ball should be cradled. */
  private assist(
    pivot: { x: number; y: number }, angle: number, rising: boolean, pressAge: number, held: boolean,
  ): boolean {
    const p = this.ball.translation();
    const dx = p.x - pivot.x, dy = p.y - pivot.y;
    const c = Math.cos(angle), s = Math.sin(angle);
    const along = dx * c + dy * s;
    if (along < 0 || along > FLIPPER.length) return false;
    let nx = s, ny = -c;
    if (ny > 0) { nx = -nx; ny = -ny; } // normal on the top side of the flipper
    const dist = dx * nx + dy * ny;
    if (dist < 0) return false;
    const contact = PHYS.ballRadius + FLIPPER.radius;
    const v = this.ball.linvel();
    const vn = v.x * nx + v.y * ny;
    if (rising && dist > contact + 0.1) {
      const reach = pressAge < FEEL.coyote ? FEEL.assistMarginCoyote : FEEL.assistMargin;
      if (dist < contact + reach) {
        const target = FLIPPER.upSpeed * along * FEEL.assistGain;
        if (vn < target) {
          const dv = (target - vn) * FEEL.assistFrac;
          this.ball.setLinvel({ x: v.x + nx * dv, y: v.y + ny * dv }, true);
        }
      }
    }
    return held && !rising && dist < contact + 0.7 && Math.hypot(v.x, v.y) < FEEL.cradleSpeed;
  }

  private registerHit(): number {
    if (this.clock - this.lastHit < COMBO.window) this.combo++;
    else this.combo = 1;
    this.lastHit = this.clock;
    if (this.combo >= COMBO.overclockAt && !this.overclock) {
      this.overclockUntil = this.clock + COMBO.overclockTime;
      this.showAlert('DIAL-UP OVERCLOCK', 'good', 2.6, 2);
      this.sfx('overclock');
    }
    return this.combo;
  }

  private kick(kind: 'bumper' | 'sling', i: number): void {
    const p = this.ball.translation();
    const v = this.ball.linvel();
    const boost = this.overclock ? COMBO.overclockKick : 1;
    if (kind === 'bumper') {
      const combo = this.registerHit();
      const b = this.bumpers[i];
      let dx = p.x - b.x, dy = p.y - b.y;
      const d = Math.hypot(dx, dy) || 1;
      dx /= d; dy /= d;
      const sp = Math.min(PHYS.maxSpeed, Math.max(BUMPER.minKick, Math.hypot(v.x, v.y) * 0.9 + 35) * boost);
      this.ball.setLinvel({ x: dx * sp, y: dy * sp }, true);
      b.flash = 1;
      this.pushFx({ kind: 'bumper', x: b.x + dx * b.r, y: b.y + dy * b.r, nx: dx, ny: dy, color: b.color, cx: b.x, cy: b.y });
      this.shake(dx, dy, 0.9 + sp / 150);
      this.bumperHits++;
      if (this.bumperHits % BUMPER.hitsPerMultiplier === 0 && this.multiplier < BUMPER.maxMultiplier) this.multiplier++;
      this.addScore(BUMPER.score, b.x, b.y - b.r - 2, b.color);
      this.sfx('bumper', combo);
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
      this.ball.setLinvel({ x: vx + s.nx * SLING.kick * boost, y: vy + s.ny * SLING.kick * boost }, true);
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

  private addScore(base: number, x: number, y: number, color: string): void {
    const pts = base * this.totalMult;
    this.score += pts;
    if (this.zone === 1) this.bank += pts;
    this.popups.push({ x, y, text: `+${pts}`, color, t: 0 });
  }

  private drain(): void {
    this.sfx('drain');
    this.shake(0, 1, 1.2);
    this.ball.setLinvel({ x: 0, y: 0 }, true);
    // Ball save: an early drain gives the ball straight back (once per ball, not when tilted)
    if (this.zone === 0 && !this.tilted && this.clock < this.ballSaveUntil) {
      this.saveUsed = true;
      this.ballSaveUntil = 0;
      this.showAlert('BALL SAVED', 'good', 2, 3);
      this.spawnBall();
      this.setPhase('serve');
      return;
    }
    // Tilt forfeits everything, including the warp-zone bank: the ball is simply lost
    if (this.zone === 1 && !this.tilted) {
      // Drain in the warp zone: bank the bonus and return to the main table; the ball is NOT lost.
      const bonus = WARP.returnBonus + Math.floor(this.bank * WARP.bankShare);
      this.score += bonus;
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
    this.ballsLeft--;
    this.timer = GAME.respawnDelay;
    this.setPhase('drained');
  }
}

