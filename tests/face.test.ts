/** The reactive status face (src/face.ts) and its pixel painter (src/faceArt.ts). */
import RAPIER from '@dimforge/rapier2d-compat';
import { FaceDirector, FACE, type FaceExpr, type FaceInput } from '../src/face';
import { FACE_H, FACE_W, faceKey, paintFace } from '../src/faceArt';
import { Table } from '../src/table';
import { SnapshotBuilder } from '../src/render/snapshot';
import { CHARACTERS, profile } from '../src/characters';
import { GAME } from '../src/constants';
await RAPIER.init();
let fails = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };

const P = { id: 'marco', color: '#19f0ff' };
let ms = 0;
const base = (o: Partial<FaceInput> = {}): FaceInput => ({
  timeMs: ms, phase: 'play', player: P, balls: [{ x: 40, y: 60, vy: 0, held: 0 }], ballsLeft: GAME.balls,
  tilted: false, tiltWarning: false, tiltLevel: 0, overclock: false, mode: 'none', ballSave: false, events: [], ...o,
});
/** Run the director for `sec` seconds at 60 Hz with input `o`; returns the last face. */
const run = (d: FaceDirector, sec: number, o: Partial<FaceInput> = {}) => {
  let f = d.update(base(o));
  for (let i = 0; i < Math.round(sec * 60); i++) { ms += 1000 / 60; f = d.update(base(o)); }
  return f;
};

console.log('# director');
// it must never use Math.random (the rules do; a call here would change the game)
const realRandom = Math.random;
Math.random = () => { throw new Error('Math.random called'); };
try {
  { const d = new FaceDirector();
    ok(d.update(base({ player: null })) === null, 'no player: no face');
    ok(d.update(base({ phase: 'menu' })) === null, 'menu: no face');
    const f = run(d, 0.5);
    ok(!!f && f.char === 'marco' && f.color === '#19f0ff' && f.hurt === 0, 'a face for the player, unhurt on ball 1');
    ok(['idle', 'blink'].includes(f!.expr), `idle at rest (${f!.expr})`); }

  { const d = new FaceDirector();
    ok(run(d, 0.4, { phase: 'serve', balls: [{ x: 85, y: 150, vy: 0, held: 0 }] })!.look === 1, 'serving: eyes on the plunger lane (right)');
    ok(run(d, 0.4, { balls: [{ x: 10, y: 100, vy: 0, held: 0 }] })!.look === -1, 'ball on the left: looks left');
    ok(run(d, 0.4, { balls: [{ x: 70, y: 100, vy: 0, held: 0 }] })!.look === 1, 'ball on the right: looks right');
    ok(run(d, 0.4, { balls: [{ x: 40, y: 100, vy: 0, held: 0 }] })!.look === 0, 'ball in the middle: looks ahead');
    run(d, 0.4, { balls: [{ x: 10, y: 100, vy: 0, held: 0 }] });
    const f = run(d, 0.4, { balls: [{ x: FACE.lookBand[0] + 1, y: 100, vy: 0, held: 0 }] });
    ok(f!.look === -1, 'hysteresis: just inside the band edge keeps the old direction');
    const g = run(d, 0.4, { balls: [{ x: 10, y: 40, vy: 0, held: 0 }, { x: 70, y: 130, vy: 0, held: 0 }] });
    ok(g!.look === 1, 'multiball: watches the lowest ball'); }

  { const d = new FaceDirector();
    run(d, 0.5);
    const f = run(d, 0.05, { ballsLeft: GAME.balls - 1, phase: 'drained' });
    ok(f!.expr === 'ouch' && f!.hurt === 1 && f!.look === 0, 'drain: OUCH, and one level more battered');
    ok(['idle', 'blink'].includes(run(d, FACE.ouch.dur + 0.2, { ballsLeft: GAME.balls - 1, phase: 'serve' })!.expr), 'the pain passes');
    ok(run(d, FACE.ouch.dur + 0.2, { ballsLeft: 1 })!.hurt === 2, 'last ball: hurt 2');
    const h = run(d, 0.05, { ballsLeft: 2 });
    ok(h!.expr === 'grin' && h!.hurt === 1, 'extra ball: grin, and it heals a level');
    const o = run(d, 0.05, { ballsLeft: 0, phase: 'over' });
    ok(o!.expr === 'dead' && o!.hurt === 3 && o!.look === 0, 'game over: DEAD');
    const n = run(d, 0.05, { ballsLeft: GAME.balls, phase: 'serve' });
    ok(n!.expr !== 'grin' && n!.hurt === 0, 'a new game resets the face (no "extra ball" grin for the fresh balls)'); }

  { const d = new FaceDirector();
    run(d, 0.3);
    ok(run(d, 0.02, { events: [{ kind: 'jackpot' }] })!.expr === 'grin', 'jackpot: GRIN');
    ok(run(d, FACE.grin.dur + 0.1)!.expr !== 'grin', 'the grin wears off');
    ok(run(d, 0.02, { events: [{ kind: 'bumper' }] })!.expr !== 'grin', 'a plain bumper hit is no reason to grin');
    ok(run(d, 0.02, { mode: 'mb' })!.expr === 'grin', 'multiball starts: GRIN');
    run(d, 2.2, { mode: 'mb' });
    ok(run(d, 0.1, { mode: 'root' })!.expr === 'god', 'ROOT ACCESS: GOD eyes');
    ok(run(d, 0.1, { overclock: true })!.expr === 'rampage', 'overclock: RAMPAGE');
    // a higher-priority reaction is not cut short by a lower one
    run(d, 0.02, { ballsLeft: GAME.balls - 1 });
    ok(run(d, 0.1, { ballsLeft: GAME.balls - 1, events: [{ kind: 'skill' }] })!.expr === 'ouch', 'a grin does not interrupt the OUCH'); }

  { const d = new FaceDirector();
    run(d, 0.3);
    ok(run(d, 0.02, { tiltLevel: 0.4 })!.expr === 'rampage', 'nudge: gritted teeth');
    ok(run(d, 0.02, { tiltLevel: 0.75, tiltWarning: true })!.expr === 'worry', 'tilt warning: WORRY');
    ok(run(d, 0.02, { tiltLevel: 1, tilted: true })!.expr === 'ouch', 'TILT: OUCH...');
    ok(run(d, FACE.ouch.dur + 0.1, { tiltLevel: 1, tilted: true })!.expr === 'worry', '... then WORRY while tilted'); }

  { const d = new FaceDirector();
    run(d, 0.3);
    const f = run(d, 0.05, { balls: [{ x: 40, y: FACE.dangerY + 6, vy: 90, held: 0 }] });
    ok(f!.expr === 'worry', 'ball falling toward the drain: WORRY');
    run(d, 0.6);
    ok(run(d, 0.05, { ballSave: true, balls: [{ x: 40, y: FACE.dangerY + 6, vy: 90, held: 0 }] })!.expr !== 'worry', 'not while the ball save is on'); }

  { const a = new FaceDirector(), b = new FaceDirector();
    const sa: FaceExpr[] = [], sb: FaceExpr[] = [];
    const t0 = ms;
    for (let i = 0; i < 1200; i++) { ms = t0 + i * 1000 / 60; sa.push(a.update(base())!.expr); }
    for (let i = 0; i < 1200; i++) { ms = t0 + i * 1000 / 60; sb.push(b.update(base())!.expr); }
    const blinks = sa.filter((e) => e === 'blink').length;
    ok(blinks > 0 && blinks < 60 && sa.join() === sb.join(), `idle blinks now and then, deterministically (${blinks} blink frames in 20 s)`); }
} finally { Math.random = realRandom; }
ok(true, 'the director never called Math.random');

