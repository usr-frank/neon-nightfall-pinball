/** Headless tests for the DMD-free game core (Table). Run with `npm test`. */
import RAPIER from '@dimforge/rapier2d-compat';
import { Table } from '../src/table';
import { FrameGovernor, GOVERNOR } from '../src/governor';
import { Career, EXPLOITS, MISSIONS, RANKS, DAILY_REP } from '../src/career';
import { emptyStats } from '../src/table';
import { CHARACTERS, characterById, cleanTag, profile } from '../src/characters';
import { dmdColumns } from '../src/dmdfont';
import { COMBO } from '../src/constants';
import { GAME, WARP, JACKPOT, SLING, CORE, LOCK, MULTI, ROOT, SKILL, REPLAY, CHAIN, PHYS, FLIPPER, BUMPER } from '../src/constants';
await RAPIER.init();
let fails = 0;
console.log('# rules');
const ok = (c: boolean, msg: string) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };
const mk = () => { const log: string[] = []; const t = new Table(RAPIER, (s) => log.push(s)); return { t, log, b: (t as any).ball as any }; };
const inp = { left: false, right: false, plunger: false };
/** start a game and plunge the first ball (start() itself leaves the ball in the lane for the skill shot) */
const go = (t: Table, power = 0.55) => { t.start(); (t as any).launch(power); };
/** A launched ball out of the lane with the ball save already spent (an idle plunge may drain within seconds). */
const live = (t: Table) => { go(t); for (let i = 0; i < 90; i++) t.update(1 / 60, inp); (t as any).saveUsed = true; (t as any).ballSaveUntil = 0; };
const T = (t: Table) => t as any;
const run = (t: Table, sec: number) => { for (let i = 0; i < Math.round(sec * 60); i++) t.update(1 / 60, inp); };
const put = (t: Table, x: number, y: number, vx = 0, vy = 0) => { const b = (t as any).ball; b.setTranslation({ x, y }, true); b.setLinvel({ x: vx, y: vy }, true); };

// 1. launch closes the gate; ball never re-enters the lane afterwards
{ const { t } = mk(); go(t); run(t, 1.5); ok(t.gateClosed, 'gate closes after the ball leaves the lane');
  put(t, 86, 40, 0, 40); run(t, 1.5); ok(t.ballPos.x < 80 || t.ballPos.y < 60, 'ball dropped onto the closed gate rolls back into the playfield'); }

// 2. weak launch: gate stays open, ball returns to serve
{ const { t } = mk(); (t as any).phase = 'serve'; (t as any).launch(0); put(t, 85, 140, 0, -100); (t as any).phase = 'play'; run(t, 3);
  ok(!t.gateClosed && t.phase === 'serve', 'weak launch: gate stays open and ball comes back to serve'); }

// 3. ball save
{ const { t, log } = mk(); go(t); run(t, 1); put(t, 40, 159); run(t, 0.1);
  ok(t.phase === 'serve' && t.ballsLeft === GAME.balls && t.saveUsed, 'early drain is ball-saved (no ball lost)');
  (t as any).launch(0.5); run(t, 1); put(t, 40, 159); run(t, 0.1);
  ok(t.phase === 'drained' && t.ballsLeft === GAME.balls - 1, 'ball save only once per ball'); void log; }

// 4. warp loop + escalation + bank
{ const { t } = mk(); live(t); (t as any).phase = 'play'; // past ball save
  (t as any).warpLit = true; (t as any).warpLitAt = -99; put(t, WARP.hole.x + 1, WARP.hole.y); run(t, 0.05);
  ok(t.phase === 'warp' && t.warpsThisBall === 1, 'lit portal captures the ball -> warp');
  run(t, WARP.duration + 0.2); ok(t.phase === 'play' && t.zone === 1 && t.bumpers.length === 4, 'arrives in zone 2 with 4 bumpers');
  (t as any).addScore(1000, 40, 40, '#fff'); const before = t.score;
  put(t, 40, 159); run(t, 0.1);
  ok(t.phase === 'warp' && t.score - before === WARP.returnBonus + 1000, 'zone-2 drain pays return bonus + half the bank');
  run(t, WARP.backDuration + 0.2); ok(t.phase === 'serve' && t.zone === 0 && t.ballsLeft === GAME.balls, 'returned to zone 1 serve without losing a ball');
  ok(t.warpNeed === WARP.chargeHits + WARP.chargeStep, 'next warp on this ball needs more charge'); }

// 5. grace: freshly lit portal does not capture immediately
{ const { t } = mk(); live(t); (t as any).phase = 'play'; (t as any).warpCharge = 2; (t as any).chargeLink(); put(t, WARP.hole.x, WARP.hole.y); run(t, 0.05);
  ok(t.phase === 'play', 'freshly lit portal waits out the grace period'); }

