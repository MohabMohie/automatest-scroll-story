<div align="center">
  <a href="https://www.automatest.org/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="./assets/brand/automatest-lockup-dark.svg">
      <source media="(prefers-color-scheme: light)" srcset="./assets/brand/automatest-lockup-light.svg">
      <img alt="Automatest" src="./assets/brand/automatest-lockup-light.svg" width="481" height="120">
    </picture>
  </a>
</div>

# automatest-scroll-story (local prototype, NOT published)

Scroll-linked canvas image sequence for automatest.org: scattered tests -> structure -> AI -> CI/CD -> one loop -> course CTA. Arabic-first (RTL), EN toggle (`?lang=en`).
Frames are rendered procedurally in code (no AI imagery): flat 2D, exact node counts, exact brand hexes.

- `index.html`, `story.css`, `story.js`: vanilla JS, no CDN, no dependencies.
- `tools/render_frames.py [desktop|mobile]`: deterministic Pillow renderer (3x supersample, BOX downsample). Writes `frames/{desktop,mobile}/NNN.webp` + `.jpg` fallback, `frames/manifest.json`, `tools/_qc/*-K0..K7.png`.
- `tools/qc.py`: adversarial frame QC (budgets, node counts from pixels, exact hexes, palette purity, safe box, pops, WebP/JPG parity; v3: solid off-palette fills (dE76 tolerance) never on more than 2 consecutive frames and never on a sampled %, stub/compressed connection lines, K4 group >= 55 % of K3 width, pipeline linked). Exit 1 on fail.
- `tools/test.js`: headless Chrome scroll test (17 runs: viewports, EN, JPG fallback, reduced-motion, no-JS, throttled). Output `screenshots/results-v2.json`, `screenshots/v3-*.png` (15 sampled % x desktop/mobile/EN), `contact-v3.png`.
- `assets/automatest-logo-wordmark.png`: official logo (Drive "0. Introductions" deck, slide 3), background-gear remnant removed, not redrawn.
- `DEPLOY.md`: prepared, not run.

Run: `python3 -m http.server 8765` here, open http://127.0.0.1:8765/ . Test: `NODE_PATH=$PWD/node_modules node tools/test.js`.
Fallbacks: `prefers-reduced-motion`, `?static=1`, no-JS -> static end figure + all 7 cards.
