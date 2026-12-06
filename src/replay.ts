/**
 * Instant replay: the game's best moments, played back after GAME OVER. DOM-free (tested in Node).
 *
 * Recording works on `RenderSnapshot`s, not on physics. Every snapshot is a fresh object (the builder never reuses
 * one), so recording keeps references to them: no deep copies, and nothing is ever re-simulated. The recorder:
 *   - keeps the last `REPLAY.pre` s of frames in a ring (at most `REPLAY.fps` per second; on a 120 Hz screen the
 *     skipped frames' hit events and sounds are carried into the next recorded frame, so nothing is lost);
 *   - spots a highlight when one of the per-game `stats` counters goes up (super jackpot, ROOT ACCESS, multiball,
 *     extra ball, jackpots, skill shot, warp, lock, breach, overclock, WWW, a chain of 4+);
 *   - turns it into a clip from `pre` s before to `post` s after (a second highlight inside a clip extends and
 *     upgrades it, up to `maxLen` s), and keeps only the best `keep` clips (by weight, then points).
 * The player (`ReplayPlayer`) plays the clips in game order: interpolated between recorded frames, slowed down
 * around the moment itself, with the recorded sounds, a fade between clips and a `replay` overlay on each frame.
 *
 * Only the snapshot-only renderer (PixiJS) can show a replay; the Canvas fallback reads the live Table instead.
 */
import type { BallSnapshot, HitEvent, RenderSnapshot } from './render/types';

export const REPLAY = {
  /** Recorded frames per second (at most). */
  fps: 60,
  /** Seconds kept before a moment, and after it. */
  pre: 3.2,
  post: 1.6,
  /** Longest clip (a run of highlights merges into one). */
  maxLen: 8,
  /** Clips kept per game. */
  keep: 3,
  /** Slow motion around the moment: speed, from `slowPre` s before to `slowPost` s after, eased over `ease` s. */
  slow: 0.35,
  slowPre: 0.8,
  slowPost: 0.45,
  ease: 0.25,
  /** Fade to black between clips (s, real time). */
  fade: 0.3,
  /** A skip tap is ignored this long into a clip (s, real time). */
  skipGuard: 0.6,
};

export interface SfxCall { readonly s: string; readonly n?: number }

/** One recorded frame: the snapshot (balls without their trail arrays), when it was, and the sounds it played. */
export interface ReplayFrame { readonly snap: RenderSnapshot; readonly t: number; readonly sfx: readonly SfxCall[] }

export interface Moment {
  readonly title: string;
  readonly weight: number;
  /** Points scored from 1 s before the moment to the end of the clip. */
  readonly points: number;
  /** Recorder time of the moment (the biggest highlight in the clip): slow motion centres on it. */
  readonly at: number;
  readonly frames: readonly ReplayFrame[];
}

/** The stat counters that make a highlight, best first. */
export const HIGHLIGHTS: readonly { key: string; title: string; weight: number }[] = [
  { key: 'supers', title: 'SUPER JACKPOT', weight: 10 },
  { key: 'roots', title: 'ROOT ACCESS', weight: 9 },
  { key: 'multiballs', title: 'MULTIBALL', weight: 8 },
  { key: 'replays', title: 'EXTRA BALL', weight: 7 },
  { key: 'mbJackpots', title: 'JACKPOT', weight: 7 },
  { key: 'miniJackpots', title: 'SYSOP JACKPOT', weight: 7 },
  { key: 'cacheJackpots', title: 'CACHE JACKPOT', weight: 6 },
  { key: 'skills', title: 'SKILL SHOT', weight: 6 },
  { key: 'duals', title: 'DUAL LINK', weight: 6 },
  { key: 'warps', title: 'NET-WARP', weight: 5 },
  { key: 'doors', title: 'BBS DOOR GAME', weight: 5 },
  { key: 'locks', title: 'BALL LOCKED', weight: 4 },
  { key: 'breaches', title: 'CORE BREACHED', weight: 4 },
  { key: 'overclocks', title: 'DIAL-UP OVERCLOCK', weight: 3 },
  { key: 'wwwSets', title: 'WWW BONUS', weight: 2 },
];

const NO_TRAIL: BallSnapshot['trail'] = Object.freeze([]) as BallSnapshot['trail'];
const NO_EVENTS: readonly HitEvent[] = Object.freeze([]) as readonly HitEvent[];

interface Open { title: string; weight: number; at: number; end: number; start: number; frames: ReplayFrame[] }

export class ReplayRecorder {
  private ring: ReplayFrame[] = [];
  private t = 0;
  private acc = 1; // record the very first frame
  private pendingEvents: HitEvent[] = [];
  private pendingSfx: SfxCall[] = [];
  private open: Open | null = null;
  private done: Moment[] = [];
  private prev: Record<string, number> | null = null;

  /** Forget the last game (call on start). */
  reset(): void {
    this.ring = [];
    this.t = 0;
    this.acc = 1;
    this.pendingEvents = [];
    this.pendingSfx = [];
    this.open = null;
    this.done = [];
    this.prev = null;
  }