// 6. tilt in zone 2 forfeits the bank and loses the ball
{ const { t } = mk(); live(t); (t as any).phase = 'play'; (t as any).setZone(1); (t as any).bank = 5000; (t as any).tilted = true; const sc = t.score;
  put(t, 40, 159); run(t, 0.1); ok(t.phase === 'drained' && t.score === sc && t.ballsLeft === GAME.balls - 1, 'tilted drain in zone 2: no bank, ball lost');
  run(t, 1.2); ok(!t.tilted && t.zone === 0 && t.phase === 'serve', 'next ball is untilted and back in zone 1'); }

// 7. jackpot pays at current multiplier, then zone goes 3x
{ const { t } = mk(); live(t); (t as any).phase = 'play'; (t as any).setZone(1); (t as any).jackpotLit = true; const sc = t.score; const m = t.totalMult;
  put(t, JACKPOT.x, JACKPOT.y); run(t, 0.05); ok(t.score - sc === JACKPOT.value * m && t.zoneMult === JACKPOT.zoneMultAfter, 'jackpot pays x current mult then zone becomes 3x'); }

// 8. sling: back-side contact does not kick/score; face contact does
{ const { t } = mk(); live(t); (t as any).phase = 'play'; const sc = t.score;
  put(t, 10, 112, 30, 0); run(t, 0.3); ok(t.score === sc, 'contact on the sling back side (from the inlane) scores nothing');
  const s = SLING.left; const mx = (s[0].x + s[2].x) / 2, my = (s[0].y + s[2].y) / 2;
  put(t, mx + 5, my - 3, -60, 20); run(t, 0.3); ok(t.score > sc, 'hit on the rubber face kicks and scores'); }

// 9. tilt disables flippers
{ const { t } = mk(); live(t); T(t).phase = 'play'; for (let i = 0; i < 3; i++) { t.nudge(0); run(t, 0.3); }
  ok(!t.tilted && t.tiltWarnings === 2, `two warnings first (${t.tiltWarnings})`);
  t.nudge(0); run(t, 0.05); ok(t.tilted, 'the third warning tilts');
  const a = t.leftAngle; inp.left = true; run(t, 0.2); inp.left = false; ok(t.tilted && t.leftAngle === a, 'tilt kills flippers'); }

// 10. ball search frees a stuck ball
{ const { t } = mk(); live(t); (t as any).phase = 'play'; const b = (t as any).ball; put(t, 40, 100); b.setGravityScale(0, true);
  run(t, GAME.ballSearchAfter + 0.3); ok(Math.hypot(t.ballVel.x, t.ballVel.y) > 10 || t.ballPos.y < 99, 'ball search kicks a motionless ball'); }



// ---------- barroom ruleset ----------
console.log('# barroom rules');
const hitTower = (t: Table) => { put(t, CORE.x + 0.5, CORE.y - 9, 0, 70); run(t, 0.4); };

// 13. core tower: direct hits score, kick the ball away, crack, and the 3rd breach lights the kickback
{ const { t } = mk(); live(t); T(t).phase = 'play'; const sc = t.score;
  hitTower(t); ok(t.score >= sc + CORE.score && t.coreProgress >= 1, 'core hit scores and cracks the tower');
  hitTower(t); hitTower(t);
  ok(t.kickbackLit && !t.lockLit && t.breaches === 1 && t.coreProgress >= CORE.hitsPerLock, 'third core hit breaches it and lights the kickback'); }

// 14. lock: lit scoop holds the ball (stop-and-go), then banks it and serves a fresh ball
{ const { t, log } = mk(); live(t); T(t).phase = 'play'; T(t).lockLit = true;
  put(t, LOCK.x + 1, LOCK.y, 0, 0); run(t, 0.1);
  ok(t.holding && log.includes('lockhold'), 'lit scoop captures and holds the ball');
  run(t, LOCK.hold * 0.5); ok(t.holding && t.locks === 0, 'ball is still held halfway through the suspense');
  run(t, LOCK.hold * 0.5 + 0.3);
  ok(t.locks === 1 && !t.lockLit && t.phase === 'serve' && t.balls.length === 1 && t.ballPos.x > 80, 'bank 1 locked, new ball waits in the plunger lane'); }
{ const { t, log } = mk(); live(t); T(t).phase = 'play'; put(t, LOCK.x + 1, LOCK.y, 0, 0); run(t, 0.1);
  const b = T(t).balls[0];
  ok(b.held > 0 && !b.holdLock && log.includes('scoop') && !log.includes('lockhold'), 'unlit scoop holds the ball for an award (no lock)');
  run(t, LOCK.awardHold + 0.1);
  ok(b.ride && b.ride.track === 1 && t.locks === 0, 'then kicks it out onto the habitrail');
  let maxZ = 0; for (let i = 0; i < 60 * 4 && b.ride; i++) { t.update(1 / 60, inp); maxZ = Math.max(maxZ, b.z); }
  ok(!b.ride && maxZ > 4 && b.x < 13 && b.y > 100, `the habitrail drops it into the left inlane (${b.x.toFixed(1)}, ${b.y.toFixed(1)}, peak z ${maxZ.toFixed(1)})`); }

