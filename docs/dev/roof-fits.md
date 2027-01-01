# Roof fits

Stage 2 of the building meshes draws a pitched roof where the LiDAR shows one. `roofs` fits a roof solid to each building it allows with roofer, a separate program, and locks the fits as the `building-roof-fits` artifact. `solids` draws a fitted building's pieces from its fit, cut by lot, and falls back per piece to stage 1's mesh ([lot-solids.md](lot-solids.md), "Fitted pieces"). A building drawn from a hand-made shape ([towers.md](towers.md)) does not use its fit. This page holds what the pipeline knows about running roofer and accepting its fits.

## What the stage draws

- **Flush eaves.** A fitted piece's walls stand on the drawn footprint (the render pieces' outlines) and its roof ends at the wall: no overhang. A footprint is never grown to the roof edge in this stage. Roofer runs with `--no-clip-terrain`, so its walls stand on the whole drawn footprint.
- **Which buildings.** A candidate (`roofCandidates`, `pipeline/lib/roofs/candidates.ts`) has no boxes fallback (`roofs.parquet` `fallback` null), is not sliced, has no counted Overture parts (`n_parts` 0 or `parts_rejected`) and stands on under `ROOF_FITS.maxFootprintM2` (1,500 m²). Every other building draws stage 1's mesh as before. Heights run 2.5 to 340 m (`ROOF_FITS.heightRangeM`).
- **Which fits.** A candidate's fit is accepted only down the ladder below; a refused one records its reason and its buildings and pieces draw stage 1. No generic mesh decimation is used: triangles come down only by merging coplanar faces, by refitting with roofer at a lower complexity factor, or by taking roofer's LoD 1.3.
- **No flag.** A dataset whose solids artifact holds fitted pieces draws them.

## The `roofs` command

`npm run pipeline -- roofs [--sample] [--force] [--lock <path>] [--fixture]` fits every candidate and locks the result. It refuses (exit 1) without current `building-outlines` and `building-boxes` entries, a roofer install (`npm run pipeline -- roofer-install`), uv (the point stream is Python), the candidates' LiDAR tiles in the raw cache (`fetch --restore --lidar`) and, under canopy filter `nir`, their photo tiles (`fetch --only sf-irg-2023`). It reads the boxes artifact and the footprints through `loadSolidsDb`, the raster lock `pipeline/lidar.lock.json` for the LiDAR and photo entries (the mini's own with `--fixture`), and `ROOF_FITS` (`pipeline/roof-fits-config.ts`).

Per 500 m LiDAR tile of the candidates:

1. The point stream (`sfh_lidar.roofpoints`) writes the tile's points, footprints and per-candidate stats.
2. Roofer reconstructs the footprints, which stand at the LiDAR already (the boxes' shift, by which they are moved, is 0), at `ROOF_FITS.complexityFactor` (0.888), LoD 1.3 and LoD 2.2 in one run.
3. `sfh_lidar.roofjson` decodes roofer's solids back into the footprint's frame.
4. Each candidate goes down the ladder (`acceptFit`, `pipeline/lib/roofs/fit-solid.ts`). A fit over the triangle budget asks for a second roofer run, of the tile's such footprints, at `ROOF_FITS.simplerComplexityFactor` (0.4), the `fewer_planes` rung. Its footprints file (`footprintsGeojson`, `pipeline/steps/roofs.ts`) writes every `ground_m` as a real literal (`13.0`, never `13`): roofer reads it through GDAL, which types a field Integer when every value is whole, and roofer then stops with `No h_ground attribute found` (tile 102_47's lone fewer-planes footprint, on 13 m ground, did).

The run prints one line a count (`roofs.candidates`, `roofs.fitted`, `roofs.fitted.rung.<rung>`, `roofs.fitted.accepted.<clause>`, `roofs.fallback.<reason>`, `roofs.triangles`, `roofs.roof_error_median_mm`, `roofs.boxes_error_median_mm`, `roofs.canopy_dropped`), then `building-roof-fits <bytes> B (<files>), <seconds> s` and `roofs: complete`. `--sample` fits only `ROOF_SAMPLE_AREAS` (Noe Valley and the Mission, 9,023 candidates) and needs `--lock <path>`. `--fixture` fits the mini fixture from its hand-made fits and runs neither roofer nor Python (see Sample and scratch locks). `roofs grade` is under The tree filter.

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

## The point stream

