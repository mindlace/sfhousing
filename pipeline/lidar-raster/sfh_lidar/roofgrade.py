"""Grade the near-infrared tree filter on the sample (docs/dev/roof-fits.md, "The tree filter").

  python -m sfh_lidar.roofgrade --candidates <ndjson> --tiles <tx_ty,...> --out <dir>
    --cache <ept dir> --imagery <dir> --nir-config <json> --meshes-raster <ndjson>
    --meshes-nir <ndjson> [--pad 50] [--top-cell 1] [--top-band 1.5] [--veg-frac 0.35]
    [--veg-keep-above 60] [--jobs N] [--size 500] [--ept <url>]

The October branch's checks (pipeline/roofs/city/pilot.py on docs/roof-city-local), on the point
stream's own points and verdicts (`roofpoints.tile_input`, `roofpoints.canopy_drop`):

- wrongly removed: class 1 points the `nir` filter removes that lie within 0.15 m of a fitted roof
  patch whose kept points fit it with RMS at most 0.10 m, of all class 1 points within 0.15 m of
  such a patch, on the `nir` fit.
- canopy left: kept class 1 points inside the footprint more than 1.0 m above the higher of the
  fitted roof and the local smooth roof, under a green pixel; under `none`, `raster` and `nir`,
  each against the same roof (the `nir` fit, else the `raster` fit) and the same local roof.
- the photo's offset: per 500 m tile, the shift of the photo's green pixels against the LiDAR's
  vegetation cells (the raster rule's, `rasterize.raster`) over +-2 m in 0.125 m steps that
  overlaps most, at canopy height, where this filter reads the photo.

Green here is the photo's vegetation pixels (`canopy.vegetation_pixels`, where it covers), never
the filter's closed and dilated mask: a dilated mask overlaps equally well over a plateau of
shifts, and it would count for the filter what the filter itself chose.

The meshes files hold one fitted building a line: { bid, lng_lat: [lng, lat, ...], z_m: [...]
(metres over the building's ground), roof: [vertex indices, three a roof triangle] }, in the
footprint's frame; here each is moved by the candidate's shift onto the LiDAR and raised by its
ground_m. Per tile it writes <out>/<tx>_<ty>.json (whole, under a temporary name first; a
finished tile is skipped, so a rerun resumes), then prints one JSON line of the sums over the
tiles: { photoOffsets: [{ tile, eastM, northM, score }], wronglyRemoved: { onPlane, removed },
canopyLeft: { none | raster | nir: { count, kept } } }.
"""

import argparse
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from pyproj import Transformer

from sfh_lidar import canopy as nir_rule
from sfh_lidar import rasterize, roofpoints
from sfh_lidar.ept import Ept

TO_7131 = Transformer.from_crs('EPSG:4326', 'EPSG:7131', always_xy=True)

PLANE_TOLERANCE_M = 0.15  # a roof point lies this close to its patch
PLANE_RMS_MAX_M = 0.10  # a patch counts when its kept points fit it this well
PLANE_BAND_M = 0.5  # the kept points that measure a patch's fit lie this close to it
CANOPY_ABOVE_M = 1.0  # canopy stands this far over the roof
MIN_VEG_CELLS = 2000  # a tile with fewer LiDAR vegetation cells has no measured offset
VEG_RES_M = 0.25  # the raster rule's cell
SEARCH_M = 2.0  # the photo offset is searched this far on each axis
FILTERS = ('none', 'raster', 'nir')


def roof_patches(triangles):
  """Per roof triangle: its patch, the triangles of one plane (normal to 0.02, offset to 0.05 m)."""
  t = np.asarray(triangles, float).reshape(-1, 3, 3)
  if len(t) == 0:
    return np.zeros(0, np.int64)
  normal = np.cross(t[:, 1] - t[:, 0], t[:, 2] - t[:, 0])
  normal *= np.where(normal[:, 2:] < 0, -1.0, 1.0)
  normal /= np.maximum(np.linalg.norm(normal, axis=1), 1e-12)[:, None]
  offset = (normal * t[:, 0]).sum(axis=1)
  key = np.column_stack([np.round(normal / 0.02), np.round(offset / 0.05)])
  return np.unique(key, axis=0, return_inverse=True)[1].reshape(-1)


