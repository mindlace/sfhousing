# Trial behind the massing judge design

Throwaway code from the design conversation, kept so its numbers can be traced. It is not product code and not tested. The scripts read the pipeline's shared raw cache and a table of lots (`lots.csv`: homes, stories, year built and area per lot, joined from the assessor roll and the parcels) that is not kept here.

- `1-sources.mjs`, `2-extract.mjs`, `3-raster.mjs`: real buildings with their lots, as 3 m height maps that face the street.
- `4-judge.mjs`: the trial judge, with the library and the judged buildings in separate halves.
- `5-control.mjs`: real buildings against real buildings.
- `population.mjs`: how many lots each rule admits.
- `massing-brush.html`, `massing-learned.html`: the sketches, with the strategies the trial judged. Open them in a browser.
- `population-by-era.mjs`, `population-by-floor-area.mjs`, `population-filtered.mjs`: the same counts back to 1901; the last one gives the spec's table.