// 15. three locks -> OVERCLOCK multiball with three balls released one at a time
{ const { t, log } = mk(); live(t); T(t).phase = 'play'; T(t).locks = 2; T(t).lockLit = true;
  put(t, LOCK.x + 1, LOCK.y, 0, 0); run(t, 0.3); ok(t.holding && t.locks === 2, 'third lock is held for suspense too');
  run(t, 1.4); ok(t.multi === 'mb' && t.balls.length >= 1 && log.includes('mbstart'), 'third lock starts multiball');
  run(t, 1.5); ok(t.balls.length === 3, `multiball ends up with 3 balls in play (${t.balls.length})`);
  // jackpot shots: left orbit pays once, then it is spent
  T(t).mbDone = [false, false, false]; T(t).mbSuper = false; // (balls bouncing around may already have shot some)
  const sc = t.score; T(t).shot('LO', 10, 50); ok(t.mbDone[0] && t.score - sc >= t.jackpotValue, 'a lit jackpot shot pays the jackpot');
  const sc2 = t.score; T(t).shot('LO', 10, 50); ok(t.score - sc2 < t.jackpotValue, 'a collected jackpot is not paid twice');
  T(t).shot('RAMP', 25, 70); T(t).shot('RO', 70, 50); ok(t.mbSuper && t.shotState('SCOOP') === 'super', 'collecting all three lights the super jackpot at the scoop');
  const sc3 = t.score; T(t).shot('SCOOP', 63, 58); ok(t.score - sc3 >= MULTI.superJackpot && !t.mbSuper, 'super jackpot pays and the round resets');
  // an early drain is ball-saved; a late one removes the ball; multiball ends with the last spare ball
  // (fed balls ride the habitrail first: land them all and park them, so only the drains below change the count)
  const land = () => T(t).balls.forEach((b: any, i: number) => {
    if (b.ride) { b.ride = null; b.z = 0; b.body.setEnabled(true); }
    b.body.setGravityScale(0, true); b.body.setTranslation({ x: 25 + 15 * i, y: 100 }, true); b.body.setLinvel({ x: 0, y: 0 }, true);
  });
  const drop = () => { land(); const b = T(t).balls[0]; b.body.setTranslation({ x: 40, y: 159 }, true); b.body.setLinvel({ x: 0, y: 30 }, true); };
  drop(); run(t, 0.1); ok(t.balls.length === 3 && t.multi === 'mb', 'early multiball drain is saved (ball re-fed)');
  T(t).mbSaveUntil = 0; // (the save window has passed)
  drop(); run(t, 0.1); ok(t.balls.length === 2 && t.multi === 'mb', 'later drain just removes a ball');
  drop(); run(t, 0.1);
  ok(t.multi === 'none' && t.balls.length === 1 && t.locks === 0 && log.includes('mbend'), 'multiball ends when one ball is left'); }

// 16. ROOT ACCESS: three keys start a timed 3-ball frenzy; it ends cleanly with one ball
{ const { t } = mk(); live(t); T(t).phase = 'play'; put(t, 40, 100, 0, 0);
  T(t).mbPlayed = 1; T(t).breaches = ROOT.coreBreaches; T(t).zoneJackpots = 1; run(t, 0.2);
  ok(t.multi === 'root' && !t.rootReady, 'three keys start ROOT ACCESS and are spent');
  run(t, 2); ok(t.balls.length === 3, `root access runs three balls (${t.balls.length})`);
  const m0 = t.totalMult; ok(m0 >= ROOT.mult, 'score multiplier is boosted during root access');
  const r0 = t.rootT; put(t, 40, 159); run(t, 0.1); ok(t.rootT < r0 - ROOT.drainPenalty + 0.5 && t.balls.length === 3, 'a drain costs time and the ball is re-fired');
  run(t, ROOT.duration + 2); ok(t.multi === 'none' && t.balls.length === 1, 'root access ends with a single ball'); }

// 17. skill shot: releasing inside the lit band awards it when the ball rolls over the top lanes
{ const a = mk(); go(a.t, 0.01); T(a.t).phase = 'serve'; // fresh serve
  // a fixed band: the drawn one is random, and about 4 % of in-band plunges (centres ~0.67-0.87 on the STD spring)
  // clip the right WWW lane guide's tip and bounce back down the right side without crossing a lane
  const t = a.t; t.start(); T(t).skillBand = { lo: 0.525, hi: 0.675 }; const mid = (t.skillBand.lo + t.skillBand.hi) / 2; const sc = t.score; T(t).launch(mid); run(t, 3);
  ok(t.score - sc >= SKILL.score && a.log.length > 0, 'in-band plunge scores the skill shot');
  const u = mk().t; u.start(); const out = u.skillBand.hi + 0.2 > 1 ? u.skillBand.lo - 0.2 : u.skillBand.hi + 0.2; const sc2 = u.score; T(u).launch(out); run(u, 3);
  ok(u.score - sc2 < SKILL.score, 'out-of-band plunge does not'); }

