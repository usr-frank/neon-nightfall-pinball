/** Background music (src/music.ts) with a fake AudioContext: tracks, sample-locked layers, loop window, prefetch /
 * release, ducking, the setting, and a too-short decode. */
import { MUSIC, MusicPlayer, type MusicState } from '../src/music';
let fails = 0;
const ok = (c: boolean, msg: string) => { console.log((c ? 'PASS ' : 'FAIL ') + msg); if (!c) fails++; };

// ---------------------------------------------------------------- a minimal fake Web Audio graph
class Param {
  value: number; target: number;
  constructor(v: number) { this.value = v; this.target = v; }
  setValueAtTime(v: number) { this.value = v; this.target = v; return this; }
  exponentialRampToValueAtTime(v: number) { this.target = v; return this; }
  linearRampToValueAtTime(v: number) { this.target = v; return this; }
  setTargetAtTime(v: number) { this.target = v; return this; }
  cancelScheduledValues() { return this; }
}
class Node { connect(n: any) { return n; } disconnect() { /* */ } }
class Gain extends Node { gain = new Param(1); }
class Filter extends Node { type = 'lowpass'; frequency = new Param(350); Q = new Param(1); }
class Source extends Node {
  buffer: any = null; loop = false; loopStart = 0; loopEnd = 0; started: [number, number] | null = null; stopped = -1;
  onended: (() => void) | null = null;
  start(when: number, off: number) { this.started = [when, off]; }
  stop(t: number) { this.stopped = t; }
}
let durations: Record<number, number> = {};
class Ctx {
  currentTime = 1; state = 'running'; sources: Source[] = [];
  createGain() { return new Gain(); }
  createBiquadFilter() { return new Filter(); }
  createBufferSource() { const s = new Source(); this.sources.push(s); return s; }
  decodeAudioData(ab: ArrayBuffer, res: (b: any) => void) { res({ duration: durations[ab.byteLength] ?? 70 }); }
}
let fetches: string[] = [];
const sizes: Record<string, number> = { attract: 101, 'table-base': 102, 'table-zoo': 103, zone: 104 };
(globalThis as any).fetch = (url: string) => {
  fetches.push(url);
  const name = url.replace('./music/', '').replace('.m4a', '');
  return Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(sizes[name])) });
};
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };

const st = (o: Partial<MusicState> = {}): MusicState => ({ track: null, layer: false, muffled: false, paused: false, prefetch: null, ...o });
/** Run `n` frames of `dt` with state `s`, letting fetch / decode promises settle between frames. */
async function run(m: MusicPlayer, s: MusicState, n = 6, dt = 1 / 60) {
  for (let i = 0; i < n; i++) { m.update(s, dt); await flush(); }
}
const live = (m: any) => m.voices.filter((v: any) => !v.dying);

