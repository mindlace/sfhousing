# Brief: read the free images of a site

You are reading aerial photos and satellite passes of one building site in San Francisco and
writing down, for each image, what is on the ground and whether work is under way. Your readings
date when building started and stopped on sites the City's records leave open. They are a record
of what each image shows, nothing more: read every image as if it were the only one you had.

## Rules

- Open nothing under `reference/` but this brief, and run no command but the two below
  (`fetch.py` and `imagery greenness`). Never open the history, the evidence or a site file:
  their days and outcomes would colour your dating.
- Write one file only: `<cache>/<site>/readings-<role>.json` (`<role>` is `first`, or `second`
  for the second reader). Do not commit. The controller takes it into the record.
- Name no person in a note. Notes are at most 200 characters.
- Images never leave the cache folder. Keep the link, never the picture.

`<cache>` is `~/.cache/sfhousing/imagery` (or `$SFH_CACHE_DIR/imagery`); the controller gives
you `<site>`.

## What you have

- `<cache>/sites/<site>.json`: the site's lots and their outlines, its box (`bbox`, west, south,
  east, north), whether it is `large`, and its `buildings`: each a label (`A`, `B`, ...) with the
  lots it stands on and its address. Several buildings may share a lot.
- The aerial photos, fetched by

  ```sh
  uv run --no-project --with rasterio --with pillow --with numpy python -I \
    reference/imagery/fetch.py <cache>/sites/<site>.json <cache>
  ```

  into `<cache>/<site>/`: `naip-<day>.png`, one per NAIP flight day (2012 to 2024, May to August,
  every two years: 1 m a pixel to 2014, 60 cm from 2016). Each crop is 1,000 px wide, with every
  lot's outline in yellow and its id just outside it, the source, day and image id at the top
  left and a 20 m bar at the bottom left. Beside each is `naip-<day>-plain.png`, the same crop
  with nothing drawn on it: look at both, the plain one to see the ground under the lines. A wide
  site is cut into several crops of one image (`naip-<day>-1.png`, `-2`, ..., each with its
  `-plain` twin): they are one image, read together. `items.json` gives each file's `image`,
  `day`, `link` and `corners`, and the reason for any year with no image.

## The closed values

Look at every lot of the site, not only the middle. Judge each image on its own: never write what
you expect the next image to show, or what the last one showed.

### Several buildings

On a site of several buildings, where the lots of different buildings differ (one framed, one
bare), write one reading for each building or group of buildings that differ, naming them by
label; no building is named by two readings of one image, and every building is named in one of
them. Where the whole site reads the same, read it once with `buildings: null`. On a site of one
building, or none, always `null`.

### On the ground (`ground`)

Within what one reading covers: any structure decides; else what covers most of the lots' ground.

- `old-building`: a building that stood before the project, or the building the permit alters.
  _An old roof with its own yard and trees; a demolition half done._
- `overgrown`: plants cover more than half of the lots' ground. _Grass, scrub or weeds over most
  of the lot, even with old pads or graded terraces showing through._
- `bare`: plants cover half of the lots' ground or less, and nothing stands. _Graded earth, cut
  terraces, tracks, gravel, an excavated hole or poured footings._
- `structure-unfinished`: something standing that is not finished. _Scaffolding, a frame, decks
  or cores with no roof, a roofed shell with staging or open sides._
- `finished-building`: a building with a roof and no works around it. _A roof with paving,
  planting or parked cars around it, and no staging, piles or machines._
- `cannot-tell`: shadow, blur, haze, trees or a crop edge hide the lots' ground. _A lot under a
  tree canopy or in deep shadow._

### Work under way (`work`)

- `seen`: any lot shows work. _A crane, an excavator, a loader, a drill rig, a concrete truck or
  pump, a truck on the works, stacked materials, fresh spoil heaps, site cabins._ A crane counts
  even with nothing else; then write `crane, no other activity` in the note.
- `not-seen`: every lot's ground is clear to see, at any photo scale, with no machine, truck,
  heap or stack. _An empty graded site in a 1 m photo is `not-seen` if its ground shows._ A
  parked car on a street, or a fence alone, is not work.
- `cannot-tell`: any other case. _Part of a lot under shadow or trees, or haze over the site._

## Aerial photos (NAIP)

One reading per image (or one per building group, as above), in day order, `cannot-tell`
included: every image in `items.json` gets one.

## Satellite passes (Sentinel-2), large sites only

A large site (`"large": true`) also has 10 m satellite passes from 2017. A pass sees the ground's
greenness, never work: it narrows the day a site was cleared, or shows it grown back.

1. **Control ground.** On the aerial photos, pick two or three points of undisturbed ground beside
   the site: the cover the site had before work (grass or scrub), at least 20 m from every lot,
   from roads, roofs and tree canopy, and untouched in every photo since 2016. A crop's
   `corners` in `items.json` are its lon/lat at top left (TL), top right (TR), bottom right (BR)
   and bottom left (BL). For pixel (x, y) of a crop of width W and height H, with u = x / W and
   v = y / H, the point is `TL × (1−u)(1−v) + TR × u(1−v) + BR × uv + BL × (1−u)v`, for longitude
   and latitude alike. Write them in your readings file's `control`.
2. **Fetch and judge the passes:**

   ```sh
   uv run --no-project --with rasterio --with pillow --with numpy python -I \
     reference/imagery/fetch.py <cache>/sites/<site>.json <cache> --sentinel \
     --readings <cache>/<site>/readings-<role>.json
   PATH="$HOME/.nvm/versions/node/v24.2.0/bin:$PATH" npx tsx reference/cli.ts \
     imagery greenness <site>
   ```

   The crops are drawn again with each control point as a cyan cross: check that each sits where
   you meant. `imagery greenness` prints every pass with its ratio (site greenness over the
   control's) and whether it is kept, then the passes it proposes: the clearing (the last pass
   before and the first after) and the regrowth.

3. **Read only the proposed passes**, once `sentinel-sheet.png` (a typical clear pass of each
   quarter) bears each out, and no others. `ground`: `overgrown` or `bare`, by the closed values;
   where the sheet contradicts a proposed pass, `cannot-tell`, and the note says why. `work`:
   always `cannot-tell`. `note`: the ratio, as `ratio 0.45 (site 0.19, control 0.42)`. `image`,
   `day` and `link` from the pass's row of `sentinel.csv`.
4. **Only what the photos bear out.** Write the clearing's two passes only where the aerial
   photos on either side bear it out: plants on the last photo before it, and bare ground or
   works on a later one. Otherwise leave both out. Write regrowth passes only after a clearing
   or work seen in the photos; otherwise leave them out.

## Your readings file

```json
{
  "control": [{ "lat": 37.72874, "lon": -122.37636 }],
  "readings": [
    {
      "source": "naip",
      "image": "<image from items.json>",
      "day": "<day from items.json>",
      "link": "<link from items.json>",
      "ground": "bare",
      "work": "seen",
      "buildings": null,
      "read": "<today>",
      "note": "Graded across all lots; two loaders and a truck by 4591D144."
    }
  ]
}
```

`buildings` is `null` or a list of labels (`["A", "C"]`). `control` only for a large site. Write
no `role` or `readBy`: the controller sets them.
