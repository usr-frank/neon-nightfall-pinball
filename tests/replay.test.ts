/** Instant replay (src/replay.ts): highlight detection, clip selection, memory bound and playback. */
import RAPIER from '@dimforge/rapier2d-compat';
import { Table, type TableInput } from '../src/table';
import { SnapshotBuilder } from '../src/render/snapshot';
import { REPLAY, ReplayPlayer, ReplayRecorder, type Moment } from '../src/replay';
import { LOCK } from '../src/constants';
import type { RenderSnapshot } from '../src/render/types';
await RAPIER.init();
let fails = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };
const seed = (s: number) => { let a = s; Math.random = () => { a = (a * 16807) % 2147483647; return a / 2147483647; }; };
const idle: TableInput = { left: false, right: false, plunger: false };
const T = (t: Table) => t as any;

/**
 * A game with a recorder; `inject` bumps stats (fake highlights) at given times. With `launch` false the ball waits in
 * the plunger lane, so the injected highlights are the only ones (a bot game scores real ones on its own).
 */
function game(seconds: number, dt: number, inject: Record<number, (t: Table) => void> = {}, launch = false) {
  seed(42);
  const t = new Table(RAPIER, (s, n) => rec.sfx(s, n));
  const sb = new SnapshotBuilder(t);
  const rec = new ReplayRecorder();
  t.start();
  if (launch) T(t).launch(0.6);
  const due = Object.keys(inject).map(Number).sort((a, b) => a - b);
  let clock = 0, events = 0, recorded = 0;
  for (let i = 0; i < Math.round(seconds / dt); i++) {
    clock += dt;
    while (due.length && clock >= due[0]) inject[due.shift()!](t);
    T(t).ballsLeft = 3;
    t.update(dt, { left: i % 50 < 6, right: i % 47 < 6, plunger: false });
    if (launch && t.phase === 'serve') T(t).launch(0.6);
    const s = sb.build(t, idle);
    events += s.feedback.recentHitEvents.length;
    rec.record(s, dt, t.stats as unknown as Record<string, number>);
    recorded++;
  }
  rec.finish();
  return { t, rec, events, recorded };
}
const bump = (k: string) => (t: Table) => { (t.stats as any)[k]++; };

console.log('# recorder');
{ const { rec } = game(20, 1 / 60);
  ok(rec.moments.length === 0, 'no highlights: nothing kept');
  const cap = Math.ceil((REPLAY.pre + 0.25) * REPLAY.fps) + 2;
  ok(rec.frameCount <= cap, `only the ring is held (${rec.frameCount} frames <= ${cap})`); }

{ const { rec } = game(40, 1 / 60, {
    5: bump('skills'), 12: bump('supers'), 12.8: bump('replays'), 20: bump('wwwSets'), 27: bump('warps'), 34: bump('locks'),
  });
  const m = rec.moments;
  ok(m.length === REPLAY.keep, `keeps the best ${REPLAY.keep} clips (${m.length})`);
  ok(m.map((x) => x.title).join() === 'SKILL SHOT,SUPER JACKPOT,NET-WARP', `best ones, in game order: ${m.map((x) => x.title).join(', ')}`);
  const sup = m[1];
  const dur = (x: Moment) => x.frames[x.frames.length - 1].t - x.frames[0].t;
  ok(sup.weight > 10 && Math.abs(dur(sup) - (12.8 - 12 + REPLAY.pre + REPLAY.post)) < 0.1,
    `a second highlight inside a clip merges into it (weight ${sup.weight}, ${dur(sup).toFixed(2)} s)`);
  ok(Math.abs(dur(m[0]) - (REPLAY.pre + REPLAY.post)) < 0.1, `a single moment: ${REPLAY.pre} s before + ${REPLAY.post} s after (${dur(m[0]).toFixed(2)} s)`);
  ok(m.every((x) => x.frames.every((f, i) => i === 0 || f.t > x.frames[i - 1].t)), 'frames in time order');
  const maxHeld = Math.ceil((REPLAY.pre + 0.25) * REPLAY.fps) + REPLAY.keep * Math.ceil(REPLAY.maxLen * REPLAY.fps) + 4;
  ok(rec.frameCount <= maxHeld, `memory stays bounded (${rec.frameCount} frames held)`); }

{ // a 120 Hz screen: at most REPLAY.fps frames a second, but no hit event or sound is lost
  const { rec, events } = game(14, 1 / 120, { 6: bump('supers') }, true);
  const m = rec.moments.find((x) => x.title === 'SUPER JACKPOT')!;
  const gaps = m.frames.slice(1).map((f, i) => f.t - m.frames[i].t);
  ok(Math.min(...gaps) > 1 / REPLAY.fps - 0.002, `recorded at <= ${REPLAY.fps} fps on a 120 Hz screen (min gap ${(Math.min(...gaps) * 1000).toFixed(1)} ms)`);
  ok(events > 0, `the game produced hit events (${events})`); }