// ---------------------------------------------------------------- tests
{
  const ctx = new Ctx(); const m = new MusicPlayer(); const out = new Gain();
  m.attach(ctx as any, out as any);
  await run(m, st({ track: 'attract' }));
  const v = live(m);
  ok(v.length === 1 && v[0].track === 'attract', 'attract: fetched, decoded and started');
  const s0 = v[0].srcs[0] as Source;
  ok(s0.loop && Math.abs(s0.loopStart - 0.1) < 1e-9 && Math.abs(s0.loopEnd - (0.1 + 3005218 / 48000)) < 1e-9 && s0.started![1] === 0.1,
    'loops [0.1, 0.1 + loop length] (inside the periodic guard) and starts at 0.1');
  ok(Math.abs((m as any).bus.gain.target - MUSIC.level) < 1e-6, `music bus at MUSIC.level ${MUSIC.level}`);

  // the player picks a character: the table loop decodes ahead, attract keeps playing
  await run(m, st({ track: 'attract', prefetch: 'table' }));
  ok(m.isReady('table') && live(m)[0].track === 'attract', 'prefetch decodes the table loop without starting it');

  // the game starts: crossfade to the table, both layers sample-locked, attract released
  const before = fetches.length;
  await run(m, st({ track: 'table' }));
  const tv = live(m);
  ok(tv.length === 1 && tv[0].track === 'table' && tv[0].srcs.length === 2, 'game: the table loop plays (base + intensity layer)');
  const [a, b] = tv[0].srcs as Source[];
  ok(a.started![0] === b.started![0] && a.started![1] === b.started![1] && a.loopEnd === b.loopEnd, 'both layers start at the same time and offset (sample-locked)');
  ok(tv[0].layer.gain.value === 0, 'the intensity layer starts silent');
  const old = (m as any).voices.find((x: any) => x.track === 'attract');
  ok(old && old.dying && (old.srcs[0] as Source).stopped > 0, 'the attract loop fades out and is stopped');
  ok(!m.isReady('attract'), 'attract decoded audio released while it is not needed');
  ok(fetches.length === before, 'no new download for a prefetched track');

  // multiball: the layer fades in, and out again
  await run(m, st({ track: 'table', layer: true }), 2);
  ok(tv[0].layer.gain.target === 1, 'multiball: the intensity layer fades in');
  await run(m, st({ track: 'table', layer: false }), 2);
  ok(tv[0].layer.gain.target === 0, 'multiball over: the layer fades out');

  // BBS door + pause filters
  await run(m, st({ track: 'table', muffled: true }), 1);
  ok((m as any).filter.frequency.target === MUSIC.muffled, 'BBS door: low-passed');
  await run(m, st({ track: 'table', paused: true }), 1);
  ok((m as any).filter.frequency.target === MUSIC.pausedCut && Math.abs((m as any).bus.gain.target - MUSIC.level * MUSIC.pausedGain) < 1e-6, 'paused: quieter and muffled');
  await run(m, st({ track: 'table' }), 1);

  // ducking: down at once, held, then back up within about a second
  m.duck(0.3);
  await run(m, st({ track: 'table' }), 1);
  ok(Math.abs((m as any).bus.gain.target - MUSIC.level * 0.3) < 1e-3, 'duck(0.3) drops the music to 30 %');
  await run(m, st({ track: 'table' }), 90);
  ok(Math.abs((m as any).bus.gain.target - MUSIC.level) < 1e-3, 'and it recovers after the hold');

  // warp to zone 1: the zone loop (prefetched while WARP was lit) takes over; the table stays decoded for the return
  await run(m, st({ track: 'table', prefetch: 'zone' }));
  await run(m, st({ track: 'zone', prefetch: 'table' }));
  ok(live(m).length === 1 && live(m)[0].track === 'zone' && m.isReady('table'), 'zone 1: the zone loop plays, the table loop stays decoded');

  // compressed bytes are kept: a released track decodes again without a download
  const f2 = fetches.length;
  await run(m, st({ track: 'attract' }));
  ok(live(m)[0].track === 'attract' && fetches.length === f2, 'back to attract: decoded again from memory, no download');

  // TILT / setting off: silence
  await run(m, st({ track: null }));
  ok(live(m).length === 0, 'no track (TILT, hidden page): the music fades out');
  m.enabled = false;
  await run(m, st({ track: 'attract' }));
  ok(live(m).length === 0, 'Music off: nothing plays');
  m.enabled = true;
  await run(m, st({ track: 'attract' }));
  ok(live(m).length === 1, 'Music on again: it comes back');
}

{ // a decode shorter than the loop window (a broken file or codec) leaves that track silent instead of glitching
  durations = { 104: 20 };
  const ctx = new Ctx(); const m = new MusicPlayer();
  m.attach(ctx as any, new Gain() as any);
  await run(m, st({ track: 'zone' }));
  ok(live(m).length === 0 && !m.isReady('zone'), 'too-short decode: the zone loop stays silent');
  durations = {};
}

{ // nothing happens before the AudioContext exists (no gesture yet)
  const m = new MusicPlayer();
  const f = fetches.length;
  await run(m, st({ track: 'attract' }), 3);
  ok(fetches.length === f, 'before attach (no user gesture): no download, no error');
}

console.log(fails ? `\n${fails} FAILED` : '\nall music tests passed');
if (fails) process.exit(1);