// 18. replay knocker: crossing the score threshold awards an extra ball
{ const { t, log } = mk(); go(t); const b0 = t.ballsLeft; T(t).gain(REPLAY.scores[0] + 1);
  ok(t.ballsLeft === b0 + 1 && log.includes('knock'), 'replay score knocks and awards an extra ball');
  T(t).gain(10); ok(t.ballsLeft === b0 + 1, 'a replay is only awarded once per threshold'); }

// 19. shot chain: shooting the flashing light in order builds a chain; the clock resets it
{ const { t } = mk(); live(t); T(t).phase = 'play'; T(t).chain = 0; T(t).chainT = 0; const first = t.litShot;
  T(t).shot(first, 10, 50); ok(t.chain === 1 && t.litShot !== first, 'flashing shot advances the chain and moves the light');
  const wrong = t.litShot === 'LO' ? 'RO' : 'LO'; const nxt = t.litShot; T(t).shot(wrong === nxt ? 'CORE' : wrong, 10, 50); ok(t.chain === 1, 'a wrong shot keeps but does not advance the chain');
  T(t).shot(nxt, 10, 50); ok(t.chain === 2, 'next flashing shot extends the chain');
  run(t, CHAIN.window + 0.5); ok(t.chain === 0, 'chain times out'); }

// 20. no ball may ever be lost track of: balls never empty during play, even through lock / multiball / root
{ const { t } = mk(); live(t); T(t).phase = 'play'; let empty = 0;
  T(t).locks = 2; T(t).lockLit = true; put(t, LOCK.x, LOCK.y, 0, 0);
  for (let i = 0; i < 60 * 12; i++) { t.update(1 / 60, inp); if (t.phase !== 'over' && t.balls.length === 0) empty++; }
  ok(empty === 0, 'ball list is never empty'); }

// ---------- soak: a simple bot plays for a while; nothing may get stuck or loop forever ----------
// 11. no resting pocket at the flipper pivots (regression: ball balanced between guide end and flipper base)
{ let rests = 0;
  for (let x = 50; x <= 70; x += 2) for (let y = 125; y <= 139; y += 2) for (const side of [1, -1]) {
    const { t } = mk(); (t as any).phase = 'play'; put(t, side === 1 ? x : 80 - x, y, 0, 10); run(t, 3);
    if (t.phase === 'play' && t.ballPos.y < 158 && Math.hypot(t.ballVel.x, t.ballVel.y) < 1) rests++;
  }
  ok(rests === 0, `no ball comes to rest around the flipper pivots (${rests} rests)`); }

// 12. whole-table sweep: with ball search disabled, a ball dropped anywhere never comes to rest
{ const saved = GAME.ballSearchAfter; (GAME as any).ballSearchAfter = 1e9;
  const rests: string[] = [];
  // the right bump (80,100)-(71,82)-(80,62) closes a solid triangle against the lane divider: nothing can get in there
  const inBump = (x: number, y: number) => y > 62 - 2.2 && y < 100 + 2.2 && x > 80 - 9 * (1 - Math.abs(y - 82) / (y < 82 ? 20 : 18)) - 2.2;
  for (const zone of [0, 1]) for (let x = 3.5; x <= 78; x += 6) for (let y = 30; y <= 140; y += 8) for (const vx of [-40, 40]) {
    if (inBump(x, y)) continue;
    const { t } = mk(); (t as any).phase = 'play';
    if (zone) (t as any).setZone(1);
    put(t, x, y, vx, 20); run(t, 5);
    const p = t.ballPos;
    if (t.phase === 'play' && p.y < 158 && p.x < 80 && Math.hypot(t.ballVel.x, t.ballVel.y) < 1) rests.push(`z${zone}(${p.x.toFixed(1)},${p.y.toFixed(1)})`);
  }
  (GAME as any).ballSearchAfter = saved;
  ok(rests.length === 0, `no dead spots anywhere on either zone ${rests.join(' ')}`); }

// ---------- real-machine mechanics ----------
console.log('# mechanics');
ok(PHYS.gravity === 85, 'gravity derived from a 27 mm ball on a 6.5 deg playfield is 85 u/s^2');

// flipper stroke ~40 ms (full-power kick pulse), one EOS clack per press, one drop thud on release
{ const { t, log } = mk(); go(t); run(t, 2); T(t).phase = 'play';
  const L = { left: true, right: false, plunger: false };
  let ms = 0; while (t.leftAngle > -FLIPPER.upAngle + 1e-6 && ms < 200) { t.update(1 / 1000, L); ms++; }
  ok(ms >= 30 && ms <= 55, `flipper stroke takes ~40 ms, quantised to the 8.3 ms physics step (${ms} ms)`);
  for (let i = 0; i < 30; i++) t.update(1 / 60, L);
  ok(log.filter((s) => s === 'eos').length === 1, 'end-of-stroke clack fires once per press');
  log.length = 0; run(t, 0.3);
  ok(log.filter((s) => s === 'flipdown').length === 1 && t.leftAngle === FLIPPER.restAngle, 'release drops the flipper back onto its rest stop once'); }

