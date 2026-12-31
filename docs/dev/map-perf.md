# Map performance (`npm run bench:map`)

Spec: `docs/superpowers/specs/2026-10-10-map-view-design.md` §4.12.

## What the bench does

`npm run bench:map` runs `e2e/bench/map-pan.bench.ts` (and the timeline, simulation and mesh lots cases below) with `playwright.bench.config.ts`:

1. Starts the same VITE_E2E preview server as `npm run test:e2e` (fixture-0 data on :4173), or
   reuses one that is already running: the bench needs the `window.__sfhMap` debug hook, which
   only a VITE_E2E build has. Port 4173 belongs to whichever session started its server. Check it
   with `lsof -nP -iTCP:4173 -sTCP:LISTEN` and wait while it is taken; never stop it.
2. Opens `/` as a new visitor (`newVisitor`: the game on, nothing stored, so the page is Paint) in **headed** Chromium on the real GPU, at 1280×800 CSS px with
   `deviceScaleFactor: 2` (the 2022 MacBook Air in the pass bar is a DPR 2 display, so the
   canvas is 2560×1600 device px). The config adds no SwiftShader or `--use-gl`
   flags. It prints the WebGL renderer string so you can confirm the GPU in use.
3. Waits for `window.__sfhBrush.ready`, so the worker host's own revision-0 snapshot has landed
   (a later one would reset the controller). Then loads a synthetic whole-city plan: `window.__sfhMap.loadSyntheticCity(1)` applies
   `makeSyntheticCity(1, 150_000)` (`src/lib/map/test/synthetic-city.ts`) as one settled
   revision-0 snapshot. That is 150,000 buildings in 100 cells across the SF bbox. The representative population translates cached real generated buildings covering every composition family; the separate stress population exercises eight occupied solids, two roof accents and 128 input vertices per building. The plan goes straight to the
   `GeneratedController`, bypassing the generator worker, because fixture-0 has only 18 parcels.
   Painting a whole-city plan through `__sfhBrush.load` would need production data.
4. Waits for every cell to install, then jumps to downtown (`[-122.4010, 37.7890]`, zoom 15,
   pitch 55) and waits for `idle`.
5. Pans for 10 s with `map.panBy([±360 px/s × dt, 0], { animate: false })` once per
   `requestAnimationFrame` (`panFor` in `e2e/bench/bench-util.ts`, which the mesh lots cases share). The step scales with each frame's delta, so 60 Hz and 120 Hz displays
   pan at the same speed. The direction reverses every 2.5 s so the camera stays over downtown.
   It records every rAF delta, then asserts the controller still holds every synthetic cell and
   hides every synthetic parcel.
6. Prints `p50`, `p95`, the frame count, the bar, the renderer and PASS/FAIL. The test fails when
   p95 is above its case's bar: 33.3 ms (`PAN_BAR_MS`) for the two pan cases and the mesh lots
   cases, 16.7 ms (`BAR_MS`) for the timeline cases and the simulation pan (see "Pass bar").

The debug hook (`loadSyntheticCity`, `applyGenerated`) is compiled only into VITE_E2E builds.

## Running it

Port 4173 belongs to whichever session started its server. Check it with
`lsof -nP -iTCP:4173 -sTCP:LISTEN` and wait while it is taken; never stop it.

```sh
lsof -nP -iTCP:4173 -sTCP:LISTEN   # nothing listening, or wait
npm run bench:map
BENCH_CHANNEL=chrome npm run bench:map   # use installed Google Chrome instead of Playwright's Chromium
```

It needs a display. It does not run in the default `npm run test:e2e` sweep
(`playwright.config.ts` ignores `e2e/bench/**`) or in CI.

## Pass bar

On a 2022 MacBook Air (M2) class machine at DPR 2:

- **Pan cases** (`map-pan`'s representative and worst, and the four mesh lots cases): p95 frame
  time ≤ **33.3 ms** (30 fps, `PAN_BAR_MS`). This is the owner's decision for now, taken with the
  mesh lots layer (2026-12); it is not a promise to stay at 30 fps.
- **Timeline cases and the simulation pan** (`map-timeline`, `sim-timeline`): p95 ≤ **16.7 ms**
  (60 fps, `BAR_MS`), unchanged.

rAF follows the display refresh rate, so on a 120 Hz display the p50 is about 8.3 ms. The bars are
the same.

## Results

| Machine                                                                                                                                                                                                                         | Date       | Browser                    | DPR | Frames | p50    | p95     | Pass                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------- | --- | ------ | ------ | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Apple M5 Pro (Mac17,9), 24 GB, macOS 27.0.1, 120 Hz                                                                                                                                                                             | 2026-10-11 | Playwright Chromium, Metal | 2   | 1201   | 8.3 ms | 9.0 ms  | Yes                                                                                                                                                                                                            |
| Apple M5 Pro (same), superseded first run                                                                                                                                                                                       | 2026-10-11 | Playwright Chromium, Metal | 1   | 1201   | 8.3 ms | 10.0 ms | Yes (DPR 1, fixed 6 px step)                                                                                                                                                                                   |
| 2022 MacBook Air (M2)                                                                                                                                                                                                           | —          | —                          | 2   | —      | —      | —       | not yet recorded                                                                                                                                                                                               |
| Apple M5 Pro (same), both transit layers on, fixture-0 (8 stops)                                                                                                                                                                | 2026-10-15 | Playwright Chromium, Metal | 2   | 1201   | 8.3 ms | 8.5 ms  | Yes (representative; worst-case p95 8.4 ms)                                                                                                                                                                    |
| Apple M5 Pro (same), both transit layers on, live network (3,147 markers)                                                                                                                                                       | 2026-10-15 | Playwright Chromium, Metal | 2   | 1181   | 8.3 ms | 10.2 ms | Yes (representative; worst-case p95 10.0 ms)                                                                                                                                                                   |
| Apple M5 Pro (same), closed packed rings (one more wall per part)                                                                                                                                                               | 2026-10-17 | Playwright Chromium, Metal | 2   | 1201   | 8.3 ms | 9.3 ms  | Yes (representative; worst-case p95 8.6 ms)                                                                                                                                                                    |
| Apple M5 Pro (Mac17,9), timeline "playback", 30,000 projects, zoom 15.5                                                                                                                                                         | 2026-10-17 | Playwright Chromium, Metal | 2   | 1201   | 8.3 ms | 10.3 ms | Yes                                                                                                                                                                                                            |
| Apple M5 Pro (Mac17,9), timeline "drag", 30,000 projects, zoom 15.5                                                                                                                                                             | 2026-10-17 | Playwright Chromium, Metal | 2   | 1201   | 8.3 ms | 9.0 ms  | Yes                                                                                                                                                                                                            |
| Apple M5 Pro (same), timeline "playback", closed rings (after #21)                                                                                                                                                              | 2026-10-17 | Playwright Chromium, Metal | 2   | 1201   | 8.3 ms | 10.3 ms | Yes                                                                                                                                                                                                            |
| Apple M5 Pro (same), timeline "drag", closed rings (after #21)                                                                                                                                                                  | 2026-10-17 | Playwright Chromium, Metal | 2   | 1200   | 8.3 ms | 10.3 ms | Yes                                                                                                                                                                                                            |
| Apple M5 Pro (same), timeline "playback + limits", 5,531 faces, 10,352 rim paths, 390,036 chains                                                                                                                                | 2026-11-01 | Playwright Chromium, Metal | 2   | 1201   | 8.3 ms | 10.0 ms | Yes                                                                                                                                                                                                            |
| Apple M5 Pro (Mac17,9), representative, after the `__lc` road-layer clones (Plan A)                                                                                                                                             | 2026-11-03 | Playwright Chromium, Metal | 2   | 1200   | 8.3 ms | 9.0 ms  | Yes (worst-case p95 8.9 ms)                                                                                                                                                                                    |
| Apple M5 Pro (same), timeline "playback", after the `__lc` clones                                                                                                                                                               | 2026-11-03 | Playwright Chromium, Metal | 2   | 1201   | 8.3 ms | 9.0 ms  | Yes                                                                                                                                                                                                            |
| Apple M5 Pro (same), timeline "drag", after the `__lc` clones                                                                                                                                                                   | 2026-11-03 | Playwright Chromium, Metal | 2   | 1201   | 8.3 ms | 8.9 ms  | Yes                                                                                                                                                                                                            |
| Apple M5 Pro (same), timeline "playback + limits", after the `__lc` clones                                                                                                                                                      | 2026-11-03 | Playwright Chromium, Metal | 2   | 1201   | 8.3 ms | 9.0 ms  | Yes                                                                                                                                                                                                            |
| Apple M5 Pro (same), representative, live `2026-11-10-6ee5a23d` (before building boxes), load ~6                                                                                                                                | 2026-11-14 | Playwright Chromium, Metal | 2   | 1182   | 8.3 ms | 10.1 ms | Yes (ballpark; worst-case p95 10.2 ms)                                                                                                                                                                         |
| Apple M5 Pro (same), representative, live `2026-11-14-0135312a` (building boxes z14+), load ~6                                                                                                                                  | 2026-11-14 | Playwright Chromium, Metal | 2   | 1177   | 8.3 ms | 9.9 ms  | Yes (ballpark; worst-case p95 9.6 ms)                                                                                                                                                                          |
| Apple M5 Pro (Mac17,9), after map-on-screen (#132)                                                                                                                                                                              | 2026-11-20 | Playwright Chromium, Metal | 2   | —      | —      | 10.3 ms | Yes (representative and worst pan p95 10.3 ms; timeline playback 10.3 ms, drag 10.3 ms, playback + limits 10.2 ms, playback + halos 10.3 ms with halos=72532 marks=3000; /sim docked pan 10.3 ms on fixture-0) |
| Apple M5 Pro (Mac17,9), after map-citywide (#134)                                                                                                                                                                               | 2026-11-20 | Playwright Chromium, Metal | 2   | —      | —      | 9.3 ms  | Yes (every case p95 9.3 ms; recorded in the review spec)                                                                                                                                                       |
| Apple M5 Pro (Mac17,9), after policy rounds, load 1.07 before, 2.22 after                                                                                                                                                       | 2026-11-27 | Playwright Chromium, Metal | 2   | 1651   | 6.1 ms | 6.5 ms  | Yes (worst pan p95 6.3 ms; playback 6.5, drag 6.5, playback + limits 6.3, playback + halos 6.7, citywide playback 6.3 ms; /sim docked pan 6.2 ms on fixture-0)                                                 |
| Apple M5 Pro (Mac17,9), win pulse, load 1.96 before, 2.63 after                                                                                                                                                                 | 2026-11-29 | Playwright Chromium, Metal | 2   | 1200   | 8.3 ms | 9.2 ms  | Yes (playback + pulse 9.2 ms, playback without it 9.2 ms; worst pan 9.5, drag 9.2, playback + limits 9.5, playback + halos 9.5, citywide playback 9.0 ms; /sim docked pan 9.0 ms on fixture-0)                 |
| Apple M5 Pro (Mac17,9), macOS 27.2.1, history scale playback, zoom 15.5; 20,000 buildings, 12,000 hide entries, 30,000 looks, 72 cells; load 1.93 before, 3.79 after                                                            | 2026-12-16 | Playwright Chromium, Metal | 2   | 1200   | 8.3 ms | 8.8 ms  | Report only: fixture-0, not the gate                                                                                                                                                                           |
| Apple M5 Pro (Mac17,9), macOS 27.2.1, history scale drag, zoom 15.5; 20,000 buildings, 12,000 hide entries, 30,000 looks, 72 cells; load 1.93 before, 3.79 after                                                                | 2026-12-16 | Playwright Chromium, Metal | 2   | 1201   | 8.3 ms | 8.6 ms  | Report only: fixture-0, not the gate                                                                                                                                                                           |
| Apple M5 Pro (Mac17,9), macOS 27.2.1, history scale playback, desktop default; 20,000 buildings, 12,000 hide entries, 30,000 looks, 72 cells; load 1.93 before, 3.79 after                                                      | 2026-12-16 | Playwright Chromium, Metal | 2   | 1171   | 8.3 ms | 9.5 ms  | Report only: fixture-0, not the gate                                                                                                                                                                           |
| Apple M5 Pro (Mac17,9), macOS 27.2.1, history scale drag, desktop default; 20,000 buildings, 12,000 hide entries, 30,000 looks, 72 cells; load 1.93 before, 3.79 after                                                          | 2026-12-16 | Playwright Chromium, Metal | 2   | 1166   | 8.3 ms | 9.9 ms  | Report only: fixture-0, not the gate                                                                                                                                                                           |
| Apple M5 Pro (Mac17,9), macOS 27.2.1, history gate playback, zoom 15.5; real dataset 2026-12-04-fd00b53d, 20,000 buildings, 4,235 hides on real lots, 30,000 looks, 3 km cells (28); load 1.81 before, 3.41 after               | 2026-12-17 | Playwright Chromium, Metal | 2   | 1200   | 8.3 ms | 8.5 ms  | Yes                                                                                                                                                                                                            |
| Apple M5 Pro (Mac17,9), macOS 27.2.1, history gate drag, zoom 15.5; real dataset 2026-12-04-fd00b53d, 20,000 buildings, 4,235 hides on real lots, 30,000 looks, 3 km cells (28); load 1.81 before, 3.41 after                   | 2026-12-17 | Playwright Chromium, Metal | 2   | 1200   | 8.3 ms | 8.8 ms  | Yes                                                                                                                                                                                                            |
| Apple M5 Pro (Mac17,9), macOS 27.2.1, history gate playback, desktop default; real dataset 2026-12-04-fd00b53d, 20,000 buildings, 4,235 hides on real lots, 30,000 looks, 3 km cells (28); load 1.81 before, 3.41 after         | 2026-12-17 | Playwright Chromium, Metal | 2   | 1201   | 8.3 ms | 8.8 ms  | Yes                                                                                                                                                                                                            |
| Apple M5 Pro (Mac17,9), macOS 27.2.1, history gate drag, desktop default; real dataset 2026-12-04-fd00b53d, 20,000 buildings, 4,235 hides on real lots, 30,000 looks, 3 km cells (28); load 1.81 before, 3.41 after             | 2026-12-17 | Playwright Chromium, Metal | 2   | 1201   | 8.3 ms | 9.3 ms  | Yes                                                                                                                                                                                                            |
| Apple M5 Pro (Mac17,9), macOS 27.2.1, history gate stress playback, desktop default; real dataset 2026-12-04-fd00b53d, 20,000 buildings, 12,000 hides on real lots, 30,000 looks, 3 km cells (28); load 1.81 before, 3.41 after | 2026-12-17 | Playwright Chromium, Metal | 2   | 1198   | 8.3 ms | 9.8 ms  | Report only                                                                                                                                                                                                    |

The bench turns both transit layers on itself (`transitLayersOn` in `e2e/bench/bench-util.ts` stores the layer prefs, `sfhousing:view`; the layers start off for viewers). fixture-0 has only 8 stops, so its transit row measures the layer overhead. The live-network row ran the same bench against a local copy of the production dataset (`npm run data:local -- <version>`, then `npm run data:transit -- <version>`) served with `PUBLIC_DATASET_VERSION` set to that version instead of `fixture-0` (the override is ignored unless `ENVIRONMENT=development` is also set) (the bench config pins `fixture-0`, so this needs a one-off config override). Re-check against live data when the stop layers change.

2026-12-04, `funding-rounds-closing`, Apple M5 Pro, DPR 2, load 2.19 before and 4.39 after (another session started during), 10 passed against the 16.7 ms bar:

| Case                          | Frames | p50    | p95     |
| ----------------------------- | ------ | ------ | ------- |
| pan, representative           | 1201   | 8.3 ms | 10.0 ms |
| pan, worst                    | 1201   | 8.3 ms | 9.9 ms  |
| timeline playback             | 1201   | 8.3 ms | 10.3 ms |
| timeline drag                 | 1200   | 8.3 ms | 10.3 ms |
| timeline playback + limits    | 1201   | 8.3 ms | 10.3 ms |
| timeline playback + halos     | 1201   | 8.3 ms | 10.3 ms |
| timeline citywide playback    | 1166   | 8.3 ms | 10.3 ms |
| `/sim` docked pan (fixture-0) | 1201   | 8.3 ms | 10.3 ms |

2026-12-17, `fa0e9531b` (`feat/history-page`), Apple M5 Pro, DPR 2, load 2.37 before and 6.81 after, 18 passed and 1 skipped (`/sim` fill, no `SFH_BENCH_DATASET`) against the 16.7 ms bar; then the two `/history` cases on the real file (`cf3c9107fb33c95f`, dataset `2026-12-04-fd00b53d`), 2 passed:

| Case                                                 | Frames | p50    | p95     |
| ---------------------------------------------------- | ------ | ------ | ------- |
| pan, representative                                  | 1201   | 8.3 ms | 10.2 ms |
| pan, worst                                           | 1201   | 8.3 ms | 10.1 ms |
| timeline playback                                    | 1201   | 8.3 ms | 10.3 ms |
| timeline drag                                        | 1201   | 8.3 ms | 9.7 ms  |
| timeline playback + limits                           | 1201   | 8.3 ms | 10.3 ms |
| timeline playback + halos                            | 1201   | 8.3 ms | 8.6 ms  |
| timeline citywide playback                           | 1164   | 8.3 ms | 10.0 ms |
| timeline playback + pulse                            | 1201   | 8.3 ms | 10.3 ms |
| history scale playback, zoom 15.5 (fixture-0)        | 1201   | 8.3 ms | 10.1 ms |
| history scale drag, zoom 15.5 (fixture-0)            | 1201   | 8.3 ms | 10.2 ms |
| history scale playback, desktop default (fixture-0)  | 1201   | 8.3 ms | 10.3 ms |
| history scale drag, desktop default (fixture-0)      | 1201   | 8.3 ms | 9.5 ms  |
| history scale stress, 12,000 hides (report only)     | 1201   | 8.3 ms | 9.6 ms  |
| `/history` playback, zoom 15.5, synthetic file       | 879    | 8.3 ms | 10.0 ms |
| `/history` playback, desktop default, synthetic file | 879    | 8.3 ms | 9.8 ms  |
| `/sim` docked pan (fixture-0)                        | 1201   | 8.3 ms | 9.5 ms  |
| `/history` playback, zoom 15.5, real file            | 879    | 8.3 ms | 10.0 ms |
| `/history` playback, desktop default, real file      | 879    | 8.3 ms | 10.0 ms |

The file changed after that sitting (`da65ab52f01c794d`, built at `2d6d3c3ac`). The same two cases on it, load 1.73 before and 3.54 after, 2 passed: p50 8.3 ms, p95 9.3 ms each, 879 frames.

2026-12-17, `feat/mesh-lots` (existing buildings drawn by the mesh layer, fill-extrusion removed), Apple M5 Pro (15 cores), macOS 27.2.1, Playwright Chromium on Metal, DPR 2. Fixture sweep: load 2.93 before, 3.30 after, 11 passed, 6 skipped (the cases that need `SFH_BENCH_DATASET`). Live sweep on `2026-12-04-fd00b53d`: load 3.30 before, 2.43 after, 17 passed. Both quiet enough to be of record (1-minute load about 3 or under).

| Case                              | Bar     | Fixture frames | Fixture p50 | Fixture p95 | Live frames | Live p50 | Live p95 |
| --------------------------------- | ------- | -------------- | ----------- | ----------- | ----------- | -------- | -------- |
| pan, representative               | 33.3 ms | 1201           | 8.3 ms      | 9.4 ms      | 1200        | 8.3 ms   | 8.9 ms   |
| pan, worst                        | 33.3 ms | 1200           | 8.3 ms      | 8.5 ms      | 1200        | 8.3 ms   | 9.1 ms   |
| mesh pan at the default camera    | 33.3 ms | —              | —           | —           | 1200        | 8.3 ms   | 9.1 ms   |
| mesh pan at pitch 70              | 33.3 ms | —              | —           | —           | 1200        | —        | 9.0 ms   |
| lot churn (5,000 lots a frame)    | 33.3 ms | —              | —           | —           | 1200        | 8.3 ms   | 9.1 ms   |
| models (1,000 × 5,000 triangles)  | 33.3 ms | —              | —           | —           | 1201        | 8.3 ms   | 9.6 ms   |
| timeline playback                 | 16.7 ms | 1201           | 8.3 ms      | 8.8 ms      | 1201        | 8.3 ms   | 9.3 ms   |
| timeline drag                     | 16.7 ms | 1200           | 8.3 ms      | 8.9 ms      | 1200        | 8.3 ms   | 9.0 ms   |
| timeline playback + limits        | 16.7 ms | 1200           | 8.3 ms      | 9.2 ms      | 1201        | 8.3 ms   | 9.1 ms   |
| timeline playback + halos         | 16.7 ms | 1200           | 8.3 ms      | 9.0 ms      | 1200        | 8.3 ms   | 8.9 ms   |
| timeline citywide playback        | 16.7 ms | 1167           | 8.3 ms      | 8.6 ms      | 1163        | 8.3 ms   | 8.9 ms   |
| timeline playback + pulse         | 16.7 ms | 1201           | 8.3 ms      | 9.0 ms      | 1200        | 8.3 ms   | 9.4 ms   |
| simulation docked pan             | 16.7 ms | 1201           | 8.3 ms      | 8.6 ms      | 1200        | 8.3 ms   | 9.8 ms   |
| 2022 MacBook Air (M2), every case | —       | —              | —           | —           | —           | —        | —        |

The pitch-70 row is the quiet re-run below (p50 not kept). The M2 row is open: not yet recorded, and not a merge gate. Every timeline case sits within the run-to-run spread of the 2026-12-04 table (8.6 to 9.8 ms against 9.9 to 10.3 ms). The mesh pan at the default camera (zoom 13) is the z12–13 case: at 9.1 ms it is far under 33.3 ms, so the conditional fallback (fill-extrusion kept at zoom 12–13) did not apply.

Re-run the same evening after the fog fix (draw distance 5, tiles to the horizon, noise dither), live only, 18 passed; load 2.99 before and 16.3 after (other sessions started during), so ballpark: pan representative / worst 8.9 / 9.5 ms; mesh pan at the default camera 9.0 ms; **mesh pan at pitch 70 9.6 ms** (26 tiles, 5.24 M triangles); lot churn 9.8 ms; models 9.5 ms; timeline cases 8.6 to 9.5 ms; simulation docked pan 10.1 ms. A quiet re-run of the pan, mesh and parity benches (load 1.90 before, 2.77 after, 8 passed) is the record: pan representative / worst 9.1 / 8.9 ms; mesh pan at the default camera 9.2 ms; **mesh pan at pitch 70 9.0 ms**; lot churn 9.1 ms; models 9.2 ms.

2026-12-19, `feat/mesh-lots-2` (simulated and generated buildings and the lot looks drawn by the mesh layer; deck still holds the bars, halos, tape and dashes), Apple M5 Pro (Mac17,9), macOS 27.2.1, Playwright Chromium on Metal, DPR 2. The machine was busy (other sessions), so every figure is ballpark. Fixture sweep: load 2.25 before, 4.49 after, 22 passed, 2 failed (run swap, history install), 14 skipped. Live sweep (`2026-12-04-fd00b53d`): load 5.61 before, 3.87 after, 30 passed, 8 failed (run swap, the six sim parity tests at the 6% bar then, and the whole-city history case on a floor fixed since; its re-run at load 3.36 passed). The parity bar is now 15% and the run swap's gate is the bars-off case, both passing (re-run at load 3.1 to 4.0); see "Sim mesh cases".

| Case                                 | Bar     | Fixture frames | Fixture p50 | Fixture p95 | Live frames | Live p50 | Live p95 |
| ------------------------------------ | ------- | -------------- | ----------- | ----------- | ----------- | -------- | -------- |
| pan, representative                  | 33.3 ms | 1201           | 8.3 ms      | 9.7 ms      | 1201        | 8.3 ms   | 9.5 ms   |
| pan, worst                           | 33.3 ms | 965            | 8.4 ms      | 17.1 ms     | 917         | 8.4 ms   | 17.3 ms  |
| mesh pan at the default camera       | 33.3 ms | —              | —           | —           | 1201        | 8.3 ms   | 8.5 ms   |
| mesh pan at pitch 70                 | 33.3 ms | —              | —           | —           | 1200        | 8.3 ms   | 9.1 ms   |
| lot churn (5,000 lots a frame)       | 33.3 ms | —              | —           | —           | 1200        | 8.3 ms   | 8.5 ms   |
| models (1,000 × 5,000 triangles)     | 33.3 ms | —              | —           | —           | 1191        | 8.3 ms   | 8.9 ms   |
| timeline playback                    | 16.7 ms | 1201           | 8.3 ms      | 9.8 ms      | 1201        | 8.3 ms   | 9.3 ms   |
| timeline drag                        | 16.7 ms | 1201           | 8.3 ms      | 9.9 ms      | 1201        | 8.3 ms   | 9.4 ms   |
| timeline playback + limits           | 16.7 ms | 1201           | 8.3 ms      | 9.8 ms      | 1200        | 8.3 ms   | 8.6 ms   |
| timeline playback + halos            | 16.7 ms | 1201           | 8.3 ms      | 9.8 ms      | 1201        | 8.3 ms   | 9.3 ms   |
| timeline citywide playback           | 16.7 ms | 1183           | 8.3 ms      | 9.4 ms      | 1180        | 8.3 ms   | 9.4 ms   |
| timeline playback + pulse            | 16.7 ms | 1201           | 8.3 ms      | 9.7 ms      | 1201        | 8.3 ms   | 9.5 ms   |
| timeline playback, phone default     | 16.7 ms | 1201           | 8.3 ms      | 9.5 ms      | 1200        | 8.3 ms   | 9.4 ms   |
| timeline playback + hover            | 16.7 ms | 1173           | 8.3 ms      | 9.4 ms      | 1190        | 8.3 ms   | 9.4 ms   |
| history scale playback, zoom 15.5    | 16.7 ms | 1200           | 8.3 ms      | 9.4 ms      | 1201        | 8.3 ms   | 9.4 ms   |
| history scale drag, zoom 15.5        | 16.7 ms | 1201           | 8.3 ms      | 9.4 ms      | 1201        | 8.3 ms   | 9.4 ms   |
| history scale playback, desktop      | 16.7 ms | 1201           | 8.3 ms      | 9.3 ms      | 1200        | 8.3 ms   | 9.0 ms   |
| history scale drag, desktop          | 16.7 ms | 1200           | 8.3 ms      | 9.1 ms      | 1201        | 8.3 ms   | 9.4 ms   |
| history scale playback, whole city   | 16.7 ms | 1201           | 8.3 ms      | 9.1 ms      | 1201        | 8.3 ms   | 8.5 ms   |
| history scale stress, 12,000 hides   | report  | 1200           | 8.3 ms      | 9.0 ms      | 1201        | 8.3 ms   | 9.3 ms   |
| `/history` playback, zoom 15.5       | 16.7 ms | 879            | 8.3 ms      | 8.5 ms      | 879         | 8.3 ms   | 8.5 ms   |
| `/history` playback, desktop default | 16.7 ms | 879            | 8.3 ms      | 8.9 ms      | 879         | 8.3 ms   | 9.7 ms   |
| simulation docked pan                | 16.7 ms | 1201           | 8.3 ms      | 8.8 ms      | 1201        | 8.3 ms   | 9.5 ms   |

The pan worst p95 (17.1 to 17.3 ms, 917 to 965 frames) is under its 33.3 ms bar but above the 2026-12-17 table's 8.5 ms; it was not chased on a busy machine. The live history rows are on the real dataset (the gate).

Add a row when you run the bench on new hardware or after a change to the rendering path.

The two 2026-11-14 rows compare the existing buildings before and after the building boxes (`SFH_BENCH_DATASET=<v> npm run bench:map`, both versions copied from staging with `data:local`). The after dataset's `buildings.pmtiles` is 65% larger (16.4 to 27.1 MB) and its z14 tiles reach 680 KB; the bench camera (downtown, zoom 15) loads those box tiles. The machine was not quiet (1-minute load 5 to 6.4 on 15 cores, from other sessions' lint and type checks), so the numbers are ballpark; they match the earlier quiet rows. The rest of the sweep also passed on both versions: timeline playback / drag / playback + limits p95 10.1 / 9.9 / 10.0 ms before and 9.6 / 9.8 / 10.0 ms after, and every run-slider case.

2026-12-21, `worktree-fitted-roofs` (stage 2 of the building mesh: roofs fitted to the LiDAR, so the mesh tiles draw 21,979,898 triangles where stage 1 drew 10,551,376), Apple M5 Pro, Playwright Chromium on Metal, DPR 2, dataset `2026-12-21-ca7f8fbc`. The full sweep: load average 1.39 before and 2.24 after (the log's per-case loads ran 1.98 to 2.83), 31 passed, 1 failed (`history-install`, below). Every case met its bar. p50 / p95, in ms:

| Case                             | Bar     | p50 | p95  |
| -------------------------------- | ------- | --- | ---- |
| pan, representative              | 33.3 ms | 8.3 | 9.9  |
| pan, worst                       | 33.3 ms | 8.4 | 17.4 |
| mesh pan at the default camera   | 33.3 ms | 8.3 | 8.9  |
| mesh pan at pitch 70             | 33.3 ms | 8.3 | 8.8  |
| lot churn (5,000 lots a frame)   | 33.3 ms | 8.3 | 8.9  |
| models (1,000 x 5,000 triangles) | 33.3 ms | 8.3 | 8.6  |
| timeline playback                | 16.7 ms | 8.3 | 8.9  |
| timeline drag                    | 16.7 ms | 8.3 | 9.5  |
| timeline playback + limits       | 16.7 ms | 8.3 | 9.9  |
| timeline playback + halos        | 16.7 ms | 8.3 | 9.8  |
| timeline citywide playback       | 16.7 ms | 8.3 | 8.9  |
| timeline playback + pulse        | 16.7 ms | 8.3 | 9.5  |
| timeline playback, phone default | 16.7 ms | 8.3 | 9.4  |
| timeline playback + hover        | 16.7 ms | 8.3 | 9.2  |
| simulation docked pan            | 16.7 ms | 8.3 | 9.2  |

- **Triangles drawn at pitch 70:** 10,650,244 in 29 tiles and 32 mesh tiles (`meshFallbacks` 0). The doc's figure for stage 1's tiles is 8,579,295 in 44 mesh tiles (dataset `2026-12-20-a46b6e93`, 2026-12-20; the entry for `ebbec61e` recorded the decode but not the triangle count). The default-camera pan draws 1,615,677 (20 tiles), as before; lot churn 3,077,731 (23 mesh tiles; 2,266,497 on `a46b6e93`); models 8,085,731 (7,274,497).
- **Decode** (`decodeMeanMs` / `decodeMaxMs`, annotations): pitch 70 decoded 32 mesh tiles at a mean of 15.01 ms and a longest of 52.30 ms (`ebbec61e`: 8.11 and 31.30 ms); lot churn 23 at 5.17 and 14.20 ms (3.26 and 8.30); models 23 at 5.11 and 13.80 ms (3.34 and 8.30). The default-camera pan decodes none.
- **Parity** (mean channel difference, bar 6%, `meshFallbacks` 0): light, 3.08% at the bench camera, 1.87% at the default and 3.63% at Salesforce; dark, 1.71%, 1.26% and 2.04%.
- **Simulation and history:** the simulation docked pan 8.3 / 9.2 ms; fill install 551 installs, `longtask_ms` 0; open painted first full 7,844 ms, open empty 4,031 ms (cold, three reps each). The four history gate cases (playback and drag at zoom 15.5 and at the desktop default), the whole-city case and the 12,000-hide stress case passed at p50 8.3 and p95 8.5 to 9.3 ms; the two `/history` page cases at p95 8.9 ms. The run swap's gate case (bars off) passed at a longest gap of 25.1 ms; the report-only run swap with bars on had 83.4 ms.
- **`history-install`** failed in the sweep at a longest gap of 151.6 ms against its 150 ms one-frame bar. Reruns of the one case on `ca7f8fbc` gave 141.6 ms (pass) and 159.9 ms (fail); on main's `ebbec61e` they gave 159.1 ms (fail), 150.0 and 149.8 ms (pass). It sits on its bar on both datasets and the branch did not cause it.
- The triangle budget was not lowered.

## Timeline cases (FZP timelapse renderer)

Spec: `docs/superpowers/specs/2026-10-16-timelapse-render-design.md` §4.7 and §6.
`e2e/bench/map-timeline.bench.ts` runs in the same `npm run bench:map` sweep as `map-pan.bench.ts` (the shared `pct`, `verdict` and `BAR_MS` live in `e2e/bench/bench-util.ts`). Each case is a fresh page load. After the worker's revision 0 lands, it calls `window.__sfhMap.loadSyntheticTimeline(1, 30000, city)` (`city` true only in the two city cases), which sets `SYNTHETIC_LOOKUPS` and applies `makeSyntheticTimeline(1, 30000, 1500, city)` through SimMap's `applyTimeline` (this puts SimMap in timeline mode). It waits for `timelineSnapshot().cells` to reach the cell count, calls `setTime(Day 20742)`, then jumps to downtown (`[-122.401, 37.789]`, zoom 15.5, pitch 55; the citywide case: the default desktop camera). 30,000 projects is a tier-4 stress size, about 1.5× the high end of the design's buildout expectations.

Both cases then pan for 10 s exactly as `map-pan` does (360 px/s, direction flipping every 2.5 s), and call `setTime` once per frame as a triangle wave over Day 20742 to Day 29584:

- **playback**: 1,095.7 simulated days/s (3 years/s, fzp-mode's fastest speed). It clamps at Day 29584 and reverses, so one 10 s run goes forward for about 8.1 s and back for the rest.
- **drag**: the full range in 2 s, back and forth (4,421 days/s, a 4 s period).

Each prints `p50`, `p95`, frames, parts, the renderer and PASS/FAIL, and asserts p95 ≤ 16.7 ms. Until the mesh lots' stage 2 the line also printed `pumpMaxOps`, the demolish pump's largest feature-state call count in one frame (from `demolishMaxFrameOps`), against a catch-up bound of 2,000 changes a frame; the pump is gone (demolitions are lot days: [mesh-lots.md](mesh-lots.md)) and so are the count and the bound.

**Height limits case.** **playback + limits** is `playback` plus the sim map's height limits (`HeightLimitsLayer`, `src/lib/map/height/limits-layer.ts`) in plain mode, at the bench camera (zoom 15.5, pitch 55: inside the lid band, so lids and their labels draw and the contours are faded out). Once the timeline cells are in, it calls `window.__sfhMap.loadSyntheticLimits(1)`, which runs `makeSyntheticLimits(1)` (`src/lib/map/test/synthetic-limits.ts`) on the main thread, the one place the real builders do: the city build over 150,000 seeded lots across `CITY_BOUNDS` (limits 4–40 stories), and a lid build over a 3 km × 3 km downtown view centred on the bench camera, of 25 ft × 100 ft lots in 3 × 2 blocks between 10 m streets, a limit per block of 4–40, 1 lot in 20 an exception and 1 in 50 painted. It sets `[heightLimitsLayer(…)]` through SimMap's `setOverlayLayers`. The line adds `limits=faces/rimPaths/chains`. On 2026-11-01 (M5 Pro, 120 Hz), after the final review's fixes (no re-render on a pan at a fixed zoom inside the fade), the run printed `limits=5531/10352/390036`, p50 8.3 ms and p95 10.0 ms over 1201 frames, under the bar (the first run read 9.3 ms over 1200 frames; this run's other cases also read 9.7 to 10.0 ms, so the spread is run to run); `npm run bench:map` ran all five cases (5 passed). The worker's own build times are separate (`src/lib/map/height/height.bench.spec.ts`).

**Marks case.** **playback + halos** is `playback` with the mark layer on (`map-interfaces.md`, "Policy marks"): once the timeline cells are in, it calls `window.__sfhMap.setHalos({ from: 20742 })`, so every tenth project (`makeSyntheticTimeline` flags one in ten) carries a mark. The line adds `marks=` (the debug snapshot's record count), and the case asserts it is above 0. It loads the synthetic timeline without its city feed (`loadSyntheticTimeline(1, 30000, false)`). Result, 2026-11-20 (M5 Pro, after map-on-screen #132), measured with rings, which the layer no longer draws: p95 10.3 ms, `halos=72532 marks=3000`. Re-run 2026-11-27 (after policy rounds): p50 6.1 ms, p95 6.7 ms over 1651 frames, `marks=3000`.

**Pulse case.** **playback + pulse** is `playback` with the win's pulse running throughout (`map-interfaces.md`, "The win pulse"): during the pan it calls `window.__sfhMap.pulseBuilt({ centre: the map's centre, durationMs: PULSE_MS })` again each time the last one ends, so every frame of the 10 s draws the sweep. The pulse is uniforms in the timelapse shader (a second projection of each rising vertex), with one repaint a frame. Run 2026-11-29 (M5 Pro, load 1.96 before and 2.63 after, so roughly quiet): p50 8.3 ms, p95 9.2 ms over 1200 frames, the same p95 as `playback` without it in that sweep (9.2 ms). Every other case passed in the same sweep (11 passed, 1 skipped).

**Citywide case.** **citywide playback** is `playback + halos` at the default desktop camera (`defaultFrame(1280)`: `[-122.4194, 37.7749]`, zoom 13, pitch 55, bearing -20) with the synthetic city feed on: `loadSyntheticTimeline(1, 30000)` adds a `city` delta with one marker per project at its site, and the marks thin below zoom 14 (one per square). It also calls `setBarMode('far')`, as the simulation does, so the bars draw at the default camera (from zoom 12, 32 by 6 px, read at each anchor's zoom; `map-interfaces.md`, "Bar modes"). It plays at 3× (1,095.7 days/s) and pans as the other cases do. The line adds `markers=` (`cityMarkers`), and the case asserts `cityMarkers > 0` and `barMode === 'far'` after the pan (the other cases, `'street'`). It runs on `/`, whose map box (about 960 by 752 beside the Paint panel) is not `/sim`'s (1280 by 451): the taller canvas sees further toward the horizon, so it is the default camera on a different box, not `/sim`'s default view. Run 2026-11-27 (after policy rounds): p50 6.1 ms, p95 6.3 ms over 1592 frames, `markers=30000 marks=3000`. That sweep's p50 of 6.1 ms (about 164 frames a second) is below the 120 Hz rows above, so the display refreshed faster; compare p95 with the bar, not with older rows. The "playback + halos + city" case, which drew the city layer's glows zoomed in, went with that layer.

The synthetic parcel ids match no buildings-tile features. The pump's `setFeatureState` call count was real, but MapLibre's render-time cost on live tiles was not measured here.

Record, from before the pump was removed: pump max ops per frame, 2026-10-17 (full sweep; the earlier timeline-only run gave 48 and 155 ops at p95 10.0 ms and 8.5 ms):

| Case                               | p95     | Pump max ops/frame |
| ---------------------------------- | ------- | ------------------ |
| playback                           | 10.3 ms | 48                 |
| drag                               | 9.0 ms  | 170                |
| playback, closed rings (after #21) | 10.3 ms | 53                 |
| drag, closed rings (after #21)     | 10.3 ms | 171                |

The first two rows were measured on open packed rings; the "closed rings (after #21)" rows were re-run after the closing vertex landed (every timeline part has one more wall). The closed-ring deltas (pump 48 to 53 ops, drag p95 9.0 to 10.3 ms) are run-to-run spread, not an effect of the extra wall: pump op counts do not depend on wall count, and earlier runs already varied by this much. Other preview servers were running on the machine during the closed-ring run, which adds to the noise. Both pump maxima stay far under the 2,000 feature-state cap.

## Mesh lots cases

`e2e/bench/mesh-lots.bench.ts` measures the mesh layer that draws the existing buildings
(`docs/dev/mesh-lots.md`). Each case is a fresh page at `/` (a new visitor, after
`__sfhBrush.ready`), pans for 10 s with the shared `panFor`, and prints
`bench:map case=… frames p50 p95 bar PASS|FAIL tiles triangles dpr renderer`: `tiles` is the mesh
tiles drawn and `triangles` the drawn tiles' triangles plus every model instance's (`meshStats()`). Each passes at p95 ≤ 33.3 ms.

- **mesh pan at the default camera**: `defaultFrame(1280)` (zoom 13, the whole city in view). This
  is the zoom 12–13 case that decides the spec's fallback: if it misses 33.3 ms on a quiet machine,
  fill-extrusion comes back at zoom 12–13 and the mesh draws from zoom 14.
- **mesh pan at pitch 70**: downtown at zoom 15, pitch 70 (the app's cap), bearing 225, looking
  south-west across the city: the buildings run out to the horizon, so this is the most tiles and
  triangles a pan draws.
- **lot churn**: the bench view (`[-122.401, 37.789]`, zoom 15, pitch 55). 5,000 distinct parcel
  ids the mesh drew (`renderedLots()`, from the bench view and, while short, views stepped outward
  around it) switch between `cleared` and `standing` every frame through `lots.sim.setMany`. The line prints `churn=` with the count used (5,000; the case fails on fewer).
- **models**: the bench view, `loadSyntheticModel(5000)` assigned through the city layer to 1,000
  distinct drawn lots (the line prints `models=1000x5000`).

Every case's line also carries the mesh decode stats from `meshStats()`: `meshDecodes` (mesh archive tiles the worker decoded since the layer started), `decodeMeanMs` (their mean) and `decodeMaxMs` (the longest), beside `meshTiles` and `meshFallbacks`. They are annotations, never asserted. The decode is the worker's `decodeMeshTile` and the vertex build around it ([lot-solids.md](lot-solids.md) "Mesh tiles"; `scripts/mesh-tile-measure.ts` times the codec alone). Decode times on the live build (dataset `2026-12-20-ebbec61e`, 2026-12-20, M5 Pro, 1-minute load 2.0 before and 2.6 after): the pan at pitch 70 decoded 32 mesh tiles at a mean of 8.11 ms and a longest of 31.30 ms; lot churn decoded 23 at 3.26 ms mean and 8.30 ms longest; models 23 at 3.34 ms and 8.30 ms. The pan at the default camera draws from the buildings archive and decodes none (`meshTiles=0`). The codec alone is in [lot-solids.md](lot-solids.md) "Live build".

The four cases are skipped unless `SFH_BENCH_DATASET` names a live dataset in local R2
(`npm run data:local -- <v>`): fixture-0 has 18 parcels, too few to load the mesh or to find 5,000
lots.

**Tiles ahead cases.** The layer fetches the tiles just outside the view before a pan needs them ([mesh-lots.md](mesh-lots.md), "Tiles ahead"). These cases in `mesh-lots.bench.ts` measure what that does to buildings popping in. Six pan one way, west, over tiles not loaded before: zoom 14 at the default pitch from the city's south-east, for 1,800 px, and downtown at zoom 15, pitch 55 and pitch 70, for 3,600 px; each at 360 and 1,200 px/s. (At the default zoom the first view holds nearly every building, so a pan has none to bring in.) One pans back and forth over downtown at 600 px/s, turning every second for 10 s, in a window of 1920 by 1000 px whose view alone holds most of the tile cache. Each runs with the ring off and on. The first view, and the ring when on, are loaded before the pan starts. Every request for building tiles waits `SFH_BENCH_TILE_DELAY_MS` (150) first, as on a network.

```sh
SFH_BENCH_DATASET=<v> npm run bench:map -- 'mesh-lots\.bench' --grep "tiles ahead"
SFH_BENCH_TILE_DELAY_MS=400 SFH_BENCH_DATASET=<v> npm run bench:map -- 'mesh-lots\.bench' --grep "tiles ahead"
```

These lines, and those of the other pan cases, carry:

- `missingMean`, `missingWorst`: the share of the wanted tiles not loaded, a frame.
- `bareMean`, `bareWorst`: the same for those with nothing of another zoom drawn in their place. It is near what a viewer sees as a gap, not the same: a tile with one of its four finer tiles drawn is not bare, though most of it is empty, and tiles out of sight count (those beside the view, and those only the air over their ground is in). Past pitch 60 a pan changes the zoom of tiles in view, so some are missing and not bare.
- `missed`: how many times a tile was missing. `missedEmpty`: of those, the times it was a tile with no buildings, as the pan's end finds it. `missingLongest`: the longest one wait.

They are reported, not asserted; the frame time has the pan bar.

Run 2026-12-23 on dataset `2026-12-23-b67dcf17` (M5 Pro, DPR 2, load 1.72 before and 2.70 after). Each cell is the ring off, then on:

| Case                             | px/s | Missing mean, 150 ms | Times missed | p95, ms    | Missing mean, 400 ms | Times missed | p95, ms   |
| -------------------------------- | ---- | -------------------- | ------------ | ---------- | -------------------- | ------------ | --------- |
| zoom 14                          | 360  | 3.4% / 1.9%          | 25 / 19      | 9.2 / 9.6  | 6.7% / 3.8%          | 27 / 19      | 9.3 / 9.1 |
| zoom 14                          | 1200 | 14.9% / 7.3%         | 27 / 18      | 9.8 / 10.0 | 24.2% / 11.6%        | 27 / 17      | 9.8 / 9.7 |
| zoom 15 pitch 55                 | 360  | 1.6% / 0.0%          | 49 / 0       | 8.9 / 9.3  | 3.9% / 0.0%          | 49 / 0       | 9.2 / 9.2 |
| zoom 15 pitch 55                 | 1200 | 5.5% / 0.0%          | 49 / 0       | 9.9 / 9.6  | 12.3% / 0.0%         | 49 / 0       | 9.4 / 9.7 |
| zoom 15 pitch 70                 | 360  | 2.5% / 0.3%          | 47 / 4       | 9.3 / 9.3  | 5.6% / 1.0%          | 47 / 9       | 9.2 / 9.3 |
| zoom 15 pitch 70                 | 1200 | 10.0% / 3.0%         | 50 / 13      | 9.8 / 9.8  | 24.3% / 10.9%        | 50 / 28      | 9.8 / 9.9 |
| back and forth, zoom 15 pitch 60 | 600  | 0.2% / 0.0%          | 11 / 0       | 8.5 / 9.0  | 0.8% / 0.0%          | 19 / 0       | 9.4 / 9.3 |

With the ring, no wanted tile was missing at pitch 55 or back and forth. Zoom 14 keeps about half its gaps: its tiles are the largest. The other pans in the same sitting: mesh pan at the default camera 9.0 ms, at pitch 70 8.5 ms, whole city 8.6 ms, its worst case 17.7 ms (all p95).

With 280 hand-made towers instead of 152, the same day (dataset `2026-12-24-c200d8f6`, load 2.94 before and 2.84 after, 150 ms only): p95 is 9.7 to 10.3 ms in every case. The ring does less where the tiles are heavy, as it takes only the room the view leaves in the tile cache. The share missing, off then on: zoom 14, 3.8% / 3.0% at 360 px/s and 14.8% / 11.9% at 1,200; pitch 70, 2.7% / 1.3% and 11.0% / 5.1%; pitch 55, still nothing missing with it on; back and forth, 11 misses then 4. Mesh pan: 10.3 ms at the default camera and at pitch 70.

**The ring's depth** was chosen on a simulation, not on this bench: the layer's planning over a flat model of the camera, the GPU sizes of the tiles of dataset `2026-12-23-b67dcf17`, a made-up wait for every tile, 1280 by 800 px, pitch 55. The mean share of wanted tiles missing, in %:

| Zoom, speed, wait        | No ring | Quarter view | Half view | Whole view |
| ------------------------ | ------- | ------------ | --------- | ---------- |
| 15, 360 px/s, 150 ms     | 2.0     | 0            | 0         | 0          |
| 15, 1,200 px/s, 400 ms   | 17.7    | 7.5          | 0.6       | 0          |
| 15, 2,500 px/s, 150 ms   | 14.3    | 2.2          | 0         | 0          |
| 14.5, 2,500 px/s, 150 ms | 14.5    | 2.4          | 1.0       | 0          |
| 13, 1,200 px/s, 400 ms   | 21.5    | 3.5          | 0         | 0          |

Half the view all but clears it at an ordinary wait. A whole view does better only on a fast pan over a slow network, and fills the ring's 64 MB. `missing-tally.spec.ts` keeps a small version of the simulation.

**The ring in large windows** was set on the same simulation with the cache in it, at 150 ms a tile. How often a wanted tile was missing, panning at 600 px/s over downtown:

| Window, zoom, pitch    | Turning every second for 10 s: no ring | Ring | One way for 7 s: no ring | Ring |
| ---------------------- | -------------------------------------- | ---- | ------------------------ | ---- |
| 1280 by 800, 15, 55    | 11                                     | 0    | 49                       | 0    |
| 1440 by 900, 14.6, 55  | 5                                      | 0    | 31                       | 22   |
| 1728 by 1000, 15, 60   | 11                                     | 0    | 88                       | 56   |
| 1920 by 1000, 15, 60   | 14                                     | 0    | 97                       | 65   |
| 2560 by 1300, 15, 55   | 18                                     | 0    | 97                       | 57   |
| 2560 by 1300, 14.3, 70 | 17                                     | 9    | 103                      | 77   |

A ring that pushes out tiles just seen does better one way in the large windows (0 to 53) and worse turning back (up to 52), which is why it does not. Of 400 pans at cameras and speeds drawn at random, the ring missed more than no ring in one, 366 to 356: at 1,200 px/s, turning every second, over more than the cache holds.

**Parity and fog.** `e2e/bench/mesh-parity.bench.ts` (also skipped without `SFH_BENCH_DATASET`)
holds the mesh's lighting to the fill-extrusion layer the map drew before it. The bar is restated for mesh tiles (z14 and z15 draw from `mesh-tiles.pmtiles`, [lot-solids.md](lot-solids.md)): at most 6% (`PARITY_MAX_PCT`) at the same three cameras, light and dark, fog off, over flat-roofed prisms only; in this stage every building is one. House fronts are left out: the bench calls `setMeshFronts(false)` first, so every camera at zoom 14 and closer draws the zoom 14 tiles' plain shapes, as the reference does; the fog shots turn them on again. The parity bench asserts `meshFallbacks` is 0 at every camera and `meshStats().meshTiles` above 0 at the cameras whose zoom reaches z14 (`MESH_TILE_CAMERA_MIN_ZOOM`), annotating both. In `mesh-lots.bench.ts` the pan at pitch 70 asserts the same pair after the layer settles (`meshSettled`); the default-camera pan (zoom 13) draws from the buildings archive and only annotates `meshTiles` and `meshFallbacks`. Results with mesh tiles, 2026-12-20 (dataset `2026-12-20-a46b6e93`, M5 Pro, quiet machine; the log's renderer is "ANGLE (Apple, ANGLE Metal Renderer: Apple M5 Pro, Unspecified Version)", dpr 2): mean channel difference, light 2.62 / 1.87 / 3.27% and dark 1.48 / 1.26 / 1.82% at the bench, default and Salesforce cameras, against the 6% bar; `meshFallbacks` 0 at each. The cases (p95 over about 1,200 frames, bar 33.3 ms): pan at the default camera 9.5 ms (1,615,677 triangles, 20 tiles); pan at pitch 70 9.7 ms (8,579,295 triangles, 44 mesh tiles, `meshFallbacks` 0); lot churn 9.7 ms (2,266,497 triangles, `churn=5000`); models 9.3 ms (7,274,497 triangles). p50 was 8.3 ms in all four. At three cameras
(the bench view; the default camera; Salesforce Tower, `[-122.3972, 37.7897]`, zoom 15.2, pitch
80, which the app caps at 70), light and dark (`page.emulateMedia({ colorScheme })`), with fog off
(`setMeshFog(false)`), it screenshots the mesh alone; the reference fill-extrusion alone
(`referenceFillExtrusion(theme)` in `src/lib/map/mesh/test/reference-fill-extrusion.ts`, added
over the buildings archive before `chunk-fill`); and the bare ground. `parityStats`
(`src/lib/map/mesh/test/parity.ts`, evaluated in the page on the decoded screenshots) gives the mean
channel difference over building pixels; each pair must be at most 6%. Those shots go to the test's
output folder: the committed `parity-*.jpg` in
`docs/superpowers/specs/assets/2026-12-16-mesh-lots-design/` are the record taken before
fill-extrusion was removed, and gave the same numbers. Then, fog on, it screenshots the mesh at the
three cameras, at two pitch-70 cameras (`pitch70`, the default camera tipped to 70; `across`,
downtown looking south-west across the city) and at `across45` (that view at pitch 45, which shows
no fog) into the same folder as `fog-{camera}-{theme}.jpg`, with device-pixel PNGs in the output
folder for reading the band's dither.

What the fog shots must show: at pitch 70 the buildings run out to MapLibre's horizon haze and
thin into it, with no bare ground between the last buildings and the haze; at pitch 60 or less, no
fog at all. Two things make that so. The draw distance is 5 camera-to-centre distances
(`DRAW_DISTANCE_CENTRE_MULT`; at 4 a strip of bare ground showed). And the tile plan's
`calculateTileZoom` (`tileZoomToHorizon`) never asks for a tile below zoom 12: MapLibre's default
skipped every far tile it wanted below the minzoom, so at pitch 70 the buildings had stopped well
short of the horizon whatever the draw distance. The band thins buildings with interleaved
gradient noise; the z12–13 zoom fade keeps its 4×4 matrix.

```sh
SFH_BENCH_DATASET=2026-12-04-fd00b53d npm run bench:map -- 'mesh-(lots|parity)\.bench'
```

Parity on 2026-12-17 (`2026-12-04-fd00b53d`, DPR 2): bench 2.13 / 1.17% (light / dark), default
1.86 / 1.26%, Salesforce 2.54 to 2.88 / 1.22 to 1.55% over two runs (2.38 / 1.10% before the tile plan reached the horizon: the
mesh now draws far tiles the reference fill-extrusion does not).

## Sim mesh cases

Stage 2 of the mesh lots (`docs/superpowers/specs/2026-12-18-mesh-lots-stage-2-design.html`) moved the simulation's and the generator's buildings and the lot looks from deck.gl to the mesh layer. These cases checked the move before deck's building layers were deleted. The record is the committed shots and the numbers below, taken 2026-12-19 on the Apple M5 Pro (Mac17,9), macOS 27.2.1, Playwright Chromium on Metal, DPR 2, dataset `2026-12-04-fd00b53d`. The machine was busy (load 2 to 7), so every timed figure is ballpark; the parity numbers do not depend on load.

**Parity.** A one-time bench, `e2e/bench/sim-parity.bench.ts` (deleted with deck's building layers; the shots and numbers here are the record), took each shot three times through the dev renderer switch (`setBuildingRenderer`): deck, mesh, and none (the bare ground with the existing buildings, which sets the building pixels). Fog is off. The test runs light and dark. Each shot waits for the tiles, the mesh, SimBuildings, the timeline and the generator to drain, then for MapLibre's `idle` (label fades otherwise add noise at zoom 11.5), then 30 frames. `parityOf` (`e2e/helpers/parity.ts`, shared with `mesh-parity.bench.ts`) gives the mean channel difference over the building pixels. The bar is 15% (below: it measures two lightings). The shots:

- **Timeline** (`loadSyntheticTimeline(1, 30000)`, bar mode off, downtown, zoom 15.5, pitch 55): planning (day 21100), rising (23500), dying (25500), complete (29584), a pulse held at half its sweep (`pulseAt`, day 29584), and the phone default (`defaultFrame(390)`, zoom 12.2, day 25500).
- **History** (`loadSyntheticHistory(1)` on the real dataset, the Mission at zoom 15.5): 2008-07-01, 2016-01-01 and 2024-07-01, plus 2016 for the whole city at zoom 11.5.
- **/p** (`loadCompositionDistrict(42, 8)`, Civic Center, zoom 17.3, pitch 55, bearing -20).

The deck and mesh JPEGs (quality 80) are in `docs/superpowers/specs/assets/2026-12-18-mesh-lots-stage-2-design/` as `parity-<shot>-<theme>-<deck|mesh>.jpg`.

| Shot                    | Light, as built | Dark, as built | Light, deck's lighting | Dark, deck's lighting |
| ----------------------- | --------------- | -------------- | ---------------------- | --------------------- |
| timeline, planning      | 9.36%           | 4.09%          | 0.78%                  | 0.85%                 |
| timeline, rising        | 7.04%           | 10.08%         | 1.14%                  | 1.19%                 |
| timeline, complete      | 7.23%           | 12.64%         | 1.35%                  | 1.42%                 |
| timeline, dying         | 7.01%           | 12.46%         | 1.28%                  | 1.39%                 |
| timeline, pulse         | 6.90%           | 12.69%         | 1.25%                  | 1.33%                 |
| timeline, phone default | 7.36%           | 10.48%         | 1.09%                  | 1.21%                 |
| history, 2008           | 7.07%           | 10.07%         | 1.40%                  | 1.57%                 |
| history, 2016           | 7.69%           | 11.63%         | 1.49%                  | 1.67%                 |
| history, 2024           | 7.28%           | 12.50%         | 1.47%                  | 1.66%                 |
| history, 2016 city      | 10.28%          | 11.81%         | 5.14%                  | 3.30%                 |
| /p district             | 9.42%           | 11.98%         | 1.73%                  | 1.74%                 |

"As built" is the mesh's sim shader as the spec has it: the fill-extrusion lighting (`fillExtrusionLit`), so roofs are lit brightest. Deck lights with phong (ambient 0.35 and two directional lights), which leaves its roofs darker than its south walls. As built, the pairs are 6.9 to 12.7%, every one over stage 1's 6% bar, and the difference is the lighting. The proof is the equal-lighting run: a temporary copy of the sim shader with deck's phong terms (solids and ghost tint) gave the right-hand columns, 0.8 to 5.1% on all 22 pairs, under 6% (the whole city at zoom 11.5 highest: at that zoom each building is a few pixels, so edges count). That copy was not kept. The controller ruled (2026-12-19) to keep the spec's lighting: the sim parts are lit like the city buildings beside them, and the 6% bar assumed one lighting on both sides. The owner's preference is still open: if the owner prefers deck's look, phong is a one-file change (`src/lib/map/mesh/sim-shaders.ts`). The sim pairs were held to 15%, which a missing tint, cut or ghost would cross and the lighting does not. By eye, geometry, tints, cuts and ghosts matched (below).

What the shots showed, apart from the lighting: the same buildings, cuts and rising heights in both; the stage tints the same (planning ghosts, rising, complete, dying); ghosts in both, not cut by the chunk fills; the far cells the same; and dark mode as legible as deck's. The differences were small. Deck drew sand as a strip with floor lines at the lot's edge, while the mesh draws it as sand on the ground; under a ghost the mesh's sand is covered. Where flat synthetic parts sat on unrelated city roofs, both showed some z-fighting (the synthetic feed puts projects on built lots). In 'none' mode nobody drew sand, slabs or stalled floors, but deck's floor lines and slab edges stayed, so the bare shots kept them. The preview (deck's `sim-feedback-*` layer, deleted in Task 10) has no depth write; ruling S13 exempts it from parity and it has no shot.

**Zoom 11 to 12.** _timeline playback, phone default_ (zoom 12.2, `defaultFrame(390)`) and _history scale playback, whole city_ (zoom 11.5) run as the other playback cases, bar 16.7 ms. They are in Results. Below zoom 12 the mesh draws no existing buildings (`MIN_TILE_Z`), so the whole-city case has no floor on hidden lots drawn.

**Hover.** _timeline playback + hover_ is the playback case with no pan, a `pointermove` on the canvas each frame moving in a circle. Each one makes the mesh pick (the whole sim workload into the pick target, then a blocking `readPixels`). p95 was 9.4 ms on both datasets, bar 16.7 ms.

**Run swap.** _timeline run swap_ applies a second synthetic run of 30,000 projects (`prepareSyntheticSwap(2, 30000)`, `swap: true`, revision 0) during playback. From that frame until `timelinePending() === 0` (the controller's queued steps and SimBuildings' ops), it prints the frames, the largest gap, the four longest frames, the frames over 50 ms with SimBuildings' MB on the GPU, `applyMs` (the `applyTimeline` call), the longest long task and the time to drain. _timeline run swap, bars off_, the same in bar mode off, is held to no frame over 50 ms; with the bars it is report only. The table is the upload budget sweep, taken before the stepped hand-over (below), when the whole hand-over was one task.

| Upload budget | Run swap: apply frame, next frame | Bars off: apply frame | History install: largest frame (MB uploaded then) | Load      |
| ------------- | --------------------------------- | --------------------- | ------------------------------------------------- | --------- |
| 4 MB          | 100, 50 ms                        | 42 ms                 | 150 ms (0 MB)                                     | 2.7 – 3.6 |
| 8 MB          | 92, < 42 ms / 108, 58 ms          | 42 / 42 ms            | 150 / 150 ms (0 MB)                               | 1.9 – 3.0 |
| 16 MB         | 85, 50 / 100, 50 / 93, 50 ms      | 41 / 42 / 50 ms       | 142 / 141 / 142 ms (0 MB)                         | 2.0 – 7.4 |

Then the apply frame took 85 to 114 ms at every budget. A CPU profile of that task gave `settle` → `rebuildBars` (deck's stage bars over 30,000 projects) at 50 ms, and the hand-over to SimBuildings (`setTimelineCell` for every cell) at about 40 ms; with bars off it was 41 to 59 ms, the hand-over alone. The frame after it, 42 to 58 ms at every budget, was SimBuildings' `takeSwaps` and deck's layer update, and did not grow with the budget.

**The stepped hand-over.** Pre-flight ruling S1 and spec sec-slices: the controller hands an update's cells to SimBuildings in steps, one a frame, each closing at `HANDOVER_BYTES_PER_STEP` bytes of packed cells (the sum of each cell's typed arrays, `handOverBytes`; a cell over it goes alone). The first step runs in the call. A later revision queues behind the steps, a new revision 0 drops the steps not yet run, the update's `complete` goes with its last step, and the bars and halos rebuild once, after it. The update's lot days go in with the first step, after its removals and before its cells. A lot that no queued mesh holds waits in SimBuildings (`setHides(…, hold)`) until a cell holding it is handed over: on that cell's new op, so it changes in the swap of the mesh that draws it, or, when the cell's shapes are unchanged (no new mesh, its rows written at once), in that same task with its rows (spec: "a cell's lot days are written in the frame its new mesh swaps in"). A lot a removal holds rides with the removal; a lot in no new cell goes at the last step, after `complete`'s leftover removals (`releaseHeld`). B1 holds: rows, revisions and lookups wait for their swap in SimBuildings.

The budget was chosen by measurement on the run swap (the synthetic run is 20 cells, 16.1 MB of packed cells), one rebuild each, live dataset, 2026-12-19, at a load of 6.7 to 10.6 (another session; ballpark):

| Step budget | Bars off: apply call | Bars off: largest frame | Bars off: drain | With bars: largest frame |
| ----------- | -------------------- | ----------------------- | --------------- | ------------------------ |
| 2 MB        | 21.9 ms (8 steps)    | 16.7 ms                 | 173 ms          | 92 ms                    |
| 4 MB        | 21.1 ms              | 25.1 ms                 | 115 ms          | 75 ms                    |
| 8 MB        | 33.6 ms              | 33.3 ms                 | 139 ms          | 67 ms                    |
| 16 MB       | 53.4 ms              | 49.9 ms (a 55 ms task)  | 123 ms          | 75 ms                    |

`applyMs` there is the call and the frames it runs in the bench's watch. A step costs about 2.5 ms per MB at that load. 16 MB, nearly the whole run in one step, puts a 55 ms task in the first frame. **8 MB** is the largest that keeps every frame well under 50 ms; it is `HANDOVER_BYTES_PER_STEP`. A live edit's update (about 770 cells; the re-mesh line) takes a frame per 8 MB of its cells instead of one per four cells.

**The ground under a hand-over.** On the ground each new shape's stand is read off the ground grid as its cell goes to the worker (`standsOf`, 1.7 µs a one-part project, 2.9 µs a part of the synthetic run), which bytes do not measure. So a step also closes at `STAND_PARTS_PER_STEP` parts still to be read, and the cells that waited for the ground go out by the same count, a share a frame. Longest step of 30,000 projects over the real controller and `SimBuildings` (Node, Apple silicon, load about 2, 2026-12-22; warm median of 7 runs, and the first run of a new process):

| Case                                        | Before: warm, cold (steps) | At 5,000 parts: warm, cold (steps) |
| ------------------------------------------- | -------------------------- | ---------------------------------- |
| one part each, 60 cells, ground in          | 65, 92 ms (1)              | 13, 22 ms (6)                      |
| one part each, 60 cells, waited             | 49, 65 ms (1)              | 9, 15 ms (6)                       |
| synthetic run (129,173 parts, 60 cells), in | 195, 235 ms (3)            | 18, 27 ms (31)                     |
| the same, waited                            | 368, 403 ms (1)            | 18, 24 ms (30)                     |
| synthetic run in 20 cells, ground in        | 184, 230 ms (3)            | 28, 38 ms (20, each cell alone)    |

On a flat map the one-part case takes 13 ms in one step. 4,000 parts took 8 steps, 6,000 took 5 with 26 to 29 ms cold. A cell is never split, so a cell over the count is the longest step there is.

Before the byte budget, the steps closed at 4 cells or 6,000 parts (load 3.4 to 4.0, ballpark):

| Case                | Apply call | Largest frame (index)        | Drain      | Verdict     |
| ------------------- | ---------- | ---------------------------- | ---------- | ----------- |
| run swap, bars off  | 4.0–7.5 ms | 16.5–16.6 ms                 | 165–175 ms | pass (gate) |
| run swap, with bars | 2.4–6.9 ms | 58–75 ms (19, the last step) | 217–231 ms | report only |

The remaining long frame on a run swap is deck's stage bars rebuild over the new run, in the task of the last step. It predates this branch: `buildBars` and `declutter` over the same 30,000 projects take 44 to 86 ms (median 56) at `5ffc36f51`, the plan's commit before any stage 2 code, and 42 to 81 ms (median 46) on this branch (Node, 9 runs each; `bars.ts` and `declutter.ts` are unchanged), and the controller there rebuilt the bars in the task of the last install slice too. The bars stay on deck in stage 2 (Scope 2), so this is a known limit. The frame after it (index 20) is 42 ms: SimBuildings' `takeSwaps` and deck's layer update.

**History install.** The history install case (`prepareSyntheticHistory`: `setBarMode('off')`, `applyTimeline` and `setLotLooks` in one task) has `applyMs` 1.8 to 5.3 ms and one frame of 141 to 177 ms. At that frame SimBuildings had uploaded nothing. With deck's looks layer turned off for a test, the frame fell to 42 to 58 ms, which put the long frame on deck building the looks' layers. After Task 13 deleted deck's sand, slab and stalled-floor sublayers the frame stayed at about 150 ms, so that was only part of the cause: what remains is not yet timed apart (the rest of deck's looks, the mesh worker's looks op, the hides' placement and the install are all in that frame). The history-scale perf spec allows it up to 150 ms (`LOOKS_FRAME_MS`). The case passes on the live dataset (141, 142, 150 ms). On fixture-0 at load 5.8, it failed at 177 ms.

**The upload budget.** `SIM_UPLOAD_BYTES_PER_FRAME` (`src/lib/map/mesh/layer.ts`) is 16 MB, the largest of 4, 8 and 16 MB. At none of them did a frame that uploaded sim cells reach 50 ms, apart from the run swap's apply frame (the one-task hand-over then, and the bars) and the frame after it, which do not change with the budget. At 16 MB the 80 MB swap drains in 182 to 223 ms, against 273 to 299 ms at 4 to 8 MB. Each budget was a rebuild (ruling M12).

**The re-mesh share.** `e2e/bench/sim-timeline.bench.ts` _policy edits, remesh share_ (skipped without `SFH_BENCH_DATASET`) seeds a finished game in round 4, switches on every policy that is off (Zoning, Permitting, Public money), then shortens every stage of the first permitting policy's route timelines by half a month. Each edit waits for the forecast to refill and the cells to drain. It prints the `simStats()` deltas:

```
[remesh] edits=23 cells=17753 remeshed=16305 rowOnly=1448 share=0.918 timerEdits=11
```

That is 92% of the cells an edit touches re-meshed, and the timer edits alone are the same (about 700 of 760 cells each). A policy edit changes which projects start and when, so most cells change shape; the row-only path (dates only) covers about one cell in twelve. On a second run at a different load the share was 0.926.

**Not measured apart.** These costs are inside the case p95s above and were not timed on their own: back-face culling off in the solid pass, the ghost pass over the always-complete /p cells, the model ghost pass over city-only models, and the four-step lot-day loop in the tile shader.

```sh
SFH_BENCH_DATASET=2026-12-04-fd00b53d npm run bench:map -- --grep "run swap|history install|phone default|whole city|hover"
SFH_BENCH_DATASET=2026-12-04-fd00b53d npm run bench:map -- 'sim-timeline\.bench' --grep remesh
```

## History scale cases

The history page's risk gate (history page plan, Task 4): the map at the page's scale before any page code exists. `src/lib/map/test/synthetic-history.ts` `makeSyntheticHistory(seed, cellM = HISTORY_CELL_M, parcels?, hides = 'record')` (tier-4 test values, never data) gives the update, the looks and the ruler (`HISTORY_FROM` 12784, 2005-01-01, to `HISTORY_TO` 20791, 2026-12-04). It has two forms:

- **On a real dataset** (`parcels`: the version's decoded chunks; the gate). Every lot is one of the dataset's own lots with a surveyed building (`existingHeightM` above 0, not under water, not road-like). The lots are drawn without replacement, weighted 6 in the Mission and SoMa (`[-122.435, 37.748, -122.385, 37.79]`), 3 in the western streets (the Richmond and the Sunset, `[-122.51, 37.735, -122.455, 37.785]`) and 1 elsewhere. Each lot keeps its id, its own ring for its looks and its label point as the anchor, and its exemplar building is centred on the label point. So every hide acts on a building the tiles draw, and hides, buildings and looks coincide in view. None is invented.
- **On synthetic blocks** (no `parcels`; fixture-0, the quick check). This is the layout below. Only the 23 fixture lots carry drawn buildings.

The synthetic-block form:

- **Lots.** 20,500 lots in blocks of two rows back to back, each row 100 m: two fifths in a dense quarter over the Mission and SoMa (`[-122.435, 37.748, -122.385, 37.79]`), the rest across the city's land. Each lot is a composition-district parcel with its real generated building (`compositionDistrict(42, stories)`, 1 to 50 storeys, weighted toward low rise); one lot in 40 is a large lot with a curved side (20 segments) under a tower, and one in 41 a double lot of two low-rise parcels side by side.
- **The update.** 20,000 slots on 17,000 lots: 2,500 lots carry a Planning outline that left before a later building, and the 500 double lots two buildings. They are in 3 km cells by anchor (`h<col>_<row>`, `HISTORY_CELL_M`, the value the page's feed uses; 26 cells, split at 1,500 slots, 131 to 4,661 parts a cell). Build days on every slot from the spec's medians (570, 662, 763, 963 days by storeys, ±40%). Starts and completions fall in every year 2005 to 2026; 8% are Planning outlines that leave after two years, 5% permits never started. The hide entries are described below. In the synthetic-block form they go first on 23 fixture-0 lots whose surveyed buildings the buildings tiles draw (`FIXTURE_SURVEYED_LOTS`), so the feature-state calls repaint real buildings, then on slot lots.
- **The looks.** 30,000 records: 3,750 lots before, taped and cleared ahead of their start; 2,000 stalled sites over time (half floors, half slabs, each with its unbuilt outline; half still stalled at the record's date); 1,500 tags of 180 days; a mark for every flat and stalled look. Every record of a lot shares its anchor. They make 129,035 tape dashes, 194,816 unbuilt dashes and 782,564 look vertices (`lookGeometryCounts`).

**The hides.** The committed history (`reference/data/history/`, counted 2026-12-16) has 2,823 hide edges, 2,814 of them on the ruler: 2,191 lots hidden from before the ruler and shown 90 days after a delivery by the survey (2023-07-01), 354 hidden at a building's start after the survey and never shown again, 162 hidden at a demolition after the survey, and 116 shown at a demolition before it, one edge each. By 60 Hz frame at 3 years/s (18.3 days a frame) the frames with an edge carry a mean of 6.4 edges over the ruler, p95 14 and max 37: the days bunch. The gate's feed (`hides: 'record'`) is that mix times 1.5 (`HIDE_SCALE`, headroom over the record), 4,235 entries, one lot and one edge each, `RECORD_HIDE_MIX`: 3,287 hidden from day 0 until 90 days after a delivery between 2004-10-03 and 2023-07-01; 531 hidden from a start between 2021-01-12 and 2026-12-04; 243 hidden from a demolition after the survey; 174 hidden from day 0 until a demolition before it. Their days are bunched (`bunchedDays`: most alone, groups on one day of 2 to 25, and one of 56, the record's busiest frame times 1.5); at seed 1 a frame at 3 years/s carries a mean of 9.7 edges, p95 23 and max 72 (`edgesPerFrame`; the record's times 1.5 is 9.6, 21 and 56). The stress feed (`hides: 'stress'`) keeps the earlier 12,000 entries, half with an end: on the fixture lots four overlapping entries each, on slot lots hidden from up to a year before the start until delivery or from the start on, one lot in ten both; 16,499 edges, a frame at 3 years/s mean 37.6, p95 49. `'none'` has no hides.

`historyShownAt(h, day, bounds?)` counts the buildings and look records in time on a day (no zoom gate) and the lots hidden; the history at seed 1 shows 4,575, 9,811 and 15,555 buildings and 7,504, 5,746 and 3,828 look records citywide on 2008-01-01, 2016-01-01 and 2024-07-01.

**The cell size.** (Measured when each cell was two deck layers, solid and ghost; the mesh layer now draws a cell as one draw in each pass. `HISTORY_CELL_M` stayed 3 km.) At the desktop default every cell is in view, so the cell count set the draw cost there. On 2026-12-16 (M5 Pro, DPR 2, load 1.4 to 4.4, not quiet), the first run used 500 m cells (575 cells, an earlier draft of the feed): the zoom 15.5 cases held at p95 9.7 and 9.3 ms, but the desktop default cases ran at p50 58.3 and p95 66.7 ms. That was the same with the looks taken out, and 10 ms with 3 km cells. On the feed as it stands:

| Cell   | Cells | Zoom 15.5 playback / drag p95 | Desktop default playback / drag p95 | Install max gap | Pump jump frames, max |
| ------ | ----- | ----------------------------- | ----------------------------------- | --------------- | --------------------- |
| 1.5 km | 72    | 8.7 / 8.7 ms                  | 9.8 / 9.7 ms                        | 37.7 ms         | 9, 0.4 ms             |
| 2 km   | 45    | 8.8 / 8.7 ms                  | 8.8 / 8.7 ms                        | 41.5 ms         | 9, 0.7 ms             |
| 3 km   | 26    | 8.6 / 8.6 ms                  | 10.1 / 9.8 ms                       | 53.1 ms (over)  | 9, 0.5 ms             |

At 4 cells a slice, larger cells made a longer install frame, so 1.5 km was first chosen. A slower computer then decided it (2026-12-17, 4x CPU throttle, desktop playback with the looks, real dataset, load 2.6 to 4.8). Each cell layer has a fixed draw cost in deck and luma (uniforms and module props, about 0.2 ms a layer at 4x, whatever its geometry), so the layer count sets the cost:

| Cell   | Cells drawn | p95 at full speed | p95 at 4x CPU  |
| ------ | ----------- | ----------------- | -------------- |
| 1.5 km | 61          | 16.1 / 16.7 ms    | 49.6 / 49.7 ms |
| 2 km   | 42          | 9.2 / 9.6 ms      | 39.9 / 41.2 ms |
| 3 km   | 28          | 9.0 / 9.9 ms      | 33.7 / 33.9 ms |

The simulation's own citywide playback is 50.3 to 51.0 ms at 4x (9.8 ms at full speed) and no history is 10.1 ms. 3 km is `HISTORY_CELL_M`. Its install keeps the 50 ms frame gap because a timeline slice then also closed at `MAX_PARTS_PER_SLICE` (6,000) parts (`capSlices`, `hide.ts`, since replaced by the byte-sized hand-over steps): the 26 cells install in 16 slices, most of 1 or 2 cells, with gaps at most 34 ms in the perf spec (52 ms at 4 cells a slice). Every cell's ghost layer has parts on every day sampled, so leaving out empty ghost layers would save nothing on this feed. Parts are drawn from double-precision positions (deck's 64-bit positions in the default LNGLAT system, with no per-cell origin), so a larger cell does not change a vertex's precision. These are measurements for the choice, not Results rows. `VITE_SFH_HISTORY_CELL_M=<m>` makes the bench and the perf spec use another size.

**The hide lots.** The figures below were taken on the fill-extrusion buildings, where the hook also sent the update's hide lots as SimMap's `historyLots` so their feature-state changes repainted only their own small layer. Since the mesh layer ([mesh-lots.md](mesh-lots.md)) a hide writes one texel of lot state and `historyLots` adds no layer (map-interfaces.md "The history's hide lots"); the history cases have not been re-run on the mesh.

**The budgets.** `src/lib/map/history-scale.perf.svelte.spec.ts` (project `client-perf`) holds today's timeline budgets with the history in, on the real `SimMap` with deck's draw skipped (the pump's budgets below went with the pump) (SwiftShader's CPU vertex shader takes seconds a frame over the looks): `setLotLooks` of the 30,000 records at most 50 ms, its first call cold and the median of 7 warm. The frame after it is held to 150 ms: deck builds the looks' layers then (about 50 ms of attributes, 25 ms of tessellation, 7 to 28 ms of pipelines). That one frame is accepted, once, when the history loads, before the page can be used. `setTime` p95 at most 0.05 ms during playback from 2005; the pump's frames at most 8 ms on a jump across the whole ruler each way (each converging in at most 12 frames) and on a drag across it in 2 s and back, with the same lots hidden at 2005 after each; installing the update and the looks in the same task at the record's date, as the page and the bench's hook send them: every frame gap at most 50 ms but the one that builds the looks, at most 150 ms. The map sits over the fixture's surveyed buildings (the Mission), so their hides set real feature state. The perf spec runs the gate's feed. (The pump's `sfh-pump` measure went with the pump.)

**The bench.** `e2e/bench/map-timeline.bench.ts` has four `history scale` gate cases on the gate's feed: playback (1,095.7 days/s) and drag (the ruler in 2 s, back and forth), each at zoom 15.5 over the Mission (`[-122.4185, 37.7602]`, pitch 55) and at the desktop default (zoom 13, pitch 55, bearing -20). Each opens `/` as the timeline cases do, sets the day to 2026-12-04, calls `window.__sfhMap.loadSyntheticHistory(1, cellM, dataset, hides)` (with `SFH_BENCH_DATASET` set, the hook fetches and decodes every chunk of that version and builds the real-dataset form; then bar mode `'off'`, the update through `applyTimeline` and the looks through `setLotLooks` in one task, as the page does), waits for every cell and the lot days, and then, at the camera, sets three days (2008-07-01, 2016-01-01, 2024-07-01) and reports for each the looks drawn (`timelineSnapshot().looksShown`, with the zoom gate), and the looks and buildings in time in the view, the lots hidden, and the hidden lots with a drawn building in view (`__sfhMap.syntheticHistoryShown(day)`: a feature of the buildings source in the loaded tiles with its first vertex in the view). It asserts drawn looks above 0 on each day. On a real dataset it also asserts at least 40 hidden lots with a drawn building in view at zoom 15.5 and 100 at the desktop default (seen 2026-12-17: 456, 239 and 66 at zoom 15.5, 1,170, 591 and 141 at the desktop default, fewest in 2024 when most delivered buildings show). From 2005-01-01 it pans for 10 s as the other cases do while the day runs as a triangle wave over the ruler. The line prints p50, p95, frames, the hide edges each frame's `setTime` crossed in the pan (`__sfhMap.syntheticHistoryEdges`: mean, p95, max over all frames) and the feed's at 3 years/s (mean, p95, max over frames with an edge, as the record's were counted), the machine's load averages, slots, cells, parts and their vertices, hide entries, looks, the dashes and look vertices, the dataset, the three days' counts as `day:drawn/looks/buildings/hidden/hiddenDrawn`, and (until the pump went) the pump's largest frame; it asserts bar mode `'off'` with no bars and p95 at most 16.7 ms. A fifth case, `stress, 12,000 hides, playback, desktop default`, runs the stress feed and prints its line with `report only`; it never fails the run. `SFH_BENCH_CPU_THROTTLE=4` adds the desktop default's playback at four times slower CPU (Chromium's `Emulation.setCPUThrottlingRate` through CDP), with the gate's hides and with none: a rough guide to a slower computer, report only.

The gate is the real-dataset run. The dataset must be in local R2 (`npm run data:local -- 2026-12-04-fd00b53d`). Without `SFH_BENCH_DATASET` the cases run on fixture-0 as a quick check, where only 2 to 9 hidden lots are drawn in view.

```sh
npx chreode run -- npx vitest --run --project client-perf src/lib/map/history-scale.perf.svelte.spec.ts
SFH_BENCH_DATASET=2026-12-04-fd00b53d npm run bench:map -- --grep "history scale"   # the gate (and the stress case)
SFH_BENCH_DATASET=2026-12-04-fd00b53d SFH_BENCH_CPU_THROTTLE=4 npm run bench:map -- --grep "history scale.*4x CPU"   # report only
npm run bench:map -- --grep "history scale"                                          # quick check
```

**The fixture runs, 2026-12-16 (not the gate).** The four history scale rows in Results, from 2026-12-16, ran on fixture-0. All but 92 of their 12,000 hides were on lots no tile draws, so they did not measure hides on real buildings. They do not pass the gate.

**The gate (real dataset), 2026-12-17: passed.** p95 was 8.5 and 8.8 ms at zoom 15.5 (playback, drag) and 8.8 and 9.3 ms at the desktop default, against the 16.7 ms bar; the 12,000-hide stress case took 9.8 ms. The rows are in Results. The perf spec passed in the same sitting: the one frame that builds the looks took 125 ms (150 ms allowed), and the longest install gap after it was 25.7 ms.

**2026-12-19, the mesh layer (`feat/mesh-lots-2`): passed.** The four gate cases and the whole-city case ran on the real dataset at p95 8.5 to 9.4 ms; the stress case at 9.3 ms (busy machine, ballpark; Results). The install case is in "Sim mesh cases".

## History page cases

The page itself, not the hook: `/history` ([history-page.md](history-page.md)) with its worker, its playhead and its headline. Two cases in `e2e/bench/map-timeline.bench.ts`, `/history playback, zoom 15.5` (over the Mission, as the history scale cases) and `/history playback, desktop default`. They play one of two files (ruling R90):

- **The synthetic file**, the default, on fixture-0: anyone can run it. It does not measure hides on real buildings: of its 4,481 hide entries, all but the few on the hand-built file's 11 tile lots are on made-up lots no tile draws, and hiding real buildings is the cost that once missed frames.
- **A real file** (`SFH_BENCH_HISTORY`, a key's folder as `cli.ts build` writes it) on the dataset it was built on (`SFH_BENCH_DATASET`, loaded with `npm run data:local -- <v>`). Its hides are on the dataset's own lots, whose buildings the tiles draw. This run decides. The bench refuses a file whose `shapes.datasetVersion` is not `SFH_BENCH_DATASET`, serves its `history.json` and `panel/` by `page.route`, and adds ", real file" to the case names.

**The file.** `syntheticHistoryFile(1, hand)` writes Task 4's synthetic history as a page file (tier 4: made-up test values, never data), so the page's own rules (`planHistory`, `historyFeed`) make the slots, hides and looks: real generated buildings of 1 to 50 storeys, two fifths of the lots in the dense quarter and the rest across the city, 2,500 Planning outlines that left before their building, 3,750 lots demolished and cleared for their building, 2,000 stalled buildings (half with floors, half a slab, half of each resumed), 1,500 tags, and a tile roof on three in ten of the lots with a building. The hand-built file's projects and lots (fixture-0's surveyed lots) ride along. `page.route` serves it in place of the committed fixture's `history.json` (the worker's fetch is routed too). It weighs 13.3 MB raw and gives 19,909 slots in 24 cells, 53,065 parts, 4,481 hide entries and 56,363 look records. The looks are about twice Task 4's 30,000: the page's rules give every building that arrives on a lot a before outline and its mark. The real file gives 18,088 slots in 25 cells and 10,513 looks at key `da65ab52f01c794d` ("Folder key and size"; the 2026-12-17 run played `cf3c9107fb33c95f`, 18,235 slots and 10,509 looks), so the synthetic one is the heavier.

**The run.** The bench reads the file and runs the page's own `historyFeed` on it once. Each case waits for the loading line to go and the map to hold the file, and asserts the map holds the feed's looks and hide entries and at least nine tenths of its slots (for the synthetic file also at least 18,000 slots, 30,000 looks and 4,000 hide entries, so the small fixture cannot pass in its place). It moves the camera, presses Home (2005-01-01), waits for the lot days to settle and asserts they hide exactly the lots the file's own hide entries hide that day, then sets 3x. On the first frame it presses the page's Play, which runs at 3 years a second to the record's date (about 7.3 s), and counts every frame until the playhead stops there, during the same back-and-forth pan as the other cases. Then it asserts the ruler and the map's own day reached the record's date, that the lot days hide exactly the file's lots of that day (a set other than 2005's, so the days moved during the play), nothing replaced the file, no bars, and p95 at most 16.7 ms. The line prints the file (`synthetic` or `real`), the dataset, p50, p95, frames, the seconds played, the load averages, slots, cells, parts, hides, looks, the lots hidden at 2005 and at the record's date, and the file's size.

```sh
npm run bench:map -- --grep "/history playback"   # the synthetic file, on fixture-0
SFH_BENCH_DATASET=2026-12-04-fd00b53d SFH_BENCH_HISTORY=<out>/<key> npm run bench:map -- --grep "/history playback"   # a real file: the run that decides
```

The real file comes from `npx tsx scripts/history-page/cli.ts build --version 2026-12-04-fd00b53d --out <out>` ([history-page.md](history-page.md), "Building the file").

## Ground checks

`e2e/bench/ground-check.bench.ts` measures positions, not times: whether the map stands on the City's real hills. It needs a live dataset with its ground files, and skips without one. The history pictures use the fixture's file unless `SFH_BENCH_HISTORY_KEY` names one in local R2 (`npm run data:history -- <dir>`).

```sh
SFH_BENCH_DATASET=<v> SFH_BENCH_HISTORY_KEY=<key> npm run bench:map -- 'ground-check\.bench'
SFH_BENCH_DATASET=<v> npm run bench:map -- 'ground-check\.bench' --grep 'no gaps|no buried|picking'   # the three lists alone
```

Five places (Russian Hill, Nob Hill, Twin Peaks, Bernal, downtown) at zooms 12.2, 13, 14, 15.5 and 17, pitch 60:

- **No gaps.** Every foot of every building in view is held to the terrain's height as MapLibre samples it there (`window.__sfhMap.drawnGround`). A foot over it is a gap and fails. It also prints how far the drawn ground lies off the grid, beside `groundErrorM`.
- **No buried homes.** The whole city painted eight stories, at the last month: no simulated building lies wholly under the drawn ground from zoom 15, and none has a gap at any zoom.
- **Picking matches sight.** A press every 16 px at three places: no press picks a lot that stands behind the ground at that pixel (`window.__sfhMap.pickAt`).
- **Screenshots.** The brush, the simulation, its height limits and `/history`, light and dark: 200 pictures, for a person to look at.

The lists are written to `ground-check.json` in the test's output folder. About 27 minutes in all; the three lists take about 11.

On 2026-12-22 (dataset `2026-12-22-8eef2d67`) all three lists were empty. `groundErrorM` is not a hard bound: of 321,091 feet sampled, 0.02 to 0.4 % lie further from the drawn ground than it says, all at a few cliffs, 15.7 m at most (zoom 14 and out). Walls reach them because their feet also run under the ground as drawn far off (`ground/far.ts`). The source's lowest level was 10 then, and a terrain tile of zoom 9 or less was drawn at sea level under buildings that kept their height. The lowest is now 8 ([ground.md](ground.md)), and the feet allow for every level down to it; the check has not run on a dataset with zooms 8 and 9 yet. Of the city, only a tile of zoom 7 or less would still be at sea level, and by MapLibre's tile formula none comes up from map zoom 11 at pitch 70 and below, on maps 100 to 1,400 px high. The two cases that showed the gap now have hills, coarse ones, and are still worth a look:

- **Looking south**, the strip south of 37.7186 (Ingleside to Visitacion Valley), on a phone from pitch 50 and on a desktop from pitch 65: drawn from level 9 or 8. In the one picture taken, before, it was about 3 px high and in the fog.
- **A map 110 to 130 px high** (a small phone on its side) looking north from the city's south edge at pitch 55 and up: the tile can cover the whole city north of that line, near buildings too, and is drawn from level 9 or 8, at pitch 65 and up with two pixels of level 8 a square. Found by geometry; no picture was taken.

What the check does not cover: a wall vertex at height 0 that stands above its foot level is counted as a roof's corner and left out, so a building whose feet were never sunk would pass; `drawnGround` is MapLibre's sampler, which lies up to 14 m off the triangles it draws at level 11; and it sees its own views alone, a view's ground being the ring of the canvas's four corners.

## Bridge checks

`e2e/bench/decks-check.bench.ts` takes pictures of the bridge decks at 17 places where a fault has shown or is likely, light and dark, for a person to look at. It times nothing and asserts only that the map stands on terrain and draws decks. It needs a live dataset in local R2, and skips without one.

```sh
SFH_BENCH_DATASET=<v> npm run bench:map -- 'decks-check\.bench'
SFH_BENCH_DATASET=<v> npm run bench:map -- 'decks-check\.bench' --grep 'dark'   # one of the three views
```

The views are light at pitch 60 (zooms 12.2, 13, 14, 15.5 and 17), light at 70 (13 and 17) and dark at 60 (12.2, 13, 14 and 17); a place may name its own zooms. 164 pictures, about 8 minutes (a bare `npm run bench:map` with `SFH_BENCH_DATASET` takes them too), in the tests' output folders as `<place>-z<zoom>-p<pitch>-<theme>.png`. There is no option for places: to look at chosen ones, cut `PLACES` down to them, or add yours (`name`, `center`, `bearing`, `zooms`), and do not commit it. What is known to look wrong: [decks.md](decks.md), "Known limits".

## Bridge models

`e2e/bench/bridge-models.bench.ts` measures the made models of the Golden Gate and the Bay Bridge's western span ([mesh-lots.md](mesh-lots.md), "Made bridge models"). It needs a live dataset in local R2, and skips without one.

```sh
SFH_BENCH_DATASET=<v> npm run bench:map -- 'bridge-models\.bench' --grep pictures
SFH_BENCH_DATASET=<v> npm run bench:map -- 'bridge-models\.bench' --grep 'build time'
SFH_BENCH_DATASET=<v> npm run bench:map -- 'bridge-models\.bench' --grep speed
SFH_BENCH_DATASET=<v> npm run bench:map -- 'bridge-models\.bench' --grep 'speed.*bay-bridge'   # one bridge's
```

**Pictures**, for a person to look at, light and dark, desktop (1280 by 800, DPR 2) and phone (390 by 844, DPR 3), pitch 60. The tests assert only that both models are drawn. The map's bounds hold the camera in: far out, zoom 11 and 12 give nearly the same view.

| Bridge      | Pictures | Zooms 11 to 18                                         | Zooms 15 to 18                                                        |
| ----------- | -------- | ------------------------------------------------------ | --------------------------------------------------------------------- |
| Golden Gate | 128      | south-east (bearing 300), square on (265), along (355) | the south tower's arch, the north end                                 |
| Bay Bridge  | 160      | slanted (345), square on (310), along (40)             | the first tower, the central anchorage, both ends of the western span |

**Build time.** The time to build and to place each model at a first visit, 5 loads at full CPU speed and 5 slowed 6 times. The test asserts, for each bridge, a median of build plus place of at most 50 ms at full speed, and at least 1 ms between the two bridges' work, so that they are not one task. The two measures leave out the loading of the builder's code and the first upload to the graphics card. The programs for thin parts are timed apart. Apple M5 Pro, 2026-12-31, dataset `2026-12-31-7af643d4`, load 5.4 (not a quiet machine), median / worst in ms:

| Bridge      | CPU       | Build       | Place       | Sum           |
| ----------- | --------- | ----------- | ----------- | ------------- |
| Golden Gate | full      | 24.9 / 25.9 | 15.2 / 15.8 | 40.2 / 41.2   |
| Bay Bridge  | full      | 23.2 / 26.7 | 11.7 / 12.4 | 34.9 / 37.6   |
| Golden Gate | slowed 6x |             |             | 235.3 / 241.3 |
| Bay Bridge  | slowed 6x |             |             | 192.3 / 197.6 |

Between the two bridges' work: 13.6 to 56.4 ms at full speed, 748 to 1,057 ms slowed. The Golden Gate, built first, also compiles the programs: 10.6 / 14.0 ms more (median / worst) at full speed.

**Speed.** Frames as fast as they come (`--disable-gpu-vsync --disable-frame-rate-limit`), with both models and without them, in turn: 8 runs of 6 s. Nine cases: for each bridge a pan along it at zooms 13.5 and 15.5, a turn round a tower and a zoom in; and a pan over downtown looking south, with neither model in the picture, for what they cost where they do not show. The bar is that the models add at most 1 ms to the 95th percentile frame. A miss prints `FAIL` and fails the test.

Not yet measured, with both bridges or on a quiet machine. One trial of the Golden Gate alone, at a load of 5 to 9, which is not the verdict, p50 / p95 in ms:

| Case                                        | With the model | Without     | p95 more |
| ------------------------------------------- | -------------- | ----------- | -------- |
| pan along, zoom 13.5                        | 1.60 / 3.20    | 1.50 / 3.10 | 0.10     |
| pan along, zoom 15.5                        | 1.30 / 2.40    | 1.30 / 2.30 | 0.10     |
| turn round the south tower, zoom 16         | 1.70 / 3.50    | 1.60 / 3.50 | 0.00     |
| zoom 12 to 16 over mid-span                 | 1.60 / 3.40    | 1.50 / 3.30 | 0.10     |
| pan over downtown, looking south, zoom 15.5 | 4.40 / 6.40    | 4.30 / 6.30 | 0.10     |

This row's downtown pan is at Market and Montgomery. The case is now west of there, with the end of the Bay Bridge out of the picture, so its times do not compare with it.

"Bridge decks: speed", below, is owed in the same run.

## Bridge decks: speed

<!-- TODO(bridge decks): the controller's bench table goes here: pan, mesh pan and timeline cases with the decks, beside main. -->

Not measured yet. To be measured in the same run as the speed cases of "Bridge models", on a quiet machine.

## On the ground: speed

2026-12-22, `worktree-map-on-ground` at `00823dcfc`, Apple M5 Pro, Playwright Chromium on Metal, DPR 2. Fixture sweep: load 2.82 before, 2.92 after, 22 passed, 2 failed, 19 skipped. Live sweep (`2026-12-22-8eef2d67`, the real history file `6d0ea32123d60766`, without `ground-check`): load 2.20 before, 5.91 after, 31 passed, 1 failed. Live, p50 / p95 in ms, beside the flat map's of 2026-12-21 (`worktree-fitted-roofs`, another dataset):

| Case                             | Bar     | On the ground | Flat       |
| -------------------------------- | ------- | ------------- | ---------- |
| pan, representative              | 33.3 ms | 8.3 / 9.3     | 8.3 / 9.9  |
| pan, worst                       | 33.3 ms | 16.3 / 17.3   | 8.4 / 17.4 |
| mesh pan at the default camera   | 33.3 ms | 8.3 / 9.9     | 8.3 / 8.9  |
| mesh pan at pitch 70             | 33.3 ms | 8.3 / 10.1    | 8.3 / 8.8  |
| lot churn (5,000 lots a frame)   | 33.3 ms | 8.3 / 10.1    | 8.3 / 8.9  |
| models (1,000 x 5,000 triangles) | 33.3 ms | 8.3 / 10.0    | 8.3 / 8.6  |
| timeline playback, all seven     | 16.7 ms | 8.3 / 9.3     | 8.3 / 9.9  |
| timeline playback + hover        | 16.7 ms | 8.3 / 9.3     | 8.3 / 9.2  |
| simulation docked pan            | 16.7 ms | 8.3 / 10.0    | 8.3 / 9.2  |
| `/history`, real file, zoom 15.5 | 16.7 ms | 8.3 / 9.9     | p95 8.9    |
| `/history`, real file, default   | 16.7 ms | 8.3 / 10.0    | p95 8.9    |

- **Opening the simulation** (cold, three reps): painted first full 8,320 ms (7,844 flat), empty 4,256 ms (4,031).
- **Run swap**, bars off: longest gap 40.8 ms (bar 50, passes; 25.1 flat). With bars, report only: 91.6 ms (83.4).
- **Parity** (bar 6%): light 3.51 to 4.07%, dark 2.13 to 2.42%.
- **`history-install` fails**: two long frames, 133 and 175 ms live, 101 and 142 on the fixture, where one of up to 150 is allowed. Flat, it had one frame of 141 to 177 ms. It is a single pause of about 0.3 s as 30,000 synthetic looks go in (the real file has 10,571), once a page; its parts are not timed apart.
- **`/history` playback, zoom 15.5, on the fixture's synthetic file** (56,363 looks) failed at p95 16.7000000000007 ms against 16.7, and passed at the default camera at 16.7. On the real file, the run that decides, both pass.
- **Not measured**: the memory of the page and the worker with the grid decoded, and a phone.

## Hand-made towers: speed

Measured 2026-12-23 on the machine the tables above name, dataset `2026-12-23-b67dcf17` (152 towers) against main (`3909cf0ee` on `2026-12-22-8eef2d67`), two runs each in turn, 10 s pans at 1280 by 800 and DPR 2 with the frame cap off (`--disable-gpu-vsync --disable-frame-rate-limit`), so a frame takes what it costs. Mean ms a frame, 95th percentile in brackets, both the mean of the two runs:

| view                 | main        | towers      | towers, multisampling on | triangles, main to towers | GPU MB, main to towers |
| -------------------- | ----------- | ----------- | ------------------------ | ------------------------- | ---------------------- |
| far, z12.6, pitch 60 | 1.42 (2.40) | 1.76 (3.00) | 2.27 (3.40)              | 0.71 M to 2.16 M          | 25 to 68               |
| far, z13.4, pitch 60 | 1.44 (2.35) | 1.96 (3.20) | 2.55 (3.80)              | 0.90 M to 3.09 M          | 31 to 99               |
| downtown, z15, 70    | 4.23 (5.45) | 4.87 (6.40) | 6.47 (8.70)              | 10.65 M to 11.74 M        | 188 to 243             |
| towers, z16.8, 60    | 1.45 (2.35) | 1.82 (3.05) | 2.21 (3.40)              | 1.45 M to 2.39 M          | 20 to 52               |
| towers, z16.8, 70    | 2.66 (3.60) | 3.21 (4.30) | 3.90 (5.65)              | 5.53 M to 6.58 M          | 105 to 145             |
| towers, z18, 60      | 1.46 (2.45) | 1.75 (2.95) | 1.95 (3.00)              | 1.45 M to 2.39 M          | 20 to 52               |

The far z13.4 row takes the second run alone for the towers without multisampling: the first read 5.06 (6.30) with 177 draws a frame against 105. The towers add 15 to 36% to a frame, and downtown at z15 the mean is under the 8.3 ms of a 120 Hz display. These are times between the page's frame callbacks, not frames shown: watching the runs, the owner saw more dropped frames than on main. What reaches the screen, and how much of it is the models and how much the overlays, is still to be measured. The mesh lots cases pass with the cap on: p50 8.3 ms, p95 9.3 ms in all four (8.6 to 9.0 before). No phone was measured.

Multisampling is on at every pixel ratio (`antialias` in `SimMap.svelte`); it was off at 2 and over until 2026-12-25, so the table's last timing column is what a Retina screen pays now. One shape at every zoom puts ribs and ledges under a pixel wide in tilted views, and they flicker as the map moves. Measured on staging that day (dataset `2026-12-25-c4c10c33`, 1280 by 800, DPR 2, downtown), as the share of pixels that change by more than 40 of 256 grey levels when the map moves by one CSS pixel, the move itself taken out:

| view   | multisampling off | on   |
| ------ | ----------------- | ---- |
| far    | 3.3%              | 1.3% |
| middle | 3.5%              | 1.6% |
| near   | 4.5%              | 2.1% |

Some banding stays where ribs are much thinner than a pixel, on Salesforce Tower for one. No phone was measured.

## House fronts: speed

The live dataset has had no fronts since 30 December 2026 ([house-fronts.md](house-fronts.md)); this is of the time before.

Not measured. By the owner's ruling of 2026-12-24 the fronts came without a speed test: they are tried on staging, and refined after that if need be. Every figure above predates them. They add 15.6 million triangles to zoom 15's tiles and double its bytes ([lot-solids.md](lot-solids.md), "Live build").

## Run slider switch (removed)

`e2e/bench/run-slider.bench.ts` is deleted with the run slider (timeline-ui): the simulation has no run to switch, and `window.__sfhFzp.selectRank` and `switchTrace` are gone. The swap reroll it measured (`SWAP_CELLS_PER_SLICE`) is not driven by the simulation any more. Its deferred result rows are dropped with it.

## The simulation at `/` with the timeline docked

`e2e/bench/sim-timeline.bench.ts` (four tests, lines start `bench:map`) and `src/lib/timeline/apply-cost.perf.svelte.spec.ts` (project `client-perf`) measure the page that replaced the run slider. That page was `/sim`; the simulation is now at `/` (`/sim` redirects there), and the bench opens `/`. The test names keep `/sim`. Numbers are reported; no new bar beyond the pan's p95.

- **Pan.** The simulation with the timeline docked: wait for the filled forecast and cells on the map, press Play (`tl-play`), pan for 10 s as `map-pan` does. Prints p50, p95, cells, parts, DPR and renderer; asserts p95 at most 16.7 ms.
- **`fill-install`** (skipped unless `SFH_BENCH_DATASET` is set). A rAF probe samples the map's `timelineSnapshot()` (`installs`, `pending`, `cells`) every frame from navigation until the window is whole and `pending` stays 0 for 10 frames. It prints `installs`, `busy_ms`, `frame_ms_per_cell` and its per-span p50/p95 (frame-granular, vsync over cells per slice: not the install cost), `longtask_ms` (long tasks need 50 ms or more, so shorter slices are invisible there), `first_results_ms` and `whole_ms`.
- **`open-painted` and `open-empty`.** Three fresh contexts each (cold cache), the autosave `sfhousing:sim:v2` seeded with a schema 4 document (one painted policy, a 12-point stroke from the Mission to downtown, 300 m radius, from asOf + 365 days) or removed. Prints `first_any_ms` (the stripped open's first results count), `first_full_ms` (not stale) and `whole_ms`; this is the cost of the provisional open's extra refill ([timeline-ui.md](timeline-ui.md)). If first results on the live painted open exceed 3000 ms, the operator messages main (OQ-3).
- **`apply-cost`.** The real `SimMap` on the fixture manifest with playback running; one `TimelineUpdate` of K = 22 and K = 121 cells (500 projects a cell, `demolish` empty or the generator's list), median of 5, until `debugSnapshot().pending === 0`. Prints `[apply-cost] ...` lines.

Run, on a quiet machine, with the measurement lock held:

```sh
npm run test:perf -- src/lib/timeline/apply-cost.perf.svelte.spec.ts
npm run data:local -- 2026-11-10-6ee5a23d
SFH_BENCH_DATASET=2026-11-10-6ee5a23d npm run bench:map -- 'sim-timeline\.bench'
npm run bench:map -- 'sim-timeline\.bench'   # fixture-0: the pan and both opens; fill-install skips
```

Filter with `'sim-timeline\.bench'`, not a bare path: Playwright matches the filter as a regex against the whole path, and worktree names can match. `SFH_BENCH_DATASET` makes `playwright.bench.config.ts` skip `npm run data:fixture` and serve that version (`PUBLIC_DATASET_VERSION`). Per-`cells` apply time is inferred from frames: the page's `SimMap` handle is not hookable without production edits.

### Results

| Machine                                     | Date | Dataset                                     | Case                                   | p50 / p95 or median                                                                                                                                                                                  | Label                                                                                   |
| ------------------------------------------- | ---- | ------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Apple M5 Pro, 2026-11-14, quiet (lock held) |      | live SF `2026-11-10-6ee5a23d` and fixture-0 | pan, timeline docked                   | live 8.3 / 10.3 ms (71 cells, 3,613 parts); fixture-0 8.3 / 10.0 ms                                                                                                                                  | PASS, DPR 2, Metal                                                                      |
| same                                        |      | live SF                                     | fill-install; open-painted; open-empty | fill: first results 1,882 ms, whole 3,257 ms, 378 installs, 3.02 frame-ms per cell, longtask_ms 0; painted open: first any 1,961 ms, first full 3,664 ms; empty open: first 1,831 ms, whole 3,207 ms | cold cache, median of 3                                                                 |
| same                                        |      | fixture-0                                   | apply-cost, K = 22 and 121             | K = 22: 155 ms install only, 161 ms with demolish; K = 121: 889 ms, 1,002 ms                                                                                                                         | headless SwiftShader, synthetic cells (500 projects a cell): relative, not a GPU figure |

## Budgets

### The building-choice build (2026-11-27, dataset `2026-11-27-247eaa0b`)

The two cases below, "run with drops" and "purchase to ready", measured the points game's runs and were removed with it when the policy rounds replaced that game; the rows are a dated measurement.

Apple M5 Pro, 15 cores, branch `feat/building-choice`, the dataset loaded into local R2 with `npm run pipeline -- upload 2026-11-27-247eaa0b --local`, port 4173 free. Both cases passed (`SFH_BENCH_DATASET=2026-11-27-247eaa0b npm run bench:map -- -g "run with drops|purchase to ready"`, 2 passed, DPR 2, Metal). A first pass ran right after the local upload at one-minute load 7 to 11 and is not of record; the pass of record began at load 1.93 (2.03 at its end), under the bar of 2.

| Case                                                     | Line                                                                            | Label                                                                                   |
| -------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| run with drops (first pass, load 7 to 11, not of record) | `frames=3278 dropped=74302 collected=29806 p50=6.1ms p95=7.1ms bar=16.7ms PASS` | ballpark                                                                                |
| run with drops                                           | `frames=3277 dropped=74302 collected=29811 p50=6.1ms p95=7.4ms bar=16.7ms PASS` | quiet, of record                                                                        |
| purchase to ready (first pass, not of record)            | `node=stop-rail samples=815ms,779ms,747ms median=779ms buyS=4000ms`             | ballpark                                                                                |
| purchase to ready                                        | `node=stop-rail samples=828ms,805ms,862ms median=828ms buyS=4000ms`             | quiet, of record; median below `buyS`, in line with the 2026-11-26 rows' 837 and 877 ms |

`precomputeOf` on the same dataset (`node --expose-gc node_modules/.bin/tsx scripts/ensemble-measure.ts --dir pipeline/out/2026-11-27-247eaa0b --case compile --runs 5`, its `precomputeViewMs`, fresh input objects, load 1.2): median **58.4 ms**, p90 63.5 ms, max 63.5 ms. The pre-branch figure is the 46.4 ms accepted in [ensemble-runner.md](ensemble-runner.md) (the 43 to 45 ms of [policy-timeline.md](policy-timeline.md) on the same city): Task 0 deferred its own baseline on a busy machine, so these are the baselines. 58.4 ms is 1.26 times 46.4 ms, within the 1.5 times bar (69.6 ms). No compact options.bin (Task 9c) is needed on this evidence.

### Budgets held to main (2026-11-26, main 083fb7ae)

Apple M5 Pro; main `083fb7ae` against branch `dd688b51`, alternated main-1, branch-1, main-2, branch-2; one-minute load 1.54, 1.77, 1.89, 1.58 at the starts. Command: `npx vitest --run --project perf --project client-perf --no-file-parallelism --maxWorkers=1`. Figures are run 1, run 2. A budget is held to main: the branch at most 10% above main's figure on the mean of the two runs. Where main misses its own bar, that comparison is the whole bar: the written bar is not restated, its test stays failing on both trees, and the miss is main's, not this build's.

| Budget                                               | Bar                                 | Main              | Branch            | Verdict                                                           |
| ---------------------------------------------------- | ----------------------------------- | ----------------- | ----------------- | ----------------------------------------------------------------- |
| funded world-month mean                              | 90 µs on main, 250 µs on the branch | 337.6, 327.7 µs   | 338.8, 318.3 µs   | main misses its bar; branch within 10% (328.6 against 332.7 µs)   |
| serve hook mean                                      | within 10% of main                  | 107.5, 104.5 µs   | 108.7, 106.4 µs   | met                                                               |
| onProjectEvent hook mean                             | within 10% of main                  | 56.8, 55.8 µs     | 55.3, 55.2 µs     | met                                                               |
| planLot hook mean                                    | within 10% of main                  | 50.7, 49.2 µs     | 50.4, 48.5 µs     | met                                                               |
| apply hook mean                                      | within 10% of main                  | 21.4, 21.0 µs     | 21.7, 20.6 µs     | met                                                               |
| shadow hook mean                                     | main + 150 µs                       | 17.5, 17.1 µs     | 17.4, 17.0 µs     | met                                                               |
| core (rest) hook mean                                | within 10% of main                  | 99.2, 92.8 µs     | 98.3, 92.2 µs     | met                                                               |
| step (wrapped) mean                                  | within 10% of main                  | 353.2, 340.6 µs   | 352.0, 340.0 µs   | met                                                               |
| host.perf no slice over 50 ms                        | 50 ms                               | 50.5 (fail), pass | pass, 50.2 (fail) | fails once on each tree: main's cost                              |
| host first cells                                     | host.perf passes                    | 952, 936 ms       | 895, 933 ms       | met                                                               |
| host first filled                                    | host.perf passes                    | 1022, 1006 ms     | 963, 1002 ms      | met                                                               |
| chunk.perf, scoring one pair months 101-150 (median) | chunk.perf passes                   | 0.032, 0.021 ms   | 0.021, 0.022 ms   | met                                                               |
| chunk.perf, funded (median)                          | chunk.perf passes                   | 0.319, 0.314 ms   | 0.307, 0.315 ms   | met                                                               |
| chunk.perf, funded months 400-450                    | chunk.perf passes                   | 0.460, 0.454 ms   | 0.446, 0.447 ms   | met                                                               |
| chunk.perf, viewOf 4 funded worlds                   | chunk.perf passes                   | 0.311, 0.291 ms   | 0.319, 0.319 ms   | met                                                               |
| map-stream worst flush                               | 30 ms                               | 29.13, 28.11 ms   | 24.50, 38.35 ms   | fails once on the branch, main passes: recorded, not this build's |
| generated-controller C5 frame gap                    | 50 ms                               | pass, pass        | 50.1 (fail), pass | fails once on the branch, main passes: recorded, not this build's |
| timeline swap install cadence                        | 50 ms                               | 427.8, 431.6 ms   | 422.0, 443.4 ms   | main misses its bar; branch within 10% (432.7 against 429.7 ms)   |
| compile step(20)                                     | 50 ms                               | 64.6, 58.3 ms     | 53.5, 50.2 ms     | main misses its bar; branch no worse (51.9 against 61.5 ms)       |
| world.bench 48 worlds median                         | 3 ms                                | 3.066, 3.129 ms   | 3.389, 3.125 ms   | main misses its bar; branch within 10% (3.257 against 3.098 ms)   |
| scenario.bench case 2                                | 30 ms                               | 153.8, 155.5 ms   | 154.8, 157.3 ms   | fails on both trees in all four runs; branch within 10%           |
| scenario.bench case 3                                | 83 ms                               | 215.8, 217.9 ms   | 217.4, 220.4 ms   | fails on both trees; branch within 10%                            |
| scenario.bench finance-score                         | 15 ms                               | 20.6, 21.7 ms     | 20.7, 20.3 ms     | fails on both trees; branch within 10%                            |
| scenario.bench case 4 band pairs                     | 9000 ms                             | 16123, 16302 ms   | 16150, 16570 ms   | fails on both trees; branch within 10%                            |
| scenario.bench case 5 longest macrotask              | 121 ms                              | 276.7, 293.0 ms   | 303.6, 303.2 ms   | fails on both trees; branch within 10% (303.4 against 284.9 ms)   |
| scenario.bench rev0 funded baseline                  | 4820 ms                             | 17132, 17182 ms   | 17251, 17600 ms   | fails on both trees; branch within 10%                            |
| scenario.bench rev0 bench funding                    | 10130 ms                            | 24143, 24277 ms   | 24370, 24735 ms   | fails on both trees; branch within 10%                            |
| declutter far setup                                  | 30 ms                               | 30.3 ms once      | none              | main fails once; branch met                                       |

The `scenario.bench` rows are a dated measurement of a file since removed.

Main's own engine misses these bars: the funded world-month, the scenario bench cases, host.perf's no-slice check (once on each tree), the swap install cadence, compile step(20), world.bench 48 worlds and declutter far setup (once). Finding for the owner: #154 (`083fb7ae`) made main miss them. Before it, main at `be6467dc` read 97.4 and 93.4 µs for the funded month; it now reads 337.6 and 327.7 µs, about 3.5 times slower, and the scenario bench is up to about 5 times slower than before #154. These are main's costs, recorded with main's figures and the bar; they are not this build's, and their tests are left failing on both trees (`src/lib/sim/world/money/funded-month.perf.spec.ts` keeps its 250 µs bar, its comment and its test name).

The map-stream worst flush is an intermittent spike: one branch run of two went over the bar (38.35 ms at month 348, 71 cells; p95 20.3 ms on both trees). It is recorded as a budget that failed once, not restated. Before #154 the spike was seen on main too (34.9 and 43.27 ms).

### `bench:map` budgets (taken on main be6467dc)

Taken on main `be6467dc` against branch `b8921ad4`; they stand because `083fb7ae` touches no file the bench:map row names (main-merge, Commits main takes later), and their figures are unchanged.

`bench:map`, one whole run in each tree, dataset `2026-11-25-76c90397`, load 1.83 (main) and 1.53 (branch), both exit 0 (main 11 passed, branch 13 passed); p50 8.3 ms in every bar case. p95, ms; every shared case is within 10% of main.

| Case                      | Main | Branch |
| ------------------------- | ---- | ------ |
| complexity=representative | 9.9  | 10.2   |
| complexity=worst          | 10.2 | 10.0   |
| timeline=playback         | 10.0 | 9.7    |
| timeline=drag             | 10.3 | 9.8    |
| playback + limits         | 10.3 | 9.6    |
| playback + halos          | 10.3 | 9.6    |
| citywide playback         | 10.2 | 9.7    |
| sim-timeline-docked       | 10.2 | 9.9    |

## CI

CI does not run this bench. Headless Chromium renders with software GL (SwiftShader) unless told to
use a graphics card ([testing.md](testing.md), "The renderer"), and a frame time measured in software says nothing of a real card. The main-thread budgets are client tests instead: C5 in
`src/lib/map/generated-controller.perf.svelte.spec.ts` checks that a 500-parcel update reaches its
first rising frame within 30 ms. Like every wall-clock budget they run in `npm run test:perf`
(project `client-perf`) on an idle machine, not in `test:unit` or signoff
([testing.md](testing.md)).

## Building compositions validation (2026-10-11)

Run with `SFH_E2E_PORT=4191 npm run bench:map` to use an isolated preview while another worktree owns the default port. Both benchmark cases run on the real GPU. Cells wholly outside the visible volume between ground and roof height are culled (deck's per-cell layer filter, `cull.ts`, since deleted; the mesh layer's `cellInView` tests a cell's box the same way, with no camera-height or pitch exception, and also past the draw distance); deck's culling was disabled for cameras below roof height and pitches above 60°, preserving conservative visibility.

Hardware: Apple M5 Pro, 24 GB, headed Playwright Chromium, ANGLE Metal Renderer, DPR 2, 1280×800 CSS pixels. These results do **not** establish the M2 or real-mobile acceptance target.

| Population                  | Buildings |     Parts | Input vertices |    p50 |    p95 | ≤16.7 ms |
| --------------------------- | --------: | --------: | -------------: | -----: | -----: | -------- |
| Representative compositions |   150,000 |   494,972 |      2,458,446 | 8.3 ms | 9.3 ms | Pass     |
| Maximum-budget stress       |   150,000 | 1,500,000 |     19,200,000 | 8.3 ms | 9.3 ms | Pass     |

Before culling, representative p95 was 12.1 ms and stress p95 was 25.2 ms (failed). Culling changes draw eligibility, not packed geometry, housing totals or the number of layers/cells.

Standalone generation of the existing 150,000-case seed-42 mix took 2,208 ms (145,132 non-null buildings). Synthetic population packing took 170 ms representative / 694 ms stress; this is fixture construction, not gesture latency. The existing generation and worker-host limits remain enforced.

The separate loaded 500-parcel pointer-up-to-visible-frame test measured 106 ms desktop and 111 ms at 375 px in browser mobile emulation, against a 150 ms limit. It routes 500 real parcel records through the worker, generator, packer and renderer; synthetic renderer loading is not used for this measurement. Mobile emulation is not a real mobile GPU result.

Elevated views at 5/6/8/12/20/40 floors were inspected in light and dark themes at desktop and 375 px, with parcel boundary overlays and excluded/concave sites. M2 and physical-mobile performance acceptance remains open.

Independent review found and corrected a same-typology capacity decrease at a family transition and a simple tower reference that bypassed the six-metre-core rule. Family/attempt retention is now checked across each typology's finite height range using fixed floor plates, and preference is anchored at the earliest replacement gain. These checks use bounded arithmetic, with the bounded fitted candidate set evaluated only when existing development prevents a gain at the typology's minimum height. Invalid tower references use the existing twelve-floor midrise fallback.

Post-review verification passed: 1,180 unit/component tests, 143 end-to-end tests (33 expected skips), type checking and lint. Both headed GPU populations passed again at 9.3 ms p95. M2/physical-mobile acceptance remains open. A minor deferred issue is that final coordinate rounding can move tower plate area/separation slightly beyond local-space limits (observed plate excess 0.378 m² and expanded-plate overlap 0.022 m²).