  /** A sound effect played this frame (recorded with the next frame). */
  sfx(s: string, n?: number): void {
    if (this.pendingSfx.length < 64) this.pendingSfx.push(n === undefined ? { s } : { s, n });
  }

  /** Frames currently held (ring + clips), for tests and memory checks. */
  get frameCount(): number {
    const held = new Set<ReplayFrame>(this.ring);
    for (const m of this.done) for (const f of m.frames) held.add(f);
    if (this.open) for (const f of this.open.frames) held.add(f);
    return held.size;
  }

  /**
   * Record one live frame. `stats` are the game's counters (Table.stats), compared with the previous frame to spot
   * highlights. Call only while a game runs and is not paused.
   */
  record(snap: RenderSnapshot, dt: number, stats: Readonly<Record<string, number>>): void {
    if (!(dt > 0)) return;
    this.t += dt;
    this.acc += dt;
    for (const e of snap.feedback.recentHitEvents) this.pendingEvents.push(e);

    // highlights: any counter that went up since the last frame
    let hit: { title: string; weight: number } | null = null;
    if (this.prev) {
      for (const h of HIGHLIGHTS) {
        if ((stats[h.key] ?? 0) > (this.prev[h.key] ?? 0) && (!hit || h.weight > hit.weight)) hit = h;
      }
      const chain = stats.maxChain ?? 0;
      if (chain >= 4 && chain > (this.prev.maxChain ?? 0)) {
        const w = 3 + (chain - 4) * 0.5;
        if (!hit || w > hit.weight) hit = { title: `CHAIN X${chain}`, weight: w };
      }
    }
    this.prev = { ...stats };

    const step = 1 / REPLAY.fps;
    if (this.acc >= step - 0.0005) {
      this.acc = Math.min(this.acc - step, step);
      if (this.acc < 0) this.acc = 0;
      const f: ReplayFrame = { snap: this.slim(snap), t: this.t, sfx: this.pendingSfx };
      this.pendingSfx = [];
      this.pendingEvents = [];
      this.ring.push(f);
      while (this.ring.length && this.ring[0].t < this.t - REPLAY.pre - 0.25) this.ring.shift();
      if (this.open) this.open.frames.push(f);
    }

    if (hit) {
      const o = this.open;
      if (o && this.t <= o.end) { // inside a running clip: upgrade it and keep rolling
        if (hit.weight > o.weight) { o.title = hit.title; o.at = this.t; } // slow motion follows the bigger moment
        o.weight = Math.max(o.weight, hit.weight) + 0.5;
        o.end = Math.min(o.start + REPLAY.maxLen, this.t + REPLAY.post);
      } else {
        if (o) this.close();
        const frames = this.ring.filter((fr) => fr.t >= this.t - REPLAY.pre);
        this.open = { title: hit.title, weight: hit.weight, at: this.t, end: this.t + REPLAY.post, start: frames[0]?.t ?? this.t, frames };
      }
    }
    if (this.open && this.t > this.open.end) this.close();
  }

  /** Close the clip being recorded (call at game over). */
  finish(): void {
    if (this.open) this.close();
  }

  /** The kept clips in game order. */
  get moments(): Moment[] {
    return [...this.done].sort((a, b) => a.at - b.at);
  }

  private close(): void {
    const o = this.open!;
    this.open = null;
    if (o.frames.length < 2) return;
    const scoreAt = (t: number): number => {
      let s = o.frames[0].snap.feedback.score;
      for (const f of o.frames) { if (f.t > t) break; s = f.snap.feedback.score; }
      return s;
    };
    const points = Math.max(0, o.frames[o.frames.length - 1].snap.feedback.score - scoreAt(o.at - 1));
    this.done.push({ title: o.title, weight: o.weight, points, at: o.at, frames: o.frames });
    if (this.done.length > REPLAY.keep) {
      let worst = 0;
      this.done.forEach((m, i) => {
        const w = this.done[worst];
        if (m.weight < w.weight || (m.weight === w.weight && m.points < w.points)) worst = i;
      });
      this.done.splice(worst, 1);
    }
  }

  /** The snapshot as stored: same object graph, minus the balls' trail arrays, plus any events of skipped frames. */
  private slim(s: RenderSnapshot): RenderSnapshot {
    const own = s.feedback.recentHitEvents;
    const events = this.pendingEvents.length === own.length ? own : this.pendingEvents;
    return {
      ...s,
      hint: '',
      balls: s.balls.map((b) => (b.trail.length ? { ...b, trail: NO_TRAIL } : b)),
      feedback: events === own ? s.feedback : { ...s.feedback, recentHitEvents: events },
    };
  }
}

const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
const smooth = (x: number): number => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/** Plays a list of clips: `step(dt)` returns the frame to draw (with its `replay` overlay) and the sounds to play. */
export class ReplayPlayer {
  private clip = 0;
  private cur = 0; // recorder time inside the clip
  private shown = -1; // last frame index whose events / sounds went out
  private real = 0; // real seconds into the clip
  private ending = -1; // real seconds left of the fade-out after a skip

  constructor(readonly clips: readonly Moment[]) {
    this.begin(0);
  }

  get done(): boolean {
    return this.clip >= this.clips.length;
  }

