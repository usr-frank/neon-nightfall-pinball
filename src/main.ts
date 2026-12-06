import RAPIER from '@dimforge/rapier2d-compat';
import { AudioSynth, type Sfx } from './audio';
import { MusicPlayer, type MusicState } from './music';
import { Career, EXPLOITS, RANKS, type CareerEvent, type GameSummary } from './career';
import { CANVAS_H, HEADER, PAUSE_BTN, REAL, W } from './constants';
import { FrameGovernor } from './governor';
import { Input } from './input';
import { createRenderer, preferredRenderer } from './render/factory';
import { PerfGuard } from './render/perfGuard';
import { SnapshotBuilder } from './render/snapshot';
import type { PinballRenderer } from './render/types';
import { visualConfig } from './render/visualConfig';
import { quipDuration } from './sysop';
import { Table, type Phase } from './table';
import { CHARACTERS, characterById, profile } from './characters';
import { SelectScreen } from './select';
import { ReplayPlayer, ReplayRecorder, type Moment } from './replay';
import { MotionNudge } from './motion';
import { canvasCopy, flyRect, type Flight } from './faceFlight';
import { applyTheme } from './theme';
import { ZONES } from './constants';
import { DemoBot, GhostPlayer, GhostRecorder, parseGhost, quantDt, seeded } from './ghost';

/** localStorage can throw (Safari private mode, storage disabled): never let that break the game. */
const store = {
  get(k: string): string | null {
    try { return localStorage.getItem(k); } catch { return null; }
  },
  set(k: string, v: string): void {
    try { localStorage.setItem(k, v); } catch { /* ignore */ }
  },
};

// Android haptics (iOS Safari has no Vibration API; this is a no-op there)
const HAPTICS: Partial<Record<Sfx, number | number[]>> = {
  flip: 8, eos: 5, bumper: 14, sling: 10, nudge: 25, drain: 90, jackpot: [30, 40, 60], warp: [20, 30, 20, 30, 60], tilt: 250,
  select: 6, confirm: [20, 30, 50], bio: 10, blip: 3, core: 20, crack: [8, 20, 8], breach: [30, 30, 70], chain: 8, lane: 5, release: 18,
  skill: [20, 30, 20, 30, 80], lockhold: [20, 40, 25, 35, 30, 30, 40, 25, 60], lock: 80,
  mbstart: [40, 50, 40, 50, 40, 50, 160], unlock: [15, 40, 15, 40, 50], mbend: 40, knock: 170, root: [60, 40, 60, 40, 60, 40, 220], rootend: [30, 30, 30, 30, 90],
  drop: 14, dropbank: [20, 30, 50], kickback: 90, spinner: 4, ramp: 12, combo: [15, 25, 40], scoop: 30,
};

interface Score { n: string; s: number }
const loadScores = (): Score[] => {
  try {
    const a = JSON.parse(store.get('nnp-scores') ?? '[]');
    return Array.isArray(a) ? a.filter((e) => e && typeof e.s === 'number' && typeof e.n === 'string').slice(0, 5) : [];
  } catch { return []; }
};

// The backglass [||] button, as a hotspot in normalized canvas coords (padded for thumbs)
const PAUSE_HOTSPOT = {
  x0: (PAUSE_BTN.x - 5) / W, x1: 1.05,
  y0: -0.05, y1: (PAUSE_BTN.y + PAUSE_BTN.h + 5) / CANVAS_H,
};