// weak hold: a hard hit pushes a held flipper down, the hold winding brings it back
{ const { t } = mk(); go(t); run(t, 2); T(t).phase = 'play';
  const L = { left: true, right: false, plunger: false };
  for (let i = 0; i < 20; i++) t.update(1 / 60, L);
  const a = FLIPPER.upAngle, mx = FLIPPER.leftPivot.x + 10 * Math.cos(a), my = FLIPPER.leftPivot.y - 10 * Math.sin(a);
  put(t, mx, my - 14, 0, 190); let dip = 0;
  for (let i = 0; i < 30; i++) { t.update(1 / 120, L); dip = Math.max(dip, T(t).flipDip[0]); }
  ok(dip > 0.02, `a fast ball pushes the held flipper down (${(dip * 57.3).toFixed(1)} deg)`);
  for (let i = 0; i < 40; i++) t.update(1 / 60, L);
  ok(T(t).flipDip[0] === 0 && Math.abs(t.leftAngle + FLIPPER.upAngle) < 1e-6, 'hold winding restores the flipper'); }

// steel on steel: ball-ball contacts are nearly elastic (momentum handed over, not absorbed)
{ const { t } = mk(); go(t); run(t, 2); T(t).phase = 'play'; T(t).addFeedBall();
  const [b0, b1] = T(t).balls;
  b1.ride = null; b1.z = 0; b1.body.setEnabled(true); // (a feed ball rides the habitrail first)
  b0.body.setGravityScale(0, true); b1.body.setGravityScale(0, true);
  b0.body.setTranslation({ x: 24, y: 50 }, true); b0.body.setLinvel({ x: 60, y: 0 }, true);
  b1.body.setTranslation({ x: 36, y: 50 }, true); b1.body.setLinvel({ x: 0, y: 0 }, true);
  for (let i = 0; i < 24; i++) t.update(1 / 120, inp);
  const v0 = b0.body.linvel().x, v1 = b1.body.linvel().x;
  ok(v1 > 50 && v0 < 10, `ball-ball hit passes the momentum on (${v0.toFixed(1)} -> ${v1.toFixed(1)} u/s)`); }

// pop bumper coil needs time to recharge: a second contact inside the window is a passive bounce
{ const { t } = mk(); go(t); run(t, 2); T(t).phase = 'play'; const bu = t.bumpers[0]; const b = T(t).balls[0];
  b.body.setTranslation({ x: bu.x, y: bu.y - bu.r - 2.3 }, true); b.body.setLinvel({ x: 0, y: 0 }, true);
  const h0 = T(t).bumperHits; T(t).kick('bumper', 0, b); T(t).kick('bumper', 0, b);
  ok(T(t).bumperHits === h0 + 1 && bu.coil === 1, 'second contact while the coil recharges does not fire it again');
  for (let i = 0; i < Math.ceil(BUMPER.recharge * 120) + 1; i++) t.update(1 / 120, inp);
  T(t).kick('bumper', 0, b); ok(T(t).bumperHits === h0 + 2, 'recharged coil fires again'); }

// ---------- remaster: fixed tick + interpolated rendering ----------
console.log('# render interpolation');
{ const { t } = mk(); go(t); run(t, 1); T(t).phase = 'play'; T(t).acc = 0;
  put(t, 40, 40, 100, 0); t.update(1 / 120, inp); // exactly one step: the ball is drawn where physics has it
  const b = T(t).balls[0];
  t.update(0.5 / 120, inp); // half a step: no physics ran, the drawing sits between the last two states
  ok(Math.abs(t.alpha - 0.5) < 1e-6, 'alpha is the leftover fraction of a physics step');
  ok(b.rx > b.ox && b.rx < b.x && Math.abs(b.rx - (b.ox + b.x) / 2) < 1e-6, 'ball is drawn halfway between its last two physics positions');
  t.update(0.5 / 120, inp);
  ok(t.alpha < 1e-6 && Math.abs(b.rx - b.ox) < 1e-6, 'a completed step restarts the interpolation from the previous state');
  // varying frame rates never change the simulation: 144 Hz frames vs 60 Hz frames over the same time
  const sim = (hz: number) => { const { t: u } = mk(); go(u); for (let i = 0; i < Math.round(1.5 * hz); i++) u.update(1 / hz, inp); return u.ballPos.y; };
  ok(Math.abs(sim(240) - sim(60)) < 0.5, 'game logic is frame-rate independent (240 Hz vs 60 Hz frames)');
  b.ox = b.x - 30; T(t).interp(false); // as if a step had moved it 30u (spawn, warp snap, scoop feed)
  ok(b.rx === b.x && b.ry === b.y, 'a teleported ball is drawn at its new spot, not smeared across the table');
  const L = { left: true, right: false, plunger: false }; T(t).acc = 0;
  t.update(1 / 120, L); t.update(0.5 / 120, L);
  ok(t.leftDraw < T(t).prevLeft && t.leftDraw > t.leftAngle, 'flipper angle is interpolated too'); }

