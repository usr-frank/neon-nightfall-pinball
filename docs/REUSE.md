# REUSE.md: what to take out of Neon Nightfall Pinball

A moving-day inventory of everything in this repo that is worth reusing in another project: code, tools, asset pipelines,
music, techniques, hard-won gotchas and the machine setup that made it all run. Live game:
<https://usr-frank.github.io/neon-nightfall-pinball/>. The full technical spec of the code is `CLAUDE.md`; this file is the
"what is worth stealing, and how" index on top of it.

**Licence:** the code and original assets are MIT (`LICENSE`). Two caveats before reusing assets commercially: (1) the
painted art in `public/art/` (portraits, logo, tavern, sprites) was image-model generated and the 13 SFX clips in
`public/sfx/` came from outside packs; the repo does not record their provenance, so check them before shipping them in
something else (the code, the Blender-built art, the music and the synthesized sounds are all original); (2) the music is
original, made with the music skill (see section 4), whose bundled sample banks and Surge XT sounds need no credit.

Contents: 1 Code modules · 2 Rendering techniques · 3 Build, asset and CI tools · 4 Music · 5 Audio · 6 UI patterns ·
7 Process lessons · 8 Gotchas (read before you hit them) · 9 Toolchain recipe · 10 Known issues · 11 Keepsake archive

---

## 1. Code modules you can lift (TypeScript, strict, no framework)

"DOM-free" = runs in Node, so it is testable headless. Lines are current. The test that covers each is in `tests/`.

