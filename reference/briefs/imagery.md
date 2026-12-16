# Brief: read the free images of a site

You are reading aerial photos and satellite passes of one building site in San Francisco and
writing down, for each image, what is on the ground and whether work is under way. Your readings
date when building started and stopped on sites the City's records leave open. They are a record
of what each image shows, nothing more: read every image as if it were the only one you had (one exception, below).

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

1. **Ground, building by building.** Judge each building's ground on its own lots, all of them.
   A lot under two buildings counts for both.
2. **Work, once for the site**, on its works ground (below). Split the buildings on work only
   where one has a structure of its own (then judge its work on its own lots and 20 m round
   them), or where a public street or unworked ground lies between them.
3. **Group the buildings that read the same**, one reading per group, naming its labels; every
   building is named once. If all read the same, one reading with `buildings: null`.

_Example (made-up labels and lots). P stands on lots 1 and 2, Q on lot 2, R on lot 3. Lot 1 is
20 by 30 m of grass, lot 2 is 40 by 30 m graded with a loader on it, lot 3 is 20 by 30 m graded
and joins lot 2. P has 600 m² of grass in 1,800 m², a third, so `bare`; Q and R are `bare`. Work
is `seen` for the one works ground. One reading: `bare`, `seen`, `buildings: null`._

### On the ground (`ground`)

Within what one reading covers: any structure decides; else what covers most of the lots' ground.
Where several stand, an unfinished one decides; else the kind, old or finished, that covers more.

- `old-building`: a building that stood before the project, or the building the permit alters.
  _An old roof with its own yard and trees; a demolition with some
  roof or a storey still up._ Once neither stands, rubble and wall stubs are ground, not a building.
- `overgrown`: plants cover more than half of the lots' ground. _Grass, scrub or weeds over most
  of the lot, even with old pads or graded terraces showing through._ Dry, dead or mown grass is
  plants, and so are mown or raked rows of dry grass.
- `bare`: plants cover half of the lots' ground or less, and nothing stands. _Graded earth, cut
  terraces, tracks, gravel, an open hole with nothing built in it._
- `structure-unfinished`: something built that is not finished, above ground or below.
  _Scaffolding, a frame, decks or cores with no roof, a roofed shell with staging or open sides;
  a pit braced or shored with steel or timber, poured footings, a foundation or a new slab._
- `finished-building`: a building with a roof and no works around it. _A roof with paving,
  planting or parked cars around it, and no staging, piles or machines._ A flat
  surface level with the street, casting no shadow, is not a roof: it is paving or a new slab.
- `cannot-tell`: shadow, blur, haze, trees or a crop edge hide the lots' ground. _A lot under a
  tree canopy or in deep shadow._

A paved parking lot with no building is `bare`, and the cars parked in it are ignored, however
many. A tall building beside a lot can lean over it in a photo, its side wall showing: that roof
is not on the lot. Read the ground you can see, and `cannot-tell` when most of it is hidden. A photo
can also sit a few metres off the outline: match the lot to the neighbouring roofs and streets.

One thing is settled last, with all of a site's photos side by side: which standing buildings are
old and which are new. A roof that stands in the first photo, or that is later cleared away for the
works, is `old-building` in every photo it stands in; one that comes between two photos and stays
is `finished-building`. A shed, kiosk or canopy counts as a building. Change nothing else by it.

Where plant cover is near half, write the closer value and `near half` in the note.

### Work under way (`work`)

Look at the works ground: the lots and the graded or fenced ground that joins them.
Ground beside the lots counts only where the lots themselves are graded or dug and the two run
together as one. Where most of the lots is paved, built on or grown over, graded ground beside
them is a neighbour's works, even where it crosses a strip at the lots' edge: leave it out, and
say so in the note. Streets inside an outline are not the lots' ground.

- `seen`: a machine, a truck or a crane on it. _An excavator, a loader, a drill rig, a concrete
  truck or pump, a dump truck._ A truck is clearly larger than a van; a pickup is a car. A crane
  alone counts; then write `crane, no other activity` in the note.
- `cannot-tell`: no machine, truck or crane, but three or more cars or vans, or an object as
  large as a truck (6 m) that you cannot name; or materials, heaps or site cabins, with no
  plants come up, on graded ground, on or beside an unfinished structure, or on paving with no
  building in use; or shadow, trees, haze or a crop edge hiding ground that could
  hold a machine.
- `not-seen`: none of the above. These are ignored: one or two cars or vans; anything smaller
  than a truck that you cannot name; cars on a public street or parked in a paved
  parking lot; cars and trucks parked at a building
  in use or in its yard, and a machine standing on its paved yard where nothing is dug or built; a fence, a faint old track, and a flat or grown-over rubble patch. Where
  plants have come up on the graded ground or a deck, materials, heaps, cabins and an object you
  cannot name are ignored too, whatever their size.

`seen` wins over `cannot-tell` when both are there.

## Aerial photos (NAIP)

Read these first. One reading per image (or one per building group, as above), in day order,
`cannot-tell` included: every image in `items.json` gets one. Write them into your readings file
before you start on the satellite passes.

## Satellite passes (Sentinel-2), large sites only

A large site (`"large": true`) also has 10 m satellite passes from 2017. A pass sees the ground's
greenness, never work: it narrows the day a site was cleared, between your own last aerial photo
with plants and the next with bare ground or work seen, of 2018 or later.

Where your aerial readings hold no such pair, or the site has no open ground near it, skip this
whole part: no `control`, no fetch.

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
   control alone. `imagery greenness` prints every pass, then the bracket it took from your
   aerial readings, each control point's clearing, and the clearing it proposes: the last pass
   before and the first after. With no bracket, or a point that finds none, it proposes nothing.

3. **Write the two proposed passes**, and no others: the last before `overgrown`, the first
   after `bare`. The sheet (`sentinel-sheet.png`, a typical clear pass of each quarter) only has
   to not contradict that in the pass's quarter; where it does, write `cannot-tell` and say why
   in the note. `work`: always `cannot-tell`. `note`: each control point's ratio, as
   `point 1 ratio 0.89, point 2 ratio 0.80`. `image`, `day` and `link` from the pass's row of
   `sentinel.csv`; `source` is `sentinel-2`. Write both passes or neither; when nothing is proposed, write no satellite
   reading.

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
own points, never copied from anywhere. Write no `role` or `readBy`: the controller sets them.
