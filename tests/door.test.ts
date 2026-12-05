/** BBS DOOR GAME (mini-playfield): getting in, scoring, the SYSOP jackpot, both ways out, and no dead spots. */
import RAPIER from '@dimforge/rapier2d-compat';
import { Table, type TableInput } from '../src/table';
import { DOOR, GAME, SKILL, WARP } from '../src/constants';
await RAPIER.init();
let fails = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };
const seed = (s: number) => { let a = s; Math.random = () => { a = (a * 16807) % 2147483647; return a / 2147483647; }; };
const idle: TableInput = { left: false, right: false, plunger: false };
const T = (t: Table) => t as any;
const mk = () => { const log: string[] = []; const t = new Table(RAPIER, (s) => log.push(s)); return { t, log }; };
const run = (t: Table, sec: number, input = idle) => { for (let i = 0; i < Math.round(sec * 60); i++) t.update(1 / 60, input); };
const put = (t: Table, x: number, y: number, vx = 0, vy = 0) => { const b = T(t).ball; b.setTranslation({ x, y }, true); b.setLinvel({ x: vx, y: vy }, true); };
const W = (x: number, y: number) => ({ x: DOOR.x0 + x, y: DOOR.y0 + y }); // local -> world
/** A table already in the door (the ball just dropped in). */
const inDoor = () => {
  seed(5);
  const { t, log } = mk();
  t.start(); T(t).launch(0.6); run(t, 1);
  T(t).doorLit = true; T(t).doorLitAt = -10;
  const mid = SKILL.laneX[1];
  put(t, mid + 3, SKILL.laneY + 1, -60, 0); run(t, 0.2);
  run(t, WARP.duration + 0.1);
  return { t, log };
};

console.log('# getting in');
{ seed(1);
  const { t } = mk(); t.start(); T(t).launch(0.6); run(t, 1);
  for (let i = 0; i < 3; i++) T(t).rollLane(i, SKILL.laneX[i]);
  ok(t.doorLit && t.stats.wwwSets === 1, 'completing the WWW lanes lights the DOOR');
  const mid = SKILL.laneX[1];
  put(t, mid + 3, SKILL.laneY + 1, -60, 0); run(t, 0.1);
  ok(!t.inDoor && t.phase === 'play', `the door waits ${DOOR.litGrace} s before it takes a ball (the WWW roll itself never drops in)`);
  run(t, DOOR.litGrace);
  put(t, mid + 3, SKILL.laneY + 1, -60, 0); run(t, 0.1);
  ok(t.phase === 'warp' && t.warpTarget === 2 && !t.doorLit && t.stats.doors === 1, 'rolling the middle W while lit dials into the door');
  run(t, WARP.duration + 0.1);
  const b = t.ballPos;
  ok(t.phase === 'play' && t.inDoor && t.doorT > DOOR.time - 0.5, 'after the transition: in the DOOR GAME, the clock running');
  ok(b.x > DOOR.x0 && b.x < DOOR.x0 + DOOR.w && b.y < DOOR.y0 + 40, `the ball drops in at the top of the mini table (${(b.x - DOOR.x0).toFixed(1)}, ${(b.y - DOOR.y0).toFixed(1)})`);
  ok(t.zoneMult === DOOR.mult && t.totalMult >= DOOR.mult, `points are worth x${DOOR.mult} in there`); }

{ seed(2);
  const { t } = mk(); t.start(); T(t).launch(0.6); run(t, 1);
  T(t).doorLit = true; T(t).doorLitAt = -10; T(t).addFeedBall(); T(t).multi = 'mb';
  put(t, SKILL.laneX[1] + 3, SKILL.laneY + 1, -60, 0); run(t, 0.1);
  ok(!t.inDoor && t.phase !== 'warp' && t.doorLit, 'no door during multiball (it stays lit for later)'); }

console.log('# inside');
{ const { t, log } = inDoor();
  // the mini flippers work: a ball on the raised left mini flipper is fired up the table
  const L = { left: true, right: false, plunger: false };
  const F = DOOR.flipper;
  put(t, DOOR.x0 + F.left.x + 6, DOOR.y0 + F.left.y - 4.5, 0, 20);
  for (let i = 0; i < 10; i++) t.update(1 / 120, idle);
  for (let i = 0; i < 12; i++) t.update(1 / 120, L);
  ok(t.ballVel.y < -40, `the mini flippers shoot the ball up (vy ${t.ballVel.y.toFixed(0)})`);
  // B-B-S
  const s0 = t.score;
  log.length = 0;
  DOOR.targets.forEach((g, i) => { put(t, DOOR.x0 + g.x, DOOR.y0 + g.y + 5, 0, -60); run(t, 0.25); if (!t.doorTargets[i]) T(t).doorKick(3 + i, T(t).balls[0], W(g.x, g.y), { x: 0, y: -60 }, 1); });
  ok(t.doorTargets.every(Boolean) && t.doorJackpotLit && t.score > s0, 'hitting B, B and S lights the SYSOP hole');
  const before = t.score, mult = t.totalMult, value = t.doorJackpotValue;
  put(t, DOOR.x0 + DOOR.hole.x, DOOR.y0 + DOOR.hole.y + 6, 0, -40); run(t, 0.3);
  ok(t.stats.miniJackpots === 1 && t.score - before >= value * mult, `the SYSOP jackpot pays ${value} x${mult}`);
  ok(!t.doorJackpotLit && t.doorTargets.every((x: boolean) => !x) && t.doorJackpotValue === DOOR.jackpot + DOOR.jackpotStep, 'then B-B-S resets and the next jackpot is worth more');
  ok(t.bank > 0, `points scored inside go to the bank (${t.bank})`); }