| File | Lines | What it is | Depends on | Reuse it for |
|---|---|---|---|---|
| `src/ghost.ts` | 229 | **Tiny saved replays**: a whole game = seed + uint16 dt + uint16 controls per frame + events + checksums (~28 KB for 90 s), plus `GhostPlayer` and a `DemoBot`, `seeded` (mulberry32), `quantDt` / `quantPull` | `Table` types only | Any deterministic game: replays, ghosts, attract mode, bug repros, anti-cheat. `tests/ghost.test.ts` |
| `src/replay.ts` | 333 | **Instant replay** from recorded snapshots: ring buffer, highlight weighting, clip merging, slow motion, interpolation, once-only event delivery, bounded memory | none | Highlight reels / kill-cams in any game that has a render-snapshot. `tests/replay.test.ts` |
| `src/render/snapshot.ts` + `types.ts` | 520 + 415 | **Renderer contract**: the sim publishes an immutable `RenderSnapshot` each frame; renderers never read the sim. Drains the visual-event queue exactly once (`recentHitEvents`), interpolated draw positions, lamp list, deep-frozen static layout | none | The architecture that let one game run on Canvas 2D, Pixi and Three.js. Copy the *pattern* (types first, one builder, a bit-identical-with-and-without-snapshots test) |
| `src/render/factory.ts` | 103 | Backend choice + fallback chain three -> pixi -> canvas, recreating the canvas when a context was lost | the renderers | Any "try WebGL2, degrade gracefully" app (note the `cloneNode(false)` trick, section 8) |
| `src/governor.ts`, `src/render/perfGuard.ts` | 60 + 29 | **Adaptive quality**: EMA of CPU ms per frame -> resolution level ladder (down fast, back up slowly); rAF-interval guard that flips low-power once | none | Any canvas/WebGL game on phones. `tests/perfguard.test.ts` |
| `src/motion.ts` | 107 | **Shake-to-nudge** from `devicemotion`: threshold + refractory + re-arm, device-to-screen axes by orientation, iOS sign flip, timing from arrival times (never `event.interval`) | none | Any "shake the phone" input. `tests/motion.test.ts`. iOS permission pattern is in `main.ts` (`requestMotion`) |
| `src/wirePath.ts` | 76 | Catmull-Rom path through control points, resampled by arc length, binary-search `trackAt` | none | Rails, tracks, splines that the physics and the renderer must share exactly |
| `src/career.ts` | 191 | Persistent goals: ranks, achievements ("exploits"), daily mission by date, streaks, REP; storage + clock injected | none | Meta-progression in any small game. Ships with `tests/table.test.ts` cases |
| `src/apca.ts` | 74 | **APCA-W3 0.0.98G-4g contrast** + `readable(hex, against, target, mode)` that nudges a colour just enough | none | Accessible neon-on-dark palettes. `tests/apca.test.ts` checks the published reference values |
| `src/theme.ts` | 36 | Palette -> CSS custom properties; `neonCss(hex)` = `color(display-p3 ...)` on wide-gamut screens | none | Theming a DOM UI from game state |
| `src/face.ts` + `src/faceArt.ts` | 188 + 261 | Reactive 24x28 pixel-art portrait painted in code: a priority/timer expression director plus a per-character style painter | none | Any HUD avatar that reacts to game events. `tests/face.test.ts` |
| `src/burnWipe.ts` | 113 | **Burn-through screen transition**: CSS mask from a noise + distance field thresholded by a moving front, plus a spark/edge canvas | DOM | Dramatic scene change between DOM screens |
| `src/faceFlight.ts` | 52 | **Shared-element flight**: fly a copy of one element to another's rect, re-reading the target each frame | DOM | Card -> HUD, score -> panel handoffs |
| `src/portraitLight.ts` | 193 | A flat painted portrait **relit in WebGL1** from its own luminance (Sobel normals, swinging key light, rim lights, parallax from device tilt), with `<img>` fallback | WebGL | Hero art with life, no 3D asset |
| `src/slamFx.ts`, `src/tavern.ts` | 150 + 282 | 2D-canvas particle slam from a sprite sheet; animated canvas backdrop with 30 fps cap and static reduced-motion frame | DOM | Menu backdrops, impact bursts |
| `src/music.ts` | 242 | **Seamless-loop music player** for Web Audio: AAC loop windows, sample-locked intensity layer, crossfades, ducking, muffle/pause filter, decode-on-demand memory management | Web Audio | Any web game soundtrack. `tests/music.test.ts` uses a fake AudioContext (copy it) |
| `src/audio.ts` | 478 | **Synth + sample hybrid SFX**: every sound has an oscillator/filtered-noise version, recorded clips override it when decoded; compressor on the master; iOS unlock; combo pitch climb | Web Audio | Procedural SFX without assets, with upgrade path |
| `src/input.ts` | 168 | Pointer-event multi-touch + keyboard -> controls; drag-to-pull plunger, swipe/tap nudge, locked viewport | DOM | Mobile arcade controls |
| `src/dmdfont.ts` | 34 | 5x7 bitmap font as columns for a dot-matrix display | none | Retro displays |
| `src/sysop.ts`, `src/characters.ts` | 42 + 178 | Event-keyed one-liner director with rate limiting; character data + inline SVG portraits with namespaced ids | none | Narrator / announcer personalities |
| `src/assets.ts` | 32 | Lazy decoded-or-null image loader with `onArtLoad`, so every caller keeps a drawn fallback | DOM | Progressive art loading |
| `src/visualTest.ts` | 246 | **Dev-only visual test hook** (`?visualTest=1`): stage a frozen state, measure ball/background contrast, upscaled region captures, hold/step the animation | dev | A pattern for screenshot-driven art review; gated by `import.meta.env.DEV` so it is not in production |

**Physics/game rules (`src/table.ts`, 2162 lines)** are not drop-in, but they are a reference for: fixed 120 Hz step with
interpolated drawing; Rapier 2D with CCD, restitution combine rules, kinematic flippers with a solenoid model; a
physics-hook one-way gate (`FILTER_CONTACT_PAIRS`); balls that leave the 2D physics to ride a 3D wire and rejoin;
a sealed second physics island (the BBS door) inside the same world; multi-ball plumbing; a deterministic rules RNG;
ball-search and dead-spot sweeps in tests.

