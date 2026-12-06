/**
 * The playfield overhaul: kickback, drop targets, spinner / orbits, the ramp and the scoop's habitrail (and their
 * shared run into the left inlane), shot combos, tilt warnings, the held-flipper catch and the left orbit's one-way
 * gate. Run with `npm test`.
 */
import RAPIER from '@dimforge/rapier2d-compat';
import { Table, type TableInput } from '../src/table';
import { DROPS, FLIPPER, KICKBACK, LOCK, ORBIT_GATE, POSTS, RAMP, SHOT_COMBO, SPINNER } from '../src/constants';

await RAPIER.init();
let fails = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };
const idle: TableInput = { left: false, right: false, plunger: false };
const T = (t: Table) => t as any;
const mk = () => { const log: string[] = []; const t = new Table(RAPIER, (s) => log.push(s)); return { t, log }; };
const run = (t: Table, sec: number, inp: TableInput = idle) => { for (let i = 0; i < Math.round(sec * 60); i++) t.update(1 / 60, inp); };
const ball = (t: Table, i = 0) => T(t).balls[i];
const put = (t: Table, x: number, y: number, vx = 0, vy = 0, i = 0) => {
  const b = ball(t, i).body; b.setTranslation({ x, y }, true); b.setLinvel({ x: vx, y: vy }, true);
};
/** A launched ball out of the lane, ball save spent, phase 'play'. */
const live = (t: Table) => {
  t.start(); T(t).launch(0.55); run(t, 1.5);
  T(t).saveUsed = true; T(t).ballSaveUntil = 0; T(t).phase = 'play';
};

console.log('# kickback');
{ const { t, log } = mk(); live(t); T(t).kickbackLit = true;
  const left = t.ballsLeft;
  put(t, 3, 135, 0, 120); // falling down the left outlane
  let fired = -1, minY = 999, maxX = 0;
  for (let i = 0; i < 60; i++) {
    t.update(1 / 60, idle);
    const b = ball(t);
    if (fired < 0 && log.includes('kickback')) fired = i;
    if (fired >= 0) { minY = Math.min(minY, b.y); maxX = Math.max(maxX, b.x); }
  }
  ok(fired >= 0 && !t.kickbackLit && t.stats.kickbacks === 1, 'a lit kickback fires once and goes dark');
  ok(t.ballsLeft === left && t.phase === 'play', 'the ball is not lost');
  ok(minY < 90, `it shoots the ball back up the outlane (reached y ${minY.toFixed(1)})`);
  const post = POSTS[0];
  ok(KICKBACK.x + 2.2 < post.x - post.r, `the kick line clears the outlane post (${(post.x - post.r - KICKBACK.x - 2.2).toFixed(2)} u)`);
  ok(KICKBACK.sensorY + 2 < 158, 'the sensor band ends above the drain line'); }
{ const { t } = mk(); live(t); T(t).kickbackLit = false; const left = t.ballsLeft;
  put(t, 3, 135, 0, 120); run(t, 1.2);
  ok(t.ballsLeft === left - 1 || t.phase === 'drained', 'an unlit kickback lets the ball drain'); }
{ const { t, log } = mk(); live(t); T(t).kickbackLit = true; // at the speed cap the sensor band can't be skipped
  put(t, 3, 130, 0, 230); run(t, 0.4);
  ok(log.includes('kickback') && t.phase === 'play', 'a ball at the speed cap is still caught'); }

console.log('# drop targets');
{ const { t, log } = mk(); live(t); const m0 = t.multiplier;
  for (let i = 0; i < 3; i++) {
    const d = DROPS.targets[i];
    put(t, d.x + 0.894 * 6, d.y + 0.447 * 6, -0.894 * 90, -0.447 * 90);
    run(t, 0.25);
  }
  ok(t.drops.every(Boolean) && log.filter((s) => s === 'drop').length >= 2, 'shots knock the three targets down');
  ok(t.kickbackLit && t.lockLit && t.multiplier === m0 + 1 && log.includes('dropbank'), 'a cleared bank lights kickback + lock and steps the multiplier');
  // the bank resets once nothing is in front of it
  put(t, 60, 40, 0, 0); run(t, DROPS.resetDelay + 0.4);
  ok(t.drops.every((d: boolean) => !d), 'the bank resets after a moment'); }