console.log('# getting out');
{ const { t } = inDoor();
  const balls = t.ballsLeft, bank = (T(t).bank = 4000), score = t.score;
  put(t, DOOR.x0 + 25, DOOR.y0 + 97, 0, 40); run(t, 0.3);
  ok(t.phase === 'warp' && t.warpTarget === 0, 'a drain dials back out');
  run(t, WARP.backDuration + 0.1);
  ok(t.phase === 'serve' && !t.inDoor && t.ballsLeft === balls, 'back on the main table at the plunger, ball NOT lost');
  ok(t.score - score === WARP.returnBonus + bank * WARP.bankShare, `the bank pays out like the warp return (+${t.score - score})`);
  ok(t.ballPos.x < 90 && t.zoneMult === 1, 'the ball is back on the main table at x1'); }

{ const { t } = inDoor();
  const balls = t.ballsLeft;
  const hold = { left: true, right: false, plunger: false };
  // cradle the ball on the left mini flipper: only the clock can end it
  const F = DOOR.flipper;
  run(t, 0.2, hold);
  put(t, DOOR.x0 + F.left.x + 5, DOOR.y0 + F.left.y - 5, 0, 0);
  run(t, DOOR.time + 0.5, hold);
  ok((t.phase === 'warp' && t.warpTarget === 0) || (t.phase === 'serve' && !t.inDoor), `the ${DOOR.time} s clock ends the door (phase ${t.phase})`);
  run(t, WARP.backDuration + 0.2);
  ok(t.phase === 'serve' && t.ballsLeft === balls, 'time up: back to the plunger, ball not lost'); }

{ const { t } = inDoor();
  const balls = t.ballsLeft;
  T(t).tilted = true; T(t).bank = 5000;
  const score = t.score;
  put(t, DOOR.x0 + 25, DOOR.y0 + 97, 0, 40); run(t, 0.3);
  ok(t.phase === 'drained' && t.ballsLeft === balls - 1 && t.score === score && !t.inDoor, 'a TILTED drain in the door loses the ball and the bank'); }

console.log('# geometry');
{ // dead-spot sweep: with ball search off, a ball dropped anywhere in the door never comes to rest
  const saved = GAME.ballSearchAfter; (GAME as any).ballSearchAfter = 1e9;
  const rests: string[] = [];
  const { t } = inDoor();
  for (let x = 3; x <= DOOR.w - 3; x += 4) for (let y = 8; y <= 80; y += 6) for (const vx of [-30, 30]) {
    const c = DOOR.arch;
    if (y < c.cy && Math.hypot(x - c.cx, y - c.cy) > c.r - 3) continue; // outside the arch
    T(t).phase = 'play'; T(t).inDoor = true; T(t).doorT = 99;
    put(t, DOOR.x0 + x, DOOR.y0 + y, vx, 15); run(t, 5);
    const p = t.ballPos;
    if (t.phase === 'play' && t.inDoor && p.y - DOOR.y0 < DOOR.drainY && Math.hypot(t.ballVel.x, t.ballVel.y) < 1) rests.push(`(${(p.x - DOOR.x0).toFixed(1)},${(p.y - DOOR.y0).toFixed(1)})`);
    if (t.phase !== 'play') { // it drained: put the table back in the door for the next drop
      run(t, WARP.backDuration + 0.2);
      T(t).doorLit = true; T(t).doorLitAt = -10; T(t).launch(0.6); run(t, 0.5);
      put(t, SKILL.laneX[1] + 3, SKILL.laneY + 1, -60, 0); run(t, 0.2); run(t, WARP.duration + 0.1);
    }
  }
  (GAME as any).ballSearchAfter = saved;
  ok(rests.length === 0, `no dead spots in the door ${rests.join(' ')}`); }

{ // soak: random flipping, clock off: the ball never leaves the island except down the drain, never sits still
  let escapes = 0, drains = 0, still = 0, maxStill = 0, searches = 0;
  for (const s of [3, 9, 27]) {
    const { t } = inDoor();
    seed(s);
    let flipL = false, flipR = false;
    const s0 = t.ballSearches;
    for (let i = 0; i < 60 * 40; i++) {
      if (Math.random() < 0.05) flipL = !flipL;
      if (Math.random() < 0.05) flipR = !flipR;
      T(t).doorT = 99;
      t.update(1 / 60, { left: flipL, right: flipR, plunger: false });
      if (!t.inDoor) {
        drains++;
        run(t, WARP.backDuration + 0.2);
        T(t).doorLit = true; T(t).doorLitAt = -10; T(t).launch(0.6); run(t, 0.5);
        put(t, SKILL.laneX[1] + 3, SKILL.laneY + 1, -60, 0); run(t, 0.2); run(t, WARP.duration + 0.1);
        continue;
      }
      const p = t.ballPos, lx = p.x - DOOR.x0, ly = p.y - DOOR.y0;
      if (lx < -1 || lx > DOOR.w + 1 || ly < -1) escapes++;
      still = Math.hypot(t.ballVel.x, t.ballVel.y) < 1.5 && !T(t).balls[0].cradling ? still + 1 : 0;
      maxStill = Math.max(maxStill, still);
    }
    searches += t.ballSearches - s0;
  }
  ok(escapes === 0, `the ball never leaves the mini table except down its drain (${drains} drains in 2 min of play)`);
  ok(maxStill < 60 * 2 && searches <= 2, `no stuck ball (longest still ${(maxStill / 60).toFixed(1)} s, ${searches} ball searches)`); }

console.log(fails ? `\n${fails} FAILED` : '\nALL PASS');
process.exit(fails ? 1 : 0);
