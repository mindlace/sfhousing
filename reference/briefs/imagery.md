# Brief: read the free images of a site

You are reading aerial photos and satellite passes of one building site in San Francisco and
writing down, for each image, what is on the ground and whether work is under way. Your readings
date when building started and stopped on sites the City's records leave open. They are a record
of what each image shows, nothing more: read every image as if it were the only one you had.

## Rules

- Work in the repository you were started in. Change one file only: the site's file,
  `reference/hand/imagery/<site>.json` (the second reader:
  `reference/known/imagery-second/<site>.json`, a copy of the site file with its readings
  emptied). Do not commit.
- Never open another site's file, or anything under `reference/known/` (but your own file, if
  you are the second reader). Never open the history or the evidence: nothing under
  `reference/data/`, and no `history`, `claims` or `show` command. Their days would colour your
  dating.
- Name no person in a note. Notes are at most 200 characters.
- Images are never committed and never leave the cache folder. Keep the link, never the picture.

## Fetching the images

`<cache>` is `~/.cache/sfhousing/imagery` (or `$SFH_CACHE_DIR/imagery`).

```sh
PATH="$HOME/.nvm/versions/node/v24.2.0/bin:$PATH" npx tsx reference/cli.ts \
  imagery prepare --site <site> --cache-only
uv run --no-project --with rasterio --with pillow --with numpy python -I \
  reference/imagery/fetch.py <cache>/sites/<site>.json <cache>
```

This writes `<cache>/<site>/naip-<day>.png`, one per NAIP aerial photo (2012 to 2024, May to
August, every two years: 1 m a pixel to 2014, 60 cm from 2016), and `items.json`, which gives each
file's image id, day and link. Each crop is 1,000 px wide and shows every lot's outline in
yellow with its id just outside it, the source, day and image id at the top left and a 20 m bar
at the bottom left. Beside each is the same crop with nothing drawn on it,
`naip-<day>-plain.png`: look at both, the plain one to see the ground under the lines and
labels. A wide site is cut into several crops of one image (`naip-<day>-1.png`, `-2`, ..., each
with its `-plain` copy): they are one image, read together. A file already in the cache is not
fetched again.

## What to look at

Look at every lot of the site, not only the middle: the outlines show them all. Judge each image
on its own. Never write what you expect the next image to show, or what the last one showed.
`cannot-tell` is a good answer where shadow, blur, haze or trees hide the ground: say it rather
than guess.

### On the ground (`ground`)

From above, on 60 cm photos (1 m photos, before 2016, show only the larger of these):

- `old-building`: a building that stood before the project, or the building the permit alters: an
  old roof, often weathered, with its own yard, parking and trees. A demolition half done is
  still `old-building`.
- `overgrown`: overgrown or untouched: grass, scrub or trees across the lot, old paving with weeds
  through it, slabs or foundations of a long-gone building under growth. No fresh tracks.
- `bare`: cleared and graded: even brown or grey earth, fresh cut slopes or terraces, tracks of
  machines, gravel, an excavated hole or poured footings with nothing standing up.
- `structure-unfinished`: something standing that is not finished: scaffolding, a timber or steel
  frame, concrete decks or cores with no roof, a roofed shell with staging, wrap or open sides
  around it, a crane beside it.
- `finished-building`: a building with a roof and no works around it: no staging, no material
  piles, no machines; paving, planting or parked cars around it. A roofed shell with staging
  around it is `structure-unfinished`.
- `cannot-tell`: shadow, blur, haze, trees or a crop edge hide the lot.

### Work under way (`work`)

- `seen`: work is going on in this image: a crane, an excavator, a loader, a drill rig, a concrete
  truck or pump, trucks or vans on the bare site among the works, stacked materials (timber,
  rebar, pipe, pallets), fresh spoil heaps, site cabins with workers' cars beside them. One parked
  car on a street or a lot is not work. A fence alone is not work.
- `not-seen`: the ground is clear to see and nothing of the above is on it.
- `cannot-tell`: the ground is hidden, or the image is too coarse to say (1 m photos often are,
  for anything smaller than a truck).

## Buildings

