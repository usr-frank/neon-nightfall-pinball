/**
 * Tiny saved replays ("ghosts"): the rules are deterministic given the Table's seeded `rng`, the frame dt and the
 * inputs, so a whole game is its seed + a few bytes per frame (verified in tests/ghost.test.ts: the replayed game
 * scores exactly the same, even when the live Table had already played games in the same physics world).
 *
 * Per frame: dt as a uint16 in 1/10000 s (main.ts rounds the live dt the same way, `quantDt`) and the controls as a
 * uint16 (bits 0-2 left / right / hold-plunger, high byte = pull + 1, 0 = no drag; `Input` rounds the pull to
 * 1/254). Things that happen between frames (nudges, a spring change) are events keyed by the frame they precede.
 * A score checksum every `CHECK_EVERY` frames lets the player stop early if a ghost ever diverges (a different
 * physics build, say). DOM-free; the attract mode in main.ts plays one on a second Table.
 */
import type { Table, TableInput } from './table';

export const GHOST_VERSION = 2;
const CHECK_EVERY = 300;
/** ~15 minutes at 60 Hz: anything longer is not kept (localStorage budget ~300 KB). */
export const GHOST_MAX_FRAMES = 60 * 60 * 15;

/** Event codes: nudge dir -1 / 0 / +1 = 1 / 2 / 3, spring change = 4. */
export type GhostEvent = { frame: number; code: number };

export interface GhostData {
  v: number;
  seed: number;
  spring: number;
  score: number;
  player: { id: string; tag: string } | null;
  frames: number;
  /** base64 of Uint16Array(dt) + Uint16Array(input), little endian. */
  dt: string;
  inp: string;
  /** flat [frame, code, frame, code...] */
  ev: number[];
  /** flat [frame, score, ...] */
  chk: number[];
}