## 2. Rendering techniques (each documented in `CLAUDE.md` with measured numbers)

- **Three.js and Pixi v8 sharing one WebGL2 context** (`ThreePinballRenderer` + `PixiPinballRenderer`): `resetState()` on
  each side before it draws; Three clears only depth; Pixi draws the table into a RenderTexture, Three draws 3D parts over
  it, Pixi draws the HUD on top. Camera fit by projecting the table corners and premultiplying an NDC correction so a
  flat texture registers exactly on the z = 0 plane.
- **Selective bloom**: bloom layer + half-res glow target + `UnrealBloomPass` with clamped high-pass, composited
  premultiplied. Plain luminance thresholds fail (lit chrome is as bright as neon).
- **Clear-coat playfield shader** (`playfieldSurface.ts`): tile + AO + brushed sheen + 16 live lights fed per frame +
  wear map. **Rolling chrome ball** (`ballShader.ts`): equirect environment, per-slot quaternion rolled by displacement,
  live glints, wear. **Glass over the table** (`glassSurface.ts`): dust lit only by live lamps + parallax room reflection.
- **Baked lighting in Blender, blended live**: per-lamp irradiance lightmaps rendered straight down (`build_lightmaps.py`,
  13 channels in 5 RGB tiles, sqrt-encoded) summed per frame by lamp level; baked AO; baked rails with normals and gloss
  packed in a second atlas (`LitParts`), lit per pixel by the live light list.
- **Mirror-pass reflections** of 3D parts in a flat surface (negative scale + clipping plane, half-res target, additive).
- **Hit grade filter** (`hitGrade.ts`): chromatic aberration + saturation kick, only attached to the stage while active.
- **Animated backglass from two baked maps** (`backglass.ts`): colour render + a data map (blinkable light, class, depth)
  sampled `nearest` so cells never blend; analytic searchlights occluded by the data map.
- **Day/night cycle** (`daylight.ts`, `stepSky` in snapshot) driven by the game clock (pauses with the game).
- **Blender-rendered particles** from a sprite sheet (`particles.ts`, `build_fx.py`): flipbook smoke, embers, arcs, fixed pools.
- **Dynamic resolution + low-power path** for every pass; reduced-motion honoured everywhere.
- **No allocation in `render()`** rules and how it was enforced (pools, cached strings, preallocated arrays).

## 3. Build, asset and CI tools

| Tool | Where | What it does | How to reuse |
|---|---|---|---|
| Headless test runner | `tests/run.mjs` | esbuild-bundles each `tests/*.test.ts`, runs it in Node, prints PASS/FAIL (~5 s for the whole suite, physics included) | Copy as-is for any TS project without a test framework |
| Service-worker generator | `vite.config.ts` (`nnp-service-worker`) | Emits `dist/sw.js`: precache everything, hashed cache name, network-first navigations, cache-first rest, `ignoreVary` | Drop the plugin into any Vite project for instant offline/PWA |
| Pages deploy | `.github/workflows/deploy.yml` | push to `main` -> `npm ci` -> `npm test` -> `npm run build` -> GitHub Pages; tests gate the deploy | Copy; set Pages source to GitHub Actions; `base: './'` in Vite |
| Layout exporter | `assets/tools/export_layout.mjs` | Bundles the game's own `Table` + `buildStaticLayout` and writes `table-layout.json` so Blender models from the **game's real geometry** | The pattern: single source of truth for geometry, exported for DCC tools |
| Surface-map tool | `assets/tools/derive_surface_maps.py` | Source texture -> seamless 512 px packed tile (half-offset cross-fade, high-pass + threshold trace mask) | Any tiling-texture packer |
| Music encoder | `assets/tools/encode_music.sh` | WAV loops -> AAC `.m4a` with the periodic-guard trick (see section 4/8) | Any seamless web loop |
| Blender scripts | `assets/blender/build_*.py` | Headless (`Blender -b --factory-startup -P script`) scene builders: `build_hero` (hero-part atlases: beauty/normal/gloss in three passes via MODE nodes), `build_table` (rails/posts/AO), `build_glb` (the glTF), `build_lightmaps`, `build_backglass`, `build_ball` (env panorama + scuff), `build_glass`, `build_fx`, `build_parts` | Each is a self-contained recipe; read `CLAUDE.md` for the pass/packing conventions. Typical run: 4-60 s on an M-series Mac |

