/** Headless tests for the renderer contract: RenderSnapshot is complete, read-only and never changes the game. */
import RAPIER from '@dimforge/rapier2d-compat';
import { Table, type TableInput } from '../src/table';
import { SnapshotBuilder, buildStaticLayout } from '../src/render/snapshot';
import { visualConfig } from '../src/render/visualConfig';
import { CORE, FLIPPER, H, LOCK, PHYS, W, WALLS } from '../src/constants';
await RAPIER.init();
let fails = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };
const seed = (s: number) => { let a = s; Math.random = () => { a = (a * 16807) % 2147483647; return a / 2147483647; }; };
const realRandom = Math.random;
const mk = () => new Table(RAPIER, () => {});
const T = (t: Table) => t as any;
const idle: TableInput = { left: false, right: false, plunger: false };
const put = (t: Table, x: number, y: number, vx = 0, vy = 0) => { const b = T(t).ball; b.setTranslation({ x, y }, true); b.setLinvel({ x: vx, y: vy }, true); };

console.log('# static layout');
{ const t = mk(); const L = buildStaticLayout(t);
  ok(L.width === W && L.height === H && L.ballRadius === PHYS.ballRadius, 'layout dimensions and ball radius');
  ok(L.walls.length === WALLS.length && L.walls[0].length === WALLS[0].length && L.walls[0][3].x === WALLS[0][3][0], 'walls copied from the physics polylines');
  ok(L.slings.length === 2 && L.slings[0].points.length === 3 && L.slings[1].points[0].x === t.slings[1].pts[0].x, 'slings copied from the table colliders');
  ok(L.core.hull.length === CORE.hull.length && L.core.hull[0].y === CORE.y + CORE.hull[0].y, 'core hull in absolute coordinates');
  ok(L.zones.length === 2 && L.zones[1].bumpers.length === 4, 'both zones with their bumper sets');
  ok(Object.isFrozen(L) && Object.isFrozen(L.walls[0][0]) && Object.isFrozen(L.zones[0].bumpers), 'layout is deeply frozen');
  let threw = false; try { (L.walls[0][0] as any).x = 5; } catch { threw = true; }
  ok(L.walls[0][0].x === WALLS[0][0][0], `layout cannot be mutated by a renderer${threw ? '' : ' (silently ignored)'}`); }

console.log('# per-frame snapshot');
{ const t = mk(); const sb = new SnapshotBuilder(t); t.start(); T(t).launch(0.6);
  for (let i = 0; i < 90; i++) t.update(1 / 60, idle);
  const s = sb.build(t, { left: true, right: false, plunger: false }, { hint: 'HI' });
  ok(s.layout === sb.layout, 'snapshot shares the static layout by reference');
  ok(s.balls.length === t.balls.length && s.balls[0].x === t.balls[0].rx && s.balls[0].y === t.balls[0].ry, 'ball draw position = interpolated rx/ry');
  ok(Math.abs(s.balls[0].speed - Math.hypot(t.balls[0].vx, t.balls[0].vy)) < 1e-9 && s.balls[0].radius === PHYS.ballRadius, 'ball speed + radius');
  ok(s.balls[0].trail.length <= visualConfig.trail.length && s.balls[0].trail !== (t.balls[0].trail as unknown), 'trail is a capped copy');
  ok(s.flippers[0].id === 'left' && s.flippers[0].angle === t.leftDraw && s.flippers[1].angle === t.rightDraw, 'flipper draw angles');
  ok(s.flippers[0].x === FLIPPER.leftPivot.x && s.flippers[0].length === FLIPPER.length, 'flipper pivot + length');
  ok(s.controls.left && !s.controls.right && s.hint === 'HI', 'controls + hint pass through');
  ok(s.bumpers.length === 3 && s.slings.length === 2 && s.targets.lanes.length === 3, 'bumpers, slings, lanes');
  ok(s.feedback.score === t.score && s.feedback.multiplier === t.totalMult && s.feedback.ballsLeft === t.ballsLeft, 'score / multiplier / balls');
  ok(s.lamps.length > 10 && s.lamps.every((l) => l.level >= 0 && l.level <= 1 && l.phase >= 0 && l.phase < 1), 'lamps have sane level + phase');
  ok(new Set(s.lamps.map((l) => l.id)).size === s.lamps.length, 'lamp ids are unique');
  ok(s.lamps.find((l) => l.id === 'lock-0')!.x === LOCK.x - 3, 'lock bank lamps sit under the scoop');
  const s2 = sb.build(t, idle);
  ok(s2.frame === s.frame + 1, 'frame counter increments'); }

