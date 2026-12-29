# Stone & Brush — a top-down curling game

[![best-curling-game-20261228-2125](https://make.fun/badge/best-curling-game-20261228-2125.svg)](https://make.fun/bounty/best-curling-game-20261228-2125)
[![rank](https://make.fun/badge/best-curling-game-20261228-2125/adk699/stone-and-brush/rank.svg)](https://make.fun/bounty/best-curling-game-20261228-2125)
[![reward](https://make.fun/badge/best-curling-game-20261228-2125/adk699/stone-and-brush/reward.svg)](https://make.fun/bounty/best-curling-game-20261228-2125)

**Bounty:** `best-curling-game-20261228-2125` · make.fun · complete original curling game, offline static files, keyboard + mouse.

A complete top-down curling match on canvas: ice sheet, the house, stones of both
teams, a brush trail from every sweep, and the end / hammer / score always on screen.
You are **RED**; the AI is **BLUE**. Four ends, four stones a side, alternating throws.

## How to play

- **Aim** — move the mouse left or right of the launch stone; the dotted line and
  target ring preview the path. `A` / `F` (or `←` / `→`) nudge the aim.
- **Power** — hold the mouse button (or `SPACE`) on the ice: the gauge fills and
  swings; release to throw. `S` / `D` trim the power by 4%.
- **Curl** — `Q` curls left (↺), `E` curls right (↻), `C` flips the handle. A spinning
  stone bends the more it slows.
- **Sweep** — while your stone slides, **hold the mouse button** on the ice to sweep:
  the stone runs farther, curls less, and leaves a white brush trail.
- **Rules** — a stone must cross the far hog line (or it is removed); one that
  leaves the sheet is out. After eight stones, the team with the closest stone
  to the button scores one point per stone nearer than the opponent's best; the
  other team takes the **hammer** (throws last) next end (on a blank end the
  hammer stays). Four ends; a tied match is settled by the hammer. `R` restarts,
  `M` mutes (all sound is synthesised with WebAudio oscillators and filtered
  noise — no audio files).

## Run

Open `game/index.html` in a modern browser — no server, no network, no external
assets. (ES modules also work from `file://` in Chrome/Edge; any static server
works too, e.g. `npx serve game`.)

Screenshot states: `?shot=1` cover/aiming scene, `?shot=2` mid-slide with brush
trail, `?shot=3` house close-up, `?shot=4` end summary.

## Build the entry

```
node main.ts            # uses MAKEFUN_OUTPUT_DIR, else /output
```

Copies `game/` and `screenshots/` into the output directory and writes
`dossier.json` with `buildDossier` from `vendor/makefun-game.ts` (caps: text
163840 bytes, screenshots max 4 / 262144 bytes each, game 993 files /
50331648 bytes / path 1000 bytes).

## Layout

```
game/index.html          canvas host + ES module entry
game/src/physics.js      sheet geometry, curl/friction model, collisions, scoring
game/src/render.js       procedural ice, rings, stones, trails, preview dots
game/src/audio.js        WebAudio oscillator/noise synth, mute toggle
game/src/main.js         state machine, input, AI opponent, HUD and overlays
screenshots/1-cover.jpg  … 4-end.jpg (real renders, 1280×800)
vendor/makefun-game.ts   kit library (untouched)
main.ts                  entry build script (Node 22+, stdlib only)
```

## Verification

- `node --check` passes for every `game/src/*.js`.
- `node main.ts` with `MAKEFUN_OUTPUT_DIR` set to a local folder writes
  `dossier.json` (all caps satisfied: text 85593/163840 B, 4 screenshots each
  under 262144 B, game 6 entries / 85161 B / max path 14 B).
- `tools/logic-test.mjs` (headless Chrome over CDP, not part of the game)
  plays a complete four-end match end to end: mouse charge/release throws,
  sweeping, AI replies, end summaries, hammer rotation, match result, `R`
  restart — zero console errors and final scores of 2–4 / 3–3 in test runs.
- `tools/capture.mjs` renders the four `?shot=` screenshots and
  `tools/capture-states.mjs` renders the title / how-to overlays.
