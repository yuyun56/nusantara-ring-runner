# Nusantara Ring Runner

[![make.fun · best-flight-game-20261219-1200](https://make.fun/badge/best-flight-game-20261219-1200.svg)](https://make.fun/bounty/best-flight-game-20261219-1200?utm_source=github&utm_medium=readme&utm_campaign=best-flight-game-20261219-1200)
[![rank](https://make.fun/badge/best-flight-game-20261219-1200/yuyun56/nusantara-ring-runner/rank.svg)](https://make.fun/bounty/best-flight-game-20261219-1200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-flight-game-20261219-1200)
[![reward](https://make.fun/badge/best-flight-game-20261219-1200/yuyun56/nusantara-ring-runner/reward.svg)](https://make.fun/bounty/best-flight-game-20261219-1200?utm_source=github&utm_medium=readme&utm_campaign=best-flight-game-20261219-1200)

A tropical ring-racing flight game in pure Canvas2D — no libraries, no
downloads, no network requests. You pilot a red-and-white propeller plane over
a volcanic archipelago at golden hour, thread **seven golden rings** laid in
an S over the islands (each smaller than the last), then bring her home onto
the **runway strip on the far island** before the fuel runs out.

![Chasing the first golden ring over the archipelago](screenshots/1-ring.jpg)

## How to play

Open `game/index.html` through any static server, or run the bundled one:

```sh
node serve.ts          # http://localhost:8077/
```

| Control | Action |
| --- | --- |
| `W` / `S` or `Shift` / `Ctrl` | throttle up / down |
| Arrow keys or `A` / `D` | pitch and bank |
| Mouse | steers like a yoke; hold to boost |
| `Space` | boost — fast, thirsty |
| `B` | air brake for the approach |
| `C` | chase / cockpit camera |
| `P` / `Esc` | pause |
| `M` | mute |
| `H` | help overlay |
| `R` | restart |
| `Enter` / click | start |

## The flight model

Arcade, but with honest consequences:

- **Throttle lag and gravity** — the engine chases your throttle setting, and
  climbing trades airspeed for height.
- **Bank to turn** — heading change comes from `sin(roll)`, tighter when slow.
- **Stall** — below flying speed the nose drops, the airframe buffets, the
  horn sounds and you sink until speed returns.
- **Wind** — a south-westerly with gusts pushes you off the ring line; the
  HUD shows its bearing and strength, and the windsock by the runway agrees.
- **Fuel** — boost drinks it. Run dry and you glide, engine sputtering, to
  whatever landing you can reach.
- **Landing envelope** — touchdown counts only on the strip, aligned with it,
  wings near level, slow enough and gentle enough. Smoother is worth more.

Scoring: rings pay 500 × a combo multiplier that grows with each chained ring
(and dies on a miss), near misses and low passes pay bonuses, and a landing
adds a smoothness bonus, a fuel-remaining bonus, and a time bonus under par.

## What's in the world

- An analytic island height field — jungle domes, beaches, and two smoking
  volcanoes with lava-lit craters — rendered as a fogged, sun-shaded mesh.
- Palm and jungle trees, drifting trade-wind clouds, wheeling seabirds,
  sparkling water, and your own shadow racing over the sea.
- A working airfield: threshold markings, centreline, edge lights, PAPI
  glidepath lights, windsock, hangar and tower with a green beacon.
- A glass cockpit: airspeed and altimeter dials, artificial horizon, fuel and
  throttle, heading tape with a target bug, circular minimap of the course,
  and an edge arrow that always points at the next ring.
- Procedural WebAudio — piston engine, wind, ring chimes that rise with your
  combo, stall horn, touchdown chirp, and a fanfare. No audio files.

## Screenshots

Deterministic poses are built in for capture and testing:
`?shot=ring`, `?shot=runway`, `?shot=title`, `?shot=cockpit` (add `&seed=n`
to reseed the scenery).

| | |
| --- | --- |
| ![Final approach to the island runway](screenshots/2-runway.jpg) | ![Title screen over Home Lagoon](screenshots/3-title.jpg) |
| ![Cockpit view with live instruments](screenshots/4-cockpit.jpg) | |

## Project layout

```
game/index.html      page shell (one canvas)
game/style.css       letterboxed stage, deep-sea backdrop
game/src/config.js   tuning: aircraft, scoring, camera, screenshot poses
game/src/util.js     seeded RNG, angle/colour helpers, unit conversions
game/src/world.js    archipelago height field, ring course, runway, scenery
game/src/render.js   pseudo-3D renderer: terrain, rings, plane, cockpit
game/src/hud.js      instruments, compass, minimap, screens
game/src/input.js    keyboard + mouse-yoke controls
game/src/audio.js    procedural WebAudio engine/wind/chimes
game/src/main.js     state machine, flight model, scoring, main loop
main.ts              make.fun entry builder (copies game/ + screenshots/,
                     writes dossier.json via vendor/makefun-game.ts)
serve.ts             tiny local static server
screenshots/         renders of the game (cover first)
```

## Licence

MIT — see [LICENSE](LICENSE).