console.log('# hit timing + events');
{ const t = mk(); const sb = new SnapshotBuilder(t); t.start(); T(t).launch(0.6);
  for (let i = 0; i < 30; i++) t.update(1 / 60, idle);
  sb.build(t, idle);
  ok(sb.build(t, idle).bumpers.every((b) => b.lastHitMs === -Infinity), 'unhit bumpers report lastHitMs = -Infinity');
  const bu = t.bumpers[0]; put(t, bu.x, bu.y - bu.r - 2.4, 0, 60);
  let hit = -Infinity; let sawEvent = false;
  for (let i = 0; i < 30 && hit === -Infinity; i++) {
    t.update(1 / 60, idle);
    const s = sb.build(t, idle);
    hit = s.bumpers[0].lastHitMs;
    if (s.feedback.recentHitEvents.some((e) => e.kind === 'bumper')) sawEvent = true;
    if (hit !== -Infinity) ok(Math.abs(hit - t.clock * 1000) < 1e-6 && s.bumpers[0].flash > 0.9, 'bumper lastHitMs = game clock of the kick');
  }
  ok(hit !== -Infinity, 'a bumper kick is detected');
  ok(sawEvent, 'the bumper hit event reaches the snapshot');
  ok(t.fx.length === 0, 'events are drained from the table');
  const again = sb.build(t, idle);
  ok(again.feedback.recentHitEvents.length === 0, 'each event is delivered exactly once');
  ok(again.bumpers[0].lastHitMs === hit, 'lastHitMs holds until the next hit'); }

console.log('# zone swap');
{ const t = mk(); const sb = new SnapshotBuilder(t); t.start();
  sb.build(t, idle); T(t).setZone(1);
  const s = sb.build(t, idle);
  ok(s.zone === 1 && s.bumpers.length === 4 && s.bumpers[0].id === 'bumper-1-0', 'zone-1 bumpers with zone-scoped ids');
  ok(s.targets.hazard.active && !s.targets.portal.active && s.lamps.some((l) => l.id === 'mode-jackpot'), 'zone-1 targets and lamps'); }

console.log('# night -> morning sky');
{ const t = mk(); const sb = new SnapshotBuilder(t);
  const run = (sec: number, play = false) => { let s = sb.build(t, idle); for (let i = 0; i < sec * 60; i++) { if (play && t.phase === 'serve') T(t).launch(0.7); t.update(1 / 60, idle); s = sb.build(t, idle); } return s; };
  const drain = () => { // ball save off, ball straight into the drain
    if (t.phase === 'serve') T(t).launch(0.7);
    for (let i = 0; i < 600 && t.phase === 'play'; i++) { T(t).ballSaveUntil = 0; put(t, 40, 156, 0, 80); t.update(1 / 60, idle); sb.build(t, idle); }
  };
  t.start();
  let s = run(2);
  ok(s.sky.dawn === 0 && s.sky.ball === 0, 'a new game starts at night');
  drain(); s = run(12);
  ok(s.sky.ball === 1 && Math.abs(s.sky.dawn - visualConfig.sky.chapters[1]) < 0.02, `ball 2 is pre-dawn (${s.sky.dawn.toFixed(3)})`);
  drain(); s = run(12);
  ok(s.sky.ball === 2 && Math.abs(s.sky.dawn - visualConfig.sky.chapters[2]) < 0.02, `ball 3 is sunrise (${s.sky.dawn.toFixed(3)})`);
  const before = s.sky.dawn;
  T(t).launch(0.7);
  for (let i = 0; i < 20 * 60; i++) { put(t, 40, 40, 0, 0); t.update(1 / 60, idle); s = sb.build(t, idle); } // kept in play, no drain
  const want = visualConfig.sky.chapters[2] + (1 - visualConfig.sky.chapters[2]) * Math.min(1, 20 / visualConfig.sky.creepS);
  ok(t.phase === 'play' && s.sky.ball === 2 && s.sky.dawn > before + 0.02 && s.sky.dawn < want + 0.005,
    `the sky keeps brightening while ball 3 is in play (${before.toFixed(3)} -> ${s.sky.dawn.toFixed(3)}, target ${want.toFixed(3)})`);
  const held = s.sky.dawn; s = sb.build(t, idle, { paused: true }); s = sb.build(t, idle, { paused: true });
  ok(s.sky.dawn === held, 'no game time, no change (pause)');
  for (let k = 0; k < 6 && t.phase !== 'over'; k++) { drain(); run(3); }
  ok(t.phase === 'over' && sb.build(t, idle).sky.dawn > 0.8, 'game over keeps the sunrise you reached');
  t.start(); s = run(1);
  ok(s.sky.dawn === 0 && s.sky.ball === 0, 'the next game starts at night again'); }

console.log('# never changes the game');
{ // the same seeded game with and without a snapshot every frame must be bit-identical
  const sim = (withSnapshots: boolean) => {
    seed(99);
    const t = mk(); const sb = new SnapshotBuilder(t); t.start(); T(t).launch(0.7);
    const inp = { left: false, right: false, plunger: false };
    const trace: number[] = [];
    for (let i = 0; i < 60 * 40; i++) {
      inp.left = i % 50 < 6; inp.right = i % 70 < 6;
      t.update(1 / 60, inp);
      if (withSnapshots) sb.build(t, inp, { hint: 'x' });
      else t.fx.length = 0; // the old renderer drained the queue itself
      if (i % 30 === 0) trace.push(t.score, t.ballsLeft, ...t.balls.flatMap((b) => [b.x, b.y, b.vx, b.vy]));
    }
    return trace.join(',');
  };
  const a = sim(false), b = sim(true);
  Math.random = realRandom;
  ok(a === b, 'a snapshot every frame leaves the simulation bit-identical (40 s seeded game)'); }

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