console.log('# spinner + orbits');
{ const { t, log } = mk(); live(t); const lit = t.litShot;
  put(t, SPINNER.x, SPINNER.y + 10, 0, -160); run(t, 0.3);
  ok(log.includes('spinner') && Math.abs(T(t).spinnerOmega) > 1, 'a ball up the left orbit spins the spinner');
  ok(lit !== 'LO' || t.chain === 1, 'and counts as the left orbit shot'); }
{ const { t } = mk(); live(t);
  // straight down the left orbit from above the gate: the one-way gate turns it into the playfield
  put(t, 3, 30, 0, 120); run(t, 0.6);
  ok(ball(t).x > 6.4 && ball(t).y < 70, `a ball coming down off the arch is turned out of the left orbit (${ball(t).x.toFixed(1)}, ${ball(t).y.toFixed(1)})`);
  // and up through it
  put(t, 3, 60, 0, -170); run(t, 0.35);
  ok(ball(t).y < ORBIT_GATE.a.y, `a ball going up the left orbit passes the gate (y ${ball(t).y.toFixed(1)})`); }

console.log('# ramp + habitrail');
{ const { t, log } = mk(); live(t);
  put(t, 25, 80, 0, -150); run(t, 0.15);
  const b = ball(t);
  ok(!!b.ride && b.ride.track === 0 && log.includes('ramp'), 'a fast ball up the mouth is lifted onto the ramp');
  ok(!b.body.isEnabled(), 'its body is off the physics while it rides');
  let maxZ = 0;
  for (let i = 0; i < 60 * 5 && b.ride; i++) { t.update(1 / 60, idle); maxZ = Math.max(maxZ, b.z); }
  ok(!b.ride && b.body.isEnabled() && maxZ > 5, `it rides over the table (peak ${maxZ.toFixed(1)} u) and drops back on`);
  ok(b.x > 6.6 && b.x < 13 && b.y > 104, `into the left inlane (${b.x.toFixed(1)}, ${b.y.toFixed(1)})`);
  ok(t.stats.ramps === 1, 'one ramp counted'); }
{ const { t } = mk(); live(t);
  put(t, 25, 80, 0, -60); run(t, 0.3);
  ok(!ball(t).ride, 'a weak shot rolls back out of the mouth'); }

console.log('# multiball traffic: ramp + scoop feeding the left inlane at once');
{ const { t } = mk(); live(t);
  T(t).multi = 'mb'; T(t).mbSaveUntil = T(t).clock + 99;
  // two scoop feeds and a ramp shot, all at once
  T(t).addFeedBall(); T(t).addFeedBall();
  put(t, 25, 80, 0, -150); run(t, 0.15);
  ok(T(t).balls.filter((b: any) => b.ride).length === 3, 'three balls on the wires at once');
  let minGap = 99, minDrop = 99; const dropAt: number[] = [];
  const rp = RAMP.merge[RAMP.merge.length - 1];
  for (let f = 0; f < 60 * 12; f++) {
    const before = T(t).balls.map((b: any) => !!b.ride);
    t.update(1 / 60, idle);
    const bs = T(t).balls;
    bs.forEach((b: any, i: number) => { if (before[i] && !b.ride) dropAt.push(T(t).clock); });
    const riding = bs.filter((b: any) => b.ride);
    for (let i = 0; i < riding.length; i++) for (let j = i + 1; j < riding.length; j++) {
      const a = riding[i], c = riding[j];
      minGap = Math.min(minGap, Math.hypot(a.x - c.x, a.y - c.y));
    }
    // a ball landing never lands on another one in the inlane
    for (const b of bs) if (!b.ride) minDrop = Math.min(minDrop, ...bs.filter((o: any) => o !== b && !o.ride).map((o: any) => Math.hypot(o.x - b.x, o.y - b.y)), 99);
    if (!bs.some((b: any) => b.ride) && dropAt.length >= 3) break;
  }
  ok(dropAt.length >= 3, `every ball came off the wires (${dropAt.length})`);
  ok(minGap >= 4.4, `riding balls never touch (closest ${minGap.toFixed(1)} u)`);
  const gaps = dropAt.slice(1).map((x, i) => x - dropAt[i]);
  ok(gaps.every((g) => g >= RAMP.dropGap - 1e-6), `drops into the inlane are spaced (${gaps.map((g) => g.toFixed(2)).join(', ')} s)`);
  ok(minDrop >= 4.3, `no ball is dropped onto another (closest ${minDrop.toFixed(1)} u)`);
  ok(Math.hypot(rp[0] - 9.8, rp[1] - 110) < 0.01, 'the shared run ends over the left inlane'); }

