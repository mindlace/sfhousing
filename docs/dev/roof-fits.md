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
- Negated clip-terrain: `--no-clip-terrain` (`--[no-]clip-terrain`, default on).
- Complexity: `--complexity-factor` is between 0.0 and 1.0; higher values give more detailed models, lower values simpler ones (default 0.888). Fewer roof planes: lower it (0.4 was the October branch's "simplified" fit).
- Both LoD 1.3 and 2.2: `--lod13 --lod22` (`--lod22` is on by default, `--lod13` off).
- Terrain from the footprints' own attribute: `--h-terrain-attribute <name> --h-terrain-strategy user`.
- Classes: `--bld-class` (default 6) and `--grnd-class` (default 2).

### Output files

Run on a gable-roof house (one footprint, EPSG:7131) with `--lod13 --lod22`:

- `--split-cjseq` off: one `<tile-min-x>_<tile-min-y>.city.jsonl` in the output directory (here `6000000_2100000.city.jsonl`, named by the tile's origin, so read it by the `.city.jsonl` suffix). Line 0 is the `CityJSON` header (`transform`, `metadata`); each later line is a `CityJSONFeature`.
- `--split-cjseq` on: `metadata.json` and, per building, `objects/<id>/reconstruct/<id>.city.jsonl` (a single `CityJSONFeature` line, no header; the scale and translate are in `metadata.json`).
- In both, the feature holds a `Building` (attributes: the `--id-attribute` and `--h-terrain-attribute` fields, `rf_extrusion_mode`, `rf_h_ground`, ...) and a `BuildingPart` `<id>-0` with a `Solid` per level: geometry `lod` `"1.3"` is the simpler one and `"2.2"` the detailed one.