// ---------- frame pacing governor ----------
console.log('# frame governor');
{ const g = new FrameGovernor(); let changed = 0;
  for (let i = 0; i < 600; i++) if (g.sample(6, 1 / 60)) changed++;
  ok(g.level === 0 && changed === 0, 'a device inside the budget stays at full resolution');
  const slow = new FrameGovernor();
  for (let i = 0; i < 60; i++) slow.sample(14, 1 / 60); // one heavy second (e.g. a multiball explosion) is tolerated
  ok(slow.level === 0, 'a short spike does not drop the resolution');
  for (let i = 0; i < 120; i++) slow.sample(14, 1 / 60);
  ok(slow.level === 1 && slow.scale === GOVERNOR.levels[1], 'sustained overrun steps the resolution down');
  for (let i = 0; i < 60 * 20; i++) slow.sample(14, 1 / 60);
  ok(slow.level === GOVERNOR.levels.length - 1 && slow.lite, 'it keeps stepping down to the floor and drops decorative animation');
  for (let i = 0; i < 60 * 13; i++) slow.sample(2, 1 / 60);
  ok(slow.level === GOVERNOR.levels.length - 2, 'a long calm stretch steps back up one level');
  const capped = new FrameGovernor(); // 30 Hz low-power mode: long frame intervals, little work
  for (let i = 0; i < 300; i++) capped.sample(5, 1 / 30);
  ok(capped.level === 0, 'a 30 Hz-capped phone is not mistaken for a slow one'); }

// ---------- career: ranks, exploits, daily mission ----------
console.log('# career');
{ let disk: string | null = null; let day = '2026-12-05';
  const mkc = () => new Career(() => disk, (x) => { disk = x; }, () => day);
  const st = (o: Partial<ReturnType<typeof emptyStats> & { score: number; over: boolean }> = {}) => ({ ...emptyStats(), score: 0, over: false, ...o });
  const c = mkc();
  ok(c.rank.name === 'LURKER' && c.foundCount === 0 && RANKS.length === 9, 'a new career starts as LURKER with an empty EXPLOITS.DB (9 ranks)');
  c.beginGame();
  const ev = c.check(st({ skills: 1 }));
  ok(ev.length === 1 && ev[0].kind === 'exploit' && c.data.found.skill === day, 'a first skill shot is announced and saved as an exploit');
  ok(c.check(st({ skills: 2 })).length === 0, 'an exploit is only found once');
  const sum = c.endGame(st({ skills: 1, score: 42500 }));
  ok(sum.scoreRep === 42 && c.data.games === 1 && sum.found.includes('over'), 'game over banks score as REP (1 per 1,000) and finds CARRIER LOST');
  const c2 = mkc();
  ok(c2.data.rep === c.data.rep && c2.foundCount === 2, 'the career survives a reload');
  disk = '{not json'; ok(mkc().data.rep === 0, 'a corrupt save starts a fresh career instead of crashing');
  disk = JSON.stringify({ v: 1, rep: 'x', found: { skill: 5, warp: '2026-01-01', bogus: '2026-01-01' } });
  const c3 = mkc(); ok(c3.data.rep === 0 && c3.foundCount === 1, 'unknown or malformed saved entries are ignored');
  // promotions mid-game
  disk = null; const p = mkc(); p.data.rep = RANKS[1].rep - 10; p.beginGame();
  const pe = p.check(st({ warps: 1 }));
  ok(pe.some((e) => e.kind === 'rank' && e.text.includes(RANKS[1].name)), 'crossing a rank threshold mid-game announces the promotion');
  // daily mission: same per date, rotates, streaks
  const m1 = p.mission.id; day = '2026-12-06'; const m2 = p.mission.id; day = '2026-12-05';
  ok(m1 !== m2 && MISSIONS.some((m) => m.id === m1), 'the daily mission depends only on the date and changes day to day');
  const seen = new Set<string>(); for (let i = 0; i < MISSIONS.length; i++) { day = `2027-01-${String(i + 1).padStart(2, '0')}`; seen.add(p.mission.id); }
  ok(seen.size === MISSIONS.length, 'every mission comes round within one cycle');
  disk = null; day = '2026-12-05'; const d = mkc(); d.beginGame();
  const all = { maxChain: 9, warps: 3, score: 600000, breaches: 3, bumpers: 99, skills: 1, multiballs: 1, wwwSets: 3, cacheJackpots: 1, overclocks: 2, maxStreak: 8, locks: 3 };
  const r0 = d.data.rep; const de = d.check(st(all));
  ok(de.some((e) => e.kind === 'daily') && d.dailyDoneToday && d.streak === 1 && d.data.rep > r0 + DAILY_REP, 'completing the daily mission pays REP and starts a streak');
  ok(!d.check(st(all)).some((e) => e.kind === 'daily'), 'the daily mission pays once per day');
  day = '2026-12-06'; d.check(st(all)); ok(d.streak === 2, 'the next day extends the streak');
  day = '2026-12-09'; ok(d.streak === 0, 'missing a day breaks the streak');
  d.check(st(all)); ok(d.streak === 1, 'and the next mission starts it again');
  ok(EXPLOITS.length === new Set(EXPLOITS.map((e) => e.id)).size, 'exploit ids are unique'); }