console.log('# painter');
{ const exprs: FaceExpr[] = ['idle', 'blink', 'grin', 'ouch', 'rampage', 'worry', 'god', 'dead'];
  const seen = new Set<string>();
  let allOk = true, corners = true;
  for (const c of CHARACTERS) for (const e of exprs) for (const look of [-1, 0, 1] as const) for (const hurt of [0, 1, 2, 3]) {
    const buf = new Uint8ClampedArray(FACE_W * FACE_H * 4);
    paintFace(buf, { char: c.id, color: c.color, expr: e, look, hurt });
    let opaque = 0;
    for (let i = 3; i < buf.length; i += 4) if (buf[i]) opaque++;
    if (opaque < FACE_W * FACE_H * 0.4) allOk = false;
    if (buf[3] || buf[(FACE_W - 1) * 4 + 3]) corners = false;
    seen.add(Buffer.from(buf).toString('base64'));
  }
  ok(allOk, 'every character x expression x look x hurt paints a full face');
  ok(corners, 'transparent outside the silhouette (top corners)');
  ok(seen.size >= CHARACTERS.length * exprs.length * 3 * 3, `the states look different (${seen.size} distinct images)`);
  const a = new Uint8ClampedArray(FACE_W * FACE_H * 4), b = new Uint8ClampedArray(FACE_W * FACE_H * 4);
  paintFace(a, { char: 'nobody', color: '#ffffff', expr: 'idle', look: 0, hurt: 0 });
  paintFace(b, { char: 'nobody', color: '#ffffff', expr: 'idle', look: 0, hurt: 0 });
  ok(a.some((v) => v > 0) && a.every((v, i) => v === b[i]), 'unknown character: default style, deterministic');
  ok(faceKey(null) === '' && faceKey({ char: 'x', color: '#fff', expr: 'idle', look: 0, hurt: 0 }) !== faceKey({ char: 'x', color: '#fff', expr: 'idle', look: 1, hurt: 0 }), 'faceKey changes with the state'); }

console.log('# in the snapshot');
{ const t = new Table(RAPIER, () => {}); const sb = new SnapshotBuilder(t);
  t.start(); (t as any).launch(0.6);
  for (let i = 0; i < 60; i++) t.update(1 / 60, { left: false, right: false, plunger: false });
  ok(sb.build(t, { left: false, right: false, plunger: false }).face === null, 'no player selected: face is null');
  t.player = profile(CHARACTERS[1], 'CSM');
  const s = sb.build(t, { left: false, right: false, plunger: false });
  ok(!!s.face && s.face.char === CHARACTERS[1].id && s.face.color === CHARACTERS[1].color, 'the selected character\'s face is in the snapshot'); }

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