`sfh_lidar.roofpoints` (`pipeline/lidar-raster/sfh_lidar/roofpoints.py`) reads the EPT node cache the LiDAR fetch filled and writes, per tile, `points.laz`, `footprints.geojson` and `stats.ndjson` in the tile's folder ([Reruns and failures](#reruns-and-failures)). The window is the tile plus `ROOF_FITS.pointsPadM` (50 m) on every side, in EPSG:7131; a candidate whose footprint is not inside it falls back as `points_window`. Only classes 1 (building) and 2 (ground) are written, noise classes dropped.

- **Top filter.** A class 1 point more than `ROOF_FITS.topBandM` (1.5 m) below the highest class 1 point in its `topCellM` (1 m) cell is a facade or a wall and is dropped.
- **Canopy filter** (`ROOF_FITS.canopyFilter`): `raster` removes class 1 points in the cells today's vegetation rule (`rasterize.veg_mask`) marks, and class 3 to 5 points; `nir` removes points by the near-infrared photo and the point cloud's shape (`sfh_lidar.canopy`, `ROOF_FITS.nir`); the point stream and the grade also take `none` (keep everything), which `ROOF_FITS.canopyFilter` (`raster` or `nir`) does not. The setting is `raster`: see The tree filter.
- **Stats.** Per candidate: `points` kept inside its moved footprint, `top_dropped`, `canopy_dropped`, `green_share` (the share of the footprint's photo pixels in the green mask, under `nir` only, else null), `window_ok` and the eave and facade measures (see Eave and facade measures).

The tile's folder is built under a temporary name and renamed when whole, so a rerun skips a finished tile.

## The fit ladder

`acceptFit` takes a candidate's roofer fits (`detailed`: LoD 2.2 at the first complexity factor; `fewerPlanes`: LoD 2.2 at the lower one, when run; `simpler`: LoD 1.3) and the building's context, and gives a fit with its rung or a fallback with its reason (`ROOF_FIT_REASONS`). In order:

1. `roofer_failed`: roofer failed on the tile. `no_output`: no stats row or no detailed fit, or a fit with no faces. `points_window`: see above. `skip`: roofer's mode for the building was `skip` (too few points). `lod11`: roofer fell back to LoD 1.1.
2. The detailed fit's faces are merged where coplanar (`ROOF_FITS.coplanarAngleDeg` 1°, `coplanarDistanceM` 0.02 m) and triangulated. An open mesh has its small holes filled (`ROOF_FITS.holeFill`, the same limits as stage 1's hole fill) and is `not_closed` if one remains; a filled fit has rung `filled`.
3. `outside_footprint`: a vertex more than `ROOF_FITS.insideFootprintM` (0.25 m) outside the footprint.
4. `height`: the fit's highest point is outside `ROOF_FITS.heightRangeM`, or stands more than `ROOF_FITS.aboveBoxesMaxM` (5 m) over the highest top of the building's render boxes (such a fit has taken a tree or a neighbour for the roof).
5. The triangle budget (`ROOF_FITS.triangleBudget`, 1,024): over it, the fewer-planes fit is tried from closure (rung `fewer_planes`), then LoD 1.3 (rung `simpler`), else `triangles`. The first run of a tile has no fewer-planes fit yet; such a candidate waits for the second run.
6. The roof-error test (below): `roof_error`, or `worse_than_boxes`.
7. A fit whose RMSE is over the boxes' by more than `ROOF_FITS.worseThanBoxesM` (0.01 m) is `worse_than_boxes`.

The rungs are `detailed`, `filled`, `fewer_planes` and `simpler`. A refused candidate's building is drawn from stage 1, and `buildings.parquet` of the solids artifact keeps the reason as `fit_reason`.

## The roof-error test

The ladder's roof-error step measures the fit against the 0.25 m height raster on the same cells as the boxes' error (raised, not vegetation, more than `BOXES.marginM` inside the footprint). A fit passes when either clause holds:

- `rmse`: its RMSE is at most `ROOF_FITS.roofErrorMaxM` (1.0 m);
- `within_1m`: at least `ROOF_FITS.within1mShareMin` (0.90, a starting value to tune) of its cells are within 1 m of the raster, and its RMSE is no worse than the boxes' RMSE. A few tall cells (a tree over the roof, a chimney) pull the RMSE of both up. A fit over `roofErrorMaxM` with that share of its cells within 1 m but an RMSE over the boxes' falls back as `worse_than_boxes`; with under that share it falls back as `roof_error`.

Otherwise it falls back as `roof_error` (as does a fit with no measured cell). After either clause, a fit whose RMSE is over the boxes' by more than `ROOF_FITS.worseThanBoxesM` falls back as `worse_than_boxes`. `fits.parquet`'s `accepted_by` names the clause (`rmse` or `within_1m`, null on fallbacks), and the run prints `roofs.fitted.accepted.<clause>`.

