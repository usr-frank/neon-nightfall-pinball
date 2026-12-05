# Neon Nightfall Pinball

A mobile-first cyberpunk arcade pinball game: Vite + TypeScript + HTML5 Canvas 2D + Rapier2D physics, with Web Audio sound: a recorded SFX pack (13 clips, 160 KB) layered over a full synthesizer that covers every other sound and any clip that fails to load.

## Play

- **Pick your player:** it's autumn 1998 at the back wall of *The Copper Relay*, a dive bar, and you call "next" with a quarter on the glass. Press the start button to reach the **player select** screen and choose **Marco "Dialtone" Reyes** (ISP night-shift tech, cyan) or **Claire "Static" Moreau** (late-night radio engineer, magenta and amber). Tap a card (or `←` `→` / `A` `D`) to switch; the backdrop, colours and portrait change with the highlighted player. **READ BIO** (or `B`) opens their dossier. Under the cards, the **TAG** box (three letters, `T` to edit) is your arcade tag. It is remembered per player and pre-filled when you enter high-score initials. **DROP QUARTER** (or `Enter`) plays the `P1 · READY?` slam and starts the game. On Game Over, **RESTART** keeps the same player and **CHANGE PLAYER** returns to the select screen. The players are cosmetic: they get their own DMD lines (game start, combo, tilt warning), a `P1` chip on the backglass and a DMD text colour, but the rules, physics and scoring are identical, so every score on the leaderboard is comparable.
- **Touch:** hold the left / right half of the screen for the left / right flipper (multi-touch supported; a soft glow rises from the bottom edge on the side you press). Press and hold the bottom-right lane to pull the plunger, release to launch (a quick tap is a soft launch). **You plunge every ball yourself** - watch the green band on the power gauge (see *Skill shot*).
- **Nudge:** swipe up, or tap the top edge of the table (left / centre / right pushes the ball the other way). Nudge too much and the **tilt meter** fills: *TILT WARNING*, then *SYSTEM TILT* kills your flippers for that ball.
- **Shake to nudge (phones):** on by default on phones (switch it off with *Shake to nudge* in the settings): your phone becomes the cabinet. Jolt it like you would bump a real machine: a quick jolt **left** knocks the ball **right**, a jolt **right** knocks it **left**, and pulling the phone sharply **toward you** bumps the ball up the table. It takes a deliberate jolt, so holding the phone and flipping never triggers it, and each jolt is one normal nudge, so it fills the tilt meter just like a swipe. On iPhone, Safari asks for motion access the first time you tap a button (for example SELECT PLAYER); tap **Allow**. If you chose *Don't Allow*, Safari keeps refusing until you close it completely and reopen the game. Shakes only count while a ball is in play, so jolting the phone in a menu or while you launch does nothing.
- **Keyboard:** `←`/`A` left flipper, `→`/`D` right flipper, `Space` plunger, `↑`/`W`/`N` nudge (`Shift` = sideways nudge), `P`/`Esc` pause, `Enter` to start / restart.
- **Pause:** tap the `[||]` button at the top-right of the backglass (or `P`/`Esc`). The game also pauses by itself when you switch apps or take a call.
- **Ball save:** drain within 6 seconds of launching and you get the ball back (once per ball; the SAVE light blinks while it's active).
- **Your face on the apron:** a status bar runs along the bottom of the table, below the flippers, with your player's pixel-art face in the middle like the status face in a 90s shooter. The eyes follow the ball (and the plunger lane while you serve). The face winces when a ball drains, grins at jackpots, skill shots, locks, warps, extra balls and multiball, grits its teeth on a nudge and through DIAL-UP OVERCLOCK, worries when the ball is falling toward the drain or you're on a tilt warning, gets glowing gold eyes in ROOT ACCESS, and goes dead at game over. Every lost ball leaves it more battered (bruise, then a bloody nose, then a black eye), and an extra ball heals it a step. Beside it: balls left, the multiplier, your tag, the three ROOT key cards and the tilt bob.
- **Instant replay:** when the game ends, the machine plays back your best moments (up to three) before the game-over screen: super jackpots, ROOT ACCESS, multiballs, extra balls, jackpots, SYSOP jackpots, skill shots, warps, DOOR GAMES, locks, core breaches, overclocks and long shot chains. Each clip starts about 3 seconds before the moment, slows down around it, and shows what it was worth, with the original sounds. Tap (or any key) to skip a clip, `Esc` to stop. **WATCH REPLAY** on the game-over screen plays them again. Replays need the WebGL renderer; on the Canvas fallback the game goes straight to the game-over screen.
- **Settings:** Sound, Vibration (Android), Low power, Auto replay and Shake to nudge (phones only) toggles on the start / pause screen. They are remembered between visits. Low power lowers the resolution a little, drops the CRT effect and softens the bloom; it also switches itself on for the session if the game runs slower than about 45 fps for 2 seconds of play (unless you have ever set it yourself).
- 3 balls per game. Bumpers (the "56K modem boosters") score 100 and slingshots 10, times a multiplier (+1 every 5 bumper hits, max x8) and combos: chain hits fast and the pitch climbs; at 8 you get **DIAL-UP OVERCLOCK** (2x score for 8 s).

### Net-Warp
1. Charge the link in **Neon Street Grid**: every bumper hit, and every shot round the left orbit past the portal, adds one. Three lights the **hyperlink portal** on the left orbit ("WARP READY"). Link progress carries over between balls.
2. Shoot the left orbit again: the lit portal pulls the ball in for a dial-up hyperspace jump to **Mainframe Core / GeoCities Void**: new colours, a new 4-bumper layout, a sweeping FIREWALL hazard, a 2x score multiplier, and a **JACKPOT** data-cache (lights after 4 bumper hits, pays 2500 and raises the zone to 3x).
3. Draining in the Void does not cost a ball. You return to the main table with a bank bonus (1000 + half of what you scored in the Void). Each further warp on the same ball needs 3 more charges (3, 6, 9...). Tilting in the Void forfeits the bank and the ball.

### Barroom rules: shoot the flashing light
The playfield tells you what to do: the arrow inserts chase toward the next shot you should make.
- **Shot chain:** left orbit -> right orbit -> the centre **CORE**, in that order. Each lit shot you make extends the **CHAIN** (a timer bar counts down) and pays more (500 x chain, up to x8). A wrong shot still pays a little but doesn't advance it.
- **The CORE** (glowing server tower in the middle) takes direct hits, cracking more each time. Three hits **breach** it and light the **LOCK** (the memory-bank scoop on the right orbit).
- **Lock -> Multiball:** shoot the lit right orbit and the ball is caught in the scoop - the machine holds its breath for a second (camera push-in, rising tension, DMD loading a memory bank) - then a fresh ball is served. Lock three balls for **OVERCLOCK MULTIBALL**: three balls, a 12 s ball save, and flashing jackpot shots (left orbit, right orbit, core). Collect all three to light the **SUPER JACKPOT** on the core.
- **ROOT ACCESS** (wizard mode): earn three keys - play a multiball (L), breach the core three times (C), collect a Mainframe jackpot (M) - and the next ball in normal play explodes into a 35 s, 3-ball, x3 score frenzy. Drains cost 3 s but the ball is fired straight back in.
- **Skill shot:** each ball, a green band lights up on the plunger gauge. Release inside it and the ball's first roll over the **WWW** lanes at the top pays 5000 and charges the core.
- **Replay knocker:** score 25,000 (and 100,000) and the machine knocks loudly and gives you an **extra ball**.
- **BBS DOOR GAME (mini-playfield):** complete the three **WWW** lanes at the top and the DOOR opens (the middle W blinks cyan and the DMD says *DOOR OPEN*). Roll the ball through the **middle W** (plunge it, or send it round an orbit over the top) and it dials into *The Back Room BBS*: the screen cuts to a small table of its own, with mini flippers (the same buttons), three mini bumpers and the **B**, **B**, **S** targets. Everything there scores **x3**. Hit B, B and S to wake the **SYSOP** hole at the top, then shoot it for the SYSOP jackpot (7,500, more for each one after that). You have **25 seconds** (the clock runs down the right-hand column): when the time runs out or the ball drains, the line drops (*NO CARRIER*), you're back at the plunger with the ball, and half of what you scored inside is paid again as a bonus. Draining while tilted loses the ball. The door stays lit until you use it, but it won't open during multiball.
- **Arcade initials:** a top-5 score lets you enter three-letter initials (tap the arrows, or type) and shows the leaderboard.
- **The SysOp:** the machine talks back on the dot-matrix display - fast drains, nudges, skill shots, multiballs - with 90s hacker attitude.
- **Sound:** recorded clips for the flippers, bumpers, slingshots, plunger, core, scoop, skill shot, drain, tilt (buzzer plus a police siren), multiball and the DROP QUARTER coin. Bumper, sling and core clips shift pitch as the combo climbs. The warp modem handshake, ROOT ACCESS, locks and the rest stay synthesized. The pack's drop-target clip is unused until the table has drop targets.
- **Feel:** every mechanical event has layered synth transients, camera recoil and (on Android) vibration.

### Career: reasons to come back
Inspired by the pinball video games that kept people playing for years: Space Cadet's rank ladder and Pokémon Pinball's saved Pokédex.
- **Clearance rank:** nine ranks from LURKER to ROOT, earned with **REP**. You get 1 REP per 1,000 points, plus bonuses for new exploits and the daily mission. Promotions can land mid-game and show on the dot-matrix display.
- **EXPLOITS.DB:** a collection of 18 feats, such as your first skill shot, warp, multiball, super jackpot and ROOT ACCESS. Each one shows as `???` with a hint until you find it, and it's saved forever. Open it from the start or game-over screen.
- **Daily mission:** one goal per day, the same for everyone on that date. For example, "Make a x4 shot chain". It pays 150 REP once a day, and doing it on consecutive days builds a streak.
- The game-over screen shows the REP you earned, any promotion and the new exploits from that game. Everything is stored in your browser (`localStorage`).

### Install & play offline
The game is an installable web app. Use *Add to Home Screen* on iOS, or the **INSTALL · PLAY OFFLINE** button that Chrome and Android show on the start screen. It then opens full screen from its own icon. After the first visit, it works with no connection, and new versions are picked up the next time you're online.

### Look & feel
- **Player select:** a fighting-game style screen: a slanted callsign, a stylized cyber-noir portrait, `[TAG]` and role, three flavor stat bars (Precision, Nudge, Tempo), and a `P1` cursor on the active card. It sits over a 1998 tavern back wall (brick, wainscot, payphone, jukebox, neon-sign bokeh, a flickering OPEN sign) that shifts colour and motif per player: modem-handshake waves for Marco, radio VU bars for Claire. The select, confirm and pager-beep sounds are synthesized. The portraits, logo and tavern backdrop are painted art (`public/art/`); if an image fails to load, the drawn SVG portraits take over. The VS slam drops an arcade token. See *Art* below.
- **Backglass header:** the NET-LINK.EXE score window (score, balls, tilt meter, multiplier) and the dot-matrix display sit in a header strip above the playfield, so the ball is never hidden behind them.
- **A physical cabinet, not a wireframe:** the playfield is dark, glossy obsidian over brushed steel with etched circuit traces. Colour comes from light, not paint: the ball, bumpers, slingshots, flashers and lit inserts reflect live in the clear coat, and the etched traces glow faintly as light passes over them. Guide rails are brushed steel with a thin LED channel set into them, the flippers are moulded pearl bats with coloured rubbers, the pop bumpers have chrome skirts and smoked glass domes, and everything raised casts a soft shadow from the same overhead light. Unlit inserts still show their coloured plastic; lit ones burn white-hot in the middle.
- **Parts:** "56K" turbine bumpers with chrome rings and glass domes, and smoked-acrylic slingshots that light up from inside when they kick. The flippers are solid pearl-white bats with a neon rubber ring that glows white-hot while held. The polished steel ball is the brightest thing on the table, with a dark edge so it stays readable at speed. It is real chrome: it mirrors the cabinet around it (the lit backbox, the magenta and cyan rail lights, the glass above), a flashing bumper or flasher paints its colour on the side of the ball facing it, and faint smudges and scratches on the steel turn as the ball rolls.
- **Light that hits the table:** bumpers, slingshots, the CORE, lit inserts and the ball throw coloured light onto the playfield, brightening on every hit.
- **Printed callouts that light up:** WARP, LINK DEAD / ENTER LINK, CORE / BREACH, MEM / LOCK, ROOT KEYS, MULT and SAVE are printed decals. While they are off they read as dark plates with coloured lettering. When they are lit, the plate fills with light and the lettering knocks out dark, so at a glance you can see what is ready.
- **Real height:** a chrome wire bridge (the "backbone", with data packets running along a lit fibre) hangs over the upper playfield. The ball rolls underneath it, and its shadow falls well away from the wires. The slingshots have raised printed plastic caps that throw their own longer shadows and light up from underneath when they kick. The bridge is decoration only: it never touches the ball.
- **Flasher domes:** two tinted glass domes in the top corners strobe on jackpots, skill shots, replays, warps, locks and breaches. Their light washes down the playfield and glints off the side of the ball facing them, with a lens flare (a starburst, a horizontal streak and faint aperture ghosts).
- **There is glass over the table:** dust, lint, fingerprints and fine cleaning-cloth swirls on the glass catch the light whenever a bumper or flasher fires beneath them, and the arcade behind you (ceiling lights, a neon sign) is faintly mirrored in it, shifting slightly when the table shakes.
- **Embers, smoke and sparks:** a hard bumper or sling hit throws off glowing embers that slide down the playfield and cool from white to red, with electricity crawling along the bumper rim; a core breach bursts into smoke and embers with red arcs, a lock puffs smoke, jackpots and extra balls shower gold, and a TILT makes the flipper coils smoke. The particles and spark filaments are rendered in Blender (`assets/blender/build_fx.py`).
- **Big hits punch the lens:** jackpots, extra balls, skill shots, breaches, warps, locks, a TILT, multiball and ROOT ACCESS give the whole picture a brief colour fringe at the edges and a saturation kick tinted to the event, which fades within a second (skipped if your device asks for reduced motion).
- **Effects:** directional spark bursts, pixel confetti and shockwave ripples on hits.
- **Launch hint:** shows your own controls ("HOLD THE LANE" on a touch screen, "HOLD SPACE" on a keyboard), sits above the flippers, and fades out as soon as you start pulling the plunger.

### Smooth on any screen
Techniques taken from how game remasters are made:
- **Fixed physics tick with smooth rendering:** the game logic always runs at 120 steps a second, whatever your display does. Each frame draws the ball and flippers between their last two physics positions, so play is smooth on 60, 90, 120 and 144 Hz screens and the rules never depend on the frame rate.
- **Fills wide screens without changing the table:** the table keeps its 9:16 shape everywhere, so nothing about the gameplay changes. On a wider or taller screen, the space around it shows the city the cabinet stands in: a skyline continuing the one printed on the playfield, street haze, a wet neon grid street, rain, and light spilling from the machine when the bumpers fire.
- **No expensive blur while playing:** every glow you see in play is either baked once into a cached layer or faked with cheap stacked strokes and additive light pools, so lighting up the whole table doesn't slow it down.
- **Steady frame rate:** if a device can't keep up, the game lowers its rendering resolution a step at a time instead of stuttering. On the weakest devices it also stops the background rain. It raises the resolution again once things calm down. A phone capped at 30 Hz to save battery is not mistaken for a slow one.

### Built like a real machine
The physics and feedback are modelled on how a real pinball machine works:
- **Real scale:** the table is sized around a standard 27 mm steel ball, and gravity comes from a 6.5° playfield pitch (slightly slowed down so it plays well on a phone).
- **Flippers behave like solenoids:** a full-power kick that speeds up through the roughly 40 ms stroke and ends in an end-of-stroke *clack*. While you hold a flipper you hear the faint ~83 Hz buzz of the hold pulse. A hard hit pushes a held flipper down a few degrees before the hold brings it back, which makes catches softer. When you let go, the flipper drops back onto its rubber stop with a thud.
- **Steel on steel:** balls bounce off each other almost elastically in multiball, while rubber, posts and the plunger tip each have their own bounciness.
- **Pop bumpers:** each coil needs 50 ms to recharge, so a second touch inside that window is just a bounce. The metal ring visibly pulls down when the coil fires.
- **Lighting:** inserts fade like incandescent bulbs, lighting quickly and glowing down slowly, so the chasing arrows smear. The general illumination browns out for a moment when a big coil fires (plunger, knocker, lock, multiball).

### Art
Painted art lives in `public/art/*.webp` (about 0.9 MB in total, WebP-compressed so the offline cache stays small): the player portraits (full-length hero, ID-photo bust and card face per player), the Copper Relay backdrop, the logo, the arcade token and the BUSTED alley. The flipper bats and bumper caps are rendered in Blender from `assets/blender/build_parts.py`, the chrome ball's reflection (a panorama of the cabinet seen from the ball) and its wear map come from `assets/blender/build_ball.py`, the glass dust map and the mirrored arcade room from `assets/blender/build_glass.py`, the particle sheet (smoke, embers, sparks, arcs) from `assets/blender/build_fx.py`, and the playfield's circuit-steel surface tile is derived from a generated texture by `assets/tools/derive_surface_maps.py`. `src/assets.ts` loads them lazily and every use keeps a drawn fallback. To swap a portrait, replace `public/art/<id>.webp` (about 5:6, face in the upper middle), `<id>-bust.webp` and `<id>-face.webp` (square), or point `art.img` / `art.bust` / `art.face` in `src/characters.ts` at another file.

On the table, the chrome ball, pop bumpers, slingshots and the memory scoop use painted sprites; the flippers, core tower and plunger stay drawn, because their sprites did not fit the collision shapes and the animated parts carry game state. Each sprite part can be switched back to its drawn version with `Renderer.artOn`.

**Tilt** now strobes the two flasher domes red and blue like police lights, and a game that ends on a tilt drain shows a **BUSTED** screen instead of GAME OVER, with a SysOp line about the neighbours calling the cops.

## Develop

```bash
npm install
npm run dev      # local dev server
npm run build    # type-check + production build into dist/
npm test         # headless physics/rules tests, dead-spot sweep and a bot soak run (~5 s)
npm run preview
```

### Rendering architecture
The game and the picture are separated by a small contract in `src/render/`. The game draws with **PixiJS v8 (WebGL)** and falls back to the original Canvas 2D renderer:
- `types.ts`: `RenderSnapshot`, a read-only description of one frame (balls, flippers, bumpers, slings, targets, lamps, score and feedback, DMD, warp), `TableStaticLayout` (walls and parts, built once) and the `PinballRenderer` interface (`init`, `render(snapshot, dt)`, `resize(w, h)`, `setQuality`, `destroy`).
- `snapshot.ts`: `SnapshotBuilder` turns the live table into a snapshot each frame. It never touches physics; hit times (`lastHitMs`) come from the parts' flash levels.
- `visualConfig.ts`: palette, lighting (how bright the playfield is: `lighting.gi` for the lamp light, `lighting.vignette` for edge darkening), the apron status bar layout, glow, trail, wireform shape, and the Pixi settings (bloom / CRT filters, pool sizes, impacts, light pools, light show, ducking, performance guard) plus `lowPowerMode`, all in one place.
- `perfGuard.ts`: the auto-downgrade. A smoothed frame interval above 22 ms for 2 s of play turns Low power on once per session.
- `PixiPinballRenderer.ts`: the WebGL renderer. It reads only the snapshot and draws six layers: the baked playfield with shadows; the under-glass LED inserts; the rails, slings, flippers, bumpers and a see-through upper ramp; the neon (tubes, bumper rings, flashes, shockwaves, sparks, bloomed with `AdvancedBloomFilter`); the balls with a tapered neon trail; and the glass sheen, vignette, popups and the backglass DMD/score. Shake and the lock zoom move the table, but never the backglass. Sparks, shockwaves, trail segments and popups come from pools created at start-up.
  - **Impacts:** a bumper or sling kick fires a shockwave ring and 8–14 sparks (more the faster the ball), flashes that cap white-hot for about 0.1 s and gives the table a small damped recoil in the direction of the hit (skipped under *reduce motion*).
  - **Trail:** a ribbon about 22 units long, violet to magenta. Above 70% of top speed it stretches to about 40 units, gets wider and brighter, and turns electric cyan, then white.
  - **Light pools:** faint additive light on the playfield under the ball, the bumpers and every lit insert.
  - **Light show:** a multiplier step, multiball, ROOT ACCESS, a jackpot or a replay sends an LED wave across the inserts and briefly pulses the bloom. The menu and game-over screens run the waves as an attract mode.
  - **Ball contrast:** a dark rim, rim light and specular glint keep the ball the highest-contrast object, and the neon dims slightly in busy moments (multiball, overclock). Measured in a full multiball + overclock + jackpot frame on the brighter playfield: the balls' contrast against their surroundings is about 9:1 to 12:1, against at most about 5:1 for the bumpers.
- The snapshot also carries the player's status `face` (`src/face.ts` decides the expression, `src/faceArt.ts` paints the 24 x 28 pixel portrait in code) and, on replayed frames, a `replay` overlay. Instant replays (`src/replay.ts`) record snapshots, not physics: the last 3 s are kept in a ring, and a highlight (a game stat going up) turns them into a clip; the best three are kept and played back through the same renderer with interpolation and slow motion.
- `canvas2d.ts`: the original Canvas 2D renderer behind the same interface (plus the same apron status bar and face).
- `factory.ts`: picks the backend. If WebGL is missing or Pixi fails to start, the game runs on Canvas 2D (a fresh `#game` canvas replaces the one WebGL claimed). Pixi is a separate chunk, so the Canvas path never downloads it.
- `textures.ts`: paints the Pixi textures once at startup on offscreen canvases, with no image files: the playfield surface, chrome ball, glow, spark, bumper caps, trail ribbon, shockwave ring and vignette. This takes about 65 ms on a CPU slowed 6x to stand in for a low-end phone (budget 150 ms). `destroyTextures()` frees them.

URL switches:
- `?renderer=canvas` or `?renderer=pixi` forces a backend and remembers the choice (`nnp-renderer` in localStorage). `?renderer=auto` forgets it.
- `?lowpower` turns the Low power setting on: resolution capped at 0.8, no surround rain and, on Pixi, a cheaper bloom (quality 2).
- `?fps` shows a small FPS / quality / LOW PWR readout under the backglass (Pixi).

There is no CRT effect any more (scanlines, flicker and the screen vignette were removed): the picture is clean on both backends.

## Deploy

Pushing to `main` runs `.github/workflows/deploy.yml`, which runs the tests, builds and publishes `dist/` to GitHub Pages
(enable *Settings → Pages → Source: GitHub Actions* once). `vite.config.ts` uses `base: './'` so it works under any sub-path.
The build also generates `dist/sw.js`, the offline service worker. It precaches the build, and its cache name changes on every build. The web-app manifest and icons are in `public/`.

See [CLAUDE.md](CLAUDE.md) for architecture and physics constants.
