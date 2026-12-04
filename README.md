# Neon Nightfall Pinball

A mobile-first cyberpunk arcade pinball game: Vite + TypeScript + HTML5 Canvas 2D + Rapier2D physics, with synthesized Web Audio sound (no audio files).

## Play

- **Touch:** hold the left / right half of the screen for the left / right flipper (multi-touch supported). Press and hold the bottom-right lane zone to pull the plunger, release to launch (a quick tap is a soft launch).
- **Keyboard:** `←`/`A` left flipper, `→`/`D` right flipper, `Space` plunger.
- 3 balls per game. Bumpers score 100 and slingshots 10, times a multiplier that rises every 5 bumper hits (max x8, resets each ball). Best score is saved in `localStorage`.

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