The boxes' error is measured on the same cells by the same function (`pipeline/lib/roofs/roof-error.ts`), so a fit and its boxes are compared like for like.

## Eave and facade measures

The point stream also measures, per candidate, how far roof points reach past the footprint and how many points stand on its exposed walls: `eave_reach_p50_m` and `eave_reach_p90_m` (for each footprint edge, the largest distance past it of a class 1 point outside the footprint within `ROOF_FITS.eaveSearchM` (2 m), between 0.5 m under the 5th percentile of the roof points inside the footprint and their highest, whose foot falls on that edge; the median and 90th percentile over the edges), `exposed_faces` (edges at least 2 m long with no neighbour footprint within 1 m along most of them) and `facade_points_min` and `facade_points_median` (class 1 points within `ROOF_FITS.facadeBandM` (0.5 m) of an exposed face's plane, from 2 m over ground to 0.5 m under the 5th percentile of the roof points inside the footprint, the eave height the code takes). They are stored in `fits.parquet` and printed by `scripts/roof-fit-report.ts`; nothing reads them to accept or refuse a fit. Roofprints (eaves drawn past the footprint) wait for them.

The 90th percentile saturates near the 2 m search: it picks up decks, stairs and neighbours with no footprint, so it measures more than eaves. The median (p50) is the usable measure: 0.24 m on the sample's first run.

## Reruns and failures

A run makes only what changed. Each LiDAR tile has a folder of its own, `<cache root>/roofs-work/tiles/<tx_ty>-<key>/` (`tileFolders`, `pipeline/steps/roofs.ts`), and two things in it are reused:

- **Points and roofer's output** (`points.laz`, `footprints.geojson`, `stats.ndjson`, `detailed/`, `fewer-planes/`). The folder's key is what they are made from: the tile's own candidates (the exact text of their lines, neighbours included), the stream's settings, the LiDAR entry (and the photo entry under canopy filter `nir`), the point stream's code (`ROOF_POINTS_CODE_PATHS`: `roofpoints.py`, the modules it imports, and the package lock), roofer's pin, options and complexity factors. Nothing else reaches a tile: `tile_input` takes the tile's candidates and the points of its padded window, the canopy filters see those points only, and roofer reads the two files the stream wrote. The city's list of candidates is never read once a tile: Node writes each tile's own.
- **The rows** (`rows.json`, the tile's lines of `fits.parquet`). Their key is the folder, the whole roof-fit code hash (`ROOF_FITS_CODE_PATHS`: the decode, the ladder, the settings), the installed version of `earcut` (it makes the triangles), the LiDAR entry and the render boxes of the tile's candidates. A change to any of them decodes and judges the tile's fits again, about 3 seconds a tile, with no new roofer run. The fewer-planes output counts only when its footprints file is the same, letter for letter.

So a moved outline makes one tile again, or two where a neighbour within 1 m stands in the next tile; a tile whose last candidate went is left out, and its folder stays for a run that wants it. A run that was stopped goes on where it was. The first line of a run says how many tiles are unchanged, to judge again and to fit. `--force` judges every tile again and still takes roofer's output. While roofer works on 16 tiles the stream makes the next 16's points, three at once: on one batch of 16 dense tiles 3, 5 and 7 at once took 173 to 178, 158 and 168 s and 12 to 14 GB together (2026-12-30, 24 GB). Nothing deletes old folders: they are a cache, and may be deleted by hand when no run is going on. A run sets the time of each folder it uses to now, so the ones no run has used for long are those with the oldest times.

**One run at a time holds the tiles**, whichever worktree it runs in: `roofs-work/tiles.lock` names its process id, host and start (`withKeyLock`, `pipeline/lib/key-lock.ts`). A second run stops at once with exit 1 and names the first; only a run of the very same inputs waits for the first and then reuses its artifact (`roofs-reuse.ts`). The lock of a dead process is taken over. The point stream and roofer write to a folder of the run's own, `roofs-work/runs/<pid>-<random>/`, and Node moves each tile's points and each roofer output to the tile when it is whole; a tile that is finished already is kept. So a Python worker or a roofer that outlives its run writes where no other run reads. A run that takes the lock deletes what dead runs left in `runs/`.

With canopy filter `nir`, the decoded photo planes go under `roofs-work/imagery/<photo entry key>/`, for the tiles to be made and those around them, which their windows reach into. When roofer fails on any tile, its candidates read `roofer_failed`, the run prints the counts and names the failed tiles, keeps `fits.parquet` in `roofs-work/` for inspection and exits 1 without a lock entry or an index record; the next run retries only those tiles. A run in which any tile failed locks nothing.

## The artifact, gate and reuse

`building-roof-fits` is a `sources.lock.json` entry with two files, `fits.parquet` and `inputs.json`, `derived:` URLs and licence ODbL-1.0, written by `roofs` and never by `fetch`. It is archived by `upload` and restored by `fetch --restore` like the boxes and solids artifacts.

- `fits.parquet`: one row a candidate, by `bid`. Columns: `bid`, `status` (`fitted` or `fallback`), `reason`, `rung`, `accepted_by` (`rmse` or `within_1m`), `roofer_mode`, `roofer_rmse_m`, `roof_planes`, `triangles`, `roof_error_m`, `within_1m_share`, `boxes_error_m`, `boxes_within_1m_share`, `error_cells`, the stream's `points`, `canopy_dropped`, `green_share`, the eave and facade measures, `lng`, `lat`, and for a fitted row the mesh as base64 blobs `lng_lat` (float64 pairs), `z_m` (float32, metres over the boxes' ground), `indices` (uint32, wound outward with y north) and `surfaces` (uint8 a triangle: 0 wall, 1 roof, 2 ground). Written at one DuckDB thread with an `ORDER BY`, so the same rows give the same bytes.
- `inputs.json`: the full sha256 of every recorded input: the roof-fit code hash, the `ROOF_FITS` config hash, the roofer archive's pinned sha256 for the platform that ran, the sample flag and the sources.
- The lock entry's `upstreamVersion` is `roof-fits/2 code=<12> config=<12> roofer=<12> sample=0|1 building-outlines=<12> building-boxes=<12> overture-buildings=<12> usgs-lidar-sf=<12> sf-irg-2023=<12>` (12-hex prefixes, `-` for an absent input).

**The code hash** (`roofFitsCodeHash` over `ROOF_FITS_CODE_PATHS` in `pipeline/lib/version.ts`) and the point stream's own (`roofPointsCodeHash`, `ROOF_POINTS_CODE_PATHS`) differ between uncommitted and committed code, so commit before a run that is to be locked.

**Gate.** `solids` stops, naming `npm run pipeline -- roofs`, when the entry's recorded `building-outlines`, `building-boxes` or `overture-buildings` prefix differs from the lock (`roofFitsLockProblem`), and when the entry is a sample run and the lock is the committed `pipeline/sources.lock.json`, compared by real path so a symlink to it is refused too (`roofFitsProblem`). `building-roof-fits` is one of the solids artifact's own gated inputs, so `build` stops when the fits moved since `solids` ran, and `build` stops on a sample entry unless it is a scratch build (`roofFitsSampleProblem`). The raster entries and the code and config prefixes only warn, on live builds (`roofFitsStaleWarnings` through `build`'s `staleWarnings`); `build` leaves out the roofer clause, since it may run on a machine with another pin or none.

**Reuse.** `roofs` skips its derivation when an earlier run with the same key left its files in the raw cache: the key is the sha256 of the `inputs.json` the run would write, and `<cache root>/roofs-index/<key>.json` holds the lock entry, restored (`roofs: reused <key>`) when its files verify. `--force` runs in full and rewrites the record. A run with a failed tile writes no record.

**Reproducibility.** Roofer is not bit-reproducible from run to run: a cold rerun on the same points gave 628,322 triangles against 628,318. The artifact cannot be reproduced from its inputs; the lock pins its bytes, and everything from the locked artifact onward (`solids`, `build`) is deterministic. A tile's points and roofer output are kept under `<cache root>/roofs-work/<key>/<tx_ty>/` (see Reruns and failures), so a rerun after a change to acceptance values or to the ladder reads roofer's output as it was and does not rerun roofer.

## Sample and scratch locks

`roofs --sample` fits the two `ROOF_SAMPLE_AREAS` (about 9,000 candidates, 31 LiDAR tiles) and is refused (exit 2) on the committed lock, a symlink to it included: `--lock <path>` takes a copy, and the entry it writes records `sample=1`. Such a lock is for scratch work: `solids --lock <path>` meshes the whole city with the sample's fits (the buildings outside the areas draw stage 1), `build --lock <path>` writes a dataset whose manifest says `"scratch": true` (`build` on the committed lock refuses a sample entry), and `upload` refuses a scratch build except `--local` (it takes `--lock <path>` too). The sample's dataset is loaded into local R2 for the review views (`npm run pipeline -- upload <v> --local --lock <path>`).

The mini fixture's fits are hand-made: `pipeline/test/fixtures/mini/make-roof-fits.ts` writes `roof-fits.json` (`{ bid: { detailed, simpler, fewerPlanes? } }`, each a `DecodedFit` as `sfh_lidar.roofjson` decodes one), and `roofs --fixture` runs each through `acceptFit` against the mini's LiDAR tile and locks the derived artifact (`pipeline/test/fixtures/mini/raw/building-roof-fits/`), stamped with the fixture's date and no roofer pin so the bytes are the same on every platform. The fixture order is `roofs --fixture`, `solids --fixture`, `fixture --update-golden` ([pipeline.md](pipeline.md), "Fixture").

## The tree filter

`ROOF_FITS.canopyFilter` stays `raster` (today's LiDAR-only vegetation mask): the near-infrared filter `nir` missed the canopy bar on the sample.

`npm run --silent pipeline -- roofs grade [--json]` (without `--silent`, npm's two banner lines come before the JSON) grades `nir` on the sample against today's mask, as the October branch graded it (`pipeline/roofs/city/pilot.py` on `docs/roof-city-local`). It reads the committed lock and writes no lock: it fits the sample under `raster` and under `nir` as `roofs --sample` does, on a scratch copy of the lock, so it shares their per-tile points and roofer output under `roofs-work/<key>/`; then `sfh_lidar.roofgrade` grades each tile into `roofs-work/grade/<key>/<tx_ty>.json` (a rerun skips finished tiles; rerun until it prints `roofs grade: complete`). It sets nothing. The checks, on the point stream's own points (class 1 inside each fitted footprint, after the top filter) and its filters' verdicts:

- **Photo offset** (bar: 90th percentile at most 0.5 m). Per 500 m tile, the shift of the photo's green pixels (NDVI over `ndviThreshold`, total over `darkMin`, undilated) against the LiDAR's vegetation cells (the raster rule's 0.25 m cells) over ±2 m in 0.125 m steps that overlaps most; a tile with under 2,000 vegetation cells is left out. Measured at canopy height, where the filter reads the photo, as a vector per tile because the photo need not be a true orthophoto. No correction is applied in this stage.
- **Wrongly removed** (bar: at most 2%). Points `nir` removes vertically within 0.15 m of a fitted roof patch (the `nir` fit's roof triangles of one plane, read at the highest roof triangle over the point) whose kept points fit it with a vertical RMS of at most 0.10 m, over all points vertically within 0.15 m of such patches.
- **Canopy left** (bar: down at least 80% against `raster`, by the owner's decision; the no-filter figure beside it). Kept points under a roof triangle of the fit more than 1.0 m above the higher of the fitted roof and the local smooth roof (the canopy rule's support: the median height of the nearest 32 smooth, non-green points, within 6 m), under a green pixel. Every filter is counted against the same roof (the `nir` fit, else the `raster` fit) and the same support.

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

Fitted houses keep stage 1's false-front strips. Roofer carries a house's gable or hip down to its street wall and does not draw the parapet that hides the roof from the street. Before the snap, `assemblePiecesCounting` joins each piece's `front` boxes to its fit, whole or cut, with the union `createFrontsUnion` makes (`pipeline/lib/solids/cut.ts`). The `solids` step makes it beside the cutter, and only there is manifold-3d loaded. Each strip stands from the fit's lowest corner to the box's top, so a strip above the roof draws as stage 1 drew it, and a strip below it adds nothing. The strips' own faces are roofs facing up, floors facing down and walls otherwise. A strip the library cannot join is left off. A building with no `front` box keeps its fit's mesh unchanged: many square stage 1 fronts are flat base boxes, not strips, and those houses show the fit's gable. On the sample the strips changed 1,879 of the 16,017 fitted pieces present with and without them (2026-12-20; the scratch lock's solids artifact holds 18,261 pieces drawn from fits in all); a strip is often a metre or so over the eave, so it restores the parapet's corners rather than a full front.

The review compared main's `2026-12-20-ebbec61e` with a sample dataset built from the scratch lock (`build --lock`, uploaded `--local` only). Views at zoom 18, pitch 60: `noe-false-fronts`, `mission-false-fronts`, `rows-noe-diamond`, `rows-noe-church` and `rows-mission-treat` (before, after and after2 shots in the PR).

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

## Sample, latest run

2026-12-20, after the face-id merge ([lot-solids.md](lot-solids.md), "Fitted pieces"): `solids --lock` rerun on the same scratch lock and the same locked fits as the run below (370.2 s, not on a quiet machine, so ballpark). The fits were not rerun, so the `roofs.*` lines, the roof error and the eave and facade measures below still hold. The pieces, against the run before the merge:

- **Fitted pieces drawn:** 18,469 (18,261 before).
- **Triangles:** the fitted pieces hold 1,396,074 where stage 1's meshes of the same pieces hold 492,916 (2.8 times; before, 1,766,614 against 489,848, 3.6 times).
- **Sample total** (`solids.triangles.pieces`): 13,106,682 (13,480,290 before).
- **Fit fallbacks:** 680 of the 19,149 pieces of fitted buildings: `coverage` 620, `cut` 54 and `outside` 6 (825, 55 and 8 before). None is `open` or `triangles`.
- **Folded triangles:** 37,116, 0.0319% of the drawn fit area (39,818 and 0.0326% before); the largest 2.39 m² as before.

### Before the face-id merge

2026-12-20, the scratch lock `pipeline/.cache/sample/sources.lock.json` (canopy filter `raster`, today's mask), this tree's code after the height guard and the kept false fronts, before the face-id merge: the fits as `roofs --sample` locked them, then `solids --lock` (370.1 s) and `npx tsx scripts/roof-fit-report.ts` on the lock. Roofer is not bit-reproducible (see The artifact), so these figures are of this locked artifact, not of a rerun. Against the first run's figures above, which are from before the height guard: fitted 7,880 is now 7,797, `height` 13 is 156, `within_1m` 425 is 403, `roof_error` 263 is 250 and `worse_than_boxes` 496 is 449.

```
roofs.candidates 9023
roofs.fitted 7797
roofs.triangles 619440
roofs.fitted.rung.detailed 7377
roofs.fitted.rung.filled 419
roofs.fitted.rung.fewer_planes 1
roofs.fitted.rung.simpler 0
roofs.fitted.accepted.rmse 7394
roofs.fitted.accepted.within_1m 403
roofs.fallback.roofer_failed 0
roofs.fallback.no_output 0
roofs.fallback.skip 297
roofs.fallback.lod11 13
roofs.fallback.points_window 0
roofs.fallback.height 156
roofs.fallback.not_closed 61
roofs.fallback.outside_footprint 0
roofs.fallback.triangles 0
roofs.fallback.roof_error 250
roofs.fallback.worse_than_boxes 449
roof error median 0.38 m (boxes 0.75 m), p90 0.85 m (boxes 1.61 m)
cells within 1 m, median share 0.98 (boxes 0.90)
pieces.fitted 18261
pieces.fit_fallback.open 0
pieces.fit_fallback.coverage 825
pieces.fit_fallback.outside 8
pieces.fit_fallback.triangles 0
pieces.fit_fallback.cut 55
triangles of fitted pieces 1,766,614 (stage 1, same pieces 489,848)
triangles, city 13,480,290 (stage 1 for every piece 12,203,524)
eave reach p50 deciles (m, 10th to 90th) 0.03 0.09 0.14 0.18 0.23 0.32 0.50 0.85 1.32
eave reach p90 deciles (m, 10th to 90th) 0.49 0.97 1.30 1.56 1.77 1.90 1.96 1.99 2.00
facade points per exposed face deciles (10th to 90th) 11.0 45.0 73.6 102.0 126.8 156.0 189.5 239.0 317.0
trees: green_share is not measured (canopy filter raster)
trees as cause: not measured
highest roof error, fitted (bid, lng, lat, error m):
  10e750b8-c135-4a07-9b2b-44f00c8776ac -122.42162 37.75866 2.47
  1bdb2810-a64b-47a9-8c58-77d67a0f2e0b -122.42213 37.76443 2.32
  93768b99-74aa-48a8-90e4-3e769fc3f1b3 -122.42053 37.75714 2.25
  009e3357-1d25-4667-b733-0f2654c6597e -122.42473 37.75089 2.25
  6b033538-2e77-468c-8f21-9c7ee6bbd2d6 -122.43013 37.75173 2.13
  de6d86ad-e5c4-4c6d-8e01-7b61283a9229 -122.41956 37.75843 2.06
  eded8225-d8ff-4d33-9e47-cc226645bfc6 -122.41808 37.75736 2.02
  b0474267-a441-44eb-a050-9535a57f5387 -122.42734 37.75304 2.00
  0c87a847-2a87-466f-8f68-ed36ac0e6afd -122.41411 37.75537 1.92
  3039b522-3a77-4d60-8298-b60b7d9cfb3c -122.41640 37.76022 1.89
```

Read from it (the pieces' figures are from before the face-id merge; the latest are above):

- **Roof error.** Over the 7,797 fitted buildings the median is 0.38 m against the same buildings' boxes at 0.75 m, and the 90th percentile 0.85 m against 1.61 m. The median share of cells within 1 m is 0.98 against 0.90.
- **Triangles, before the face-id merge.** The fits are 619,440 triangles. The 18,261 pieces drawn from fits hold 1,766,614 triangles where stage 1's meshes of the same pieces hold 489,848 (3.6 times), mainly because a building's pieces are one a lot: 7,792 fitted buildings give 18,261 pieces, each the fit cut to its own region with its own cut walls and ground, and a cut re-meshes the fit (the largest piece of a split building holds 1.7 times the fit's triangles). The city's pieces hold 13,480,290 against 12,203,524 with stage 1 for every piece (10% more).
- **Fit fallbacks, before the face-id merge.** 888 of the 19,149 pieces of fitted buildings draw stage 1 for their own reason: `coverage` 825 (the fit's plan covers under `SOLIDS.coverageMin` of the boxes' union), `cut` 55 and `outside` 8. None is `open` or `triangles`.
- **Trees.** `green_share` is null under `raster`, so `trees as cause` is `not measured`. Its two shares come only from a run under `nir`.
- **Eaves.** Across fitted buildings the eave reach's p50 runs from 0.03 m (10th decile) to 1.32 m (90th), with 0.23 m at the 50th. Its p90 runs from 0.49 m to 2.00 m, the search's limit.

## The report and the review views

`npx tsx scripts/roof-fit-report.ts <lockPath> [--json]` reads the lock's `building-roof-fits` and, when present, its `building-solids` artifact and prints: the candidates; the fitted buildings by rung and by accepting clause; the fallbacks by reason; the roof error's median and 90th percentile for the fitted buildings beside the same buildings' boxes, and the median share of cells within 1 m; the fitted pieces and the fit fallbacks by reason; the triangles of the fitted pieces beside the `stage1_triangles` of the same pieces, and the city's totals; the eave reach's p50 and p90 and the facade points per exposed face by decile; `trees as cause` (yes when the fallbacks' share with `green_share` at least 0.1 is at least twice the fitted buildings' share and at least half; otherwise no; `not measured` unless both the fitted buildings and the fallbacks have green shares, as under `raster` where it is always `not measured`); and the ten fitted buildings with the highest roof error (bid, lng, lat, error). A report, never a gate; exit 2 when it cannot run.

`scripts/building-review.ts` ([building-boxes.md](building-boxes.md), "Review a round") has four views for this stage in `REVIEW_VIEWS` (`mission-false-fronts`, `noe-hillside-houses`, `oracle-park`, `california-345`), and `--fitted-worst <lockPath>` adds a view at zoom 18, pitch 55 on each of those ten buildings (`fitted-worst-1` to `fitted-worst-10`).

## Tuning loop

1. Edit `ROOF_FITS` or the roof-fit code and commit it: the code hash of an uncommitted tree is not the committed one.
2. `npm run pipeline -- roofs --sample --lock <scratch lock>` (a copy of `pipeline/sources.lock.json`), in the foreground, rerunning until it prints `roofs: complete`. A change to acceptance values reads roofer's kept output and takes minutes; a change to the point stream or roofer's options reruns the tiles (about ten minutes on 31 tiles).
3. `npx tsx scripts/roof-fit-report.ts <scratch lock>`: read the fallbacks by reason, the roof error against the boxes and the worst ten.
4. `npm run pipeline -- solids --lock <scratch lock>` and the report again for the pieces and triangles; `build --lock <scratch lock>` and `upload --local` to look at the review views.
5. Run `roofs` on the committed lock only when the values are settled; the entry is then part of the dataset version.

## Live build

Stage 2's citywide run, 2026-12-21, on one machine (Apple M5 Pro): dataset `2026-12-21-ca7f8fbc`, built on the committed lock (main's published dataset is `2026-12-20-ebbec61e`). The "Sample" sections above are the sample's runs, not these.

**`roofs`.** 159,451 candidates, 138,933 fitted (134,691 at the detailed rung, 4,238 filled, 4 on fewer planes, 0 simpler) and 10,267,218 triangles. The fallbacks by reason: skip 5,175, lod11 155, points window 2, height 2,347, not closed 701, roof error 3,500, worse than boxes 8,638; roofer failed, no output, outside footprint and triangles 0. 134,615 fitted roofs were accepted on the fit's RMSE and 4,318 on cells within 1 m. The canopy filter stayed `raster`; it dropped 36,340,986 points. The first two runs fitted all 530 tiles and exited 1 on tile `102_47`, whose fewer-planes footprints file wrote a whole-metre ground as an integer; commit `39eb2dde1` writes it as a real literal, and the third run reused every tile and locked.

**Roof bars.** The median roof error of fitted buildings is 0.30 m (299 mm), against the bar of at most 0.48 m: met. The boxes' median is 0.53 m (533 mm). The 90th percentile is 0.73 m against the boxes' 1.38 m; the median share of cells within 1 m is 0.98 against 0.96.

**`solids` on the fits.** 482.3 s wall, peak memory 8,899,117,056 B; the artifact is 466,351,595 B (`buildings.parquet` 169,463,080, `pieces.parquet` 296,887,550, `inputs.json` 965).

- 162,732 buildings: 23,600 of prisms, 199 of parts and 138,570 fitted; 363 fits fell back. 371,389 pieces, 300,293 of them from fits, 830 dropped as collapsed.
- Fit fallbacks by reason: coverage 14,070, cut 1,271, outside 930, open 0, triangles 0.
- Triangles: the fitted pieces draw 21,668,874 where stage 1 drew 8,398,298 for the same pieces. The city draws 25,474,100 in its pieces where stage 1 for every piece drew 12,203,524. The largest piece has 20,848.

The report's full output (`npx tsx scripts/roof-fit-report.ts pipeline/sources.lock.json`):

```
roofs.candidates 159451
roofs.fitted 138933
roofs.triangles 10267218
roofs.fitted.rung.detailed 134691
roofs.fitted.rung.filled 4238
roofs.fitted.rung.fewer_planes 4
roofs.fitted.rung.simpler 0
roofs.fitted.accepted.rmse 134615
roofs.fitted.accepted.within_1m 4318
roofs.fallback.roofer_failed 0
roofs.fallback.no_output 0
roofs.fallback.skip 5175
roofs.fallback.lod11 155
roofs.fallback.points_window 2
roofs.fallback.height 2347
roofs.fallback.not_closed 701
roofs.fallback.outside_footprint 0
roofs.fallback.triangles 0
roofs.fallback.roof_error 3500
roofs.fallback.worse_than_boxes 8638
roof error median 0.30 m (boxes 0.53 m), p90 0.73 m (boxes 1.38 m)
cells within 1 m, median share 0.98 (boxes 0.96)
pieces.fitted 300293
pieces.fit_fallback.open 0
pieces.fit_fallback.coverage 14070
pieces.fit_fallback.outside 930
pieces.fit_fallback.triangles 0
pieces.fit_fallback.cut 1271
triangles of fitted pieces 21,668,874 (stage 1, same pieces 8,398,298)
triangles, city 25,474,100 (stage 1 for every piece 12,203,524)
eave reach p50 deciles (m, 10th to 90th) 0.04 0.09 0.14 0.17 0.22 0.28 0.40 0.69 1.16
eave reach p90 deciles (m, 10th to 90th) 0.47 0.89 1.21 1.46 1.67 1.84 1.93 1.98 1.99
facade points per exposed face deciles (10th to 90th) 13.0 51.0 79.0 103.0 128.0 156.0 190.0 239.5 325.0
trees: green_share is not measured (canopy filter raster)
trees as cause: not measured
highest roof error, fitted (bid, lng, lat, error m):
  501fff86-6388-41b9-962b-b0278fd02bcb -122.39935 37.79024 11.65
  50709eae-4eec-47e4-a400-813d427dde46 -122.48166 37.73631 11.06
  6b341f74-a3d5-4af5-8a8e-dee66881598a -122.40993 37.78840 7.35
  1bfa1c8c-ef2f-45bb-a1bb-5fc2810a5d3a -122.38371 37.74705 6.09
  a92d8999-112b-47d8-b790-d90d627ed1ac -122.41799 37.78778 5.56
  97a9ef83-34f5-46c6-90bc-788c5b2a243a -122.41852 37.79944 5.09
  6558f092-2e04-4c33-975d-a03e02814c18 -122.42494 37.80093 4.94
  abeffc46-a0b9-4f05-811f-1c382a6ac37e -122.46165 37.75474 4.78
  8c8605e6-5fe4-4429-b8e3-bdd9785c5012 -122.41736 37.79804 4.61
  bd9f419e-5620-4522-bada-c2c72425fc4a -122.40907 37.78568 4.60
```

The triangle budget was not lowered: every bench bar was met ([map-perf.md](map-perf.md)). The build's invariants all held and V43 is in [lot-solids.md](lot-solids.md) "Live build".