{ // events and sounds that land on skipped frames ride along with the next recorded frame
  seed(7);
  const rec = new ReplayRecorder();
  const t = new Table(RAPIER, () => {});
  const sb = new SnapshotBuilder(t);
  t.start(); T(t).launch(0.6);
  for (let i = 0; i < 200; i++) {
    t.update(1 / 240, idle);
    const s = sb.build(t, idle);
    if (i === 101) { (s.feedback.recentHitEvents as unknown[]).length = 0; (s.feedback.recentHitEvents as unknown[]).push({ kind: 'bumper', x: 1, y: 2, nx: 0, ny: 1, color: '#fff', intensity: 0.5 }); rec.sfx('bumper', 3); }
    if (i === 150) (t.stats as any).skills++;
    rec.record(s, 1 / 240, t.stats as unknown as Record<string, number>);
  }
  for (let i = 0; i < 600; i++) { t.update(1 / 60, idle); rec.record(sb.build(t, idle), 1 / 60, t.stats as unknown as Record<string, number>); }
  rec.finish();
  const fr = rec.moments[0]?.frames ?? [];
  const ev = fr.flatMap((f) => f.snap.feedback.recentHitEvents).filter((e) => e.x === 1 && e.y === 2).length;
  const sf = fr.flatMap((f) => f.sfx).filter((c) => c.s === 'bumper' && c.n === 3).length;
  ok(ev === 1 && sf === 1, `an event and a sound on a skipped 240 Hz frame are recorded once (${ev}, ${sf})`);
  ok(fr.every((f) => f.snap.balls.every((b) => b.trail.length === 0) && f.snap.hint === ''), 'stored frames drop the ball trails and the launch hint'); }

{ // a real lock, from the rules
  seed(3);
  const rec = new ReplayRecorder();
  const t = new Table(RAPIER, (s, n) => rec.sfx(s, n));
  const sb = new SnapshotBuilder(t);
  t.start(); T(t).launch(0.6);
  for (let i = 0; i < 240; i++) { t.update(1 / 60, idle); rec.record(sb.build(t, idle), 1 / 60, t.stats as unknown as Record<string, number>); }
  T(t).lockLit = true; T(t).zone = 0;
  const b = T(t).ball; b.setTranslation({ x: LOCK.x, y: LOCK.y + 1 }, true); b.setLinvel({ x: 0, y: -5 }, true);
  for (let i = 0; i < 300; i++) { t.update(1 / 60, idle); rec.record(sb.build(t, idle), 1 / 60, t.stats as unknown as Record<string, number>); }
  rec.finish();
  const lk = rec.moments.find((x) => x.title === 'BALL LOCKED');
  ok(t.stats.locks === 1 && !!lk, `a real lock becomes a "BALL LOCKED" clip (${rec.moments.map((x) => x.title).join()})`);
  ok((lk?.points ?? 0) >= 1000, `its points include the lock award (${lk?.points})`);
  ok(!!lk?.frames.some((f) => f.sfx.some((c) => c.s === 'lockhold')), 'the clip carries the lock sounds'); }

console.log('# player');
{ const { rec } = game(40, 1 / 60, { 5: bump('skills'), 12: bump('supers'), 27: bump('warps') });
  const clips = rec.moments;
  const p = new ReplayPlayer(clips);
  const out: { snap: RenderSnapshot; sfx: { s: string }[] }[] = [];
  let guard = 0, r;
  while ((r = p.step(1 / 60)) && guard++ < 5000) out.push(r);
  ok(p.done && out.length > 0, `plays to the end (${out.length} frames, ${(out.length / 60).toFixed(1)} s)`);
  const recDur = clips.reduce((a, m) => a + m.frames[m.frames.length - 1].t - m.frames[0].t, 0);
  ok(out.length / 60 > recDur && out.length / 60 < recDur + clips.length * 3, `slow motion stretches it a little (${(out.length / 60).toFixed(1)} s for ${recDur.toFixed(1)} s recorded)`);
  ok(out.every((o) => !!o.snap.replay) && out[0].snap.replay!.index === 0 && out[out.length - 1].snap.replay!.index === clips.length - 1, 'every frame carries the overlay; clips in order');
  ok(out.every((o) => o.snap.replay!.title === clips[o.snap.replay!.index].title), 'overlay title = the clip');
  const recEv = clips.reduce((a, m) => a + m.frames.reduce((b, f) => b + f.snap.feedback.recentHitEvents.length, 0), 0);
  const outEv = out.reduce((a, o) => a + o.snap.feedback.recentHitEvents.length, 0);
  ok(recEv === outEv, `every recorded hit event is replayed exactly once (${outEv}/${recEv})`);
  const recSfx = clips.reduce((a, m) => a + m.frames.reduce((b, f) => b + f.sfx.length, 0), 0);
  ok(recSfx === out.reduce((a, o) => a + o.sfx.length, 0) && recSfx > 0, `every recorded sound plays once (${recSfx})`);
  const slow = out.filter((o) => o.snap.replay!.speed < 0.5).length;
  ok(slow > 30, `slow motion around each moment (${slow} frames under half speed)`);
  ok(out[0].snap.replay!.fade > 0.9 && out[20].snap.replay!.fade < 0.05, 'fades in from black');
  const c0 = out.filter((o) => o.snap.replay!.index === 0).map((o) => o.snap.replay!.progress);
  ok(c0.every((v, i) => i === 0 || v >= c0[i - 1]) && c0[c0.length - 1] > 0.95, 'progress runs 0 -> 1 through a clip');
  const xs = out.slice(40, 41).map((o) => o.snap.balls[0]?.x);
  ok(xs.every((x) => typeof x === 'number' && isFinite(x)), 'balls are interpolated between recorded frames'); }

{ const { rec } = game(30, 1 / 60, { 5: bump('skills'), 15: bump('warps') });
  const p = new ReplayPlayer(rec.moments);
  for (let i = 0; i < 10; i++) p.step(1 / 60);
  p.skip();
  let r = p.step(1 / 60);
  ok(r!.snap.replay!.index === 0 && r!.snap.replay!.fade < 0.5, 'a tap right as a clip starts is ignored (still mashing the flippers)');
  for (let i = 0; i < 40; i++) p.step(1 / 60);
  p.skip();
  for (let i = 0; i < 30; i++) r = p.step(1 / 60);
  ok(r!.snap.replay!.index === 1, 'a later tap skips to the next clip');
  p.stop();
  ok(p.done && p.step(1 / 60) === null, 'stop ends the reel'); }

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