/** Mulberry32: the per-game rules RNG (seeded from the game's seed). */
export function seeded(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Round a frame dt to the 1/10000 s grid the ghost stores (call it on the live dt too). */
export const quantDt = (dt: number): number => Math.max(1, Math.min(65535, Math.round(dt * 1e4))) / 1e4;
/** Round a drag pull to the 1/254 grid the ghost stores (-1 stays -1). */
export const quantPull = (p: number): number => (p < 0 ? -1 : Math.round(Math.min(1, p) * 254) / 254);

const packInput = (i: TableInput): number => {
  const p = i.pull !== undefined && i.pull >= 0 ? Math.round(Math.min(1, i.pull) * 254) + 1 : 0;
  return (i.left ? 1 : 0) | (i.right ? 2 : 0) | (i.plunger ? 4 : 0) | (p << 8);
};
const unpackInput = (v: number, out: { left: boolean; right: boolean; plunger: boolean; pull: number }): void => {
  out.left = (v & 1) !== 0;
  out.right = (v & 2) !== 0;
  out.plunger = (v & 4) !== 0;
  const p = v >> 8;
  out.pull = p === 0 ? -1 : (p - 1) / 254;
};

function toB64(u16: Uint16Array): string {
  const b = new Uint8Array(u16.buffer, u16.byteOffset, u16.byteLength);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(s: string): Uint16Array {
  const bin = atob(s);
  const b = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
  return new Uint16Array(b.buffer, 0, b.length >> 1);
}

export class GhostRecorder {
  private dts: number[] = [];
  private inps: number[] = [];
  private ev: number[] = [];
  private chk: number[] = [];
  private seed = 0;
  private spring = 1;
  active = false;

  begin(seed: number, spring: number): void {
    this.seed = seed;
    this.spring = spring;
    this.dts.length = this.inps.length = this.ev.length = this.chk.length = 0;
    this.active = true;
  }

  /** An event that happens before the next recorded frame. */
  event(code: number): void {
    if (this.active) { this.ev.push(this.dts.length, code); }
  }

  /** Call right after `table.update(dt, input)` with the same (quantised) dt and input. */
  frame(dt: number, input: TableInput, score: number): void {
    if (!this.active) return;
    if (this.dts.length >= GHOST_MAX_FRAMES) { this.active = false; return; }
    this.dts.push(Math.round(dt * 1e4));
    this.inps.push(packInput(input));
    if (this.dts.length % CHECK_EVERY === 0) this.chk.push(this.dts.length, score);
  }

  /** The finished game, or null when nothing (or too much) was recorded. */
  finish(score: number, player: { id: string; tag: string } | null): GhostData | null {
    const ok = this.active && this.dts.length > 60;
    this.active = false;
    if (!ok) return null;
    return {
      v: GHOST_VERSION, seed: this.seed, spring: this.spring, score, player, frames: this.dts.length,
      dt: toB64(Uint16Array.from(this.dts)), inp: toB64(Uint16Array.from(this.inps)), ev: [...this.ev], chk: [...this.chk],
    };
  }
}

/** Parse a stored ghost; null when it is missing, from another version or malformed. */
export function parseGhost(json: string | null): GhostData | null {
  if (!json) return null;
  try {
    const g = JSON.parse(json) as GhostData;
    if (g?.v !== GHOST_VERSION || typeof g.seed !== 'number' || typeof g.dt !== 'string' || typeof g.inp !== 'string') return null;
    if (!Array.isArray(g.ev) || !Array.isArray(g.chk) || !(g.frames > 0)) return null;
    return g;
  } catch {
    return null;
  }
}

/** Plays a ghost on its own Table, one recorded frame per `step()`. */
export class GhostPlayer {
  private dts: Uint16Array;
  private inps: Uint16Array;
  private i = 0;
  private e = 0;
  private c = 0;
  readonly input = { left: false, right: false, plunger: false, pull: -1 };
  /** True once the replay no longer matches its checksums (it stops there). */
  diverged = false;

  constructor(readonly data: GhostData, readonly table: Table) {
    this.dts = fromB64(data.dt);
    this.inps = fromB64(data.inp);
    table.rng = seeded(data.seed);
    table.spring = data.spring;
    table.start();
  }

  get frame(): number { return this.i; }
  /** dt of the next recorded frame (0 at the end): the attract mode steps in real time. */
  get nextDt(): number { return this.done ? 0 : this.dts[this.i] / 1e4; }
  get done(): boolean { return this.diverged || this.i >= this.data.frames || this.i >= this.dts.length; }
  get progress(): number { return this.data.frames ? this.i / this.data.frames : 1; }

  /** Advance one recorded frame. Returns that frame's dt, or 0 when the ghost has ended. */
  step(): number {
    if (this.done) return 0;
    const ev = this.data.ev;
    while (this.e < ev.length && ev[this.e] <= this.i) {
      const code = ev[this.e + 1];
      if (code >= 1 && code <= 3) this.table.nudge(code - 2);
      else if (code === 4) this.table.cycleSpring();
      this.e += 2;
    }
    unpackInput(this.inps[this.i], this.input);
    const dt = this.dts[this.i] / 1e4;
    this.table.update(dt, this.input);
    this.i++;
    const chk = this.data.chk;
    while (this.c < chk.length && chk[this.c] <= this.i) {
      if (chk[this.c] === this.i && chk[this.c + 1] !== this.table.score) this.diverged = true;
      this.c += 2;
    }
    return dt;
  }
}

/**
 * The demo player for an empty hall of fame: flips when a ball is low on its side, plunges with a seeded hold. Fills
 * `input` for the next frame of `table`. Deterministic for a given seed.
 */
export class DemoBot {
  readonly input = { left: false, right: false, plunger: false, pull: -1 };
  private rnd: () => number;
  private hold = 0;
  private holdFor = 27;
  private hl = 0;
  private hr = 0;

  constructor(seed: number) {
    this.rnd = seeded(seed ^ 0x5eed);
  }

  next(table: Table, dt: number): TableInput {
    const inp = this.input;
    let low: { x: number; y: number } | null = null;
    for (const b of table.balls) if (b.y > 128 && b.x < 80 && (!low || b.y > low.y)) low = b;
    if (low && low.y > 136) { if (low.x < 40) this.hl = 0.16; else this.hr = 0.16; }
    this.hl -= dt; this.hr -= dt;
    inp.left = this.hl > 0; inp.right = this.hr > 0;
    if (table.phase === 'serve') { // hold for a seeded number of frames, let go, wait, repeat
      this.hold++;
      inp.plunger = this.hold <= this.holdFor;
      if (this.hold > this.holdFor + 20) { this.hold = 0; this.holdFor = 20 + Math.floor(this.rnd() * 34); }
    } else { inp.plunger = false; this.hold = 0; }
    return inp;
  }
}

/** A recorded demo game (tests; the attract mode runs the bot live instead of pre-recording). */
export function demoGhost(table: Table, seed: number, seconds = 150): GhostData | null {
  const rec = new GhostRecorder();
  const bot = new DemoBot(seed);
  table.rng = seeded(seed);
  table.spring = 1;
  rec.begin(seed, 1);
  table.start();
  const n = Math.round(seconds * 60), dt = quantDt(1 / 60);
  for (let f = 0; f < n && table.phase !== 'over'; f++) {
    const inp = bot.next(table, dt);
    table.update(dt, inp);
    rec.frame(dt, inp, table.score);
  }
  return rec.finish(table.score, null);
}