console.log('# scoop');
{ const { t, log } = mk(); live(t);
  T(t).alert = null; // (a skill shot from the plunge outranks the award)
  put(t, LOCK.x + 1, LOCK.y, 0, 0); run(t, 0.1);
  ok(ball(t).held > 0 && log.includes('scoop'), 'the unlit scoop holds the ball');
  ok(!!t.alert?.text.startsWith('SCOOP: '), `with a DMD award (${t.alert?.text})`);
  run(t, LOCK.awardHold + 0.2);
  ok(ball(t).ride?.track === 1, 'then kicks it out onto the habitrail'); }

console.log('# combos');
{ const { t, log } = mk(); live(t);
  T(t).alert = null; // (whatever the plunge lit up)
  T(t).shot('LO', 10, 50); T(t).clock += 1; T(t).shot('RAMP', 25, 70);
  ok(t.shotCombo === 2 && log.includes('combo') && t.alert?.text.startsWith('COMBO X2'), 'two shots inside the window: COMBO X2');
  for (let i = 0; i < 4; i++) { T(t).clock += 1; T(t).shot(i % 2 ? 'RO' : 'SCOOP', 60, 60); }
  ok(t.comboMult === SHOT_COMBO.max && t.stats.maxCombo === 6, `it caps at x${SHOT_COMBO.max} (MEGA COMBO)`);
  T(t).clock += SHOT_COMBO.window + 0.1; T(t).shot('LO', 10, 50);
  ok(t.shotCombo === 1, 'a gap longer than the window starts over'); }
{ const { t } = mk(); live(t);
  T(t).shot('CORE', 40, 60); T(t).clock += 1; T(t).shot('CORE', 40, 60);
  ok(t.shotCombo === 0, 'core bashes are not combo shots'); }

console.log('# tilt');
{ const { t, log } = mk(); live(t);
  t.nudge(1); run(t, 0.3); ok(t.tiltWarnings === 0, 'one nudge is free');
  t.nudge(1); run(t, 0.3); ok(t.tiltWarnings === 1 && !t.tilted && log.includes('warn'), 'warning 1');
  t.nudge(1); run(t, 0.3); ok(t.tiltWarnings === 2 && !t.tilted, 'warning 2');
  t.nudge(1); run(t, 0.05); ok(t.tilted, 'the third warning tilts'); }

console.log('# flipper catch');
{ const { t } = mk(); live(t);
  run(t, 0.3, { left: true, right: false, plunger: false });
  ok(Math.abs(T(t).flipColliders[0].restitution() - FLIPPER.heldRestitution) < 1e-6, `a held flipper is dead rubber (restitution ${FLIPPER.heldRestitution})`);
  run(t, 0.3);
  ok(Math.abs(T(t).flipColliders[0].restitution() - FLIPPER.restitution) < 1e-6, 'a resting one bounces as before'); }

if (fails) { console.log(`\n${fails} FAILED`); process.exit(1); }
console.log('\nALL PASS');