The Blender sources assume Blender 5.x at `/Applications/Blender.app`. `table-parts.blend` is the one binary source.

## 4. Music (original, in `assets/music/` + shipped in `public/music/`)

Four renders, all synthwave, all loop-clean, all written note by note with the **music-skill** (section 9):

| Piece | Used for | Key / tempo / length | Notes |
|---|---|---|---|
| Carrier Tone | menus, select, game over, attract | D minor, 92 BPM, 24 bars (62.6 s) | every chord holds F and A = the US dial tone |
| Neon Street Grid | main table | A minor, 128 BPM, 32 bars (60 s) | `base` + `zoo` **layers**: the zoo layer is the multiball/ROOT intensity |
| Mainframe Core | zone 1 | E phrygian, 128 BPM, 24 bars (45 s) | gated-pad stutter, echoing lead |

Each folder keeps `brief.md`, `association.json` (the piece's twelve drawn words), `compose.py` (writes `song.json`),
`decisions.md` (answers to the score review), `song.json`. Renders, reviews and caches are git-ignored (~5 GB locally).
To rebuild: `python compose.py` then `studio.py render song.json --config ~/.music-skill/local-config.json --output <new
folder>` then `sh assets/tools/encode_music.sh`. Reusable parts: the **loop-with-layers** project shape
(`song.project['loop'] = {'start_bar': 0, 'layers': {...}}`, zoo parts on the linear `fx` bus), the compose.py header,
the chord-tone `twin()` second voice, `voice_lead(...against=...)` voicings, the review-then-decisions workflow.
Pre-render listening copies (each loop twice) are in `assets/music/previews/` (git-ignored; copied into the keepsake
folder, section 11).

## 5. Audio techniques worth knowing

- **Seamless loops with lossy codecs**: encode loop + its first 0.3 s again, play `[0.1, 0.1 + len]` with
  `loopStart/loopEnd`. Periodic content around the seam hides whether or not the browser trims the encoder delay.
  Verified in Chromium by alignment/step measurement (see `CLAUDE.md`, `src/music.ts`).
- **Sample-locked layers**: start every layer with the same `when` and offset; fade the layer's gain, never restart it.
- **Decode on demand**: PCM is ~23 MB a minute, so keep only playing + prefetched tracks decoded; keep the compressed
  bytes (`decodeAudioData` detaches its input: pass `ab.slice(0)`).
- **Synth fallback for every sound** so a missing clip never means silence; sample layer upgrades it.
- **Sub-bass thud + noise-burst transients under every mechanical sound**; combo pitch climb of one semitone per hit.
- **Master compressor** shared by SFX and music; iOS needs the context created in a gesture and a silent buffer played.
- **Held-flipper hum** at the real hold PWM rate (83 Hz) as a tiny detail that sells the cabinet.

## 6. UI / game-design patterns

- Win95-style DOM dialog over a canvas (`#overlay`), settings persisted in `localStorage` through a try/catch wrapper
  (private-mode Safari throws), keyboard parity everywhere.
- Fighting-game character select with VS slam; tavern backdrop; typed dossier; arcade-tag entry; top-5 board with
  3-slot initials.
- Attract mode that plays the player's **own best game** back behind a folded menu (ghost replay + demo bot fallback).
- Game-over choreography: shared-element flights, power-down drain of the lamps, highlight reel, then the dialog.
- Career/rank system and a daily mission derived from the date (everyone gets the same one, no server).
- Pinball rule design: shot chain + combos, lock -> multiball -> wizard mode (ROOT ACCESS), a timed two-ball mode
  (DUAL LINK), a mini-playfield inside the playfield (BBS DOOR), skill shot on a random band, kickback, ball save,
  tilt with warnings, replay knocker; stats cosmetic-only so every score is comparable.

## 7. Process lessons (how the build went well)

1. **Write the spec as you go**: `CLAUDE.md` grew with every phase (constants, rules, measured numbers, gotchas). It is
   why a new session can continue without re-reading the code.
2. **Contracts before renderers**: define the snapshot types and a bit-identical test, then add backends behind it.
3. **Tests that sweep, not just assert**: dead-spot sweep (every gap > ball diameter), 2-minute random-flip soaks,
   240 Hz-vs-60 Hz frame-rate independence, ghost determinism after other games in the same world, memory bounds.
4. **Measure the look**: a contrast tool for the ball vs its surroundings, re-run after every brightness change; keep the
   numbers in the spec.
5. **Fixed deterministic sim, variable rendering**: 120 Hz steps, interpolated draw, seeded `rng` for rules only.
6. **Visual change loop**: capture three staged states at 390x844 before/after, check the console for GL errors.
7. **Merge per phase when build + tests pass**; keep each phase's commit message describing the behaviour and the gotcha.
8. **Free/offline tools first**; ask before anything paid or any download.

## 8. Gotchas (each cost real time; details in `CLAUDE.md` -> Gotchas and per-section notes)

- Sharing a GL context between libraries: call `resetState()` before each draws, and do **all** Three work inside the
  draw callback (a PMREM built between frames landed in the wrong binding and turned the chrome black).
- A uniform used by both vertex and fragment stages with different precision **fails to link** in Chrome; pass it as a
  varying (hit-grade filter, hero parts).
- A canvas that had a WebGL context can't give a second one: replace it with `cloneNode(false)` when falling back.
- iOS: `DeviceMotionEvent.requestPermission()` must run in a `click` handler (not pointerdown); `event.interval` is in
  **seconds** on iOS and ms elsewhere (use arrival times); `<input type=checkbox switch>` click = Taptic tick (iOS 18).
- Rapier: touching a removed body throws a WASM `unreachable`; rebuild the world per game or contact order drifts and
  breaks replays; ball-ball contacts can be filtered by a physics hook; CCD on, speed cap, step 1/120.
- Rapier `ActiveHooks.FILTER_CONTACT_PAIRS` cannot read bodies mid-step: use cached positions.
- Pixi v8: no v7 APIs; destroying a bound texture source logs BindGroup warnings; text rasterised at 6x then scaled.
- Browsers premultiply alpha in lightmap PNG/WebP: store packed maps in RGB only.
- `ExtrudeGeometry` uv in world plane, Blender joins keep the first object's origin (apply transforms before joining),
  bevel profile must outlive the curve conversion, near-duplicate points end a sweep.
- Editing a source file while a Playwright script drives the dev server reloads the page mid-run.
- Renders in the **hidden Browser pane throttle rAF** (about 1-2 fps in this session's pane): time-based checks need long waits.
- Random-band tests flake when geometry rarely misses; pin the input or fix the geometry (see Known issues).
- Don't bring the CRT filter back; it made the game look worse (decision recorded).

## 9. Toolchain recipe (the Mac this was built on)

- **Node 22** in `~/.local/node` (no system Node): `export PATH=$HOME/.local/node/bin:$PATH`. Dev: `npx vite --port 5173`.
  `npm test`, `npm run build` (`tsc --noEmit && vite build`).
- **No `gh`**: merge by fast-forwarding `main` locally and pushing; read deploy status with
  `curl https://api.github.com/repos/usr-frank/neon-nightfall-pinball/actions/runs?per_page=3`.
- **Homebrew** at `/opt/homebrew` (`eval "$(/opt/homebrew/bin/brew shellenv)"` in `~/.zprofile`; call
  `/opt/homebrew/bin/brew` explicitly from non-login shells). Installed: `fluid-synth`, `ffmpeg-full` (has libvorbis,
  libmp3lame, `aac_at`; plain `ffmpeg` lacks Vorbis), `python@3.12`.
- **Blender 5.x** at `/Applications/Blender.app`; run asset scripts headless. The Blender MCP bridge (port 9876) only
  works when Blender is open with the add-on.
- **music-skill** (plugin `music-skill@music-skill` 0.13.0, <https://github.com/owoevan-dev/music-skill>): config
  `~/.music-skill/local-config.json`, runtime `~/.music-skill/runtime` (MS Basic GM bank, Surge XT 1.3.4 with 3,008
  patches), venv `~/.music-skill/.venv/bin/python`, scripts under
  `~/.claude/plugins/cache/music-skill/music-skill/0.13.0/skills/music-production/scripts/studio.py`. Check with
  `studio.py doctor --config ~/.music-skill/local-config.json`. Workflow: words -> brief -> plan -> compose.py -> validate
  -> review (answer by change or `decisions.md`) -> `round` -> `render`. Outputs never overwrite: new folder each time.
- **sfx-skill** (<https://github.com/owoevan-dev/sfx-skill>) was **reviewed but not installed**: free, offline, NumPy
  only, 43 recipes, 48 kHz WAV, optional 2.9 GB CC0 recording library (needs an explicit OK before downloading). Install:
  `/plugin marketplace add owoevan-dev/sfx-skill` then `/plugin install sfx-skill@sfx-skill`; then
  `python -m pip install -r skills/sound-effects/requirements.txt`. Good next use: recorded clips for drop targets,
  spinner, kickback, ramp, scoop, combo (all still synthesized).
- **Art generation**: Gemini (gemini.google.com -> Images) in the user's Chrome gave the painted art and the surface
  tile source; it sometimes refuses or reports "overloaded": retry with a short plain prompt. A paid cloud 3D model
  (Hy3D) was deliberately **not** used.
- **Working style** the owner prefers: multiple-choice questions up front, then autonomous work with progress
  screenshots sent to the phone; merge approval is per task; no paid services without asking; no model names in code or
  commits.

## 10. Known issues / unfinished ideas (for whoever continues)

1. **Skill-shot geometry**: ~4 % of in-band plunges (STD spring, band centres around 0.672, 0.71, 0.75, 0.79, 0.83,
   0.873) clip the right WWW lane guide's tip near (54.8, 12.9) and drop back without crossing a lane; SOFT at low power
   never reaches the lanes. Fix = round/shorten the guide tip or adjust the arch, re-run `export_layout.mjs` and the
   Blender rebuilds, bump `GHOST_VERSION`, then drop the pinned band in test 17 of `tests/table.test.ts`.
2. SFX clips for the overhaul events (drop targets, dropbank, spinner, kickback, ramp, scoop, combo) are synthesized only.
3. Music has not been auditioned on an iPhone; levels (`MUSIC.level` 0.2, duck floors in `MUSIC_DUCK`) are first guesses.
4. A low-end Android device is untested for the 3D path (the governor and PerfGuard should catch it).
5. Possible music extras: a game-over sting, a wizard-mode (ROOT ACCESS) own track instead of the layer, per-player themes.
6. `main.ts` is ~850 lines of orchestration and could be split; `render.ts` (2879 lines, Canvas fallback) and
   `PixiPinballRenderer.ts` (2978) are the biggest files.

## 11. Keepsake archive (outside the repo)

`~/Documents/neon-nightfall-keepsake/` holds what git deliberately does not: for each music piece the final loop WAV /
OGG / `loop.json`, the FLAC master, the MIDI, the preview MP3 and (Street Grid) the two layer WAVs, plus the listening
previews. The regenerable bulk (stem caches, rounds, reviews, ~5 GB under `assets/music/*/`) can be deleted whenever the
music will not be edited again; every piece can be rebuilt from its `compose.py` + `song.json`.
