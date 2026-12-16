# Brief: read the free images of a site

You are reading aerial photos and satellite passes of one building site in San Francisco and
writing down, for each image, what is on the ground and whether work is under way. Your readings
date when building started and stopped on sites the City's records leave open. They are a record
of what each image shows, nothing more: read every image as if it were the only one you had.

## Rules

- Open nothing under `reference/` but this brief, and run no command but the two below
  (`fetch.py` and `imagery greenness`). Never open the history, the evidence or a site file:
  their days and outcomes would colour your dating.
- In the cache, open only `<cache>/sites/<site>.json`, the files directly in `<cache>/<site>/`
  and your own folder `<cache>/<site>/<role>/`. Never open another role's folder, another
  site's folder or `<cache>/labels/`.
- Write one file only: `<cache>/<site>/<role>/readings.json` (`<role>` is `first`, or `second`
  for the second reader; the controller tells you which). Do not commit. The controller takes
  it into the record.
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
  `day`, `link` and `corners`, and the reason for any year with no image. These are shared by
  every reader; nothing of yours is drawn on them.

## The closed values

Look at every lot of the site, not only the middle. Judge each image on its own: never write what
you expect the next image to show, or what the last one showed.

### Several buildings

On a site of one building, or none, read the whole site: `buildings: null`. On a site of
several, for each image:

1. **Judge each building on its own lots**, all of them, by the values below. A lot under two
   buildings counts for both. Work counts for a building on its works ground: its lots and
   within 20 m of them (the scale bar), off the public street.
2. **Group the buildings whose ground and work are the same**, and write one reading per group,
   naming its labels. A difference in work alone splits them. No building is named twice in one
   image, and every building is named once.
3. **If all are the same, write one reading with `buildings: null`** instead.

_Example (made-up labels and lots). Building P stands on lots 1 and 2, Q on lot 2, R on lot 3.
Lot 1 is 20 by 30 m of grass; lot 2 is 40 by 30 m, graded, with a loader on it; lot 3 is 20 by
30 m, graded and empty, 40 m from the loader. P (lots 1 and 2: 600 m² of grass in 1,800 m²):
plants cover a third, so `bare`, work `seen`. Q (lot 2): `bare`, `seen`. R (lot 3): `bare`,
`not-seen`. Two readings: P and Q `bare`/`seen` with `buildings: ["P", "Q"]`, and R
`bare`/`not-seen` with `buildings: ["R"]`._

### On the ground (`ground`)

Within what one reading covers: any structure decides; else what covers most of the lots' ground.

- `old-building`: a building that stood before the project, or the building the permit alters.
  _An old roof with its own yard and trees; a demolition half done._
- `overgrown`: plants cover more than half of the lots' ground. _Grass, scrub or weeds over most
  of the lot, even with old pads or graded terraces showing through._ Dry, dead or mown grass is
  plants.
- `bare`: plants cover half of the lots' ground or less, and nothing stands. _Graded earth, cut
  terraces, tracks, gravel, an excavated hole or poured footings._
- `structure-unfinished`: something standing that is not finished. _Scaffolding, a frame, decks
  or cores with no roof, a roofed shell with staging or open sides._
- `finished-building`: a building with a roof and no works around it. _A roof with paving,
  planting or parked cars around it, and no staging, piles or machines._
- `cannot-tell`: shadow, blur, haze, trees or a crop edge hide the lots' ground. _A lot under a
  tree canopy or in deep shadow._

Where plant cover is near half, write the closer value and `near half` in the note.

### Work under way (`work`)

Within what one reading covers, look at its works ground: the lots and within 20 m of them (the
scale bar), off the public street.

- `seen`: a machine or a truck on the works ground, or stacked materials, fresh spoil heaps,
  site cabins or a crane there. _An excavator, a loader, a drill rig, a concrete truck or pump,
  a dump truck._ A truck is clearly larger than a van; a pickup is a car. A crane counts even with
  nothing else; then write `crane, no other activity` in the note. `seen` wins when something else
  there is `cannot-tell`.
- `cannot-tell`: no work seen, but a car or a van alone on the works ground, or an object you
  cannot name, or part of the ground hidden by shadow, trees, haze or a crop edge. _A white van
  parked on a graded lot; a pale square you cannot make out._
- `not-seen`: none of the above: all the works ground clear to see, at any photo scale, with no
  machine, truck, car, van, heap, stack or unnamed object. _An empty graded site in a 1 m photo
  is `not-seen` if its ground shows._ A car on the public street, or a fence alone, is not work;
  nor is a faint old track, or a flat or grown-over rubble patch: a heap is fresh. Cars in the
  paved parking of a building in use are not work either, and do not make it `cannot-tell`.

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
     reference/imagery/fetch.py <cache>/sites/<site>.json <cache> --role <role> --sentinel \
     --readings <cache>/<site>/<role>/readings.json
   PATH="$HOME/.nvm/versions/node/v24.2.0/bin:$PATH" npx tsx reference/cli.ts \
     imagery greenness <site> --role <role>
   ```

   Your folder `<cache>/<site>/<role>/` then holds copies of the lot-drawn crops with each
   control point as a numbered cyan cross: check that each sits where you meant, and move a
   point and run again if not. It also holds `sentinel.csv` and `sentinel-sheet.png`, from your
   control alone. `imagery greenness` prints every pass with its ratio (site greenness over the
   control's) and whether it is kept, then the passes it proposes: the clearing (the last pass
   before and the first after) and the regrowth.

3. **Read only the proposed passes**, and no others. `ground`: the last pass before
   `overgrown`, the first after `bare`, each regrowth pass `overgrown`. The sheet
   (`sentinel-sheet.png`, a typical clear pass of each quarter) only has to not contradict that
   in the pass's quarter; where it does, write `cannot-tell` and say why in the note. `work`:
   always `cannot-tell`. `note`: the ratio, as `ratio 0.45 (site 0.19, control 0.42)`. `image`,
   `day` and `link` from the pass's row of `sentinel.csv`.
4. **Only what the photos bear out.** Write the clearing's two passes only where the aerial
   photos on either side bear it out: plants on the last photo before it, and bare ground or
   works on a later one. Otherwise leave both out. Write regrowth passes only after a clearing
   or work seen in the photos; otherwise leave them out. A site cleared before 2017 gets no
   satellite regrowth: the passes propose regrowth only after a clearing they see.

## Your readings file

```json
{
  "control": [{ "lat": 37.7, "lon": -122.4 }],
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
      "note": "Graded across all lots; two loaders and a truck by the east lot."
    }
  ]
}
```

`buildings` is `null` or a list of labels (`["A", "C"]`). `control` only for a large site: your
own points, never copied from anywhere. Write
no `role` or `readBy`: the controller sets them.
