/** Saved replays: seed + input log reproduce a game exactly. Run with `npm test`. */
import RAPIER from '@dimforge/rapier2d-compat';
import { Table } from '../src/table';
import { GhostPlayer, GhostRecorder, demoGhost, parseGhost, quantDt, quantPull, seeded } from '../src/ghost';

await RAPIER.init();
let fails = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };
console.log('# ghost replays');

// a live table that already played a game, then records a second one with nudges and a spring change
const live = new Table(RAPIER, () => {});
live.rng = seeded(5); live.start();
for (let i = 0; i < 1800; i++) live.update(1 / 60, { left: i % 50 < 6, right: i % 70 < 6, plunger: i % 120 < 30 });
const rec = new GhostRecorder();
const seed = 424242;
live.rng = seeded(seed); live.spring = 2;
rec.begin(seed, live.spring); live.start();
const bot = seeded(9);
const trace: number[] = [];
for (let i = 0; i < 5400; i++) {
  if (i === 30) { rec.event(4); live.cycleSpring(); }
  if (i % 700 === 350) { const d = Math.floor(bot() * 3) - 1; rec.event(d + 2); live.nudge(d); }
  const b = live.balls[0];
  const inp = { left: !!b && b.y > 132 && b.x < 40, right: !!b && b.y > 132 && b.x >= 40, plunger: false, pull: live.phase === 'serve' ? quantPull(Math.min(1, (i % 90) / 60)) : -1 }; // (Input quantises the pull)
  if (live.phase === 'serve' && i % 90 === 89) inp.pull = -1;
  const dt = quantDt(1 / 60 + (i % 5) * 0.0011);
  live.update(dt, inp);
  rec.frame(dt, inp, live.score);
  if (i % 600 === 0) trace.push(live.score);
  if (live.phase === 'over') break;
}
const g = rec.finish(live.score, { id: 'marco', tag: 'ABC' });
ok(!!g && g.frames > 1000, `recorded ${g?.frames} frames, ${((g?.dt.length ?? 0) + (g?.inp.length ?? 0)) / 1024 | 0} KB of base64`);
const back = parseGhost(JSON.stringify(g));
ok(!!back, 'the JSON round trip parses');
const fresh = new Table(RAPIER, () => {});
const p = new GhostPlayer(back!, fresh);
const trace2: number[] = [];
let f = 0;
while (!p.done) { if (f % 600 === 0) { /* sample before the step, like the recording */ } p.step(); if ((f) % 600 === 0) trace2.push(fresh.score); f++; }
ok(!p.diverged, 'no checksum mismatch');
ok(fresh.score === g!.score && g!.score > 0, `the replay scores exactly the same (${fresh.score} vs ${g!.score})`);
ok(trace.join() === trace2.join(), 'and passes through the same scores on the way');
ok(parseGhost('{"v":0}') === null && parseGhost('nope') === null && parseGhost(null) === null, 'bad saves are ignored');

const demo = demoGhost(new Table(RAPIER, () => {}), 77, 60);
ok(!!demo && demo.frames > 1000, `the demo bot records a game (${demo?.frames} frames, score ${demo?.score})`);
const dp = new GhostPlayer(demo!, new Table(RAPIER, () => {}));
while (!dp.done) dp.step();
ok(!dp.diverged && dp.table.score === demo!.score, 'and it replays exactly');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
