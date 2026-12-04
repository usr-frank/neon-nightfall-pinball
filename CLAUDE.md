# CLAUDE.md — Neon Nightfall Pinball

Keep `README.md` up to date when behaviour, controls or setup change, and tell the user when it changes.

## Stack
Vite 5 + TypeScript (strict) + Canvas 2D + `@dimforge/rapier2d-compat` (WASM embedded, `await RAPIER.init()`).
`npm run build` = `tsc --noEmit && vite build`. Deploy: `.github/workflows/deploy.yml` (push to `main` → GitHub Pages). `vite.config.ts` has `base: './'`.
Dev server only: `window.__nnp` exposes the `Table` for debugging/screenshots (gated by `import.meta.env.DEV`).

## File layout
- `index.html` — locked viewport (`user-scalable=no`), `touch-action: none`, fixed body, Win95-style DOM overlay (`#overlay`, Launch/Restart).
- `src/constants.ts` — world size, **all** physics/gameplay/feel tuning constants, zone configs + palettes, wall polylines.
- `src/table.ts` — `Table`: Rapier world, colliders, flippers/plunger, scoring, ball loop, warp state machine, nudge/tilt, hit-stop, shake. DOM-free (runs headless in Node).
- `src/input.ts` — pointer-event multi-touch + keyboard → `{left,right,plunger}` and `onNudge(dir)`.
- `src/audio.ts` — `AudioSynth`, oscillator-only SFX (sub-bass thuds, combo pitch escalation, modem-handshake warp), unlocked on first gesture.
- `src/render.ts` — Canvas renderer: cached static neon layer per zone, rain/matrix, perspective grid floor, DMD, Win95 HUD, portal/jackpot/firewall, chrome ball + trail, touch glow, warp tunnel + dial-up dialog, CRT scanline/vignette overlay.
- `src/main.ts` — bootstrap, overlay wiring, rAF loop.

## Coordinates
World is 90 x 160 units (9:16), **+y is down** (same as canvas; gravity is +y). Play area x∈[0,80]; plunger lane x∈[80,90]. Canvas is scaled by `min(vw/90, vh/160) * devicePixelRatio`. Mirrored right-hand parts use `x' = 80 - x`.

## Core physics constants (`constants.ts`)
- Gravity 85 u/s²; fixed step 1/120 s (accumulator in `Table.update`); speed cap 230 u/s.
- Ball: radius 2.2, restitution 0.3, friction 0.1, damping 0.04, **CCD enabled**.
- Flippers: kinematic, `roundCuboid`; length 18, rest 32° down, raised 22° up, 24 rad/s up / 14 rad/s down. Right flipper angle = π − left.
- Bumpers: static balls r=5.5, collision event → radial kick (min 80 u/s), +100 × multiplier. Slings: kick 70 u/s along face normal, +10.
- Plunger: hold to charge (0.9 s), release → 175–225 u/s. Drain: y > 158 and x < 80.

## Net-Warp state machine
`Phase = menu | serve | play | drained | warp | over`.

```
ZONE 0 NEON STREET GRID (3 bumpers, 1x)
  bumper hit -> warpCharge++ ; at WARP.chargeHits (3) -> warpLit  ("WARP READY", portal turns acid green)
  ball within WARP.hole.r while warpLit -> warpUsed=true, hit-stop 20ms, shake, sfx 'warp', beginWarp(1)
phase 'warp' (WARP.duration 1.8s, physics frozen, tunnel + dial-up dialog)
  at progress >= 0.5: setZone(1) (rebuild bumpers, enable firewall), ball re-spawns at WARP.entry
  at end: phase 'play'
ZONE 1 MAINFRAME CORE / GEOCITIES VOID (4 bumpers, zoneMult 2x -> 3x after jackpot)
  bumper hit -> jackpotHits++ ; at JACKPOT.hitsToLight (4) -> jackpotLit ("CACHE OPEN")
  ball within JACKPOT.r while lit -> +2500 x mult, then zoneMult = 3, hit-stop 20ms
  hazard: kinematic FIREWALL bar sweeping x = 40 ± 26 at y=84
  points scored here also accumulate in `bank`
  drain -> NOT a lost ball: score += returnBonus(1000) + bank*0.5, beginWarp(0) (1.3s), then
           zone 0 `serve` with ballsLeft unchanged. warpUsed stays true: one warp per ball.
Normal drain (zone 0): ballsLeft--, 'drained' → respawn (resetBallState) or 'over'.
```
`totalMult = streak multiplier (×1..8, +1 per 5 bumper hits) × zoneMult × (overclock ? 2 : 1)`.

## Game-feel tuning (`COMBO`, `NUDGE`, `FEEL`, `WARP`, `JACKPOT`)
- **Hit-stop**: `WARP.hitStop` / `JACKPOT.hitStop` = 0.02 s; `Table.update` skips physics while `hitStop > 0`. Only jackpot/warp use it (bumpers don't, to keep flow).
- **Camera micro-shake**: `Table.shake(dx,dy,amp)` sets direction + amplitude (cap `FEEL.shakeMax` 2.2u, decay `FEEL.shakeDecay` 14/s); renderer applies `dir * amp * cos(t*75)`.
- **Ball trail**: last 18 positions with speed; additive strokes, colour cyan→magenta→white and width scale with speed.
- **Forgiving flippers** (`Table.assist`): while a flipper is rising, a ball just above it (reach `assistMargin` 0.9u, `assistMarginCoyote` 2.6u within `coyote` 0.09s of the press) is accelerated toward tip speed (`assistGain` 0.7, `assistFrac` 0.3). **Cradling**: held flipper + slow ball (<45 u/s) on its surface → linear damping 3.
- **Combo / overclock**: hits within `COMBO.window` 1.6s chain; at 8 → "DIAL-UP OVERCLOCK" for 8s (2× score, 1.25× kicks). Audio pitch rises ~1 semitone per combo hit.
- **Nudge**: swipe up (≥60px, <350ms), tap top 10% of the table (left/centre/right third → push direction), keys ↑/W/N (Shift-L/R sideways). Ball gets Δv (±12, −18); cooldown 0.25s; `tilt += 0.4`, decays 0.15/s; warning at 0.7, TILT at 1.0 (flippers dead until the ball drains).
- **Touch feedback**: edge glow on pressed flipper zones and the lane; flippers flash white while held.

## Visual / audio notes
- Palettes live in `ZONES[].palette` (zone 0 cyan/magenta/acid-green on #070812; zone 1 acid-green/amber on near-black green). Static layer is rebuilt on zone change/resize.
- DMD: 64×9 dot offscreen canvas, text rasterised then thresholded into dots; alerts via `Table.showAlert(text, kind, dur, prio)` (higher prio not overridden).
- Modem handshake (`audio.ts` `'warp'`): DTMF dial → 1300/2100 Hz answer tones → random-frequency screech → 8-note arpeggio, ≈1.8s to match `WARP.duration`.
- CRT overlay (scanlines + vignette) is pre-rendered in `buildCrt` and drawn in screen space (not shaken).

## Gotchas
- Collision events only fire for colliders with `ActiveEvents.COLLISION_EVENTS` (ball, bumpers, slings). Bumpers are rebuilt per zone: remove from `kickers` before `removeCollider`.
- Audio must be created inside a user gesture (iOS Safari); `AudioSynth.unlock()` is called from input handlers.
- Rapier compat bundles the WASM as base64, hence the ~1.5 MB chunk warning (expected).