`buildings` is `null` when the reading is about the whole site. Name buildings (permit numbers from
the site file's `buildings`) only where the image tells them apart: separate footprints on
separate lots, one framed and one bare. Then write one reading for each building or group of
buildings the image tells apart, each naming different buildings; no building is named by two
readings of one image, and never a whole-site reading beside named readings of the same image.
Name them all, or read the whole site once. Name the same buildings the same way from image to
image. On a site with one building, or with no building in its file, always `null`.

Which permit stands where is in `<cache>/sites/<site>.json`, under `buildings`: each permit
number with the site's lots it stands on and its address. Several permits may share a lot; where
the image does not tell them apart there, read them together or read the whole site.

## Aerial photos (NAIP)

One reading per image (or one per building group, as above), in day order. Every image in
`items.json` gets a reading, `cannot-tell` included: `imagery check` names any that has none, and a
site needs at least two.

```json
{
  "source": "naip",
  "image": "<image from items.json>",
  "day": "<day from items.json>",
  "link": "<link from items.json>",
  "ground": "bare",
  "work": "seen",
  "buildings": null,
  "readBy": "model",
  "role": "first",
  "read": "<today>",
  "note": "Graded across all lots; two loaders and a truck by 4591D144."
}
```

`role` is `first`, or `second` for the second reader. `read` is the day you read it.

## Satellite passes (Sentinel-2), large sites only

A large site (`"large": true` in `<cache>/sites/<site>.json`, at least 2,000 m² of lots) also has
10 m satellite passes from 2017, every few days without cloud. A pass sees the ground's greenness,
never work: it narrows the day a site was cleared, or shows it grown back.

1. **Control ground.** On the aerial photos, pick two or three points of undisturbed ground beside
   the site: the same kind of cover as the site had before work (grass or scrub), at least 20 m
   from every lot, from roads, roofs and tree canopy, and untouched in every photo since 2016. A
   crop covers the site's `bbox` (west, south, east, north) in that file, so a point at
   pixel (x, y) of a single crop of width W and height H is at longitude
   `west + x / W × (east − west)` and latitude `north − y / H × (north − south)`. Write them
   in the site file's `control`, `[{ "lat": …, "lon": … }]`.
2. **Fetch the passes**, then judge them:

   ```sh
   uv run --no-project --with rasterio --with pillow --with numpy python -I \
     reference/imagery/fetch.py <cache>/sites/<site>.json <cache> --sentinel \
     --site-file reference/hand/imagery/<site>.json
   PATH="$HOME/.nvm/versions/node/v24.2.0/bin:$PATH" npx tsx reference/cli.ts \
     imagery greenness <site>
   ```

   The crops are drawn again with each control point as a cyan cross: check that each sits where
   you meant. `sentinel.csv` holds one pass a day; `sentinel-sheet.png` shows a typical clear pass
   of each quarter. `imagery greenness` prints every pass with its ratio (site greenness over the
   control's) and whether it is kept: a pass with greenness outside -1 to 1 (an error of the
   scene), cloud or shadow over 5% of the site, control ground unlike the passes within 20 days,
   or a ratio no real ground gives is dropped. Read only kept passes.

3. **Read only at changes**, from the ratio series and the sheet together: the last kept pass
   before a change and the first kept pass after it (overgrown to bare: the clearing), and passes
   that show cleared ground grown back over a season against the control (regrowth). Not every
   pass.

   - `ground`: `overgrown` when the lots are as green against the control as before the clearing,
     in the same season; `bare` when they are clearly less green than that; `cannot-tell`
     otherwise. A satellite pass never reads a structure.
   - `work`: always `cannot-tell`. A pass never says work is seen, and only regrowth makes a pass
     idle.
   - `note`: the ratio, as `ratio 0.45 (site 0.19, control 0.42)`.
   - `image`, `day` and `link` from the pass's row of `sentinel.csv`.

## Check

```sh
PATH="$HOME/.nvm/versions/node/v24.2.0/bin:$PATH" npx tsx reference/cli.ts imagery check
```

(the second reader adds `--dir reference/known/imagery-second`). It names each file the schema
refuses, each aerial photo with no reading, each link that does not fit its source, each `read`
before its image, each building read twice in one image and each satellite reading on a site that
is not large or has no control. Fix each and run it again until it prints no problem.
