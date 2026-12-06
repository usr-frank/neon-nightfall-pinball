/** DUAL LINK (timed two-ball play) and the plunger's pull-back + spring tension. Run with `npm test`. */
import RAPIER from '@dimforge/rapier2d-compat';
import { Table, type TableInput } from '../src/table';
import { DUAL, GAME, PLUNGER } from '../src/constants';

await RAPIER.init();
let fails = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };
const idle: TableInput = { left: false, right: false, plunger: false };
const mk = () => new Table(RAPIER, () => {});
const T = (t: Table) => t as any;
const run = (t: Table, sec: number, inp: TableInput = idle) => { for (let i = 0; i < Math.round(sec * 60); i++) t.update(1 / 60, inp); };
const put = (t: Table, x: number, y: number, vx = 0, vy = 0) => { const b = T(t).balls[0].body; b.setTranslation({ x, y }, true); b.setLinvel({ x: vx, y: vy }, true); };
const go = (t: Table) => { t.start(); T(t).launch(0.55); };

console.log('# dual link');
{ const t = mk(); go(t); run(t, 2);
  ok(t.multi === 'none' && t.dualT > 1, `the clock runs during single-ball play (${t.dualT.toFixed(2)} s)`);
  T(t).dualT = DUAL.first - 0.05; put(t, 40, 30, 0, 0); run(t, 0.2);
  ok(t.multi === 'dual' && T(t).balls.length === 2, 'at the full clock a second ball is kicked out (DUAL LINK)');
  ok(t.stats.duals === 1 && t.dualNeed === DUAL.first + DUAL.step, `the next one needs ${t.dualNeed} s`);
  ok(t.totalMult === t.multiplier * t.zoneMult * DUAL.mult * (t.overclock ? 2 : 1), 'scoring is doubled while two balls play');
  // a drain inside the save window is re-fed
  const b0 = T(t).balls[0];
  b0.body.setTranslation({ x: 40, y: 159 }, true); b0.body.setLinvel({ x: 0, y: 30 }, true);
  run(t, 0.1);
  ok(t.multi === 'dual' && T(t).balls.length === 2, 'an early drain is saved (two balls again)');
  // past the save: the first drain is free and ends the mode
  T(t).dualSaveUntil = 0;
  const lost = t.ballsLeft;
  for (let i = 0; i < 60 * 6 && !T(t).balls.some((b: any) => !b.ride); i++) t.update(1 / 60, idle); // both may still ride the habitrail
  const b1 = T(t).balls.find((b: any) => !b.ride);
  b1.body.setTranslation({ x: 40, y: 159 }, true); b1.body.setLinvel({ x: 0, y: 30 }, true);
  run(t, 0.1);
  ok(t.multi === 'none' && T(t).balls.length === 1 && t.ballsLeft === lost && t.phase === 'play', 'the first drain of the pair costs nothing and ends DUAL LINK');
  ok(t.dualT < 0.2, 'the clock starts again from zero'); }

{ const t = mk(); go(t); run(t, 1);
  T(t).dualT = 20; T(t).ballSaveUntil = 0; put(t, 40, 159, 0, 30); run(t, 0.1);
  ok(t.phase === 'drained' && t.ballsLeft === GAME.balls - 1, 'a lost ball...');
  run(t, 1.2); ok(t.phase === 'serve' && t.dualT === 0, '...restarts the clock for the next ball');
  ok(t.dualNeed === DUAL.first, 'the need only grows after a DUAL LINK'); }

{ const t = mk(); go(t); run(t, 1);
  T(t).multi = 'mb'; const before = t.dualT; run(t, 1);
  ok(Math.abs(t.dualT - before) < 1e-9, 'the clock holds during multiball');
  T(t).multi = 'none'; T(t).tilted = true; const b2 = t.dualT; run(t, 0.5);
  ok(Math.abs(t.dualT - b2) < 1e-9, 'and while tilted'); }

{ const t = mk(); go(t); run(t, 1);
  T(t).setZone(1); T(t).dualT = DUAL.first; put(t, 40, 30); run(t, 0.3);
  ok(t.multi === 'none' && T(t).balls.length === 1 && t.dualProgress === 1, 'in the Mainframe the full clock waits (DUAL READY) instead of firing');
  T(t).setZone(0); run(t, 0.1);
  ok(t.multi === 'dual', 'back on the main table it fires'); }

console.log('# plunger: spring tension + pull-back');
{ const speeds: number[] = [];
  for (const k of [0, 1, 2]) {
    const t = mk(); t.start(); t.spring = k; T(t).launch(1);
    speeds.push(-T(t).balls[0].body.linvel().y);
  }
  ok(speeds[0] === PLUNGER.springs[0].max && speeds[1] === PLUNGER.springs[1].max && speeds[2] === PLUNGER.springs[2].max,
    `full pull: SOFT ${speeds[0]} < STD ${speeds[1]} < STIFF ${speeds[2]} u/s`);
  ok(speeds[0] < speeds[1] && speeds[1] < speeds[2], 'tension orders the launch speed'); }

{ const t = mk(); t.start();
  ok(t.cycleSpring() && t.spring === 2 && t.springName === 'STIFF', 'tap: STD -> STIFF');
  ok(t.cycleSpring() && t.spring === 0, 'STIFF wraps to SOFT');
  T(t).launch(0.6); run(t, 1.5);
  ok(!t.cycleSpring() && t.spring === 0, 'no tension change once the ball has left the lane'); }

{ const t = mk(); t.start();
  run(t, 0.2, { ...idle, pull: 0.5 });
  ok(Math.abs(t.charge - 0.5) < 1e-9 && Math.abs(t.plungerPull - 0.5 * PLUNGER.maxPull) < 1e-9, 'a drag sets the pull directly');
  run(t, 0.1, { ...idle, pull: 0.8 });
  ok(Math.abs(t.charge - 0.8) < 1e-9, 'the plunger follows the finger');
  run(t, 0.05, idle);
  ok(t.phase === 'play' && T(t).balls[0].body.linvel().y < -150, 'letting go fires at that pull'); }

{ const t = mk(); t.start();
  run(t, 0.2, { ...idle, pull: 0.01 }); run(t, 0.1, idle);
  ok(t.phase === 'serve' && t.charge === 0, 'a tiny drag (a tap) does not fire'); }

{ const t = mk(); t.start(); run(t, 0.3, { ...idle, plunger: true }); run(t, 0.05, idle);
  ok(t.phase === 'play', 'hold-to-charge (keyboard) still fires'); }

{ // soft + weak: the ball can dribble back to the plunger, never stuck
  const t = mk(); t.start(); t.spring = 0; T(t).launch(0); run(t, 4);
  ok(t.phase === 'serve' || t.phase === 'play', `a SOFT minimum plunge ends in ${t.phase} (back in the lane or out)`);
  ok(T(t).balls[0].body.linvel().y !== undefined && T(t).ballSearches === 0, 'and never needs a ball search'); }

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
