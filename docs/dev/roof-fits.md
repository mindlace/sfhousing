# Roof fits

Stage 2 of the building meshes fits roof shapes to LiDAR with roofer, a separate program. This page holds what the pipeline knows about running it.

## Roofer

[roofer](https://github.com/3DBAG/roofer) (TU Delft and 3DBAG, GPL-3.0) reconstructs buildings from point clouds and footprints. It runs only as a separate process, only for `roofs`; `build`, `solids`, `fixture` and every test run without it. Its credit is in the docs, not in `SOFTWARE` (that list is for bundle dependencies).

- **Pin.** `pipeline/roofer.json`: version, and per platform (`darwin-arm64`, `linux-x64`) the release archive's URL, byte count and sha256. The archive has no top-level folder: `bin/roofer` and `share/` sit at its root.
- **Install.** `npm run pipeline -- roofer-install` downloads the archive to a temporary name, checks its bytes and sha256, unpacks it into `<cache root>/tools/roofer/<version>/<platform>`, makes `bin/roofer` executable (the tarball does not carry the bit) and writes `receipt.json` (`{ sha256 }`). A matching receipt means no download. `doctor` lists `roofer` as optional.
- **Environment.** Set `PROJ_DATA=<install>/share/proj` and `GDAL_DATA=<install>/share/gdal`; `ensureRoofer` returns both. `--version` prints `roofer 1.0.0 (bb2a85a)`.
- **Working directory.** Roofer writes `roofer.log.json` into its working directory, so every roofer run takes an explicit cwd outside the repository (`ROOFER_PROBE_CWD`, the temp directory, for the `--version` probes).
- **Help text.** `pipeline/test/fixtures/roofer/help-1.0.0.txt` is `roofer --help-all` for 1.0.0 with the colour codes removed. The test that builds the argument list checks every option against it. In the help a boolean option reads `--[no-]name`.

### Options settled from the help text

- Jobs: `-j, --jobs <int>` (the run uses `--jobs`; reconstruction uses about jobs - 1 threads: `--jobs 2` gave one worker thread).
- Negated clip-terrain: `--no-clip-terrain` (`--[no-]clip-terrain`, default on). The run passes it: walls stand on the drawn footprint, and with clipping on roofer cut footprint parts where it found ground points (31 of 6,288 fits in the first sample run covered under 0.9 of their footprint).
- Complexity: `--complexity-factor` is between 0.0 and 1.0; higher values give more detailed models, lower values simpler ones (default 0.888). Fewer roof planes: lower it (0.4 was the October branch's "simplified" fit).
- Both LoD 1.3 and 2.2: `--lod13 --lod22` (`--lod22` is on by default, `--lod13` off).
- Terrain from the footprints' own attribute: `--h-terrain-attribute <name> --h-terrain-strategy user`.
- Classes: `--bld-class` (default 6) and `--grnd-class` (default 2).

### Output files

Run on a gable-roof house (one footprint, EPSG:7131) with `--lod13 --lod22`:

- `--split-cjseq` off: one `<tile-min-x>_<tile-min-y>.city.jsonl` in the output directory (here `6000000_2100000.city.jsonl`, named by the tile's origin, so read it by the `.city.jsonl` suffix). Line 0 is the `CityJSON` header (`transform`, `metadata`); each later line is a `CityJSONFeature`.
- `--split-cjseq` on: `metadata.json` and, per building, `objects/<id>/reconstruct/<id>.city.jsonl` (a single `CityJSONFeature` line, no header; the scale and translate are in `metadata.json`).
- In both, the feature holds a `Building` (attributes: the `--id-attribute` and `--h-terrain-attribute` fields, `rf_extrusion_mode`, `rf_h_ground`, ...) and a `BuildingPart` `<id>-0` with a `Solid` per level: geometry `lod` `"1.3"` is the simpler one and `"2.2"` the detailed one.

## Reruns and failures

`roofs` keeps each tile's points, footprints and roofer output under `<cache root>/roofs-work/<key>/<tx_ty>/`, keyed by what they are made from (the stream's settings, the LiDAR and photo entries, the candidates, the point stream's code, roofer's pin, options and complexity factors). With canopy filter `nir`, the decoded photo planes go under `roofs-work/imagery/<photo entry key>/`. When roofer fails on a tile, its candidates read `roofer_failed`, the run prints the counts and the failed tiles, keeps `fits.parquet` in the work folder for inspection and exits 1 without a lock entry or an index record; the next run retries only those tiles.

## The roof-error test

Before it, each rung's fit falls back as `height` when its highest point is outside `ROOF_FITS.heightRangeM` (2.5 to 340 m) or stands more than `ROOF_FITS.aboveBoxesMaxM` (5 m) over the highest top of its render boxes: such a fit has taken a tree or a neighbour for the roof (on the sample, a 100 m² house off 27th Street fitted at 25.5 m over boxes of 5.2 m).

The last step of the fit ladder measures the fit against the 0.25 m height raster on the same cells as the boxes' error (raised, not vegetation, more than `BOXES.marginM` inside the footprint). A fit passes when either clause holds:

- `rmse`: its RMSE is at most `ROOF_FITS.roofErrorMaxM` (1.0 m);
- `within_1m`: at least `ROOF_FITS.within1mShareMin` (0.90, a starting value to tune) of its cells are within 1 m of the raster, and its RMSE is no worse than the boxes' RMSE. A few tall cells (a tree over the roof, a chimney) pull the RMSE of both up; such a fit that is worse than its boxes falls back as `worse_than_boxes`.

Otherwise it falls back as `roof_error` (as does a fit with no measured cell). After either clause, a fit whose RMSE is over the boxes' by more than `ROOF_FITS.worseThanBoxesM` falls back as `worse_than_boxes`. `fits.parquet`'s `accepted_by` names the clause (`rmse` or `within_1m`, null on fallbacks), and the run prints `roofs.fitted.accepted.<clause>`.

## Sample, first run

2026-12-20, Apple M5 Pro (15 cores, 24 GB), load average 1.7 at the start. `npm run pipeline -- roofs --sample --lock pipeline/.cache/sample/sources.lock.json` on a copy of `pipeline/sources.lock.json`, canopy filter `raster` (today's mask; `green_share` is measured only under `nir`, so it is null throughout). Roofer runs with `--no-clip-terrain` and the roof-error test has its `within_1m` clause. One run, 586 s wall, 1,393 s user, 7.1 GB peak resident (the node process; the point stream's Python runs beside it). 31 tiles; the work folder is 2.0 GB.

The run before these two changes (clip-terrain on, the RMSE clause only): 6,288 of 9,023 fitted, `roof_error` 1,544, `worse_than_boxes` 794, `not_closed` 74, roof error median 373 mm against the boxes' 736 mm, 505,716 triangles, 599 s.

```
roofs: tiles 16 of 31
roofs: tiles 31 of 31
roofs.boxes_error_median_mm 759
roofs.candidates 9023
roofs.canopy_dropped 1894476
roofs.fallback.height 13
roofs.fallback.lod11 13
roofs.fallback.no_output 0
roofs.fallback.not_closed 61
roofs.fallback.outside_footprint 0
roofs.fallback.points_window 0
roofs.fallback.roof_error 263
roofs.fallback.roofer_failed 0
roofs.fallback.skip 297
roofs.fallback.triangles 0
roofs.fallback.worse_than_boxes 496
roofs.fitted 7880
roofs.fitted.accepted.rmse 7455
roofs.fitted.accepted.within_1m 425
roofs.fitted.rung.detailed 7456
roofs.fitted.rung.fewer_planes 1
roofs.fitted.rung.filled 423
roofs.fitted.rung.simpler 0
roofs.roof_error_median_mm 380
roofs.triangles 628318
building-roof-fits 5544055 B (building-roof-fits/fits.parquet 5543457, building-roof-fits/inputs.json 598), 584.7 s
roofs: complete
```

7,880 of 9,023 candidates fitted (87%). On the fitted ones the roof error's median is 0.38 m against the boxes' 0.76 m. Of the 1,592 more fits than the run before, 425 pass by the `within_1m` clause; the rest pass by RMSE because the whole footprint now holds the solid (with clipping, roofer cut footprint parts where it found ground points, and those parts read as large errors against the raster).

**Walls on the footprint.** Every fitted mesh's ground vertices, back in EPSG:7131: their distance to the drawn footprint's edges has median 1.4 mm and p99 8.7 mm, the same for shifts over 1.5 m; the ground faces' area over the footprint's area has p01 0.999 and median 1.000. No fit covers under 0.9 of its footprint (31 did with clipping). The few ground vertices up to 3.3 m from an edge lie inside the footprint (no fit falls back as `outside_footprint`): ground-level corners of inner walls, a light well. The shift is applied with the right sign.

**The `within_1m` fits.** 425: RMSE 1.00 to 3.70 m (median 1.17), within-1 m share median 0.94, the boxes' RMSE median 1.81 m on the same buildings; median 9 planes and 88 triangles. Five across the RMSE range:

| bid (first 8) | where                | rung     | planes | triangles | RMSE   | within 1 m | boxes' RMSE | roof heights                                | reads as                                                                                      |
| ------------- | -------------------- | -------- | ------ | --------- | ------ | ---------- | ----------- | ------------------------------------------- | --------------------------------------------------------------------------------------------- |
| 6feaeb1a      | -122.43249, 37.75528 | filled   | 9      | 122       | 1.01 m | 0.954      | 1.59 m      | -0.3 to 12.4 m (boxes eave 8.7, ridge 12.5) | a pitched house; one roof face at ground level, likely a yard or light well read as roof      |
| 9849a6b4      | -122.43572, 37.75186 | detailed | 10     | 150       | 1.08 m | 0.943      | 1.71 m      | 6.4 to 16.0 m                               | 16 m is tall for a 139 m² house: possibly a tree over part of it                              |
| 55a1b096      | -122.41767, 37.75778 | detailed | 6      | 44        | 1.17 m | 0.933      | 1.99 m      | 5.6 to 11.8 m                               | a stepped roof, plausible                                                                     |
| 699b961a      | -122.42251, 37.75066 | detailed | 9      | 58        | 1.36 m | 0.919      | 1.37 m      | 7.4 to 10.1 m                               | low-relief roof, plausible; no better than the boxes                                          |
| 93768b99      | -122.42053, 37.75714 | detailed | 19     | 104       | 2.25 m | 0.943      | 5.11 m      | 0 to 25.5 m                                 | 426 m², 2,225 canopy points dropped, eave reach 1.9 m: a roof at 25.5 m looks like a tree fit |

**Fallbacks.** `roof_error` (263): median RMSE 1.36 m, within-1 m share 0.87, the boxes' RMSE 1.80 m. `worse_than_boxes` (496): 0.78 m against the boxes' 0.59 m, share 0.95.

**Eaves.** Over fitted buildings the eave reach's p50 has median 0.24 m and its p90 near the 2 m search: the p90 picks up more than eaves (stairs, decks, a neighbour with no footprint) and the p50 is the measure to read.

## The tree filter

`ROOF_FITS.canopyFilter` stays `raster` (today's LiDAR-only vegetation mask): the near-infrared filter `nir` missed the canopy bar on the sample.

`npm run --silent pipeline -- roofs grade [--json]` (without `--silent`, npm's two banner lines come before the JSON) grades `nir` on the sample against today's mask, as the October branch graded it (`pipeline/roofs/city/pilot.py` on `docs/roof-city-local`). It reads the committed lock and writes no lock: it fits the sample under `raster` and under `nir` as `roofs --sample` does, on a scratch copy of the lock, so it shares their per-tile points and roofer output under `roofs-work/<key>/`; then `sfh_lidar.roofgrade` grades each tile into `roofs-work/grade/<key>/<tx_ty>.json` (a rerun skips finished tiles; rerun until it prints `roofs grade: complete`). It sets nothing. The checks, on the point stream's own points (class 1 inside each fitted footprint, after the top filter) and its filters' verdicts:

- **Photo offset** (bar: 90th percentile at most 0.5 m). Per 500 m tile, the shift of the photo's green pixels (NDVI over `ndviThreshold`, total over `darkMin`, undilated) against the LiDAR's vegetation cells (the raster rule's 0.25 m cells) over ±2 m in 0.125 m steps that overlaps most; a tile with under 2,000 vegetation cells is left out. Measured at canopy height, where the filter reads the photo, as a vector per tile because the photo need not be a true orthophoto. No correction is applied in this stage.
- **Wrongly removed** (bar: at most 2%). Points `nir` removes within 0.15 m of a fitted roof patch (the `nir` fit's roof triangles of one plane) whose kept points fit it with RMS at most 0.10 m, over all points within 0.15 m of such patches.
- **Canopy left** (bar: down at least 80% against `raster`, by the owner's decision; the no-filter figure beside it). Kept points more than 1.0 m above the higher of the fitted roof and the local smooth roof (the canopy rule's support: the median height of the nearest 32 smooth, non-green points, within 6 m), under a green pixel. Every filter is counted against the same roof (the `nir` fit, else the `raster` fit) and the same support.

2026-12-20, Apple M5 Pro (15 cores, 24 GB), load average 1.1 at the start and about 3 during. Cold, the grade is about 10 minutes for the `raster` fits, 11 for the `nir` fits and 22 for the tiles' grade (31 tiles, 3 at a time, about 2 minutes and 6.2 GB each); it ran over several foreground passes (the tiles' grade partly by `sfh_lidar.roofgrade` directly with the same arguments, into the same folder). The last pass, every tile cached, took 246 s wall at 6.5 GB peak resident for its largest process; the largest seen in any pass was 7.7 GB.

```
grade.photo_offset.median_m 0.280
grade.photo_offset.p90_m 0.395
grade.photo_offset.max_m 0.451
grade.photo_offset.tiles 31
grade.wrongly_removed_share 0.0001
grade.canopy_left.raster 51471
grade.canopy_left.nir 31345
grade.canopy_left.none 132540
grade.canopy_decrease_vs_raster 0.3910
grade.canopy_decrease_vs_none 0.7635
grade.fitted.raster 7880
grade.fitted.nir 7823
grade.bars_met 0
grade.missed canopy left
roofs grade: 245.6 s
roofs grade: complete
```

**The bar missed.** Canopy left falls from 51,471 points under `raster` to 31,345 under `nir`: down 39.1% against the 80% bar, 40.9 percentage points short. Against no filter (132,540) `nir` is down 76.4%, and `raster` 61.2%.

**The bars met.** The photo offset's 90th percentile is 0.395 m (median 0.280 m, largest 0.451 m, all 31 tiles measured), inside the bar and the mask's 0.6 m dilation. The vectors lean one way: every tile's north component is 0.125 to 0.375 m and the east component -0.125 to 0.25 m, so a later correction could start from a single shift. Wrongly removed roof is 0.013%: 7,737 of 59,633,404 points on well-fitted roof patches.

Beside the grade, `nir` fits 7,823 of 9,023 (57 fewer than `raster`; 380 by the `within_1m` clause against 425) and drops 448,801 points inside footprints where `raster` drops 1,894,476: over the photo, `raster` takes points along roof edges and in patches inside roofs away from any crown, and `nir` takes them where crowns overhang the roof.

## False fronts

Fitted houses keep stage 1's false-front strips. Roofer carries a house's gable or hip down to its street wall and does not draw the parapet that hides the roof from the street. Before the snap, `assemblePiecesCounting` joins each piece's `front` boxes to its fit, whole or cut, with the union `createFrontsUnion` makes (`pipeline/lib/solids/cut.ts`). The `solids` step makes it beside the cutter, and only there is manifold-3d loaded. Each strip stands from the fit's lowest corner to the box's top, so a strip above the roof draws as stage 1 drew it, and a strip below it adds nothing. The strips' own faces are roofs facing up, floors facing down and walls otherwise. A strip the library cannot join is left off. A building with no `front` box keeps its fit's mesh unchanged: many square stage 1 fronts are flat base boxes, not strips, and those houses show the fit's gable. On the sample the strips change 1,879 of 16,017 fitted pieces; a strip is often a metre or so over the eave, so it restores the parapet's corners rather than a full front.

The review compared main's `2026-12-20-ebbec61e` with a sample dataset built from the scratch lock (`build --lock`, uploaded `--local` only). Views at zoom 18, pitch 60: `noe-false-fronts`, `mission-false-fronts`, `rows-noe-diamond`, `rows-noe-church` and `rows-mission-treat` (before, after and after2 shots in the PR).
