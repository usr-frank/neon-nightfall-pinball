# Neon Nightfall Pinball

A mobile-first cyberpunk arcade pinball game: Vite + TypeScript + HTML5 Canvas 2D + Rapier2D physics, with synthesized Web Audio sound (no audio files).

## Play

- **Touch:** hold the left / right half of the screen for the left / right flipper (multi-touch supported; the screen edge glows when pressed). Press and hold the bottom-right lane to pull the plunger, release to launch (a quick tap is a soft launch).
- **Nudge:** swipe up, or tap the top edge of the table (left / centre / right pushes the ball the other way). Nudge too much and the **tilt meter** fills: *TILT WARNING*, then *SYSTEM TILT* kills your flippers for that ball.
- **Keyboard:** `←`/`A` left flipper, `→`/`D` right flipper, `Space` plunger, `↑`/`W`/`N` nudge (`Shift` = sideways nudge).
- 3 balls per game. Bumpers (the "56K modem boosters") score 100 and slingshots 10, times a multiplier (+1 every 5 bumper hits, max x8) and combos: chain hits fast and the pitch climbs; at 8 you get **DIAL-UP OVERCLOCK** (2x score for 8 s).

### Net-Warp
1. Hit 3 bumpers in **Neon Street Grid** to light the upper-left **hyperlink portal** ("WARP READY").
2. Roll the ball into it for a dial-up hyperspace jump to **Mainframe Core / GeoCities Void**: new colours, a new 4-bumper layout, a sweeping FIREWALL hazard, a 2x score multiplier, and a **JACKPOT** data-cache (lights after 4 bumper hits, pays 2500 and raises the zone to 3x).
3. Draining in the Void does not cost a ball. You return to the main table with a bank bonus (1000 + half of what you scored in the Void). One warp per ball.

## Develop

```bash
npm install
npm run dev      # local dev server
npm run build    # type-check + production build into dist/
npm run preview
```

## Deploy

Pushing to `main` runs `.github/workflows/deploy.yml`, which builds and publishes `dist/` to GitHub Pages
(enable *Settings → Pages → Source: GitHub Actions* once). `vite.config.ts` uses `base: './'` so it works under any sub-path.

See [CLAUDE.md](CLAUDE.md) for architecture and physics constants.
