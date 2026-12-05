# CLAUDE.md — Neon Nightfall Pinball

Keep `README.md` up to date when behaviour, controls or setup change, and tell the user when it changes.

## Stack
Vite 5 + TypeScript (strict) + Canvas 2D + `@dimforge/rapier2d-compat` (WASM embedded, `await RAPIER.init()`).
`npm run build` = `tsc --noEmit && vite build`. `npm test` = headless Table tests (esbuild + Node, ~5s). Deploy: `.github/workflows/deploy.yml` (push to `main` → GitHub Pages). `vite.config.ts` has `base: './'`.
Dev server only: `window.__nnp` exposes the `Table`, `window.__nnpR` the active backend's debug view (Pixi `{ app, layers }` or the Canvas `Renderer`), `window.__nnpRenderer` the `PinballRenderer`, `window.__nnpSnap` the `SnapshotBuilder` and `window.__nnpLast` the latest `RenderSnapshot`, for debugging/screenshots (gated by `import.meta.env.DEV`).

## File layout
- `index.html` — locked viewport (`user-scalable=no`), `touch-action: none`, fixed body, `#amb` surround canvas (z 0) under `#game` (z 1), Win95-style DOM overlay (`#overlay`, z 2, Launch/Restart).
- `src/constants.ts` — world size, **all** physics/gameplay/feel tuning constants, zone configs + palettes, wall polylines.
- `src/table.ts` — `Table`: Rapier world, colliders, flippers/plunger, **multi-ball list**, scoring, ball loop, warp + lock/multiball/root state machines, shots/chain, skill shot, replay, nudge/tilt, hit-stop, shake. DOM-free (runs headless in Node).
- `src/input.ts` — pointer-event multi-touch + keyboard → `{left,right,plunger}` and `onNudge(dir)`.
- `src/audio.ts` — `AudioSynth`, oscillator + filtered-noise SFX (sub-bass thuds, solenoid/crack transients layered under every mechanical event, combo pitch escalation, modem-handshake warp, lock tension riser, REPLAY knocker), unlocked on first gesture. **Recorded samples** (`public/sfx/`, 160 KB; short latency-critical ones WAV, longer MP3) are fetched + decoded on unlock into `bufs`; `playSample()` maps events to clips (bumper/sling/core pitch via a tamed combo `pitch`, plunger gain by power, `tilt` = buzz + siren, `confirm` = coin + synth power-up) and returns false until a clip is decoded so the synth plays instead. `eos` is silent when the flipper clip is loaded (it contains the clack). `drop-target` clip is not shipped (no drop targets yet).
- `src/characters.ts` — `CHARACTERS` (Marco "Dialtone" Reyes, Claire "Static" Moreau): data (tag, colours, intro, bio, flavor stats, DMD `callouts`) + inline SVG portraits `art.svg(uid, view?)` (ids namespaced by `uid`, `view` = crop for the card avatars; `art.img/face/bust` are painted webp paths under `public/art/`; the SVG is the fallback when an image fails), `SETTING` blurb, `cleanTag`, `profile()` → `PlayerProfile`. DOM-free.
- `src/assets.ts` — lazy loader for `public/art/*.webp`: `art(name)` returns the decoded image or `null` (callers keep drawn fallbacks), `artUrl`, `preload`, `onArtLoad`. Art is ~0.4 MB total; keep new art compressed (WebP, ≤ ~960 px wide) because the SW precaches `public/`. Used by select (portraits, logo, token), tavern (`copper-relay-bg`), menu logo, BUSTED (`alley-heat`) and the table sprites below.
- `src/select.ts` — `SelectScreen`: DOM controller for the `#select` overlay (hero, cards, TAG input, bio drawer, VS / READY slam, keyboard via `handleKey`). `src/tavern.ts` — `Tavern`: its animated 2D-canvas backdrop (≤ 30 fps, only while visible; accent + motif ease per highlighted character; static single frame under `prefers-reduced-motion`, repainted via `onArtLoad` when `copper-relay-bg` decodes late).
- `src/sysop.ts` — the machine's attitude: SysOp / hacker one-liners per event (`pick(key)`), plus DMD marquee timing shared with the renderer.
- `src/fx.ts` — `Fx` particle system (sparks, pixel confetti, ripples) fed by the visual-only `Table.fx` event queue (`FxEvent`, cap 48); never affects physics.
- `src/art.ts` — seeded static art: PCB traces, hazard stripes, skyline/server racks.
- `src/render/` — **renderer contract** (see Renderer contract): `types.ts` (`RenderSnapshot`, `TableStaticLayout`, `PinballRenderer`), `snapshot.ts` (`SnapshotBuilder`, `buildStaticLayout`; DOM-free), `visualConfig.ts` (palette, bloom/flasher, CRT, trail, wireform, `lowPowerMode`), `PixiPinballRenderer.ts` (active WebGL backend, see PixiJS renderer), `canvas2d.ts` (`Canvas2DRenderer` wrapping `Renderer` + `Ambient`, the fallback), `factory.ts` (backend choice + fallback), `stage.ts` (`stageScale`, `sizeDomOverlays`, shared by both backends), `textures.ts` (PixiJS procedural texture baker).
- `src/render.ts` — Canvas renderer: cached static neon layer per zone, rain/matrix, perspective grid floor, DMD, Win95 HUD, portal/jackpot/firewall, chrome ball + trail, touch glow, warp tunnel + dial-up dialog, CRT scanline/vignette overlay.
- `src/dmdfont.ts` — 5x7 bitmap font for the dot-matrix display.
- `src/ambient.ts` — `Ambient`: the Hor+ surround on the `#amb` canvas behind `#game` (skyline continuing the playfield's horizon y=86, haze, wet grid street, rain, cabinet light spill from bumper flashes/overclock, dimmed by `giDip`). CSS-pixel resolution, ≤ 30 fps, rebuilt when the stage/canvas size or zone changes; skips everything when the letterbox is < 6 px.
- `src/career.ts` — `Career` (DOM-free; storage + clock injected): ranks, EXPLOITS.DB, daily mission (see Career).
- `public/` — `manifest.webmanifest` + `icons/` (PNG, generated from an SVG); copied into `dist/` as-is.
- `vite.config.ts` — `base: './'` plus the `nnp-service-worker` build plugin that emits `dist/sw.js` (see PWA).
- `src/governor.ts` — `FrameGovernor` (DOM-free): dynamic resolution from CPU work per frame (see Remaster tech).
- `src/main.ts` — bootstrap, overlay (menu / game over / pause / EXPLOITS.DB, Sound + Vibration + CRT toggles), career panel + DMD announcements, arcade initials entry + top-5 board, haptics, install prompt, service-worker registration, rAF loop.
- `tests/table.test.ts` + `tests/snapshot.test.ts` + `tests/perfguard.test.ts` + `tests/run.mjs` — headless rule tests, renderer-contract tests, dead-spot sweep and bot soak (`npm test`, also run in CI before deploy).

## Renderer contract
- main.ts builds `snapshots.build(table, input, { hint, paused })` after `table.update` every frame and calls `renderer.render(snapshot, dt)` on a `PinballRenderer` (Pixi, or Canvas 2D as the fallback). main owns the resize listeners (`renderer.resize(stage w, h)`); the governor calls `renderer.setQuality(scale, lite)`; the CRT toggle writes `visualConfig.crt.enabled`.
- `SnapshotBuilder` is the **only** consumer of `Table.fx`: it drains the queue into `feedback.recentHitEvents` (+ `intensity`), so each event reaches the renderer once. `lastHitMs` (game-clock ms, `-Infinity` = never) is derived from rising edges of `flash` / `coreFlash`, so no collision handler changed. Ball `x/y` in the snapshot are the interpolated draw positions (`rx/ry`); flipper `angle` is `leftDraw/rightDraw`. The static layout is deep-frozen and shared by reference.
- **Legacy path**: `Canvas2DRenderer` still reads most state from the `Table` it was created with (only dt, controls, hint, hit events and settings come from the snapshot), which keeps the Canvas output pixel-identical (verified by a deterministic frame diff against main). A PixiJS backend must read only the snapshot; anything it is missing goes into `types.ts` + `snapshot.ts`, not a Table reference.
- Lamps (`LampSnapshot`: id, group, x/y anchor, colour, `off|on|blink`, `rateHz`, `phase`, `level`) mirror `Renderer.drawInserts` / `drawLanes` / `drawLock` / `drawSave`; when adding an insert, add its lamp too.
- `visualConfig` values are read by render.ts (wireform, flasher strobe/wash, police colours, shot colours, CRT, DPR cap): change them there. Zone palettes stay in `constants.ts` (the Table uses them for bumper colours) and are re-exported.
- **PixiJS v8** (`pixi.js` ^8, `pixi-filters` ^6; no `@pixi/*` packages). Import only from those two. No v7 APIs (`BaseTexture`, `beginFill`/`endFill`/`lineStyle`, `app.view`, `DisplayObject`): use `Texture.from({ resource })`, `Graphics.rect().fill()/stroke()`, `app.canvas`, `Container`. Pixi is only reached through the dynamic `import('./PixiPinballRenderer')` in `factory.ts` (its own chunk).
- **`textures.ts`**: `bakeTextures({ pxPerUnit?, palette? })` paints once on offscreen canvases and uploads with `Texture.from({ resource: canvas, autoGenerateMipmaps }, skipCache)`: `playfieldBase` (W x H world units at `meta.pxPerUnit`, default = on-screen density x DPR clamped 4..9, 5 in `lowPowerMode`), `chromeBall` 128 px (spans `meta.ballSpan` u), `glowSprite` 128 px white (tint + `blendMode = 'add'`), `sparkParticle` 64x16 pointing +x, `bumperCap.unlit/lit` 256 px (spans `meta.bumperSpan`; neutral metal + white-hot core: colour it with a tinted glow on top). A second call returns the same set; `getTextures()`; `destroyTextures()` destroys textures + sources and zeroes the canvases. Scratch canvases (noise tile, brush strip, hex tile) are released after the bake. PCB traces reuse `art.ts drawTraces` (same seed as the Canvas art).
- **Bake budget < 150 ms on a phone**: measured cold in headless Chromium at 810x1440 (9 px/u): median ~64 ms at 6x CPU throttle, ~42 ms at 4x. Full-surface work is what costs: never stroke hundreds of shapes across the playfield; bake one period into a tile at the *final* density and fill a `repeat` pattern with no `setTransform` (the stroked hex grid alone was ~65 ms; a scaled pattern + extra full-size layer was even slower). GPU upload happens on first render and is not counted.
- **Backend choice** (`render/factory.ts`, called from main.ts): `preferredRenderer` = `?renderer=canvas|pixi` (stored as `nnp-renderer`; `auto` clears it), else stored, else `pixi`. `webglAvailable()` probes a throwaway canvas first. If Pixi throws during `init`, the half-built app is destroyed, `#game` is replaced by `cloneNode(false)` (a canvas that had a WebGL context can't give a 2D one) and `Input.setCanvas` gets the new element. `<html data-renderer="pixi|canvas">` shows which one runs. The HMR `dispose` calls `renderer.destroy()`. Dev hooks: `__nnpR` = Pixi `{ app, layers }` or the Canvas `Renderer`; `__nnpRenderer` = the backend.

## PixiJS renderer (`src/render/PixiPinballRenderer.ts`)
- `app.init({ canvas: #game, preference: 'webgl', antialias, backgroundColor 0x05060a, resolution min(dpr, 2), autoDensity, powerPreference 'high-performance', autoStart: false })`. The game loop renders with `app.render()` inside `render()`; the ticker is stopped. `resize` calls `app.renderer.resize(W*s, CANVAS_H*s, res)` and then **overrides the canvas CSS size to exactly `W*s` × `CANVAS_H*s`** (autoDensity rounds to whole device px). That keeps the box identical to the Canvas path, so `Input` maps touches the same way (verified in Playwright: same rect, same L/R/plunger zones). `res` follows the governor quality like the Canvas DPR.
- Scene: `app.stage` [CRTFilter] → `cabinet` (scale = CSS px per world unit) → `worldContainer` (shake `dir*amp*cos(t*75)`, lock zoom about an eased focus, +`HEADER` y) → `bgLayer`, `insertLayer`, `structureLayer`, `emissiveLayer` [AdvancedBloomFilter, `blendMode 'add'`], `ballLayer`, `overlayLayer` (`glass` + `hud`). The `hud` is counter-transformed (`scale 1/zs`, `position -world/zs`) so the backglass never shakes. Both filters get `filterArea` = the screen rect (no bounds pass); `applyFilters()` drops the CRT in `lowPowerMode` (or with `crt.enabled` off) and sets the bloom quality. Settings: `visualConfig.pixi`.
- **Playfield rebake on resize**: `resize()` schedules (250 ms debounce, `rebakeTimer`, cleared in `destroy`) `checkPlayfieldDensity`: if `playfieldDensity(w, h)` (textures.ts) differs from `meta.pxPerUnit` by ≥ 25 %, `rebakePlayfield(px)` repaints only `playfieldBase` (old texture destroyed, canvas released) and the sprite gets the new texture at 90 × 160.
- **Plunger spring**: `drawSpring(x, top, floorY)` redraws the zigzag coil (8 segments) into one Graphics only when its top (rounded to 0.05 u) moves, so it compresses with the pull instead of scaling.
- **Snapshot only**: never import or read the Table here. Geometry comes from `snapshot.layout` (scene built lazily on the first `render`); zone swaps re-tint and show or hide instead of rebuilding.
- **No allocation in `render()`**: every Sprite / Graphics / Text is made in `init` / `build`, or once per lamp id the first time it appears (`addLamp`, a fixed set). Pools (`visualConfig.pixi.pools`): sparks 160, shockwaves 16, trail segments 29 per ball × 6 balls, popups 10. Text strings only change when their value does (cached `...Val`). Text is rasterised at `TEXT_SS` (6) px per unit and scaled down.
- Lamps: one view per `LampSnapshot.id` with the same filament easing as `Renderer.insert` (25 ms up, 110 ms down). Shot lamps are arrow strips (LO 5, RO 4) chasing by `phase`. `mode-root` has no decal: the ROOT ACCESS countdown (`this.root`) replaces the keys while `feedback.mode === 'root'`.
- DMD: a 448×36 offscreen canvas texture (`texture.source.update()`), redrawn only when its key (text, scroll column, blink, colour, invert) changes. Anims are simplified to labels (e.g. MEM BANK n/3, count-ups).
- Events: `recentHitEvents` → sparks (count per kind), shockwave rings (radius / alpha by `intensity`), flasher strobes (`FLASH_CUE`, same as Canvas), police strobe on `tilt`. The Pixi backend also owns an `Ambient` on `#amb`, fed by a reused `AmbientState` built from the snapshot.
- `destroy()`: `app.destroy({ removeView: false }, { children: true })` plus `destroyTextures()`; it is safe on a half-initialised app.
- **Impacts** (`impact()`, `visualConfig.pixi.impact`): bumper / sling events → sparks along the outward normal `n` (away from the surface, against the ball's impact), count `sparksMin..sparksMax` by `hard` = nearest ball speed / (0.7 × PHYS.maxSpeed); `capHot[i]` / `slingHot[i]` (1 → 0 over `capFlash` 0.11 s) for the nearest bumper / sling: white `hot` glow sprite, cap + ring tinted toward white; `kickMicro(n, amp)` = velocity impulse `-n·amp·freq` into a damped spring (`micro`, `freq` 34 rad/s, `zeta` 0.3, clamp `max` 0.7 u, substepped at 240 Hz in `stepMicro`) added to `worldContainer` on top of the Table's shake. Off under `prefers-reduced-motion`.
- **Trail** (`hist`, `visualConfig.pixi.trail`): the renderer keeps its own per-ball-slot ring buffer (Float32Array, `max` 30 samples, one per drawn frame, reset on a new ball id / held / warp / > 8 u jump) and cuts it to a **world length** (`length` 22 u, easing to `fastLength` 40 u above `fastAt` 0.7 × maxSpeed), so it looks the same at any frame rate. Taper by distance; segments overlap only 0.08 u (more showed additive bands). The snapshot `trail` is unused by Pixi.
- **Light pools** (`poolLayer` in bgLayer, above the AO, under bumper shadows / GI dip): additive `glowSprite` under each ball (alpha `lightPools.ball` 0.22), each bumper (×(0.35 + 0.65 × lit)) and each lamp part (× its level).
- **Light show** (`lightShow()`, `waves` pool of 4, `waveAt(x, y)` → shared `WAVE_OUT`): triggers on `multiplier` rising during play, `mode` → mb (from the scoop) / root, `jackpot` / `knock` events; attract waves every 1.9 s in menu / over. Each lamp part and multiplier-ring pad stores `x/y`; its level is `max(lamp, wave)` tinted toward the wave colour. `bloomPulse` (0..1, decays `bloomDecay`) scales `bloomScale` by `1 + bloomPulse·0.8` and brightness by up to +15%.
- **Ball contrast**: ball layer order pool(bg) … shadow, `halo` (black glow 3.8 r, alpha 1), sheen glow, chrome sprite, `rim` (Graphics at radius 1, scaled), `spec` glint. `emissive.alpha = 1 - duck(0.22) × busy` (balls > 1, overclock, bloomPulse). Checked with a Playwright luminance measure on a multiball + overclock + jackpot frame: ball disk-vs-ring contrast ~4.9–5.1 (top 10% pixels ~12.5) vs bumpers ≤ 3.3 (≤ 8.5). Re-check after making anything brighter.
- **Low power / perf guard**: `lowPowerMode` on Pixi = no CRT filter + bloom `quality` `lowPower.bloomQuality` (2) (bloom stays on). On both backends `setQuality` goes through `effectiveQuality(scale)` (caps at `visualConfig.lowPowerScale` 0.8; `init` calls `setQuality(1)` so a start-up `?lowpower` applies) and the Canvas `crtOn` is `crt.enabled && !lowPowerMode`. Sources: `?lowpower`, the `#opt-lowpower` setting (`nnp-lowpower`), or `PerfGuard` (`src/render/perfGuard.ts`, DOM-free, `tests/perfguard.test.ts`): EMA (k 0.1) of the rAF interval > 22 ms accumulated for 2 s of play/serve (pauses, menus, hidden tab, > 250 ms gaps reset it) fires once; main sets lowPowerMode + the checkbox, not saved. A manual toggle disables the guard for the session, and any saved `nnp-lowpower` (on or off) disables it from the start. A device capped at 30 Hz (iOS Low Power Mode) will trip it, on purpose. `?fps` → `visualConfig.pixi.showFps` readout in the hud.
- Perf (headless Chromium + SwiftShader, so the GPU side is a CPU emulation): JS cost of `render()` is ~1.9 ms median vs ~0.9 ms for Canvas. Real-GPU frame time is not measured here.
- `tests/snapshot.test.ts`: layout completeness + immutability, interpolated positions, lamps, lastHitMs on a real bumper kick, events delivered exactly once, zone swap, and a 40 s seeded game that is bit-identical with and without snapshots.

## Layout (backglass header)
Canvas is `W x CANVAS_H` (90 x 187): `HEADER = 27` units of backglass (NET-LINK.EXE window, DMD, `[||]` pause button `PAUSE_BTN`) above the 90x160 table. Renderer translates the table down by `HEADER`; `Input.tableY` maps pointer y back to table space (header taps ignored except pause via `onTap`). Physics coordinates are unchanged. Backglass is drawn last, unshaken. Inserts (arrows, target badges, combo ring, WARP lettering) are in `Renderer.drawInserts`.

## Coordinates
World is 90 x 160 units (9:16), **+y is down** (same as canvas; gravity is +y). Play area x∈[0,80]; plunger lane x∈[80,90]. Canvas is scaled by `min(vw/90, vh/160) * devicePixelRatio`. Mirrored right-hand parts use `x' = 80 - x`.

## Core physics constants (`constants.ts`)
- **Real-machine basis (`REAL`)**: 1 unit = 27 mm / 4.4 = `MM_PER_UNIT` 6.14 mm (ball diameter 4.4u = 27 mm). Gravity is derived, not tuned: `g·sin(6.5°)` in u/s² × `timeScale²` (0.685, a slightly slowed game clock for phone screens) = **85**. Change `REAL`, not `PHYS.gravity`.
- **Restitution**: the ball collider uses `CoefficientCombineRule.Min` with restitution 0.92, so ball-ball (steel on steel) is nearly elastic and every other contact uses that part's own value (flipper 0.275, sling 0.4, bumper 0.65, firewall 0.6, core 0.35, gate 0.25, plunger tip 0.2). Bumper/sling/core kicks set the velocity anyway.
- Gravity 85 u/s²; fixed step 1/120 s (accumulator in `Table.update`); speed cap 230 u/s.
- Ball: radius 2.2, restitution 0.3, friction 0.1, damping 0.04, **CCD enabled**.
- Flippers: kinematic, `roundCuboid` whose base cap is **centred on the pivot** (so it never moves and the inlane guides can end right above it with no resting pocket); length 18, rest 32° down, raised 22° up, 24 rad/s up / 14 rad/s down. Right flipper angle = π − left.
- **Flipper solenoid model** (`Table.moveFlipper`): the angular speed ramps `kickStart` 0.7 → `kickEnd` 1.25 × upSpeed across the stroke (the coil pull grows as its plunger seats; stroke ≈ 40 ms like a real full-power pulse). Reaching the top fires sfx `'eos'` once per press. Held: a ball hitting the face faster than `giveSpeed` (70 u/s) pushes it down (`flipDip`, `giveK` per u/s, max `giveMax` 0.12 rad) and the hold winding pulls it back at `giveDecay` 1.6 rad/s. Released: sfx `'flipdown'` when it lands on the rest stop. `flipOmega` (rad/s, + = up) drives the assist (`rising` = omega > 0.5). main.ts plays `AudioSynth.hum(side, on, REAL.holdPwmHz)` (≈83 Hz, the 1 ms / 12 ms hold PWM) while a flipper is held in play/serve, off when paused.
- Bumpers: static balls r=5.5, collision event → radial kick (min 80 u/s), +100 × multiplier. Coil recharge `BUMPER.recharge` 50 ms (`bu.cd`): a contact inside it is a passive bounce, no kick or score. `bu.coil` (1 → 0 over `coilPulse` 0.06 s) drives the ring pull-down in the renderer. Slings: kick 70 u/s along face normal, +10 — **only** when the ball is in front of the rubber face (`SLING.faceMin`, 5–95% along it) with an 0.08s cooldown; contacts on the back/top edges just bounce (this used to cause an endless outlane ping-pong).
- Plunger: hold to charge (0.9 s), release → 175–225 u/s. `start()` no longer auto-launches: the first ball waits in the lane so the skill shot is available (the HUD hint says so). Drain: y > 158 and x < 80.
- Lane gate (`GATE`): a segment from the divider top (80,62) to the outer wall (90,52), disabled while serving and enabled once the ball rises above y=47, so a ball can't fall back into the lane; a weak launch that never gets that high just returns to the plunger.
- Geometry rule: every gap the ball must pass needs > 4.4u (ball diameter) with margin. The inlane guides start at y=122 so the outlane gap at the sling's bottom corner is ~5.4u (at y=120 it was 4.35u and trapped balls). The dead-spot sweep test enforces this.
- Ball save (`GAME.ballSave` 6s after a plunger launch, once per ball, zone 1, not when tilted) and ball search (`GAME.ballSearchAfter` 3.5s motionless and not cradled → free kick; `Table.ballSearches` counts them, tests require ~0).

## Net-Warp state machine
`Phase = menu | serve | play | drained | warp | over`.

```
ZONE 0 NEON STREET GRID (3 bumpers, 1x)
  bumper hit or orbit pass by the unlit portal (ball moving down within 0.7*vortexR, 1s cooldown, +50)
    -> warpCharge++ ; at warpNeed (= 3 + 3*warpsThisBall) -> warpLit ("WARP READY")
  warpCharge/warpLit persist across balls (reset only by start()).
  portal at the LEFT ORBIT exit (8,52). After WARP.litGrace (1.2s) the lit portal pulls the ball in
  (vortex within 11u, up to 420 u/s^2) and captures it within r=4.2:
    -> warpsThisBall++, ball snapped into the portal, shake, sfx 'warp', beginWarp(1)
phase 'warp' (WARP.duration 1.8s, physics frozen; ball shrinks into the portal, tunnel + dial-up dialog)
  at progress >= 0.5: setZone(1) (rebuild bumpers, enable firewall), ball re-spawns at WARP.entry (40,36)
  at end: phase 'play'
ZONE 1 MAINFRAME CORE / GEOCITIES VOID (4 bumpers, zoneMult 2x -> 3x after jackpot)
  bumper hit -> jackpotHits++ ; at JACKPOT.hitsToLight (4) -> jackpotLit ("CACHE OPEN")
  ball within JACKPOT.r while lit -> +2500 x CURRENT mult, then zoneMult = 3, hit-stop 20ms
  hazard: kinematic FIREWALL bar sweeping x = 40 ± 26 at y=84
  points scored here also accumulate in `bank`
  drain (not tilted) -> NOT a lost ball: score += returnBonus(1000) + bank*0.5, beginWarp(0) (1.3s),
           then zone 0 `serve` with ballsLeft unchanged.
  drain while TILTED -> normal ball loss, bank forfeited.
Normal drain (zone 0): ball save if within 6s of launch (once per ball), else ballsLeft--, 'drained'
  → respawn (resetBallState: zone 0, mult/combo/tilt/save reset) or 'over'.
```
`totalMult = streak multiplier (×1..8, +1 per 5 bumper hits) × zoneMult × (overclock ? 2 : 1)`.
`Table.update` stops simulating the rest of a frame as soon as a warp or hit-stop starts.

## Barroom ruleset (flow + stop-and-go + clear shots)
Three "shots" drive everything and are always visible as chasing arrow inserts:
- **LO** left orbit (ball passes the portal at (8,52) moving down, also charges LINK in zone 0), **RO** right orbit (ball within `LOCK.shotR` of the scoop (72,54), speed > 40), **CORE** (a direct tower hit).
- **Shot chain** (`litShot`, `chain`, `chainT`): `litShot` cycles LO → RO → CORE. Making the lit shot: `chain++`, `litShot` advances, window refills to `CHAIN.window` (7 s), pays `CHAIN.base`(500) × min(chain, 8) × mult, DMD "CHAIN Xn", `chain` sfx pitch climbs. Any other shot pays 100 and neither advances nor refills. Timeout → `chain = 0`. Arrow colours (`Table.shotState`): yellow = chain, gold = jackpot, white = super jackpot, acid = lock, magenta = ROOT.
- **Core tower** (`CORE`, centre (40,77)): static convex hull with a *pointed* top (nothing can rest on it), collision event → radial kick, +250 × mult, shot CORE. Zone 0: each hit is `coreProgress`++ (cracks drawn, LEDs amber → red); at `CORE.hitsPerLock` (3) → **breach**: `lockLit`, `breaches++`, anim 'breach'. Zone 1: hits count toward the CACHE jackpot instead. The tower never changes the dead-spot sweep (it must stay clear of the bumper at (40,60) by > 4.4u and of the firewall at y=84).
- **WWW rollover lanes** (`SKILL.laneX` at y=9): rolling a lane lights it (+50), all three +1000 and reset. Any plunge crosses them.
- **Skill shot**: each fresh serve picks a random band (`skillBand`, width 0.15, 0.38–0.9) on the plunger power gauge drawn in the lane; releasing inside it sets `skillArmed`, and the ball's first lane rollover pays `SKILL.score` 5000 × mult, +1 core charge, anim 'skill'. Missing the band gives a SysOp insult (50%).

### Lock → multiball → ROOT ACCESS state machine
```
lockLit (core breached, zone 0, no multiball, locks < 3, one ball in play)
  ball within LOCK.pullR is pulled in; within LOCK.r -> holdBall(): body disabled, ball.held = LOCK.hold (1.0 s; 1.2 s for the 3rd)
      'stop-and-go': sfx lockhold (rising riser + accelerating heartbeat), DMD anim 'lock' (memory bank loading),
      camera zoom builds (Table.zoom -> renderer scale about the scoop), vignette + heartbeat frame
  finishHold(): locks++, lockLit=false, coreProgress=0, +1000 x mult, sfx lock (bolt clunk)
      locks < 3 : ball removed, fresh ball to the plunger lane (phase 'serve', new skill band, tilt cleared)
      locks == 3: startMultiball()
MULTIBALL (multi='mb', "OVERCLOCK MULTIBALL")
  first ball fed from the scoop (LOCK.feed) at once, 2 more every MULTI.releaseGap (0.45 s) via `queue`
  ball save for MULTI.saveTime (12 s): a drained ball is re-fed (no ball lost)
  jackpot round: shots LO/RO/CORE each pay jackpotValue = 5000 + 2500*mbLevel (x totalMult) once; all 3 -> mbSuper (lit on CORE)
      super jackpot = 25000 + 5000*mbLevel (x totalMult), then the round resets and mbLevel++
  warp capture, lock and the zone-1 portal are disabled while multi != 'none'
  ends when only one ball is left (balls + queue == 1): locks=0, 'MULTIBALL OVER'. The last ball then drains normally (ballsLeft--)
  mbPlayed++ at start (ROOT key L)
ROOT ACCESS (wizard)
  keys: L = a multiball played (mbPlayed>0), C = core breached ROOT.coreBreaches (3) times, M = a zone-1 jackpot collected
  all 3 keys + zone 0 + one ball in normal play (not cradled) -> startRoot(): keys spent, multi='root', rootT = 35 s, 3 balls (queue)
  totalMult x ROOT.mult (3); every LO/RO/CORE shot +2000; each bumper/core hit +0.35 s
  a drain costs 3 s and the ball is re-fired at once (never lost); timer <= 0 -> endRoot(): extra balls removed,
      bonus ROOT.bonus (10000) x rootRuns, DMD count-up. Keys reset so it can be earned again.
```
Keys/locks/breaches persist across balls and reset only in `start()`.

### Scoring progression (base × `totalMult`)
sling 10 · bumper 100 · core 250 · orbit/link pass 50 · lane 50 (WWW 1000) · lock 1000 · chain 500×step · skill shot 5000 · zone-1 jackpot 2500 · multiball jackpot 5000+ · super 25000+ · ROOT shots 2000 (×3 mult) · root bonus 10000×runs · zone-1 return 1000 + ½ bank.
**Replay knocker**: `REPLAY.scores` = [25000, 100000]; crossing one gives `ballsLeft++` (extra ball), alert, anim 'knock', sfx `knock` (loud synthesized solenoid crack + cabinet boom) — every score change goes through `Table.gain()`.

### Multi-ball plumbing
`Table.balls: Ball[]` (`body`, `collider`, `trail`, `x/y/vx/vy` refreshed every update, `held`). `ballPos/ballVel` and the private `ball` getter follow `balls[0]` (tests rely on them). Collisions map via `byHandle`; ball-ball contacts are ignored. `ballStep(b)` holds all per-ball rules (a ball removed earlier in the same tick is skipped). `spawnBall(at?)` replaces every ball with one fresh ball; `addFeedBall()` adds one at the scoop feed. Phase stays 'play' through lock holds, multiball and root access; only the lane-return -> 'serve' check requires a single ball.

### SysOp personality + DMD animations
`Table.say(key, prio)` shows a short line from `sysop.ts` (rate-limited ~3 s unless forced; quips > 17 chars scroll from their own start at `MARQUEE_SPEED` 52 cols/s and the alert lasts the whole scroll; kind 'sysop' = terminal green). Events: start, fast drain (< 6 s after launch), drain, ball saved, skill / skill miss, nudge, tilt warn / tilt, core cracking / breach, lock, multiball start/end, jackpots, chain, replay, ROOT start/end, game over. `sayAfter()` queues a line to appear after a takeover animation. `Table.playAnim(kind, dur, n)` takes over the DMD (renderer `dmdAnim`): 'lock' (3 memory banks loading + static), 'mb' (static -> OVERCLOCK -> MULTIBALL + bouncing balls), 'skill' (starburst), 'root' (typed `> SUDO SU` then inverse-flash ROOT ACCESS), 'rootend' (score count-up), 'breach' (FIREWALL cracks -> BREACHED), 'knock' (inverse REPLAY! -> EXTRA BALL), 'jackpot' (value count-up). Dots are batched per colour (`dp`/`dtext`/`dflush`).

### Tactile polish
Layered transients (`AudioSynth.noise` = filtered noise bursts) under flip / bumper / sling / plunger / nudge / drain / core / lock; plunger sfx and haptic scale with pull power (`n` = 0–10). Camera recoil: flipper press `shake(0,1,0.22)`, plunger release `shake(0,1,0.6–1.7)`, plus the lock/jackpot zoom (`Table.zoom`, renderer scales about an eased focus). `HAPTICS` in main.ts maps every new sfx (lockhold pattern, mbstart, knock 170 ms, root...).

### Arcade initials
Game over with a top-5 score (`nnp-scores` JSON `[{n,s}]`, `nnp-init` last initials) shows `HIGH_SCORE.EXE`: three ▲/▼ slots (tap or ↑↓, ←→ move, type A–Z, Backspace, Enter/SAVE), then the leaderboard with the new entry highlighted and RESTART. `Input.blocked` is on while any dialog is up; P/Esc pause is ignored while typing.

## Game-feel tuning (`COMBO`, `NUDGE`, `FEEL`, `WARP`, `JACKPOT`)
- **Hit-stop**: `JACKPOT.hitStop` = 0.02 s; `Table.update` skips physics while `hitStop > 0`. Warp entry freezes physics for the whole transition instead. Bumpers don't use it, to keep flow.
- **Camera micro-shake**: `Table.shake(dx,dy,amp)` sets direction + amplitude (cap `FEEL.shakeMax` 2.2u, decay `FEEL.shakeDecay` 14/s); renderer applies `dir * amp * cos(t*75)`.
- **Ball trail**: last 18 positions with speed; additive strokes, colour cyan→magenta→white and width scale with speed.
- **Forgiving flippers** (`Table.assist`): while a flipper is rising, a ball just above it (reach `assistMargin` 0.9u, `assistMarginCoyote` 2.6u within `coyote` 0.09s of the press) is accelerated toward tip speed (`assistGain` 0.7, `assistFrac` 0.3). **Cradling**: held (not rising) flipper + slow ball (<45 u/s) on its surface → linear damping 3.
- **Combo / overclock**: hits within `COMBO.window` 1.6s chain; at 8 → "DIAL-UP OVERCLOCK" for 8s (2× score, 1.25× kicks). Audio pitch rises ~1 semitone per combo hit.
- **Nudge**: swipe up (≥ max(60px, 12% of table height), <350ms, mostly vertical), tap top 10% of the table (left/centre/right third → push direction), keys ↑/W/N (Shift-L/R sideways). Ball gets Δv (±12, −18); cooldown 0.25s; `tilt += 0.4`, decays 0.15/s; warning at 0.7, TILT at 1.0 (flippers dead until the ball drains).
- **Touch feedback**: edge glow on pressed flipper zones and the lane; flippers flash white while held.

## Character select
- Flow: menu button → `show('select')` (mode `'select'`, `selectFrom` remembers menu / over for BACK) → DROP QUARTER → `SelectScreen` plays the 1 s VS slam, then `onConfirm(c, tag)` sets `table.player = profile(c, tag)`, `career.beginGame()`, `table.start()`. Game over: RESTART keeps `table.player`; `#chg-btn` (CHANGE PLAYER) re-opens the select.
- `Table.player` (`PlayerProfile | null`) only affects text: `callout('launch'|'combo'|'tilt')` replaces the start SysOp greeting, the DIAL-UP OVERCLOCK alert text and the TILT WARNING text, with `Alert.color` = the player's colour (the renderer's DMD uses `own ?? kind colour`). Backglass title bar shows `P1 HANDLE`. **Stats are cosmetic**: a test asserts identical simulation for both players. Keep it that way, the leaderboard and career REP share one scale.
- Storage: `nnp-char` (last confirmed id), `nnp-tag-<id>` (3 letters A–Z; shorter input falls back to the default tag). The initials entry on game over defaults to `table.player.tag`.
- DOM: `#select` is a sibling of `#overlay` in `#stage`, sized by `Renderer.resize` (same width / height / `font-size = 4 world units` rule). Accent comes from the CSS vars `--a` / `--b` set per character. The bio drawer scrolls (`.bio-body` is exempt from the touchmove guard in `input.ts`). The tag `<input>` re-enables `user-select` (the body disables it, which stops iOS typing). New sfx: `select`, `confirm`, `bio` (+ haptics). The DMD font has a `·` glyph for the callouts.
- Adding a character: append to `CHARACTERS` (the cards, hero and tests pick it up; the backdrop motif alternates by index parity).

## App shell (main.ts)
- Overlay modes: menu / over / paused / dex (+ the separate `select` screen, see Character select). Enter or Space activates the dialog button (debounced: the focused button can also fire a native click). While a dialog is up `Input.blocked` ignores game keys.
- Pause: P / Esc, the backglass `[||]` button (`PAUSE_HOTSPOT`, consumed via `Input.onTap`), and automatically on `visibilitychange` (app switch / phone call).
- Settings: Sound, Vibration, CRT and Low power checkboxes, persisted in localStorage (`nnp-sound`, `nnp-vibe`, `nnp-crt`, `nnp-lowpower`, `nnp-best`) through a try/catch wrapper (private-mode Safari can throw). Haptics map in `HAPTICS` (Android only; iOS Safari has no Vibration API).
- `#stage` is inset by `env(safe-area-inset-*)`; the renderer sizes the canvas from `#stage`, not the window.

## Career (persistent goals) — `src/career.ts`
- `Table.stats: GameStats` (reset in `start()`, never read by rules) counts per game: warps, skills, locks, multiballs, mbJackpots, supers, cacheJackpots, breaches, roots, replays, overclocks, wwwSets, maxChain, maxStreak, bumpers, tilts. Add a counter where the event happens when a new exploit/mission needs one.
- `RANKS` (9, LURKER 0 → ROOT 14000 REP), `EXPLOITS` (18, `{id, name, hint, rep, test(stats)}`), `MISSIONS` (12). Stats seen by tests = `CareerStats` (GameStats + score + over).
- REP: first-time exploits (`rep` each), daily mission `DAILY_REP` 150 (once per local date; `streak` counts consecutive days and reads 0 once a day is missed), and at game over `floor(score / SCORE_PER_REP 1000)`.
- Daily mission = `MISSIONS[(dayNumber * 7919) mod 12]` (same for everyone on a date, every mission within 12 days).
- main.ts: `career.beginGame()` on start; `career.check(...)` every 0.25 s while playing → `CareerEvent`s queued and shown one at a time on the DMD (`showAlert` prio 6, after any takeover anim / important alert; sysop quips can be overridden) with sfx/haptic `'unlock'`; `endGame()` on phase 'over' → `GameSummary` (REP, promotion, new exploits) on the game-over screen. Saved as JSON `nnp-career` (`v: 1`); unknown/malformed entries are dropped on load, a corrupt save starts fresh.
- UI: `rankPanel()` (clearance bar, REP, next rank, daily + streak, EXPLOITS.DB button) on the menu and game-over board; overlay mode `'dex'` lists exploits (`???` until found), BACK returns to `dexFrom`. `.dex` is the only element allowed to scroll (input.ts touchmove guard).

## PWA (installable, offline)
- `public/manifest.webmanifest` (fullscreen, portrait, icons incl. maskable) + `apple-touch-icon` meta in index.html.
- `dist/sw.js` is generated by the vite plugin: precaches every bundle + public file + `index.html`; cache `nnp-<hash of file list + build time>`, old `nnp-*` caches deleted on activate; navigations network-first (refreshing the cached page), everything else cache-first with `ignoreVary` (preview servers send `Vary: Origin`, which made module scripts miss the cache offline).
- Registered only in production builds (`import.meta.env.PROD`), so the dev server never serves stale code. `beforeinstallprompt` → INSTALL button on the menu.
- `@types/node` is a dev dependency only for `vite.config.ts` (`/// <reference types="node" />`).

## Remaster tech (frame pacing, aspect, classic toggle)
- **Fixed tick + interpolated rendering**: `Table.update` snapshots every ball (`ox/oy`) and both flipper angles before each 120 Hz step; after the loop `interp()` sets `alpha = acc / PHYS.dt` and the draw positions `b.rx/ry` and `leftDraw/rightDraw`. The renderer draws balls, trails and flippers from those, never from `x/y`/`leftAngle` (rules still use the physics values). `snap` (warp phase, a step that started a warp/hit-stop) and any jump > `TELEPORT` (8u, spawn / scoop feed) draw the ball where it is. Tests check alpha, the lerp, teleports and that 240 Hz vs 60 Hz frames give the same simulation.
- **Hor+ with a gameplay cap**: the table is always 9:16 (like a remaster capping aspect so the rules can't change); extra screen area is purely decorative (`Ambient`). Input is window-level and maps through the game canvas, so taps on the surround behave as before.
- **Frame governor** (`GOVERNOR`): EMA of update+draw CPU ms per frame (not the frame interval, so 30 Hz low-power caps don't count); > `budgetMs` 10 for 2 s → next level of `levels` [1, 0.8, 0.65, 0.5] via `Renderer.setQuality` (multiplies the capped DPR, never below 1 device px per CSS px; rebuilds the static layers); < 45% of budget for 12 s → one level back up. Level ≥ 2 sets `Ambient.lite` (no rain). Only sampled during play; reset while paused / in menus / hidden.
- **Classic toggle**: `Renderer.crtOn` (settings checkbox `#opt-crt`, `nnp-crt`, default on) gates the CRT overlay.

## Rendering: physical cabinet look
- **Three baked layers per zone** (`Renderer.staticFor(zone, 0|1|2)`, key `zone*3+layer`, rebuilt on resize / quality change): layer 0 `buildSurface` = clearcoat playfield (lacquer gradient clipped to `playfieldPath`, GI light pools, diagonal sheen, grain, rail inner shading); layer 1 `buildStatic` = printed art (skyline, traces, hazard stripes), `bakeShadows` (bumpers from `ZONES[z].bumpers`, both slings, CORE hull) and `rails` (cast shadow, gunmetal body, lit bevel, baked neon strip). Layer 2 `buildOverhead` = the wireform, baked only for the strip `WIRE_BAND` (y 18–42). Frame order: surface → `drawBackdrop(…, fade 0.6)` (grid + rain read as reflections) → art layer → live parts → ball → wireform → flasher domes.
- **Overhead wireform** (`WIRE`, `wireAt(t)`): a visual-only chrome "backbone" bridge with no collider. It is a quadratic curve from a bracket on the arch rail at (0.6, 36), through control point (45, 22), to (89.4, 36), and passes between the ROOT keys and the bumper tops in both zones. Height `h0` 2.2 → `h1` 3.6 (in `SHADOW` multiples) sets the offset of its baked shadow (`wireShadow`, in `bakeShadows`), so the shadow falls further from the wire mid-span. `drawWireform` runs after the ball: it blits the band, moves 4 data packets along the fibre (faster with the combo) and re-adds the layer additively while a flasher fires (chrome glint). Keep the curve clear of anything the player must read.
- **Sling caps**: a raised printed plastic (the triangle inset 13% toward its centroid) drawn over the live sling and under the chrome posts. It has racing stripes parallel to the rubber face, a moulded bevel and gloss, and a live shadow at 1.5 × `SHADOW`. It lights from underneath with `s.flash`.
- **One light rig**: `SHADOW` {0.55, 0.95} is the offset every raised part's shadow uses (baked ones, the flipper shadows, the ball's contact shadow). New raised parts should use it.
- **No live `shadowBlur` at all**: `Renderer.blur()` returns 0 for the live canvas, and `neon()` on the live canvas falls through to `neonLite()` (stacked translucent strokes). Glows on the live canvas are `bloom()` light pools. Real blur is only for the baked layers and sprites. With every insert lit, this halved the draw time (≈62 → ≈28 ms/frame on the headless software rasteriser).
- **Sprites** (`Renderer.sprite(key, r, paint)`, cleared on resize): pre-rendered gradient-heavy parts drawn with one `drawImage`. Right now these are the bumper chrome ring + housing (`bumper-base`, scaled down while the coil pulls) and the glass dome shading + glint (`bumper-glass`). Colour fills, the neon ring, blades, LEDs and the label stay live.
- **Flippers**: pearl bat drawn 0.2u wider than its collider (`body(grow)`), `pal.primary` rubber ring (white while held + a bloom), specular streak, chrome pivot, two-layer cast shadow.
- **Decal callouts** (`Renderer.decal(text, x, y, size, color, target, align)`): an unlit decal is a dark plate with coloured print; a lit one fills the plate, adds a hot centre and a bloom, and knocks the text out dark once the level is > 0.5. The level is smoothed by `lamp(x, y, target)`, the same filament model `insert()` uses, keyed by position. Used for WARP, LINK DEAD/ENTER LINK, CORE/BREACH/JACKPOT/SUPER, MEM/LOCK/JACKPOT, ROOT KEYS, MULT and SAVE (`drawSave`). The static printed SAVE is gone.
- **Flasher domes** (`Renderer.flashers`, (6.2, 8.6) and (83.8, 8.6)): fx cues map to strobe counts per side (jackpot 2/2, skill 3/3, knock 4/4, warp 2/0, lock 0/2, breach 1/1), strobing every 0.12 s, with `v` decaying at 8/s. Each strobe gives a playfield wash bloom after the art layer, the dome drawn after the ball (`drawFlashers`: bezel, tinted glass, white-hot core) and a glint plus a coloured rim arc on each ball facing the dome. Colour: left `pal.secondary`, right `pal.primary`.
- **Touch glow**: additive, alpha 0.3, only from y = 96 down (it used to be a full-height slab).
- **Launch hint** (`Renderer.drawHint`): dark pill at y≈117 (below the 1-2-3 inserts, above the flipper zone), fades in 0.45 s into the serve and out as soon as the plunger is held. Copy from main.ts uses `Input.touchUI` (initial `pointer: coarse`, then last input: pointer type vs keyboard).
- Dev hooks: `window.__nnp` (Table) and `window.__nnpR` (Renderer), dev server only — handy for dumping baked layers (`__nnpR.staticFor(0, 1).toDataURL()`).

## Art-pack sprites and Heat touches
- `Renderer.artOn = { ball, sling, bumper, scoop }` draws `pinball-chrome`, `slingshot-left/right`, `bumper-56k` (+ palette-coloured underglow, since the sprite is one colour scheme) and `vortex-saucer` when decoded; otherwise the drawn parts. Slings keep the live rubber band on the collider face and an additive kick flash. Flippers, core tower and plunger were tried/skipped on purpose: the flipper sprite is 2.6:1 vs the ~7:1 collider and loses the held flash; the other two are state-driven.
- **BUSTED**: `Table.busted` is set when the last ball drains while tilted (presentation only, cleared by `start()`); main.ts shows `alley-heat.webp` + BUSTED instead of GAME OVER and the SysOp says `busted` at prio 5, above SKILL SHOT / jackpot / tilt alerts (the game-over `over` quip is skipped so the busted line keeps scrolling; a test checks it). The `tilt` FxEvent (nx 1 = TILT, 0 = warning) makes `Renderer` strobe the flasher domes red/blue (`police`), overriding `flasherColor`.

## Visual / audio notes
- **GI dip**: `Table.giDip` (0..1, decays 3.2/s) is set when a big coil fires (plunger release 0.5, breach 0.6, lock 0.7, knocker/multiball/root 1). `Renderer.drawGiDip` darkens the art with a 30 Hz shimmer *under* the inserts, which stay bright like controlled lamps.
- **Lamp fade**: `Renderer.insert()` smooths each insert's level per position (`lamps` map): ~25 ms rise, ~110 ms decay, like incandescent filaments.
- Performance: DPR capped at 2; static layers are cached per zone (`Renderer.statics`); there is no live-canvas `shadowBlur` (see above). Uncapped blurs of 100+ device px used to be the main frame cost.
- Draw order puts the ball after the DMD/HUD so it is never hidden in the upper arch.
- Palettes live in `ZONES[].palette` (zone 0 cyan/magenta/acid-green on #070812; zone 1 acid-green/amber on near-black green). Static layer is rebuilt on zone change/resize.
- DMD: 112×9 dots drawn from the 5×7 bitmap font in `dmdfont.ts` (static if it fits, else marquee); flashing alerts stay visible while paused; alerts via `Table.showAlert(text, kind, dur, prio, scroll)` (higher prio not overridden); `Table.anim` takes the whole display over (see SysOp section).
- Modem handshake (`audio.ts` `'warp'`): DTMF dial → 1300/2100 Hz answer tones → random-frequency screech → 8-note arpeggio, ≈1.8s to match `WARP.duration`.
- CRT overlay (scanlines + vignette) is pre-rendered in `buildCrt` and drawn in screen space (not shaken).

## Gotchas
- Rapier throws a WASM `unreachable` if you touch a removed body: anything that can remove balls mid-loop (root end, drains) must go through the `byHandle` guard at the top of `ballStep`. Held balls have their body disabled (`setEnabled(false)`), so collision events never fire for them.
- Tests: `start()` leaves the ball in the lane; use `t.start(); t.launch(p)` (see `go()` in tests) when a rule needs a launched ball. Balls bouncing around during a `run()` can score shots/chain on their own — reset `chain`/`mbDone` before asserting exact values.
- Collision events only fire for colliders with `ActiveEvents.COLLISION_EVENTS` (ball, bumpers, slings). Bumpers are rebuilt per zone: remove from `kickers` before `removeCollider`.
- Audio goes through a DynamicsCompressor (many overlapping oscillators would clip). Must be created inside a user gesture (iOS Safari); `AudioSynth.unlock()` is called from input handlers.
- Rapier compat bundles the WASM as base64, hence the ~1.5 MB chunk warning (expected).
