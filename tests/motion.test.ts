/** Shake to nudge (src/motion.ts): jolts become nudges in the right direction; handling the phone does not. */
import { MOTION, MotionNudge, type NudgeDir } from '../src/motion';
let fails = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };

const DT = 1 / 60;
let seed = 11;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
/** Feed screen-space samples; returns the nudges produced. */
const feed = (m: MotionNudge, samples: [number, number][]): NudgeDir[] => {
  const out: NudgeDir[] = [];
  for (const [x, y] of samples) { const d = m.sample(x, y, DT); if (d !== null) out.push(d); }
  return out;
};
const calm = (sec: number, amp = 2.5): [number, number][] => Array.from({ length: Math.round(sec * 60) }, () => [rnd() * 2 * amp, rnd() * 2 * amp]);
/** A jolt along (dx, dy): a sharp push, then the stop (an opposite spike), like moving a phone a few cm fast. */
const jolt = (dx: number, dy: number, peak = 14): [number, number][] => {
  const prof = [0.4, 0.9, 1, 0.6, 0.1, -0.5, -0.9, -0.8, -0.3, 0];
  return prof.map((k) => [dx * peak * k, dy * peak * k]);
};

{ const m = new MotionNudge();
  ok(feed(m, calm(30)).length === 0, 'holding and flipping (30 s of +-2.5 m/s^2 jitter) never nudges');
  ok(feed(m, calm(5, MOTION.threshold * 0.6)).length === 0, 'even rough handling below the threshold does not'); }

{ const m = new MotionNudge();
  ok(feed(m, [...calm(0.5), ...jolt(-1, 0), ...calm(0.8)]).join() === '1', 'jolt the phone LEFT: the ball is knocked RIGHT (+1)');
  ok(feed(m, [...jolt(1, 0), ...calm(0.8)]).join() === '-1', 'jolt the phone RIGHT: the ball is knocked LEFT (-1)');
  ok(feed(m, [...jolt(0, -1), ...calm(0.8)]).join() === '0', 'pull the phone TOWARD YOU: the ball hops up the table (0)');
  ok(feed(m, [...jolt(0, 1), ...calm(0.8)]).length === 0, 'push it away: ignored (a nudge never throws the ball at the flippers)');
  ok(feed(m, [...jolt(-0.55, -0.75), ...calm(0.8)]).join() === '0', 'a diagonal jolt, more toward you than sideways, counts as the up bump'); }

{ const m = new MotionNudge();
  const a = feed(m, [...jolt(-1, 0), ...calm(0.1, 1), ...jolt(-1, 0), ...calm(0.8)]);
  ok(a.length === 1, `two jolts within ${MOTION.refractory} s: one nudge (the stop spike of a jolt never counts)`);
  const b = feed(m, [...jolt(-1, 0), ...calm(0.6, 1), ...jolt(1, 0), ...calm(0.8)]);
  ok(b.join() === '1,-1', 'two jolts 0.6 s apart: two nudges'); }

let clock = 1000;
{ // devices: event shapes, inverted axes, gravity-only sensors, rotated screens
  const ev = (m: MotionNudge, sx: number, sy: number, g: { x: number; y: number; z: number }, opts: { noAcc?: boolean; angle?: number } = {}) => {
    const out: NudgeDir[] = [];
    const run = (ax: number, ay: number) => {
      clock += 1000 / 60;
      const d = m.handle(opts.noAcc ? null : { x: ax, y: ay, z: 0 }, { x: g.x + ax, y: g.y + ay, z: g.z }, clock, opts.angle ?? 0);
      if (d !== null) out.push(d);
    };
    for (let i = 0; i < 40; i++) run(0, 0);
    for (const [x, y] of jolt(sx, sy)) run(x, y);
    for (let i = 0; i < 50; i++) run(0, 0);
    return out;
  };
  const held = { x: 0, y: 6.9, z: 6.9 }; // phone held at ~45 deg, top raised (spec convention)
  // iPhone: gravity and acceleration both reported with the opposite sign; jolts keep working, one after another
  const ios = new MotionNudge();
  const seq = [...ev(ios, 1, 0, { x: 0, y: -6.9, z: -6.9 }), ...ev(ios, -1, 0, { x: 0, y: -6.9, z: -6.9 }), ...ev(ios, 1, 0, { x: 0, y: -6.9, z: -6.9 })];
  ok(seq.join() === '1,-1,1', `iPhone-style events: three jolts in a row, three nudges (${seq.join()})`);
  ok(ev(new MotionNudge(), -1, 0, held).join() === '1', 'handle(): a left jolt from a real event shape -> +1');
  const inv = new MotionNudge();
  ok(ev(inv, 1, 0, { x: 0, y: -6.9, z: -6.9 }).join() === '1' && inv.sign === -1,
    'a device reporting inverted axes (gravity y < 0 while held) is detected and corrected');
  ok(ev(new MotionNudge(), -1, 0, held, { noAcc: true }).join() === '1', 'gravity-only sensors work through the high-pass');
  // landscape (angle 90): the device's +x points up the screen, its +y points to the screen's left
  ok(MotionNudge.toScreen(1, 0, 90).y === 1 && MotionNudge.toScreen(0, 1, 90).x === -1, 'screen rotation maps device axes to screen axes');
  const land = { x: 6.9, y: 0, z: 6.9 }; // held in landscape: gravity along the device's x
  ok(ev(new MotionNudge(), 0, 1, land, { angle: 90 }).join() === '1', 'rotated 90 deg: a jolt toward the screen\'s left still knocks the ball right');
  const landInv = new MotionNudge();
  ok(ev(landInv, 0, -1, { x: -6.9, y: 0, z: -6.9 }, { angle: 90 }).join() === '1' && landInv.sign === -1, 'inverted axes are caught in landscape too'); }

{ // a shake outside play (menu, serve) followed by reset() never locks out the next jolt in play
  const m = new MotionNudge();
  feed(m, [...jolt(-1, 0)]); m.reset();
  ok(feed(m, [...jolt(1, 0), ...calm(0.5)]).join() === '-1', 'reset() after a shake outside play: the next jolt in play counts at once'); }

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