// the table counts what the career needs
{ const { t } = mk(); go(t); run(t, 1); T(t).phase = 'play';
  T(t).awardSkill(); T(t).awardReplay();
  ok(t.stats.skills === 1 && t.stats.replays === 1, 'the table counts skill shots and replays for the career');
  t.start(); ok(t.stats.skills === 0 && t.stats.replays === 0, 'a new game resets the counters'); }

console.log('# character select');
{
  ok(CHARACTERS.length === 2 && new Set(CHARACTERS.map((c) => c.id)).size === 2, 'two distinct characters');
  ok(CHARACTERS.every((c) => /^[A-Z]{3}$/.test(c.tag)), 'default tags are 3 letters A-Z');
  ok(CHARACTERS.every((c) => Object.values(c.stats).every((v) => v >= 1 && v <= 5 && Number.isInteger(v))), 'flavor stats are 1-5');
  ok(CHARACTERS.every((c) => /^#[0-9a-f]{6}$/i.test(c.color) && /^#[0-9a-f]{6}$/i.test(c.color2)), 'signature colours are hex');
  ok(CHARACTERS.every((c) => c.art.svg('t').includes('<svg') && c.art.svg('a', '0 0 10 10').includes('viewBox="0 0 10 10"')), 'portraits are inline SVG and accept a crop');
  const marks = CHARACTERS.map((c) => c.art.svg('u'));
  ok(marks.every((m) => (m.match(/id="u/g) ?? []).length >= 3) && marks.every((m) => !/id="(?!u)/.test(m)), 'svg ids are namespaced by the uid (no clashes between hero and card)');
  // DMD callouts must be renderable by the 5x7 font (no '?' fallback glyph) and upper case
  const q = dmdColumns('?').join();
  const bad = CHARACTERS.flatMap((c) => Object.values(c.callouts).filter((x) => x !== x.toUpperCase() || [...x].some((ch) => ch !== '?' && ch !== ' ' && dmdColumns(ch).join() === q)));
  ok(bad.length === 0, `callouts render on the DMD (${bad.join('|')})`);
  ok(characterById('nope').id === CHARACTERS[0].id && characterById('claire').id === 'claire', 'unknown id falls back to the first character');
  ok(cleanTag('ab', CHARACTERS[0]) === 'MCR' && cleanTag('x9y!z', CHARACTERS[1]) === 'XYZ' && cleanTag(' q r s ', CHARACTERS[0]) === 'QRS', 'tag sanitising: A-Z only, else the default');
  // in game: callouts for launch / combo / tilt warning, and nothing changes without a player
  const c = CHARACTERS[0];
  { const { t } = mk(); T(t).player = profile(c, 'ZZZ'); t.start();
    ok(t.alert?.text === c.callouts.launch && t.alert.color === c.color, 'launch callout appears in the player colour');
    t.update(1 / 60, inp);
    T(t).clock += 10; for (let i = 0; i < COMBO.overclockAt; i++) T(t).registerHit();
    ok(t.alert?.text === c.callouts.combo, 'combo callout replaces DIAL-UP OVERCLOCK'); }
  { const { t } = mk(); T(t).player = profile(CHARACTERS[1], 'CSM'); go(t); run(t, 3); T(t).alert = null; put(t, 40, 30); // let the skill-shot alert pass, keep the ball up
    let at = ''; for (let i = 0; i < 4 && !T(t).warned; i++) { t.nudge(1); if (T(t).warned) at = t.alert?.text ?? ''; run(t, 0.3); } // check the instant it fires
    ok(at === CHARACTERS[1].callouts.tilt, 'tilt warning callout (' + at + ')'); }
  { const { t } = mk(); t.start(); ok(t.alert?.kind === 'sysop' && t.alert.color === undefined, 'no player: the SysOp greets as before'); }
  // cosmetic only: the same ball physics with either player
  { const real = Math.random;
    const sim = (id: string) => { // the table uses Math.random in a few places: seed it so only the player differs
      let a = 7; Math.random = () => { a = (a * 16807) % 2147483647; return a / 2147483647; };
      const { t } = mk(); T(t).player = profile(characterById(id), 'AAA'); go(t, 0.7); run(t, 4); return t.score + ':' + t.ballPos.x.toFixed(2) + ':' + t.ballPos.y.toFixed(2); };
    const r1 = sim('marco'), r2 = sim('claire'), r3 = sim('marco'); Math.random = real;
    ok(r1 === r3 && r1 === r2, 'characters do not change the simulation'); }
}

console.log('# soak');
function soak(seed: number, seconds: number) {
  let s = seed; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  Math.random = rnd;
  const ev: Record<string, number> = {};
  const t = new Table(RAPIER, (n: string) => { ev[n] = (ev[n] ?? 0) + 1; });
  const pad = { left: false, right: false, plunger: false };
  let empty = 0, maxBalls = 1;
  let still = 0, maxStill = 0, holdL = 0, holdR = 0, cool = 0, plungeT = 0, plungeLen = 30, phaseT = 0, maxPhaseT = 0, last = '';
  t.start();
  for (let f = 0; f < seconds * 60; f++) {
    const p = t.ballPos, v = t.ballVel;
    if (t.phase === 'over') t.start();
    cool--;
    if (cool <= 0 && p.y > 126 && p.y < 150 && v.y > -30 && rnd() > 0.15) {
      if (p.x < 40 && p.x > 12) { holdL = 8 + Math.floor(rnd() * 20); cool = holdL + 6; }
      if (p.x >= 40 && p.x < 68) { holdR = 8 + Math.floor(rnd() * 20); cool = holdR + 6; }
    }
    pad.left = holdL-- > 0; pad.right = holdR-- > 0;
    if (t.phase === 'serve') { plungeT++; pad.plunger = plungeT < plungeLen; } else { pad.plunger = false; plungeT = 0; plungeLen = 5 + Math.floor(rnd() * 50); }
    t.update(1 / 60, pad);
    if (t.phase !== 'over' && t.phase !== 'menu' && t.balls.length === 0) empty++;
    maxBalls = Math.max(maxBalls, t.balls.length);
    const sp = Math.hypot(t.ballVel.x, t.ballVel.y);
    if (t.phase === 'play' && sp < 1.5) maxStill = Math.max(maxStill, ++still); else still = 0;
    if (t.phase === last) maxPhaseT = Math.max(maxPhaseT, ++phaseT); else { phaseT = 0; last = t.phase; }
  }
  return { ev, maxStill: maxStill / 60, searches: t.ballSearches, empty, maxBalls };
}
// Heat: a game that ends on a tilt drain is BUSTED
{ const { t } = mk(); go(t); run(t, 3); (t as any).ballsLeft = 1; (t as any).tilted = true; put(t, 40, 159); run(t, 0.1);
  ok(t.busted && t.phase === 'drained', 'tilt drain on the last ball is BUSTED');
  const line = t.alert?.text ?? '';
  ok(t.alert?.kind === 'sysop' && line.length > 0, 'the busted line shows even over a SKILL SHOT / jackpot alert');
  run(t, 3);
  ok(t.phase === 'over' && !!line && t.alert?.text === line, 'the busted line keeps scrolling after game over (not replaced by the over quip)');
  t.start(); ok(!t.busted, 'start() clears BUSTED'); }
{ const { t } = mk(); go(t); run(t, 3); (t as any).ballsLeft = 1; put(t, 40, 159); run(t, 0.1); ok(!t.busted, 'a clean last-ball drain is not BUSTED'); }

const tot: Record<string, number> = {};
for (const seed of [1, 7, 42]) {
  const r = soak(seed, 300);
  for (const [k, n] of Object.entries(r.ev)) tot[k] = (tot[k] ?? 0) + n;
  ok(r.maxStill < GAME.ballSearchAfter + 0.5, `seed ${seed}: ball never motionless longer than ball-search time (${r.maxStill.toFixed(1)}s)`);
  ok(r.searches <= 2, `seed ${seed}: ball search almost never needed (${r.searches} in 5 min)`);
  ok(r.empty === 0, `seed ${seed}: the ball list is never empty (max ${r.maxBalls} balls at once)`);
  ok((r.ev.sling ?? 0) < 600, `seed ${seed}: no sling ping-pong loop (${r.ev.sling ?? 0} sling hits in 5 min)`);
}
ok((tot.drain ?? 0) > 0, `balls drain (${tot.drain ?? 0} drains in 15 min of bot play)`);
ok((tot.warp ?? 0) > 0, `warp is reachable in normal play (${tot.warp ?? 0} warps)`);
console.log('events:', JSON.stringify(tot));
ok((tot.core ?? 0) > 5, `the core tower gets hit (${tot.core ?? 0})`);
ok((tot.bumper ?? 0) > 20, `bumpers get hit (${tot.bumper ?? 0})`);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
