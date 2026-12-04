# CLAUDE.md — Neon Nightfall Pinball

Keep `README.md` up to date when behaviour, controls or setup change, and tell the user when it changes.

## Stack
Vite 5 + TypeScript (strict) + Canvas 2D + `@dimforge/rapier2d-compat` (WASM embedded, `await RAPIER.init()`).
`npm run build` = `tsc --noEmit && vite build`. Deploy: `.github/workflows/deploy.yml` (push to `main` → GitHub Pages). `vite.config.ts` has `base: './'`.

## File layout
- `index.html` — locked viewport (`user-scalable=no`), `touch-action: none`, fixed body, DOM overlay (`#overlay`, Launch/Restart).
- `src/constants.ts` — world size, every physics/gameplay constant, wall polylines (shared by physics and renderer).
- `src/table.ts` — `Table`: Rapier world, colliders, flippers/plunger, scoring, ball loop. DOM-free (can run headless in Node).
- `src/input.ts` — pointer-event multi-touch + keyboard → `{left,right,plunger}`.
- `src/audio.ts` — `AudioSynth`, oscillator-only SFX, unlocked on first gesture (pointerdown/up, touchend, keydown).
- `src/render.ts` — Canvas renderer: static neon layer cached offscreen, rain, bumpers, flippers, ball trail, HUD, popups.
- `src/main.ts` — bootstrap, overlay wiring, rAF loop.

## Coordinates
World is 90 x 160 units (9:16), **+y is down** (same as canvas; gravity is +y). Play area x∈[0,80]; plunger lane x∈[80,90]. Canvas is scaled by `min(vw/90, vh/160) * devicePixelRatio`. Right-side mirrored parts use `x' = 80 - x`.

## Physics constants (`constants.ts`)
- Gravity 85 u/s²; fixed step 1/120 s (accumulator in `Table.update`); speed cap 230 u/s.
- Ball: radius 2.2, restitution 0.3, friction 0.1, linear damping 0.04, **CCD enabled** (`setCcdEnabled(true)`).
- Walls: `polyline` colliders, restitution 0.3.
- Flippers: kinematic position-based bodies at the pivot, `roundCuboid` collider offset along +x; length 18, rest angle 32° down, raised 22° up, up speed 24 rad/s, down 14 rad/s. Angles are plain radians in the y-down frame (right flipper = π − angle). Rest tip gap (~6.4) lets the ball drain; raised gap (~4.2) is smaller than the ball so it cannot slip through.
- Bumpers: 3 static balls r=5.5 at (27,40) (53,40) (40,60); collision event → radial kick (min 80 u/s), +100 × multiplier.
- Slingshots: 2 static triangles (left in `SLING.left`, right mirrored); collision event → kick along face normal (70 u/s), +10 × multiplier.
- Plunger: kinematic cuboid in lane; hold to charge (0.9 s), release sets ball velocity 175–225 u/s upward if ball is in the lane. Min power was verified headless to clear the arch.
- Drain: ball y > 158 and x < 80. 3 balls; `Phase` = menu | serve | play | drained | over.

## Gotchas
- Collision events only fire for colliders with `ActiveEvents.COLLISION_EVENTS` (ball, bumpers, slings).
- Audio must be created inside a user gesture (iOS Safari); `AudioSynth.unlock()` is called from input handlers.
- Rapier compat bundles the WASM as base64, hence the ~1.5 MB chunk warning (expected).