def roof_heights(triangles, x, y):
  """(z, patch) per (x, y): the highest roof triangle over it and that triangle's patch; NaN and
  -1 where no roof triangle covers it."""
  t = np.asarray(triangles, float).reshape(-1, 3, 3)
  x, y = np.asarray(x, float), np.asarray(y, float)
  best = np.full(x.size, -np.inf)
  which = np.full(x.size, -1)
  a, b, c = t[:, 0], t[:, 1], t[:, 2]
  det = (b[:, 1] - c[:, 1]) * (a[:, 0] - c[:, 0]) + (c[:, 0] - b[:, 0]) * (a[:, 1] - c[:, 1])
  usable = np.flatnonzero(np.abs(det) > 1e-9)
  step = max(1, 2_000_000 // max(x.size, 1))
  for at in range(0, usable.size, step):
    k = usable[at : at + step]
    ak, bk, ck, d = a[k][:, None], b[k][:, None], c[k][:, None], det[k][:, None]
    dx, dy = x - ck[..., 0], y - ck[..., 1]
    l1 = ((bk[..., 1] - ck[..., 1]) * dx + (ck[..., 0] - bk[..., 0]) * dy) / d
    l2 = ((ck[..., 1] - ak[..., 1]) * dx + (ak[..., 0] - ck[..., 0]) * dy) / d
    l3 = 1.0 - l1 - l2
    z = l1 * ak[..., 2] + l2 * bk[..., 2] + l3 * ck[..., 2]
    z = np.where((l1 >= -1e-9) & (l2 >= -1e-9) & (l3 >= -1e-9), z, -np.inf)
    top = z.argmax(axis=0)
    zt = z[top, np.arange(x.size)]
    better = zt > best
    best[better], which[better] = zt[better], k[top[better]]
  patch = np.full(x.size, -1)
  covered = which >= 0
  patch[covered] = roof_patches(t)[which[covered]]
  best[~covered] = np.nan
  return best, patch


def wrongly_removed(points, removed, mesh_roof):
  """Class 1 points within PLANE_TOLERANCE_M of a fitted roof patch whose kept points (within
  PLANE_BAND_M of it, at least 3) fit it with RMS at most PLANE_RMS_MAX_M (on_plane), and those of
  them `removed` (removed). `mesh_roof` is the roof triangles (n, 3, 3) in the points' frame."""
  roof = points['classification'] == 1
  rejected = np.asarray(removed, bool)[roof]
  zr, patch = roof_heights(mesh_roof, points['x'][roof], points['y'][roof])
  covered = np.isfinite(zr)
  resid = np.where(covered, points['z'][roof] - np.where(covered, zr, 0.0), np.inf)
  good = []
  for pid in np.unique(patch[covered]):
    kept = covered & (patch == pid) & ~rejected & (np.abs(resid) <= PLANE_BAND_M)
    if kept.sum() >= 3 and float(np.sqrt(np.mean(resid[kept] ** 2))) <= PLANE_RMS_MAX_M:
      good.append(pid)
  on = covered & np.isin(patch, good) & (np.abs(resid) <= PLANE_TOLERANCE_M)
  return dict(on_plane=int(on.sum()), removed=int((on & rejected).sum()))


def canopy_left(points_kept, mesh_roof, green, support):
  """Kept class 1 points under the fitted roof more than CANOPY_ABOVE_M above the higher of that
  roof and `support` (the local smooth roof per point, -inf where there is none), where `green`
  (per point) holds (count), of the kept class 1 points under the roof (kept)."""
  roof = points_kept['classification'] == 1
  zr, _ = roof_heights(mesh_roof, points_kept['x'][roof], points_kept['y'][roof])
  inside = np.isfinite(zr)
  surface = np.maximum(np.where(inside, zr, -np.inf), np.asarray(support, float)[roof])
  above = inside & (points_kept['z'][roof] - surface > CANOPY_ABOVE_M)
  return dict(count=int((above & np.asarray(green, bool)[roof]).sum()), kept=int(inside.sum()))


def local_support(points, green, covered, cfg):
  """Per point: the local smooth roof (the canopy rule's support: the median z of the nearest
  smooth, non-green points) where it lies within supportDistanceM, else -inf."""
  out = np.full(len(points), -np.inf)
  if len(points) < 3:
    return out
  xyz = np.column_stack([points['x'], points['y'], points['z']])
  smooth = nir_rule.roughness(xyz, cfg['pcaNeighbours']) < cfg['smoothRoughnessM']
  safe = smooth & ~green & covered
  if safe.sum() < cfg['supportNeighbours']:
    safe = smooth
  if not safe.any():
    return out
  z, distance = nir_rule.smooth_support(xyz, safe, xyz[:, :2], cfg['supportNeighbours'])
  return np.where(distance < cfg['supportDistanceM'], z, -np.inf)


def photo_offset(green, veg, res_m, search_m):
  """(east_m, north_m, score): the shift of `green` against `veg` (two boolean grids of one shape,
  `res_m` cells, rows south to north) within +-search_m on each axis that overlaps most, and the
  share of veg's cells that the shifted green covers there (None, and NaN shifts, when either is
  empty). A tile with fewer than MIN_VEG_CELLS is left out by the caller, never measured."""
  g, v = np.asarray(green, float), np.asarray(veg, float)
  if not g.any() or not v.any():
    return (float('nan'), float('nan'), None)
  s = int(round(search_m / res_m))
  shape = (g.shape[0] + s, g.shape[1] + s)
  corr = np.fft.irfft2(np.fft.rfft2(g, shape) * np.conj(np.fft.rfft2(v, shape)), shape)
  shifts = np.arange(-s, s + 1)
  window = corr[np.ix_(shifts % shape[0], shifts % shape[1])]
  row, col = np.unravel_index(int(np.argmax(window)), window.shape)
  score = float(np.round(window[row, col])) / float(v.sum())
  return (float(shifts[col] * res_m), float(shifts[row] * res_m), round(score, 4))


def offset_summary(vectors):
  """median_m, p90_m and max_m of the vectors' magnitudes, and how many there are (tiles)."""
  m = np.hypot(*np.asarray(vectors, float).reshape(-1, 2).T) if len(vectors) else np.zeros(0)
  if m.size == 0:
    return dict(median_m=None, p90_m=None, max_m=None, tiles=0)
  return dict(
    median_m=float(np.median(m)),
    p90_m=float(np.percentile(m, 90)),
    max_m=float(m.max()),
    tiles=int(m.size),
  )


def load_meshes(path, candidates):
  """bid -> roof triangles (n, 3, 3) on the LiDAR (the candidate's shift and ground_m added)."""
  out = {}
  by_bid = {c['bid']: c for c in candidates}
  with open(path) as f:
    for line in f:
      if not line.strip():
        continue
      m = json.loads(line)
      c = by_bid.get(m['bid'])
      if c is None or not m['roof']:
        continue
      ll = np.asarray(m['lng_lat'], float).reshape(-1, 2)
      x, y = TO_7131.transform(ll[:, 0], ll[:, 1])
      xyz = np.column_stack(
        [
          np.asarray(x) + c['shiftDx'],
          np.asarray(y) + c['shiftDy'],
          np.asarray(m['z_m'], float) + c['groundM'],
        ]
      )
      out[m['bid']] = xyz[np.asarray(m['roof'], np.int64).reshape(-1, 3)]
  return out


def tile_veg(points, window, bounds, veg_frac):
  """The raster rule's vegetation cells (VEG_RES_M) over the tile's bounds, rows south first."""
  gres = 1.0
  n = int(round((window[2] - window[0]) / VEG_RES_M))
  gn = int(round((window[2] - window[0]) / gres))
  grids = rasterize.Grids(window, n, VEG_RES_M, gn, gres, (0, 0))
  grids.add(
    points['x'], points['y'], points['z'], points['classification'], points['return_number'],
    points['number_of_returns'],
  )
  _, _, veg = rasterize.raster(grids, veg_frac)
  c0 = int(round((bounds[0] - window[0]) / VEG_RES_M))
  r0 = int(round((bounds[1] - window[1]) / VEG_RES_M))
  size = int(round((bounds[2] - bounds[0]) / VEG_RES_M))
  return veg[r0 : r0 + size, c0 : c0 + size]


def _photo_green(photo, cfg):
  nir, red, covered = photo
  return nir_rule.vegetation_pixels(nir, red, cfg['ndviThreshold'], cfg['darkMin']) & (covered > 0)


def tile_offset(tile, photo, cfg, size_m, veg_frac):
  """{eastM, northM, score, vegCells} of the photo against the LiDAR over the tile's bounds."""
  veg = tile_veg(tile.points[tile.seen], tile.window, tile.bounds, veg_frac)
  cells = int(veg.sum())
  out = dict(eastM=None, northM=None, score=None, vegCells=cells)
  if photo is None or cells < MIN_VEG_CELLS:
    return out
  res_m = (tile.window[2] - tile.window[0]) / photo[0].shape[1]
  c0 = int(round((tile.bounds[0] - tile.window[0]) / res_m))
  r0 = int(round((tile.bounds[1] - tile.window[1]) / res_m))
  n = int(round(size_m / res_m))
  cut = tuple(p[r0 : r0 + n, c0 : c0 + n] for p in photo)
  up = int(round(VEG_RES_M / res_m))
  veg_fine = np.repeat(np.repeat(veg, up, axis=0), up, axis=1) & (cut[2] > 0)
  east, north, score = photo_offset(_photo_green(cut, cfg), veg_fine, res_m, SEARCH_M)
  if score is not None:
    out.update(eastM=east, northM=north, score=score)
  return out


def grade_tile(args, tx, ty, source=None):
  """Grade one tile into <out>/<tx>_<ty>.json; returns its row (read back when already done)."""
  name = f'{tx}_{ty}'
  final = os.path.join(args.out, f'{name}.json')
  if os.path.exists(final):
    with open(final) as f:
      return json.load(f)
  with open(args.nir_config) as f:
    cfg = json.load(f)
  tile = roofpoints.tile_input(args, tx, ty, source)
  photo = nir_rule.load_photo(args.imagery, tile.window, args.size)
  drops = {
    'none': np.zeros(len(tile.points), bool),
    'raster': roofpoints.canopy_drop(args, 'raster', tile)[0],
    'nir': roofpoints.canopy_drop(args, 'nir', tile, photo)[0],
  }
  meshes = {
    'raster': load_meshes(args.meshes_raster, tile.candidates),
    'nir': load_meshes(args.meshes_nir, tile.candidates),
  }
  points = tile.points
  judged = tile.top_ok & (points['classification'] == 1)
  if photo is not None:
    res_m = (tile.window[2] - tile.window[0]) / photo[0].shape[1]
    at = (tile.window, res_m, points['x'], points['y'])
    green_at = nir_rule._sample(_photo_green(photo, cfg), *at)[0]
    covered_at = nir_rule._sample(photo[2] > 0, *at)[0]
  else:
    green_at = covered_at = np.zeros(len(points), bool)
  index = roofpoints.PointIndex(points['x'], points['y'])
  wrong = dict(onPlane=0, removed=0)
  left = {f: dict(count=0, kept=0) for f in FILTERS}
  graded = 0
  for c in tile.candidates:
    reference = meshes['nir'].get(c['bid'])
    if reference is None:
      reference = meshes['raster'].get(c['bid'])
    if reference is None:
      continue
    polygons = roofpoints._shifted(c['polygons7131'], c['shiftDx'], c['shiftDy'])
    flat = [p for poly in polygons for ring in poly for p in ring]
    xs, ys = [p[0] for p in flat], [p[1] for p in flat]
    near = index.near(min(xs), min(ys), max(xs), max(ys))
    near = near[judged[near]]
    inside = near[roofpoints._in_footprint(points['x'][near], points['y'][near], polygons)]
    if inside.size == 0:
      continue
    graded += 1
    mine = points[inside]
    if c['bid'] in meshes['nir']:
      r = wrongly_removed(mine, drops['nir'][inside], meshes['nir'][c['bid']])
      wrong['onPlane'] += r['on_plane']
      wrong['removed'] += r['removed']
    support = local_support(mine, green_at[inside], covered_at[inside], cfg)
    for f in FILTERS:
      kept = ~drops[f][inside]
      r = canopy_left(mine[kept], reference, green_at[inside][kept], support[kept])
      left[f]['count'] += r['count']
      left[f]['kept'] += r['kept']
  row = dict(
    tile=name,
    photoOffset=tile_offset(tile, photo, cfg, args.size, args.veg_frac),
    buildings=graded,
    wronglyRemoved=wrong,
    canopyLeft=left,
  )
  tmp = os.path.join(args.out, f'.{name}.json.tmp')
  with open(tmp, 'w') as f:
    json.dump(row, f)
  os.replace(tmp, final)
  return row


def sums(rows):
  """The GradeCounts of the tiles' rows: every tile's offset, the counts summed."""
  out = dict(
    photoOffsets=[
      dict(tile=r['tile'], **{k: r['photoOffset'][k] for k in ('eastM', 'northM', 'score')})
      for r in rows
    ],
    wronglyRemoved=dict(onPlane=0, removed=0),
    canopyLeft={f: dict(count=0, kept=0) for f in FILTERS},
  )
  for r in rows:
    for k in ('onPlane', 'removed'):
      out['wronglyRemoved'][k] += r['wronglyRemoved'][k]
    for f in FILTERS:
      for k in ('count', 'kept'):
        out['canopyLeft'][f][k] += r['canopyLeft'][f][k]
  return out


def _work(job):
  args, tx, ty = job
  return grade_tile(args, tx, ty)


def build_parser():
  ap = roofpoints.build_parser()
  ap.prog = 'python -m sfh_lidar.roofgrade'
  ap.description = __doc__.split('\n')[0]
  ap.add_argument('--meshes-raster', required=True, help='NDJSON of the raster fits')
  ap.add_argument('--meshes-nir', required=True, help='NDJSON of the nir fits')
  return ap


def main(argv=None):
  ap = build_parser()
  args = ap.parse_args(argv)
  if not (args.imagery and args.nir_config):
    ap.error('the grade needs --imagery and --nir-config')
  args.size = rasterize._int_or_float(args.size)
  args.pad = rasterize._int_or_float(args.pad)
  os.makedirs(args.out, exist_ok=True)
  total = len(args.tiles)
  rows = []
  if args.jobs <= 1 or total <= 1:
    source = Ept(args.ept, args.cache)
    for i, (tx, ty) in enumerate(args.tiles, 1):
      rows.append(grade_tile(args, tx, ty, source))
      print(f'grade tile {tx}_{ty} ({i}/{total})', flush=True)
  else:
    Ept(args.ept, args.cache)  # fetch ept.json and the root hierarchy once, before the workers
    with ProcessPoolExecutor(args.jobs) as pool:
      jobs = [(args, tx, ty) for tx, ty in args.tiles]
      for i, row in enumerate(pool.map(_work, jobs), 1):
        rows.append(row)
        print(f'grade tile {row["tile"]} ({i}/{total})', flush=True)
  offsets = [r['photoOffset'] for r in rows]
  scored = [(o['eastM'], o['northM']) for o in offsets if o['score'] is not None]
  print(f'grade photo offset {json.dumps(offset_summary(scored))}', flush=True)
  print(json.dumps(sums(rows)), flush=True)
  return 0


if __name__ == '__main__':
  from sfh_lidar import roofgrade as _self

  sys.exit(_self.main())