async function boot(): Promise<void> {
  await RAPIER.init();
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const overlay = document.getElementById('overlay') as HTMLDivElement;
  const bar = document.getElementById('bar') as HTMLElement;
  const title = document.getElementById('ov-title') as HTMLElement;
  const sub = document.getElementById('ov-sub') as HTMLElement;
  const btn = document.getElementById('ov-btn') as HTMLButtonElement;
  const optSound = document.getElementById('opt-sound') as HTMLInputElement;
  const optMusic = document.getElementById('opt-music') as HTMLInputElement;
  const optVibe = document.getElementById('opt-vibe') as HTMLInputElement;
  const optLow = document.getElementById('opt-lowpower') as HTMLInputElement;
  const optReplay = document.getElementById('opt-replay') as HTMLInputElement;
  const opt3d = document.getElementById('opt-3d') as HTMLInputElement;

  const audio = new AudioSynth();
  // shake to nudge (src/motion.ts): a jolt of the phone bumps the table. On by default on phones; iOS (and newer
  // Chrome) asks for motion access, and the request only counts inside a real tap (a click, not a finger-down).
  const optMotion = document.getElementById('opt-motion') as HTMLInputElement;
  const motion = new MotionNudge();
  type MotionPerm = { requestPermission?: () => Promise<'granted' | 'denied' | 'prompt'> };
  const motionApi = typeof DeviceMotionEvent !== 'undefined' ? (DeviceMotionEvent as unknown as MotionPerm) : null;
  const motionSupported = !!motionApi && !!window.matchMedia?.('(pointer: coarse)').matches;
  const motionNeedsAsk = typeof motionApi?.requestPermission === 'function';
  let motionWanted = false; // the setting is on
  let motionOn = false; // permission settled: events are used
  let motionPending = false;
  /** Call synchronously from a click handler: iOS only shows the prompt inside a tap. */
  const requestMotion = (fromSetting: boolean): void => {
    if (!motionApi || !motionWanted || motionOn || motionPending) return;
    if (!motionNeedsAsk) { motion.reset(); motionOn = true; return; }
    motionPending = true;
    motionApi.requestPermission!().then((r) => {
      motionPending = false;
      if (r === 'denied') {
        motionWanted = false;
        optMotion.checked = false;
        store.set('nnp-motion', '0');
        if (fromSetting) alert('Motion access is off for this site, so Shake to nudge stays off. On iPhone: close Safari completely and try again, or check Settings > Safari > Motion & Orientation Access.');
        return;
      }
      motion.reset();
      motionOn = true;
    }, () => { motionPending = false; }); // not counted as a tap: ask again at the next one
  };
  const input = new Input(canvas, () => audio.unlock());
  let vibe = store.get('nnp-vibe') !== '0';
  audio.muted = store.get('nnp-sound') === '0';
  optSound.checked = !audio.muted;
  optVibe.checked = vibe;
  if (!('vibrate' in navigator)) (optVibe.parentElement as HTMLElement).style.display = 'none';
  optSound.addEventListener('change', () => { audio.setMuted(!optSound.checked); store.set('nnp-sound', optSound.checked ? '1' : '0'); });
  optVibe.addEventListener('change', () => { vibe = optVibe.checked; store.set('nnp-vibe', vibe ? '1' : '0'); });
  // background music (src/music.ts): its own setting, and Sound off silences it too
  const music = new MusicPlayer();
  let musicOn = store.get('nnp-music') !== '0';
  let musicLinked = false;
  optMusic.checked = musicOn;
  optMusic.addEventListener('change', () => { musicOn = optMusic.checked; store.set('nnp-music', musicOn ? '1' : '0'); });
  const musicState: MusicState = { track: null, layer: false, muffled: false, paused: false, prefetch: null };
  /** Big events lower the music for a moment (gain floor; 0.3 is about -10 dB). */
  const MUSIC_DUCK: Partial<Record<Sfx, number>> = {
    jackpot: 0.35, knock: 0.3, mbstart: 0.3, root: 0.3, rootend: 0.4, lock: 0.45, lockhold: 0.45, skill: 0.45,
    breach: 0.4, drain: 0.5, over: 0.4, unlock: 0.6, dropbank: 0.6, combo: 0.7, kickback: 0.7,
  };

  // instant replay: the best moments of each game, recorded from the render snapshots (see src/replay.ts)
  const recorder = new ReplayRecorder();
  let reel: ReplayPlayer | null = null;
  let clips: Moment[] = [];
  let reelDelay = -1;
  // iOS Safari has no Vibration API, but since iOS 18 toggling an <input type=checkbox switch> ticks the Taptic Engine:
  // a hidden one is clicked for the events that matter most (rate limited; nothing happens on other browsers)
  const iosTick = (() => {
    const ua = navigator.userAgent;
    const ios = /iP(hone|ad|od)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    if (!ios || 'vibrate' in navigator) return null;
    const label = document.createElement('label');
    label.setAttribute('aria-hidden', 'true');
    label.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;overflow:hidden;';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.setAttribute('switch', '');
    box.tabIndex = -1;
    label.appendChild(box);
    document.body.appendChild(label);
    let at = 0;
    return () => { const t = performance.now(); if (t - at > 60) { at = t; label.click(); } };
  })();
  const IOS_TICK = new Set<Sfx>(['flip', 'bumper', 'drain', 'tilt', 'jackpot', 'knock', 'lock', 'select', 'confirm', 'mbstart', 'skill', 'relay', 'kickback', 'combo', 'dropbank']);
  const sfx = (s: Sfx, n?: number): void => {
    audio.play(s, n);
    const dk = MUSIC_DUCK[s];
    if (dk !== undefined) music.duck(dk);
    recorder.sfx(s, n);
    const h = s === 'plunger' ? 10 + (n ?? 0) * 5 : HAPTICS[s];
    if (vibe && h !== undefined && 'vibrate' in navigator) navigator.vibrate(h);
    else if (vibe && iosTick && (IOS_TICK.has(s) || s === 'plunger')) iosTick();
  };
  const table = new Table(RAPIER, sfx);
  // every game is seeded and its inputs logged, so the best one can be replayed in the attract mode (src/ghost.ts)
  const ghostRec = new GhostRecorder();
  const reducedMotion = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  let flight: Flight | null = null;
  /** Relay clicks as the lamp banks power on (timings = visualConfig.power, which gates the lamps in the snapshot). */
  const powerOn = (): void => {
    const P = visualConfig.power;
    for (let b = 0; b < 3; b++) window.setTimeout(() => { if (table.phase === 'serve' || table.phase === 'play') sfx('relay'); }, (P.first + b * P.bankGap) * 1000);
  };
  /** The apron face window in client px (through the 3D camera when there is one, else the flat table mapping). */
  const apronFaceRect = (): { x: number; y: number; w: number; h: number } | null => {
    const g = document.getElementById('game') as HTMLCanvasElement | null;
    if (!g) return null;
    const r = g.getBoundingClientRect(), F = visualConfig.apron.face;
    const proj = (renderer as { toScreen?: (x: number, y: number, z?: number) => { x: number; y: number } }).toScreen;
    if (proj && document.documentElement.dataset.renderer === 'three') {
      const a = proj.call(renderer, F.x, F.y, 0), b = proj.call(renderer, F.x + F.w, F.y + F.h, 0);
      return { x: r.left + a.x, y: r.top + a.y, w: b.x - a.x, h: b.y - a.y };
    }
    const k = r.width / W;
    return { x: r.left + F.x * k, y: r.top + (F.y + HEADER) * (r.height / CANVAS_H), w: F.w * k, h: F.h * (r.height / CANVAS_H) };
  };
  // any tap or key finishes the hand-off at once (the game is already live under it)
  const skipHandOff = (): void => {
    select.skipWipe(); flight?.skip(); flight = null;
    for (const f of flights.splice(0)) f.skip();
  };
  const startGame = (): void => {
    const seed = (Math.random() * 4294967296) >>> 0;
    table.rng = seeded(seed);
    ghostRec.begin(seed, table.spring);
    table.start();
  };
  // Rendering goes through the PinballRenderer contract: the game builds a read-only RenderSnapshot every frame
  // and the backend (Canvas 2D today) draws it. The simulation never sees the renderer.
  const params = new URLSearchParams(location.search);
  visualConfig.lowPowerMode = params.has('lowpower') || store.get('nnp-lowpower') === '1';
  visualConfig.pixi.showFps = params.has('fps');
  const stage = canvas.parentElement as HTMLElement;
  // PixiJS (WebGL) by default; Canvas 2D when WebGL fails or `?renderer=canvas` asks for it
  const choice = await createRenderer({
    kind: preferredRenderer(location.search, store),
    canvas,
    surround: document.getElementById('amb') as HTMLCanvasElement,
    table,
    onCanvas: (c) => input.setCanvas(c),
  });
  const renderer: PinballRenderer = choice.renderer;
  document.documentElement.dataset.renderer = choice.kind;
  if (choice.fallback) console.info(`[renderer] ${choice.kind} (${choice.fallback})`);
  if (import.meta.hot) import.meta.hot.dispose(() => renderer.destroy()); // free the GL context on HMR
  const snapshots = new SnapshotBuilder(table);
  const fit = (): void => renderer.resize(stage.clientWidth, stage.clientHeight);
  window.addEventListener('resize', fit);
  window.visualViewport?.addEventListener('resize', fit);
  window.addEventListener('orientationchange', () => setTimeout(fit, 100));
  const governor = new FrameGovernor();
  // performance guard: a frame interval over 22 ms for 2 s of play switches low-power mode on (once per session;
  // never after the player picked the setting by hand). Not saved, so a one-off slow moment doesn't stick.
  const perfGuard = new PerfGuard(visualConfig.pixi.perfGuard.frameMs, visualConfig.pixi.perfGuard.holdS);
  optLow.checked = visualConfig.lowPowerMode;
  // any saved manual choice (on or off) or ?lowpower wins over the automatic switch
  if (visualConfig.lowPowerMode || store.get('nnp-lowpower') !== null) perfGuard.enabled = false;
  optLow.addEventListener('change', () => {
    visualConfig.lowPowerMode = optLow.checked;
    perfGuard.enabled = false;
    store.set('nnp-lowpower', optLow.checked ? '1' : '0');
    renderer.setQuality(governor.scale, governor.lite);
  });
  // replays need the snapshot-only renderer (the Canvas fallback draws the live Table)
  const canReplay = choice.kind !== 'canvas';
  optReplay.checked = store.get('nnp-replay') !== '0';
  if (!canReplay) (optReplay.parentElement as HTMLElement).style.display = 'none';
  optReplay.addEventListener('change', () => store.set('nnp-replay', optReplay.checked ? '1' : '0'));
  // the tilted 3D view (off by default; Pixi only: the Canvas fallback hides the setting)
  if (renderer.setView3d) {
    const saved3d = store.get('nnp-3d');
    opt3d.checked = saved3d === null ? choice.kind === 'three' : saved3d === '1'; // the 3D renderer starts tilted
    renderer.setView3d(opt3d.checked);
    opt3d.addEventListener('change', () => { store.set('nnp-3d', opt3d.checked ? '1' : '0'); renderer.setView3d?.(opt3d.checked); });
  } else {
    (opt3d.parentElement as HTMLElement).style.display = 'none';
  }
  if (import.meta.env.DEV) Object.assign(window as any, { __nnp: table, __nnpR: choice.debug, __nnpRenderer: renderer, __nnpSnap: snapshots, __nnpReplay: recorder, __nnpMotion: motion, __nnpMusic: music, __nnpAudio: audio }); // debug hooks (dev server only)
  input.onNudge = (dir) => { if (!paused) { ghostRec.event(dir + 2); table.nudge(dir); } };
  // spring tension: tap the lane (or T / ArrowDown) while a ball waits there; remembered between games
  const savedSpring = store.get('nnp-spring');
  if (savedSpring === '0' || savedSpring === '1' || savedSpring === '2') table.spring = Number(savedSpring);
  input.onSpring = () => {
    if (paused || mode !== 'none') return;
    ghostRec.event(4);
    if (table.cycleSpring()) store.set('nnp-spring', String(table.spring));
  };
  if (motionSupported) {
    (optMotion.parentElement as HTMLElement).style.display = '';
    motionWanted = optMotion.checked = store.get('nnp-motion') !== '0';
    if (!motionNeedsAsk) requestMotion(false);
    // the first tap on any button (SELECT PLAYER, DROP QUARTER, RESTART...) asks for access
    document.addEventListener('click', () => requestMotion(false), true);
    optMotion.addEventListener('click', () => {
      motionWanted = optMotion.checked;
      store.set('nnp-motion', optMotion.checked ? '1' : '0');
      if (optMotion.checked) requestMotion(true);
      else motionOn = false;
    });
    let lastMotion = 0;
    window.addEventListener('devicemotion', (e) => {
      if (!motionOn) return;
      lastMotion = performance.now();
      const angle = screen.orientation?.angle ?? (window as { orientation?: number }).orientation ?? 0;
      const dir = motion.handle(e.acceleration, e.accelerationIncludingGravity, lastMotion, angle);
      // only a ball in play gets nudged; a shake in a menu, while serving, paused or in the replay changes nothing
      if (mode !== 'none' || paused || table.phase !== 'play') { motion.reset(); return; }
      if (dir !== null) { ghostRec.event(dir + 2); table.nudge(dir); }
    });
    if (import.meta.env.DEV) Object.assign(window as any, { __nnpMotionState: () => ({ wanted: motionWanted, on: motionOn, pending: motionPending, last: lastMotion }) });
  }

  // career: rank ladder, EXPLOITS.DB collection and the daily mission (persistent goals beyond the high score)
  const career = new Career(() => store.get('nnp-career'), (x) => store.set('nnp-career', x));
  const announce: CareerEvent[] = [];
  let summary: GameSummary | null = null;
  let careerT = 0;
  const careerStats = (over = false) => ({ ...table.stats, score: table.score, over });
  const esc = (x: string): string => x.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const rankPanel = (): string => {
    const r = career.rank, n = career.next;
    const pct = Math.round(career.progress * 100);
    const m = career.mission;
    const done = career.dailyDoneToday;
    const streak = career.streak;
    return '<div class="career">' +
      `<div class="crow"><b>CLEARANCE</b><span>${career.rankIndex + 1}/${RANKS.length} ${r.name}</span></div>` +
      `<div class="bar"><i style="width:${pct}%"></i></div>` +
      `<div class="crow small"><span>${career.data.rep} REP</span><span>${n ? `next: ${n.name} @ ${n.rep}` : 'MAX CLEARANCE'}</span></div>` +
      `<div class="crow daily${done ? ' done' : ''}"><b>DAILY</b><span>${done ? '✓ ' : ''}${esc(m.text)}</span></div>` +
      (streak > 1 ? `<div class="crow small"><span></span><span>streak: ${streak} days</span></div>` : '') +
      `<button class="mini" id="dex-btn">EXPLOITS.DB ${career.foundCount}/${EXPLOITS.length}</button>` +
      '</div>';
  };
  const dexList = (): string => '<div class="dex">' + EXPLOITS.map((e) => {
    const f = career.data.found[e.id];
    return f
      ? `<div class="dx on"><b>${e.name}</b><span>+${e.rep}</span><small>${esc(e.hint)}</small></div>`
      : `<div class="dx"><b>???</b><span>+${e.rep}</span><small>${esc(e.hint)}</small></div>`;
  }).join('') + '</div>';
  const summaryHtml = (): string => {
    if (!summary) return '';
    const s = summary;
    const promo = s.rankAfter > s.rankBefore ? `<p class="best">PROMOTED: ${RANKS[s.rankAfter].name}</p>` : '';
    const found = s.found.length ? `<p class="kbd">new: ${s.found.map((id) => EXPLOITS.find((e) => e.id === id)?.name ?? id).join(', ')}</p>` : '';
    return `<p class="rep">+${s.totalRep} REP${s.daily ? ' · DAILY ✓' : ''}</p>${promo}${found}`;
  };

  // Chrome / Android offer to install the game as an app (home-screen icon, full screen, plays offline)
  let installEvt: (Event & { prompt: () => Promise<void> }) | null = null;
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvt = e as typeof installEvt;
    if (mode === 'menu') show('menu');
  });
  window.addEventListener('appinstalled', () => { installEvt = null; if (mode === 'menu') show('menu'); });

  let scores = loadScores();
  let best = Math.max(Number(store.get('nnp-best') ?? 0) || 0, scores[0]?.s ?? 0);
  let paused = false;
  type Mode = 'menu' | 'over' | 'paused' | 'dex' | 'select' | 'replay' | 'none';
  let dexFrom: Mode = 'menu';
  let selectFrom: Mode = 'menu';
  let mode: Mode = 'none';
  // arcade initials entry (shown on game over when the score makes the top 5)
  let entering = false, saved = false, savedRank = -1, slot = 0;
  let initials = ['A', 'A', 'A'];
  const initBox = (): HTMLElement => document.getElementById('init') as HTMLElement;
  const renderInitials = (): void => {
    initBox().innerHTML = initials.map((ch, i) =>
      `<div class="slot${i === slot ? ' on' : ''}" data-i="${i}"><button class="ar" data-i="${i}" data-d="1" aria-label="next letter">▲</button>` +
      `<span>${ch}</span><button class="ar" data-i="${i}" data-d="-1" aria-label="previous letter">▼</button></div>`).join('');
  };
  const bump = (i: number, d: number): void => {
    slot = i;
    initials[i] = String.fromCharCode(((initials[i].charCodeAt(0) - 65 + d + 26) % 26) + 65);
    renderInitials();
  };
  const saveScore = (): void => {
    const name = initials.join('');
    store.set('nnp-init', name);
    scores = [...scores, { n: name, s: table.score }].sort((a, b) => b.s - a.s).slice(0, 5);
    savedRank = scores.findIndex((e) => e.n === name && e.s === table.score);
    store.set('nnp-scores', JSON.stringify(scores));
    best = Math.max(best, table.score);
    store.set('nnp-best', String(best));
    saved = true;
    entering = false;
    attractLines = dmdLines();
    // the new entry lands on the backglass with the knocker
    table.fx.push({ kind: 'knock', x: 45, y: 9, nx: 0, ny: 0, color: '#ffe95c' });
    sfx('knock');
    show('over');
  };
  sub.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('#dex-btn')) { dexFrom = mode; show('dex'); return; }
    if ((e.target as HTMLElement).closest('#chg-btn')) { audio.unlock(); show('select'); return; }
    if ((e.target as HTMLElement).closest('#replay-btn')) { audio.unlock(); startReel(); return; }
    if ((e.target as HTMLElement).closest('#install-btn') && installEvt) {
      installEvt.prompt().catch(() => {});
      installEvt = null;
      show('menu');
      return;
    }
    const t = (e.target as HTMLElement).closest('button.ar') as HTMLElement | null;
    if (t && entering) bump(Number(t.dataset.i), Number(t.dataset.d));
  });

  const select = new SelectScreen({
    sfx,
    get: (k) => store.get(k),
    set: (k, v) => store.set(k, v),
    onBack: () => show(selectFrom),
    onConfirm: (c, tag) => {
      // the chosen player only changes DMD text and the HUD; rules and scoring are the same for everyone
      table.player = profile(c, tag);
      const src = select.faceSource();
      select.burnOut(); // the select burns away over the table, which starts right now under it
      saved = false;
      summary = null;
      career.beginGame();
      recorder.reset();
      startGame();
      powerOn();
      // the card's pixel face flies into the apron window (a tap or key drops it, like the burn)
      if (src && !reducedMotion()) flight = flyRect(canvasCopy(src.canvas, c.color), src.rect, apronFaceRect, 900);
    },
  });
  window.addEventListener('pointerdown', skipHandOff, true);
  window.addEventListener('keydown', skipHandOff, true);

  // the menu / game-over DMD: start prompt, the top 5, rank, today's mission
  const dmdLines = (): string[] => {
    const L = ['PRESS START'];
    scores.forEach((e, i) => L.push(`${i + 1} ${e.n} ${e.s}`));
    L.push(`RANK ${career.rank.name}`, `DAILY: ${career.mission.text.toUpperCase()}`, 'DUAL LINK EVERY 60S');
    return L;
  };
  let attractLines = dmdLines();

  // attract mode: after a while on the menu, the dialog folds down and the best saved game (or a demo bot) plays
  // behind it with the replay camera. Any tap or key brings the menu back.
  const ATTRACT_AFTER = 8;
  let idleT = 0;
  let attractTable: Table | null = null;
  let attractSnaps: SnapshotBuilder | null = null;
  let attractN = 0;
  let attract: {
    ghost: GhostPlayer | null; bot: DemoBot | null; overlay: { kind: 'attract'; label: string; title: string; points: number; index: number; count: number; progress: number; speed: number; fade: number };
    acc: number; t: number; endT: number;
  } | null = null;
  const startAttract = (): void => {
    attractTable ??= new Table(RAPIER, () => {});
    attractSnaps ??= new SnapshotBuilder(attractTable, snapshots.layout);
    const T = attractTable;
    const g = parseGhost(store.get('nnp-ghost'));
    let ghost: GhostPlayer | null = null, bot: DemoBot | null = null;
    if (g && attractN % 3 !== 2) { try { ghost = new GhostPlayer(g, T); } catch { ghost = null; } } // every third loop: the demo
    if (!ghost) {
      const seed = (Math.random() * 4294967296) >>> 0;
      T.rng = seeded(seed);
      T.spring = 1;
      T.start();
      bot = new DemoBot(seed);
    }
    T.player = ghost && g?.player ? profile(characterById(g.player.id), g.player.tag) : profile(CHARACTERS[attractN % CHARACTERS.length], 'CPU');
    attractN++;
    attract = {
      ghost, bot, acc: 0, t: 0, endT: -1,
      overlay: {
        kind: 'attract', label: ghost ? 'HALL OF FAME' : 'DEMO GAME', title: ghost ? `${g!.player?.tag ?? '???'}  ${g!.score.toLocaleString('en-US')}` : 'INSERT COIN',
        points: 0, index: 0, count: 1, progress: 0, speed: 1, fade: 1,
      },
    };
    overlay.classList.add('attract');
  };
  const stopAttract = (): void => {
    idleT = 0;
    if (!attract) return;
    attract = null;
    overlay.classList.remove('attract');
  };
  window.addEventListener('pointerdown', stopAttract, true);
  window.addEventListener('keydown', stopAttract, true);
  /** One attract frame: step the ghost / bot in real time, fade in and out, loop. Returns the snapshot to draw. */
  const attractFrame = (dt: number) => {
    const A = attract!, T = attractTable!;
    A.t += dt;
    A.acc += dt;
    let steps = 0;
    if (A.ghost) {
      while (!A.ghost.done && steps < 4 && A.acc >= A.ghost.nextDt) { A.acc -= A.ghost.step(); steps++; }
    } else {
      while (A.acc >= 1 / 60 && steps < 4 && T.phase !== 'over') { T.update(1 / 60, A.bot!.next(T, 1 / 60)); A.acc -= 1 / 60; steps++; }
    }
    A.acc = Math.min(A.acc, 0.1);
    const ended = A.ghost ? A.ghost.done : T.phase === 'over';
    if (ended && A.endT < 0) A.endT = A.t;
    const o = A.overlay;
    o.fade = A.endT >= 0 ? Math.min(1, (A.t - A.endT) / 0.6) : Math.max(0, 1 - A.t / 0.6);
    o.progress = A.ghost ? A.ghost.progress : 0;
    const snap = attractSnaps!.build(T, A.ghost?.input ?? A.bot!.input, { replay: o, dmdLines: attractLines, dmdForce: true });
    if (A.endT >= 0 && A.t - A.endT > 0.8) startAttract(); // loop (the next one may be the demo)
    return snap;
  };

  /** Canvas units (backglass / table header coords) -> client px rect, flat mapping (the hud is never in 3D). */
  const canvasRect = (x: number, y: number, w: number, h: number): DOMRect => {
    const g = document.getElementById('game') as HTMLCanvasElement;
    const r = g.getBoundingClientRect(), kx = r.width / W, ky = r.height / CANVAS_H;
    return new DOMRect(r.left + x * kx, r.top + y * ky, w * kx, h * ky);
  };
  const elRect = (el: Element | null): (() => { x: number; y: number; w: number; h: number } | null) => () => {
    if (!el || !el.isConnected) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };
  /** A text chip for a shared-element flight, in the backglass score / DMD style. */
  const chip = (text: string, color: string, size: number): HTMLElement => {
    const d = document.createElement('div');
    d.textContent = text;
    d.style.cssText = `font:bold ${size}px "Courier New",monospace;color:${color};text-shadow:0 0 6px ${color};white-space:nowrap;display:flex;align-items:center;justify-content:center;`;
    return d;
  };
  let overFlown = -1;
  /**
   * Shared-element flights onto the game-over board (once per game): the score leaves the backglass and lands in the
   * dialog, a promotion's rank badge drops from the DMD onto the clearance panel, and after the highlight reel its
   * last title folds into the WATCH REPLAY button. Skipped under reduced motion; any tap drops them (skipHandOff).
   */
  const overFlights = (): void => {
    if (reducedMotion() || overFlown === table.score) return;
    overFlown = table.score;
    const pal = ZONES[table.zone].palette;
    const score = document.getElementById('ov-score');
    if (score) {
      const from = canvasRect(4.4, 8.2, 26, 5.4);
      score.style.visibility = 'hidden';
      flights.push(flyRect(chip(String(table.score), pal.primary, Math.max(10, from.height * 0.8)), from, elRect(score), 700, -0.05, () => { score.style.visibility = ''; }));
    }
    const s = summary;
    const rank = document.querySelector('#ov-sub .career .crow span');
    if (s && s.rankAfter > s.rankBefore && rank) {
      const from = canvasRect(18, 15.8, 54, 9.2);
      (rank as HTMLElement).style.visibility = 'hidden';
      flights.push(flyRect(chip(RANKS[s.rankAfter].name, visualConfig.palette.gold, Math.max(10, from.height * 0.6)), from, elRect(rank), 950, 0.08, () => { (rank as HTMLElement).style.visibility = ''; }));
    }
    const rb = document.getElementById('replay-btn');
    if (rb && lastReelTitle) {
      const from = canvasRect(20, 1.5, 50, 5);
      flights.push(flyRect(chip(lastReelTitle, visualConfig.palette.gold, Math.max(9, from.height * 0.7)), from, elRect(rb), 800, -0.04));
      lastReelTitle = '';
    }
  };
  const flights: Flight[] = [];
  let lastReelTitle = '';

  const show = (m: Mode): void => {
    if (m === 'menu' || m === 'over') attractLines = dmdLines();
    if (m === 'select') {
      if (mode === 'menu' || mode === 'over') selectFrom = mode;
      mode = m;
      input.blocked = true;
      input.reset();
      overlay.classList.add('hidden');
      select.show();
      return;
    }
    select.hide();
    mode = m;
    input.blocked = m !== 'none';
    if (m === 'none') {
      overlay.classList.add('hidden');
      return;
    }
    input.reset(); // release any held flipper under the dialog
    overlay.classList.remove('hidden');
    if (m === 'menu') {
      bar.textContent = 'NEON_NIGHTFALL.EXE';
      title.innerHTML = '<div class="logo"><img src="./art/logo.webp" alt="NEON NIGHTFALL" draggable="false" /></div>';
      sub.innerHTML =
        '<table class="keys">' +
        '<tr><th>LEFT / RIGHT HOLD</th><td>Flippers</td></tr>' +
        '<tr><th>PULL RIGHT LANE</th><td>Launch</td></tr>' +
        '<tr><th>SWIPE UP</th><td>Nudge</td></tr>' +
        '<tr><th>TAP [||]</th><td>Pause</td></tr>' +
        '</table>' +
        '<p class="tip">Shoot the flashing lights. Crack the CORE, lock 3 balls for MULTIBALL, and release the plunger in the green for a SKILL&nbsp;SHOT.</p>' +
        (best ? `<p class="best">BEST&nbsp;${best}</p>` : '') +
        rankPanel() +
        (installEvt ? '<button class="mini" id="install-btn">INSTALL · PLAY OFFLINE</button>' : '') +
        '<p class="kbd">Keys: ← → / A D · Space · ↑ nudge · P&nbsp;pause</p>';
      btn.textContent = 'SELECT PLAYER';
    } else if (m === 'over') {
      const rank = scores.findIndex((e) => table.score > e.s);
      const qualifies = table.score > 0 && (rank >= 0 || scores.length < 5);
      if (qualifies && !saved) {
        entering = true;
        initials = (table.player?.tag ?? store.get('nnp-init') ?? 'AAA').toUpperCase().replace(/[^A-Z]/g, 'A').padEnd(3, 'A').slice(0, 3).split('');
        slot = 0;
        bar.textContent = 'HIGH_SCORE.EXE';
        title.textContent = table.score > best ? 'NEW HIGH SCORE!' : 'TOP 5 SCORE!';
        sub.innerHTML = `SCORE <span id="ov-score">${table.score}</span>${summaryHtml()}<p class="tip">Enter your initials</p><div id="init"></div><p class="kbd">Tap ▲▼ or type letters · Enter to save</p>`;
        renderInitials();
        btn.textContent = 'SAVE';
      } else {
        entering = false;
        bar.textContent = 'GAME_OVER.EXE';
        title.innerHTML = table.busted ? '<img class="busted" src="./art/alley-heat.webp" alt="" onerror="this.remove()"><span>BUSTED</span>' : 'GAME OVER';
        const rows = scores.map((e, i) =>
          `<tr${saved && i === savedRank ? ' class="me"' : ''}><td>${i + 1}.</td><th>${e.n}</th><td>${e.s}</td></tr>`).join('');
        sub.innerHTML = `SCORE <span id="ov-score">${table.score}</span>` + summaryHtml() +
          (canReplay && clips.length ? `<button class="mini" id="replay-btn">▶ WATCH REPLAY (${clips.length})</button>` : '') +
          (rows ? `<table class="board">${rows}</table>` : '') + rankPanel() +
          '<button class="mini" id="chg-btn">CHANGE PLAYER</button>';
        btn.textContent = 'RESTART';
      }
    } else if (m === 'dex') {
      bar.textContent = 'EXPLOITS.DB';
      title.textContent = `EXPLOITS ${career.foundCount}/${EXPLOITS.length}`;
      sub.innerHTML = dexList();
      btn.textContent = 'BACK';
    } else {
      bar.textContent = 'PAUSED.EXE';
      title.textContent = 'PAUSED';
      sub.innerHTML = `SCORE ${table.score}`;
      btn.textContent = 'RESUME';
    }
    btn.focus({ preventScroll: true });
    if (m === 'over') overFlights();
  };

  // the highlight reel: overlay hidden, game input off; a tap / key skips a clip, Esc stops it
  const startReel = (): void => {
    if (!canReplay || !clips.length) return;
    reelDelay = -1;
    reel = new ReplayPlayer(clips);
    select.hide();
    mode = 'replay';
    input.blocked = true;
    input.reset();
    overlay.classList.add('hidden');
  };
  const endReel = (): void => {
    lastReelTitle = clips.length ? clips[clips.length - 1].title : '';
    reel = null;
    reelDelay = -1;
    if (mode === 'replay') show('over');
  };
  window.addEventListener('pointerdown', () => { if (mode === 'replay') reel?.skip(); });

  const setPaused = (p: boolean): void => {
    if (p === paused) return;
    if (p && !['serve', 'play', 'drained', 'warp'].includes(table.phase)) return;
    paused = p;
    show(p ? 'paused' : 'none');
  };

  table.onPhase = (p: Phase) => {
    if (p === 'over') {
      // keep the best game as the attract mode's HALL OF FAME replay (seed + inputs, a few tens of KB)
      const g = ghostRec.finish(table.score, table.player ? { id: table.player.id, tag: table.player.tag } : null);
      const cur = parseGhost(store.get('nnp-ghost'));
      if (g && g.score > 0 && (!cur || g.score >= cur.score)) {
        const j = JSON.stringify(g);
        if (j.length < 600_000) store.set('nnp-ghost', j);
      }
      summary = career.endGame(careerStats(true));
      announce.length = 0;
      recorder.finish();
      clips = recorder.moments;
      // let the game-over moment land (dead face, last quip), then roll the highlights
      if (canReplay && clips.length && optReplay.checked) { mode = 'replay'; input.blocked = true; reelDelay = 1.2; }
      else show('over');
    }
    else if (p === 'menu') show('menu');
    else if (!paused) show('none');
  };
  show('menu');

  let lastActivate = 0;
  const activate = (): void => {
    // Enter/Space on the focused button can fire both our key handler and a native click
    const now = performance.now();
    if (now - lastActivate < 400) return;
    lastActivate = now;
    audio.unlock();
    if (mode === 'paused') { setPaused(false); return; }
    if (mode === 'dex') { show(dexFrom); return; }
    if (mode === 'over' && entering) { saveScore(); return; }
    if (mode === 'menu' || !table.player) { audio.play('select'); show('select'); return; }
    audio.play('launch');
    saved = false;
    summary = null;
    career.beginGame();
    recorder.reset();
    startGame();
  };
  btn.addEventListener('click', activate);
  window.addEventListener('keydown', (e) => {
    if (mode === 'select') { audio.unlock(); select.handleKey(e); return; }
    if (mode === 'replay') {
      if (e.repeat) return;
      e.preventDefault();
      if (e.code === 'Escape') { reel?.stop(); endReel(); } else reel?.skip();
      return;
    }
    if (mode === 'over' && entering) {
      if (e.code === 'ArrowUp') { e.preventDefault(); bump(slot, 1); return; }
      if (e.code === 'ArrowDown') { e.preventDefault(); bump(slot, -1); return; }
      if (e.code === 'ArrowLeft') { e.preventDefault(); slot = (slot + 2) % 3; renderInitials(); return; }
      if (e.code === 'ArrowRight') { e.preventDefault(); slot = (slot + 1) % 3; renderInitials(); return; }
      if (e.code === 'Backspace') { e.preventDefault(); slot = Math.max(0, slot - 1); renderInitials(); return; }
      if (/^Key[A-Z]$/.test(e.code) && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        initials[slot] = e.code.slice(3);
        slot = Math.min(2, slot + 1);
        renderInitials();
        return;
      }
    }
    if (mode !== 'none' && (e.code === 'Enter' || e.code === 'Space') && !e.repeat) {
      e.preventDefault();
      activate();
    } else if ((e.code === 'KeyP' || e.code === 'Escape') && !e.repeat && !entering) {
      if (mode === 'none') setPaused(true);
      else if (mode === 'paused') setPaused(false);
    }
  });
  input.onTap = (nx, ny) => {
    const h = PAUSE_HOTSPOT;
    if (mode === 'none' && nx >= h.x0 && nx <= h.x1 && ny >= h.y0 && ny <= h.y1) {
      setPaused(true);
      return true;
    }
    return false;
  };
  // phone call, app switch, tab change: never keep playing unattended
  document.addEventListener('visibilitychange', () => { if (document.hidden) setPaused(true); });

  // dev-only: ?visualTest=1 stages idle / bumper impact / multiball states for screenshots (src/visualTest.ts)
  let visualDebug: { frozen: boolean; hold: boolean } | null = null;
  if (import.meta.env.DEV && new URLSearchParams(location.search).get('visualTest') === '1') {
    void import('./visualTest').then(({ installVisualTest }) => {
      visualDebug = installVisualTest({
        table,
        grab: () => {
          const R = (window as any).__nnpR;
          const snap = (window as any).__nnpLast;
          if (!R?.layers || !snap) return null;
          renderer.render(snap, 0); // draw now so the WebGL buffer is readable in this task
          const res = R.app.renderer.resolution as number;
          const w = R.layers.world;
          const proj = (renderer as { toScreen?: (x: number, y: number, z?: number) => { x: number; y: number } }).toScreen;
          if (proj) { // the 3D renderer: project through its camera (balls at their centre height)
            const to = (x: number, y: number) => { const p = proj.call(renderer, x, y, 2.2); return { x: p.x * res, y: p.y * res }; };
            const p0 = to(40, 80), p1 = to(50, 80);
            return { canvas: R.app.canvas as HTMLCanvasElement, pxPerUnit: Math.hypot(p1.x - p0.x, p1.y - p0.y) / 10, toPx: to };
          }
          const a = w.toGlobal({ x: 0, y: 0 }), b = w.toGlobal({ x: 10, y: 0 });
          return {
            canvas: R.app.canvas as HTMLCanvasElement,
            pxPerUnit: ((b.x - a.x) / 10) * res,
            toPx: (x: number, y: number) => { const p = w.toGlobal({ x, y }); return { x: p.x * res, y: p.y * res }; },
          };
        },
        startGame: () => {
          if (!table.player) table.player = profile(CHARACTERS[0], 'TEST');
          select.hide();
          show('none');
          saved = false;
          summary = null;
          recorder.reset();
          startGame();
        },
      });
    });
  }

  let last = performance.now();
  let hourAt = -1e9, localHour = 0;
  let themeKey = '';
  /** Idle screens render at a lower rate (`renderAcc` carries the skipped time into the next drawn frame). */
  let renderAcc = 0;
  const frame = (now: number): void => {
    const frameMs = now - last;
    const dt = Math.min(0.05, frameMs / 1000);
    last = now;
    const t0 = performance.now();
    const dtq = quantDt(dt); // on the saved-replay grid (src/ghost.ts)
    if (!paused && !visualDebug?.frozen) {
      table.update(dtq, input);
      ghostRec.frame(dtq, input, table.score);
    }
    const live = !paused && (table.phase === 'play' || table.phase === 'serve');
    audio.hum(0, live && table.leftHeld, REAL.holdPwmHz);
    audio.hum(1, live && table.rightHeld, REAL.holdPwmHz);
    // music: the attract theme off the table, the zone's loop in a game (silent while TILTED, like a real machine)
    if (!musicLinked) { const o = audio.output(); if (o) { music.attach(o.ctx, o.node); musicLinked = true; } }
    {
      const ph = table.phase;
      const inGame = (mode === 'none' || mode === 'paused') && (ph === 'serve' || ph === 'play' || ph === 'drained' || ph === 'warp');
      const M = musicState;
      const zoneTrack = table.zone === 1 ? 'zone' : 'table';
      M.track = document.hidden ? null : inGame ? (table.tilted ? null : zoneTrack) : 'attract';
      M.layer = table.multi !== 'none';
      M.muffled = inGame && table.inDoor;
      M.paused = paused;
      // decode ahead: the table while a player is picked, the zone loop while WARP is lit, the table again in the zone
      M.prefetch = mode === 'select' ? 'table' : !inGame ? null : table.tilted ? zoneTrack : table.zone === 1 ? 'table' : table.warpLit ? 'zone' : null;
      if (ph === 'warp') music.duck(0.25); // the dial-up handshake takes over; the zone loop comes in at the midpoint
      music.enabled = musicOn && !audio.muted;
      music.update(M, dt);
    }
    // career: look for new exploits / the daily mission / promotions a few times a second, announce them one by one
    if (!paused && ['serve', 'play', 'drained', 'warp'].includes(table.phase)) {
      careerT -= dt;
      if (careerT <= 0) {
        careerT = 0.25;
        announce.push(...career.check(careerStats()));
      }
      const a = table.alert;
      if (announce.length && !table.anim && (!a || a.kind === 'sysop' || a.t > a.dur * 0.7)) {
        const ev = announce.shift()!;
        const text = ev.rep && ev.kind === 'exploit' ? `${ev.text}  +${ev.rep} REP` : ev.text;
        table.showAlert(text, ev.kind === 'rank' ? 'jackpot' : 'good', Math.max(2.4, quipDuration(text)), 6, text.length * 6 > 106);
        sfx('unlock');
      }
    }
    // launch hint in the player's own controls (no "SPACE" on a phone)
    const hint = table.phase === 'serve' && !paused ? (input.touchUI ? 'PULL THE LANE DOWN, LET GO\nTAP IT: SPRING ' : 'HOLD SPACE, RELEASE IN GREEN\nT: SPRING ') + table.springName : '';
    if (now - hourAt > 1000) { hourAt = now; const d = new Date(); localHour = d.getHours() + d.getMinutes() / 60; }
    const snapshot = snapshots.build(table, input, { hint, paused, dmdLines: attractLines, localHour });
    if (mode === 'menu' && !paused && canReplay && !document.hidden) {
      idleT += dt;
      if (!attract && idleT > ATTRACT_AFTER) startAttract();
    } else if (attract) stopAttract();
    const attractSnap = attract ? attractFrame(dt) : null;
    if (import.meta.env.DEV) (window as any).__nnpLast = snapshot;
    if (!paused && ['serve', 'play', 'drained', 'warp'].includes(table.phase)) {
      recorder.record(snapshot, dt, table.stats as unknown as Record<string, number>);
    }
    if (reelDelay >= 0 && !reel) {
      reelDelay -= dt;
      if (reelDelay < 0) { if (mode === 'replay') startReel(); else reelDelay = -1; }
    }
    // the dialogs and the select screen share the table's palette (and the player's colour): CSS vars on :root
    const tk = `${table.zone}|${table.player?.color ?? ''}`;
    if (tk !== themeKey) { themeKey = tk; applyTheme(ZONES[table.zone].palette, visualConfig.palette.gold, table.player?.color); }
    // render throttling: the opaque select screen hides the table (10 fps keeps the surround's rain alive), a
    // menu / game-over dialog with no attract game runs at 30 fps; play, replays and the attract game run free
    renderAcc += dt;
    const cap = mode === 'select' && !select.burning ? 1 / 10 : (mode === 'menu' || mode === 'over' || mode === 'dex') && !attract && !paused ? 1 / 30 : 0;
    if (cap && renderAcc < cap - 0.002 && !snapshot.feedback.recentHitEvents.length) { requestAnimationFrame(frame); return; }
    const rdt = Math.min(0.1, renderAcc);
    renderAcc = 0;
    const replayed = reel ? reel.step(dt) : null;
    if (reel && !replayed) endReel();
    if (replayed) {
      renderer.render(replayed.snap, dt);
      for (const c of replayed.sfx) audio.play(c.s as Sfx, c.n);
    } else renderer.render(attractSnap ?? snapshot, paused || visualDebug?.hold ? 0 : rdt);
    // frame pacing: only frames of real play say anything about the rendering cost
    if (!paused && !document.hidden && table.phase !== 'menu' && table.phase !== 'over') {
      if (governor.sample(performance.now() - t0, dt)) {
        renderer.setQuality(governor.scale, governor.lite);
      }
    } else governor.reset();
    const playing = !paused && !document.hidden && (table.phase === 'play' || table.phase === 'serve');
    if (perfGuard.sample(frameMs, playing)) {
      visualConfig.lowPowerMode = true;
      optLow.checked = true;
      renderer.setQuality(governor.scale, governor.lite);
      console.info(`[perf] frame interval ~${perfGuard.ema.toFixed(1)} ms: low-power mode on`);
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

boot();

// Zero-friction access: installable and playable offline (production builds only; the dev server must stay live)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').catch(() => { /* offline play is a bonus */ }); });
}
