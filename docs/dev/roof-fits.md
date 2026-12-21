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

## The roof-error test

The last step of the fit ladder measures the fit against the 0.25 m height raster on the same cells as the boxes' error (raised, not vegetation, more than `BOXES.marginM` inside the footprint). A fit passes when either clause holds:

- `rmse`: its RMSE is at most `ROOF_FITS.roofErrorMaxM` (1.0 m);
- `within_1m`: at least `ROOF_FITS.within1mShareMin` (0.90, a starting value to tune) of its cells are within 1 m of the raster, and its RMSE is no worse than the boxes' RMSE. A few tall cells (a tree over the roof, a chimney) pull the RMSE of both up; such a fit that is worse than its boxes falls back as `worse_than_boxes`.

Otherwise it falls back as `roof_error` (as does a fit with no measured cell). After either clause, a fit whose RMSE is over the boxes' by more than `ROOF_FITS.worseThanBoxesM` falls back as `worse_than_boxes`. `fits.parquet`'s `accepted_by` names the clause (`rmse` or `within_1m`, null on fallbacks), and the run prints `roofs.fitted.accepted.<clause>`.

## Sample, first run

2026-12-20, Apple M5 Pro (15 cores, 24 GB), load average 1.9 at the start. `npm run pipeline -- roofs --sample --lock pipeline/.cache/sample/sources.lock.json` on a copy of `pipeline/sources.lock.json`, canopy filter `nir`. One run, 599 s wall, 1,407 s user, 6.1 GB peak resident (the node process; the point stream's Python runs beside it). 31 tiles; the work folder (points, footprints and roofer output) is 2.0 GB. The first try sat for over 10 minutes in the candidates' neighbour query (a nested-loop `ST_DWithin` join over every building in the city), stopped and replaced by a grid join before this run.

```
roofs: tiles 16 of 31
roofs: tiles 31 of 31
roofs.boxes_error_median_mm 736
roofs.candidates 9023
roofs.canopy_dropped 1894476
roofs.fallback.height 13
roofs.fallback.lod11 13
roofs.fallback.no_output 0
roofs.fallback.not_closed 74
roofs.fallback.outside_footprint 0
roofs.fallback.points_window 0
roofs.fallback.roof_error 1544
roofs.fallback.roofer_failed 0
roofs.fallback.skip 297
roofs.fallback.triangles 0
roofs.fallback.worse_than_boxes 794
roofs.fitted 6288
roofs.fitted.rung.detailed 5989
roofs.fitted.rung.fewer_planes 1
roofs.fitted.rung.filled 298
roofs.fitted.rung.simpler 0
roofs.roof_error_median_mm 373
roofs.triangles 505716
building-roof-fits 4588656 B (building-roof-fits/fits.parquet 4588058, building-roof-fits/inputs.json 598), 597.5 s
roofs: complete
```

6,288 of 9,023 candidates fitted (70%). On the fitted ones the roof error's median is 0.37 m against the boxes' 0.74 m; the median fit has 6 roof planes and 72 triangles.

**Walls on the footprint.** Every fitted mesh's ground vertices, back in EPSG:7131: their distance to the drawn footprint's edges has median 1.4 mm (p99 2.0 m), the same for shifts over 1.5 m as for all, and the ground faces' area over the footprint's area has median 1.000, p10 0.991, p01 0.937. The shift is applied with the right sign. 31 fits cover under 0.9 of their footprint: roofer runs with clip-terrain on (its default), which cuts footprint parts where it finds ground points; `--no-clip-terrain` is settled above but not yet in `rooferArgs`.

**Fallbacks.** `roof_error` fallbacks have a median roof error of 1.31 m, beside the boxes' 1.27 m on the same buildings: the raster is rough there for both. Their RMSE is pulled up by few cells; the one below has 95% of its cells within 1 m and an RMSE of 1.70 m. `worse_than_boxes` fallbacks: 0.70 m against the boxes' 0.45 m.

**Eaves.** Over fitted buildings the eave reach's p50 has median 0.24 m and its p90 1.77 m, near the 2 m search: the p90 picks up more than eaves (stairs, decks, a neighbour with no footprint) and the p50 is the measure to read.

Seven buildings by hash order within each group (planes, triangles, roof error beside the boxes' error, eave reach p50 / p90):

| bid (first 8) | where                | result           | planes | triangles | roof / boxes error | eave reach    | reads as                                                          |
| ------------- | -------------------- | ---------------- | ------ | --------- | ------------------ | ------------- | ----------------------------------------------------------------- |
| ced66ee4      | -122.41790, 37.76048 | detailed         | 1      | 12        | 0.29 / 0.30 m      | 0.16 / 1.14 m | flat roof, a box: no better than the boxes, plausible             |
| ef927deb      | -122.42708, 37.74979 | detailed         | 2      | 28        | 0.13 / 0.17 m      | 0.16 / 1.50 m | a gable, plausible SF house                                       |
| a503d216      | -122.43380, 37.75023 | detailed         | 4      | 28        | 0.19 / 0.68 m      | 1.32 / 2.00 m | hip or two gables, much better than the boxes; plausible          |
| 2586c088      | -122.42673, 37.75033 | filled           | 7      | 62        | 0.69 / 4.07 m      | 1.89 / 1.99 m | a stepped house whose boxes miss a level; plausible, holes filled |
| 5ecc6910      | -122.42027, 37.75165 | fewer_planes     | 82     | 464       | 0.93 / 1.99 m      | 0.29 / 0.74 m | a large building (about 1,200 m²), not a house                    |
| 36a77e10      | -122.43784, 37.75123 | roof_error       | 7      | none      | 1.70 / 1.59 m      | 0.51 / 1.95 m | 95% of cells within 1 m: a few tall cells (a tree or chimney)     |
| 7c232986      | -122.43603, 37.74622 | worse_than_boxes | 5      | none      | 0.89 / 0.30 m      | 0.11 / 1.93 m | the boxes already fit; roofer's planes do worse                   |
