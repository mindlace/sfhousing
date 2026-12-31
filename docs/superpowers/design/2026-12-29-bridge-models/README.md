# What the bridge models rest on

For `docs/superpowers/specs/2026-12-29-bridge-models-design.html`.

- [golden-gate.md](golden-gate.md) and [bay-bridge-west.md](bay-bridge-west.md): each bridge measured in the 2023 USGS LiDAR, in a frame along its own axis, with what the scan does not show and what a model should leave out.
- [published.md](published.md): the sizes on drawings and in reports, with their links, datum and disagreements.
- `fig/`: the points from the side, a tower, the truss, the arch and the central anchorage; `bay-bridge-settled-*.png` have the settled shapes drawn over the points.
- `scripts/`: what made the numbers. They are a record, not tools: paths in them are those of the day. `extract.py` first (it reads the points through `sfh_lidar/ept.py`), then `a4.py` for the Golden Gate or `frame0.py` and `frame1.py` for the Bay Bridge. `golden-gate/viaducts.py <outDir>` stands alone.

Where scan and drawing differ, the scan is used: it shows the bridge as it stands. The Golden Gate's road is 0.35 m higher at mid-span than its design. A drawing is used only for what no point shows, or what the laser's spot widens: cable and rope diameters, and the Golden Gate towers' bracing below the road.
