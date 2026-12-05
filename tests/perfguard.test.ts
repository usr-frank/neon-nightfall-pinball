/** PerfGuard: the frame-interval watchdog that switches low-power mode on. */
import { PerfGuard } from '../src/render/perfGuard';
let fails = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };
const run = (g: PerfGuard, ms: number, seconds: number, active = true) => {
  let fired = 0;
  for (let t = 0; t < seconds * 1000; t += ms) if (g.sample(ms, active)) fired++;
  return fired;
};

{ const g = new PerfGuard(22, 2);
  ok(run(g, 16.7, 10) === 0 && !g.tripped, '60 fps never trips'); }
{ const g = new PerfGuard(22, 2);
  ok(run(g, 20, 10) === 0, '50 fps (20 ms) stays under the 22 ms limit'); }
{ const g = new PerfGuard(22, 2);
  ok(run(g, 30, 1.5) === 0, '30 ms frames for 1.5 s do not trip yet');
  ok(run(g, 30, 1.5) === 1 && g.tripped, '... and trip once past 2 s');
  ok(run(g, 30, 5) === 0, 'it fires only once'); }
{ const g = new PerfGuard(22, 2);
  let fired = 0;
  for (let i = 0; i < 600; i++) if (g.sample(i % 60 === 0 ? 120 : 16.7, true)) fired++;
  ok(fired === 0, 'one 120 ms hitch a second (GC, asset decode) does not trip'); }
{ const g = new PerfGuard(22, 2);
  let fired = 0;
  for (let i = 0; i < 600; i++) if (g.sample(i % 10 === 0 ? 120 : 16.7, true)) fired++;
  ok(fired === 1, 'constant stutter (a 120 ms frame every 10th, avg ~27 ms) does trip'); }
{ const g = new PerfGuard(22, 2);
  run(g, 30, 1.5); run(g, 16.7, 0.1, false);
  ok(g.over === 0 && run(g, 30, 1.5) === 0, 'pauses / menus restart the count'); }
{ const g = new PerfGuard(22, 2);
  run(g, 30, 1.5); g.sample(400, true);
  ok(g.over === 0, 'a > 250 ms gap (tab switch) restarts the count'); }
{ const g = new PerfGuard(22, 2); g.enabled = false;
  ok(run(g, 40, 5) === 0, 'disabled after a manual choice'); }

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