  /**
   * Jump to the next clip (with a quick fade). Ignored in the first `skipGuard` s of a clip, so thumbs still
   * mashing the flippers when the game ends don't skip straight through the reel.
   */
  skip(): void {
    if (!this.done && this.ending < 0 && this.real >= REPLAY.skipGuard) this.ending = REPLAY.fade * 0.6;
  }

  /** Stop at once. */
  stop(): void {
    this.clip = this.clips.length;
  }

  private begin(i: number): void {
    this.clip = i;
    this.ending = -1;
    this.real = 0;
    this.shown = -1;
    const m = this.clips[i];
    if (m) this.cur = m.frames[0].t;
  }

  /** Playback speed at recorder time `t` of clip `m`: slow around the moment, eased in and out. */
  static speedAt(m: Moment, t: number): number {
    const a = m.at - REPLAY.slowPre, b = m.at + REPLAY.slowPost, e = REPLAY.ease;
    const w = Math.min(smooth((t - (a - e)) / e), smooth(((b + e) - t) / e));
    return 1 - (1 - REPLAY.slow) * w;
  }

  step(dt: number): { snap: RenderSnapshot; sfx: SfxCall[] } | null {
    if (this.done) return null;
    let m = this.clips[this.clip];
    const events: HitEvent[] = [];
    const sfx: SfxCall[] = [];
    // events and sounds of every frame passed since the last step (each goes out once)
    const flush = (to: number): void => {
      for (let i = this.shown + 1; i <= to; i++) {
        for (const e of m.frames[i].snap.feedback.recentHitEvents) events.push(e);
        for (const c of m.frames[i].sfx) sfx.push(c);
      }
      this.shown = Math.max(this.shown, to);
    };
    if (this.ending >= 0) { // skipped: the rest of this clip is dropped
      this.ending -= dt;
      if (this.ending < 0) {
        this.begin(this.clip + 1);
        if (this.done) return null;
        m = this.clips[this.clip];
      }
    } else {
      this.cur += dt * ReplayPlayer.speedAt(m, this.cur);
      this.real += dt;
      const end = m.frames[m.frames.length - 1].t;
      if (this.cur >= end) { // played to the end: its last frames still sound
        flush(m.frames.length - 1);
        if (this.clip + 1 >= this.clips.length) { // the last clip: show its final frame once more, then stop
          this.cur = end;
          this.clip = this.clips.length;
          return { snap: this.frame(m, m.frames.length - 1, 0, events, 1), sfx };
        }
        this.begin(this.clip + 1);
        m = this.clips[this.clip];
      }
    }
    const fr = m.frames;
    let k = this.shown < 0 ? 0 : this.shown;
    while (k + 1 < fr.length && fr[k + 1].t <= this.cur) k++;
    const a = fr[k], b = fr[Math.min(k + 1, fr.length - 1)];
    const u = b.t > a.t ? Math.max(0, Math.min(1, (this.cur - a.t) / (b.t - a.t))) : 0;
    flush(k);
    const last = fr[fr.length - 1].t;
    const fadeIn = 1 - smooth(this.real / REPLAY.fade);
    const fadeOut = this.ending >= 0 ? 1 - this.ending / (REPLAY.fade * 0.6) : smooth((this.cur - (last - REPLAY.fade * 0.5)) / (REPLAY.fade * 0.5));
    return { snap: this.frame(m, k, u, events, Math.max(0, Math.min(1, Math.max(fadeIn, fadeOut)))), sfx };
  }

  /** The snapshot to draw: frame k of clip m, balls / flippers / clock eased u of the way to frame k + 1. */
  private frame(m: Moment, k: number, u: number, events: HitEvent[], fade: number): RenderSnapshot {
    const fr = m.frames, a = fr[k], b = fr[Math.min(k + 1, fr.length - 1)];
    const first = fr[0].t, last = fr[fr.length - 1].t;
    const s = a.snap, n = b.snap;
    const balls = s.balls.map((ball) => {
      const nb = n.balls.find((x) => x.id === ball.id);
      if (!nb || Math.hypot(nb.x - ball.x, nb.y - ball.y) > 8) return ball; // gone, or a teleport (spawn / feed)
      return { ...ball, x: lerp(ball.x, nb.x, u), y: lerp(ball.y, nb.y, u) };
    });
    const flippers = s.flippers.map((f, i) => ({ ...f, angle: lerp(f.angle, n.flippers[i].angle, u) })) as unknown as RenderSnapshot['flippers'];
    return {
      ...s,
      timeMs: lerp(s.timeMs, n.timeMs, u),
      paused: false,
      balls,
      flippers,
      feedback: { ...s.feedback, recentHitEvents: events.length ? events : NO_EVENTS },
      replay: {
        title: m.title,
        points: m.points,
        index: Math.min(this.clip, this.clips.length - 1),
        count: this.clips.length,
        progress: Math.max(0, Math.min(1, (lerp(a.t, b.t, u) - first) / Math.max(0.001, last - first))),
        speed: ReplayPlayer.speedAt(m, lerp(a.t, b.t, u)),
        fade,
      },
    };
  }
}
