"""Stream the LiDAR points around the buildings chosen for a roof fit into one LAZ per tile.

  python -m sfh_lidar.roofpoints --candidates <ndjson> --tiles <tx_ty,...> --out <dir>
    --cache <ept dir> [--pad 50] [--top-cell 1] [--top-band 1.5] [--veg-frac 0.35]
    [--veg-keep-above 60] [--canopy raster|nir|none] [--imagery <dir>] [--nir-config <json>]
    [--jobs N] [--size 500] [--ept <url>]

Candidates are the NDJSON of pipeline/lib/roofs/candidates.ts (one building a line: bid, tx, ty,
shiftDx, shiftDy, groundM, polygons7131 ...). For each tile (tx, ty), over the tile plus `pad`
on every side (EPSG:7131 metres, x in [tx*size - pad, (tx+1)*size + pad) and likewise y), it
writes <out>/<tx>_<ty>/:

- points.laz: the points of the EPT nodes that intersect the window, transformed EPSG:3857 ->
  EPSG:7131 as `rasterize` does, noise classes 7 and 18 dropped. Only classes 1 and 2 are
  written, never another. Class 2 (ground) is kept whole; class 1 passes the top filter (a point
  below its cell's highest by more than the band is a facade or a wall: dropped) and then the
  canopy filter (`--canopy`): `raster` is today's vegetation rule (`rasterize.veg_mask`, kept at
  keep-above metres and over; class 3-5 points mark canopy cells but are never written), `nir`
  is the near-infrared rule of `sfh_lidar.canopy` (needs --imagery, the sfir planes, and
  --nir-config; run per candidate over the points in its footprint and 1 m around it), `none`
  keeps everything. Scale 0.001 m.
- footprints.geojson: the tile's candidates, each moved by +shift, with bid and ground_m.
- stats.ndjson: per candidate bid, points (kept points inside the moved footprint), top_dropped,
  canopy_dropped (points inside it the filters removed), green_share (with `nir`: the share of
  the footprint's photo pixels in the green mask, else null) and window_ok (the footprint lies
  inside the padded window).

The tile directory is built under a temporary name and renamed when whole; a finished tile is
skipped, so a rerun resumes.
"""

import argparse
import json
import os
import shutil
import sys
from concurrent.futures import ProcessPoolExecutor

import laspy
import numpy as np

from sfh_lidar import canopy as nir_rule
from sfh_lidar import rasterize
from sfh_lidar.ept import Ept

NOISE = rasterize.NOISE
GROUND = 2
INDEX_CELL_M = 10.0  # the cell size of the point index that counts points per footprint


def top_filter(x, y, z, cls, cell_m, band_m):
  """Keep a point of class != 2 only within band_m of the highest class != 2 point in its
  cell_m square (a roof is its cell's top; a facade under it is lower); class 2 is always kept."""
  keep = np.ones(len(x), bool)
  idx = np.flatnonzero(cls != GROUND)
  if idx.size == 0:
    return keep
  cx = np.floor(np.asarray(x)[idx] / cell_m).astype(np.int64)
  cy = np.floor(np.asarray(y)[idx] / cell_m).astype(np.int64)
  key = (cx - cx.min()) * (int(cy.max() - cy.min()) + 1) + (cy - cy.min())
  order = np.argsort(key, kind='stable')
  sorted_key = key[order]
  starts = np.flatnonzero(np.r_[True, sorted_key[1:] != sorted_key[:-1]])
  zs = np.asarray(z)[idx][order]
  top = np.maximum.reduceat(zs, starts)
  top_of = np.repeat(top, np.diff(np.r_[starts, zs.size]))
  keep_sorted = zs >= top_of - band_m
  keep[idx[order]] = keep_sorted
  return keep


def raster_canopy(points, veg_frac, keep_above_m):
  """Per point: True where the rasterizer's vegetation rule marks its 0.25 m cell as canopy and
  the cell is lower than keep_above_m above ground, and every class 3-5 point. Class 2 is never
  canopy otherwise. `points` is a
  structured array with x, y, z, classification, return_number, number_of_returns (EPSG:7131)."""
  n_points = len(points)
  if n_points == 0:
    return np.zeros(0, bool)
  res, gres = 0.25, 1.0
  x0, y0 = np.floor(points['x'].min()), np.floor(points['y'].min())
  gn = int(np.floor(max(points['x'].max() - x0, points['y'].max() - y0) / gres)) + 1
  n = gn * int(round(gres / res))
  grids = rasterize.Grids((x0, y0, x0 + gn * gres, y0 + gn * gres), n, res, gn, gres, (0, 0))
  grids.add(
    points['x'],
    points['y'],
    points['z'],
    points['classification'],
    points['return_number'],
    points['number_of_returns'],
  )
  hag, _, veg = rasterize.raster(grids, veg_frac)
  col = np.clip(((points['x'] - x0) / res).astype(np.int64), 0, n - 1)
  row = np.clip(((points['y'] - y0) / res).astype(np.int64), 0, n - 1)
  cell_hag = hag[row, col]
  with np.errstate(invalid='ignore'):
    low = ~(cell_hag >= keep_above_m)
  cls = points['classification']
  # The opening rounds a block's corners off the cell mask; a classed point is vegetation anyway.
  return (veg[row, col] & low & (cls != GROUND)) | np.isin(cls, rasterize.VEG_CLASSES)


def _shifted(polygons, dx, dy):
  return [[[[x + dx, y + dy] for x, y in ring] for ring in poly] for poly in polygons]


def footprints_geojson(candidates, path):
  """A FeatureCollection of the candidates' footprints moved by +shift (bid, ground_m)."""
  features = [
    {
      'type': 'Feature',
      'properties': {'bid': c['bid'], 'ground_m': c['groundM']},
      'geometry': {
        'type': 'MultiPolygon',
        'coordinates': _shifted(c['polygons7131'], c['shiftDx'], c['shiftDy']),
      },
    }
    for c in candidates
  ]
  with open(path, 'w') as f:
    json.dump({'type': 'FeatureCollection', 'features': features}, f)


def window_ok(polygons, tile_bounds, pad_m):
  """True when every vertex of the footprint lies inside the tile bounds grown by pad_m."""
  x0, y0, x1, y1 = tile_bounds
  for poly in polygons:
    for ring in poly:
      for x, y in ring:
        if not (x0 - pad_m <= x <= x1 + pad_m and y0 - pad_m <= y <= y1 + pad_m):
          return False
  return True


def _in_ring(px, py, ring):
  """Even-odd point-in-ring over arrays of points."""
  inside = np.zeros(px.size, bool)
  for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1]):
    if ay == by:
      continue
    crosses = (ay > py) != (by > py)
    with np.errstate(divide='ignore', invalid='ignore'):
      at = ax + (py - ay) * (bx - ax) / (by - ay)
    inside ^= crosses & (px < at)
  return inside


def _in_footprint(px, py, polygons):
  inside = np.zeros(px.size, bool)
  for poly in polygons:
    here = _in_ring(px, py, [tuple(p) for p in poly[0]])
    for hole in poly[1:]:
      here &= ~_in_ring(px, py, [tuple(p) for p in hole])
    inside |= here
  return inside


class PointIndex:
  """Points by INDEX_CELL_M cell, to gather those near a footprint without a full scan."""

  def __init__(self, x, y):
    self.cx = np.floor(x / INDEX_CELL_M).astype(np.int64)
    self.cy = np.floor(y / INDEX_CELL_M).astype(np.int64)
    self.span = int(self.cy.max() - self.cy.min()) + 3 if x.size else 3
    self.base = (int(self.cx.min()) - 1, int(self.cy.min()) - 1) if x.size else (0, 0)
    key = (self.cx - self.base[0]) * self.span + (self.cy - self.base[1])
    self.order = np.argsort(key, kind='stable')
    self.keys = key[self.order]

  def near(self, x0, y0, x1, y1):
    out = []
    for cx in range(int(np.floor(x0 / INDEX_CELL_M)), int(np.floor(x1 / INDEX_CELL_M)) + 1):
      lo = (cx - self.base[0]) * self.span + (int(np.floor(y0 / INDEX_CELL_M)) - self.base[1])
      hi = (cx - self.base[0]) * self.span + (int(np.floor(y1 / INDEX_CELL_M)) - self.base[1])
      a, b = np.searchsorted(self.keys, [lo, hi + 1])
      out.append(self.order[a:b])
    return np.concatenate(out) if out else np.zeros(0, np.int64)


def footprint_stats(points, keep, top_ok, candidates, tile_bounds, pad_m, green_share=None):
  """One stats row per candidate: kept points inside its moved footprint and what the filters
  took from there. green_share maps a bid to its footprint's green share (None: no photo)."""
  green_share = green_share or {}
  index = PointIndex(points['x'], points['y'])
  rows = []
  for c in candidates:
    polygons = _shifted(c['polygons7131'], c['shiftDx'], c['shiftDy'])
    flat = [p for poly in polygons for ring in poly for p in ring]
    xs, ys = [p[0] for p in flat], [p[1] for p in flat]
    near = index.near(min(xs), min(ys), max(xs), max(ys))
    near = near[points['classification'][near] == 1]
    inside = near[_in_footprint(points['x'][near], points['y'][near], polygons)]
    rows.append(
      {
        'bid': c['bid'],
        'points': int(keep[inside].sum()),
        'top_dropped': int((~top_ok[inside]).sum()),
        'canopy_dropped': int((top_ok[inside] & ~keep[inside]).sum()),
        'green_share': green_share.get(c['bid']),
        'window_ok': bool(window_ok(polygons, tile_bounds, pad_m)),
      }
    )
  return rows


NIR_MARGIN_M = 1.0  # the points around a footprint the near-infrared rule sees
CROP_MARGIN_M = 3.0  # photo kept around them: the mask's closing and dilation reach 1 m


def _near_footprint(px, py, polygons, margin_m):
  """True for points inside the footprint or within margin_m of one of its edges."""
  near = _in_footprint(px, py, polygons)
  for poly in polygons:
    for ring in poly:
      for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1]):
        dx, dy = bx - ax, by - ay
        length2 = dx * dx + dy * dy
        t = np.clip(((px - ax) * dx + (py - ay) * dy) / length2, 0, 1) if length2 else 0.0
        near |= np.hypot(px - (ax + t * dx), py - (ay + t * dy)) <= margin_m
  return near


def _crop_photo(photo, window, res_m, x0, y0, x1, y1):
  """The photo cut to the pixels meeting the box (and its window)."""
  c0 = max(int(np.floor((x0 - window[0]) / res_m)), 0)
  c1 = min(int(np.ceil((x1 - window[0]) / res_m)), photo[0].shape[1])
  r0 = max(int(np.floor((y0 - window[1]) / res_m)), 0)
  r1 = min(int(np.ceil((y1 - window[1]) / res_m)), photo[0].shape[0])
  sub = tuple(plane[r0:r1, c0:c1] for plane in photo)
  origin = (window[0] + c0 * res_m, window[1] + r0 * res_m)
  return sub, (*origin, window[0] + c1 * res_m, window[1] + r1 * res_m)


def nir_canopy(points, args, ctx):
  """Per point: the near-infrared rule's verdict, candidate by candidate. A candidate sees its
  class 1 points inside its moved footprint and 1 m around, the margin as context only: a point
  takes its verdict from the candidates whose footprint contains it (dropped when any of them
  drops it, so in overlapping footprints one drop is enough); a point in no footprint is dropped
  when any candidate's margin pass drops it. No photo, no canopy. Fills
  ctx.green_share (bid -> the green mask's share of the footprint's pixels)."""
  drop = np.zeros(len(points), bool)
  if ctx.photo is None or not len(points):
    return drop
  owned = np.zeros(len(points), bool)
  owned_drop = np.zeros(len(points), bool)
  margin_drop = np.zeros(len(points), bool)
  with open(args.nir_config) as f:
    cfg = json.load(f)
  res_m = (ctx.window[2] - ctx.window[0]) / ctx.photo[0].shape[1]
  index = PointIndex(points['x'], points['y'])
  for c in ctx.candidates:
    polygons = _shifted(c['polygons7131'], c['shiftDx'], c['shiftDy'])
    flat = [p for poly in polygons for ring in poly for p in ring]
    x0, y0 = min(p[0] for p in flat), min(p[1] for p in flat)
    x1, y1 = max(p[0] for p in flat), max(p[1] for p in flat)
    m = CROP_MARGIN_M
    sub, sub_window = _crop_photo(ctx.photo, ctx.window, res_m, x0 - m, y0 - m, x1 + m, y1 + m)
    if sub[0].size == 0:
      continue
    near = index.near(x0 - NIR_MARGIN_M, y0 - NIR_MARGIN_M, x1 + NIR_MARGIN_M, y1 + NIR_MARGIN_M)
    near = near[points['classification'][near] == 1]
    near = near[_near_footprint(points['x'][near], points['y'][near], polygons, NIR_MARGIN_M)]
    if near.size:
      xyz = np.column_stack([points[k][near] for k in ('x', 'y', 'z')])
      cls = points['classification'][near]
      verdict = nir_rule.canopy_points(xyz, cls, sub, sub_window, cfg)
      inside = _in_footprint(points['x'][near], points['y'][near], polygons)
      owned[near[inside]] = True
      owned_drop[near[inside]] |= verdict[inside]
      margin_drop[near] |= verdict
    ctx.green_share[c['bid']] = _green_share(sub, sub_window, polygons, cfg, (x0, y0, x1, y1))
  return np.where(owned, owned_drop, margin_drop)


def _green_share(photo, window, polygons, cfg, box):
  """The green mask's share of the photo pixels whose centres lie in the footprint (None: none)."""
  nir, red, covered = photo
  res_m = (window[2] - window[0]) / nir.shape[1]
  green = nir_rule.green_mask(nir, red, covered, res_m, cfg)
  cols = window[0] + (np.arange(nir.shape[1]) + 0.5) * res_m
  rows = window[1] + (np.arange(nir.shape[0]) + 0.5) * res_m
  gx, gy = np.meshgrid(cols, rows)
  inside = _in_footprint(gx.ravel(), gy.ravel(), polygons).reshape(gx.shape)
  return float(green[inside].mean()) if inside.any() else None


CANOPY = {
  'raster': lambda points, args, ctx: raster_canopy(points, args.veg_frac, args.veg_keep_above),
  'nir': nir_canopy,
  'none': lambda points, args, ctx: np.zeros(len(points), bool),
}

POINT_DTYPE = np.dtype(
  [
    ('x', 'f8'),
    ('y', 'f8'),
    ('z', 'f8'),
    ('classification', 'u1'),
    ('return_number', 'u1'),
    ('number_of_returns', 'u1'),
  ]
)


def read_points(source, bounds):
  """Points of the EPT nodes over bounds (EPSG:7131), noise dropped, as a POINT_DTYPE array."""
  bb = rasterize._bbox_3857(bounds)
  keys = [k for k, _ in source.nodes_for(bb)]
  x0, y0, x1, y1 = bounds
  parts = []
  for key in keys:
    las = laspy.read(source.node_path(key))
    x, y = np.asarray(las.x), np.asarray(las.y)
    m = (x >= bb[0]) & (x <= bb[2]) & (y >= bb[1]) & (y <= bb[3])
    m &= ~np.isin(np.asarray(las.classification), NOISE)
    if not m.any():
      continue
    X, Y = rasterize.TO_7131.transform(x[m], y[m])
    k = (X >= x0) & (X < x1) & (Y >= y0) & (Y < y1)
    part = np.zeros(int(k.sum()), POINT_DTYPE)
    part['x'], part['y'], part['z'] = X[k], Y[k], np.asarray(las.z)[m][k]
    part['classification'] = np.asarray(las.classification)[m][k]
    part['return_number'] = np.asarray(las.return_number)[m][k]
    part['number_of_returns'] = np.asarray(las.number_of_returns)[m][k]
    parts.append(part)
  return np.concatenate(parts) if parts else np.zeros(0, POINT_DTYPE)


def write_laz(path, points):
  header = laspy.LasHeader(point_format=6, version='1.4')
  header.scales = [0.001, 0.001, 0.001]
  header.offsets = (
    [np.floor(points['x'].min()), np.floor(points['y'].min()), np.floor(points['z'].min())]
    if len(points)
    else [0.0, 0.0, 0.0]
  )
  las = laspy.LasData(header)
  las.x, las.y, las.z = points['x'], points['y'], points['z']
  las.classification = points['classification']
  las.return_number = points['return_number']
  las.number_of_returns = points['number_of_returns']
  las.write(str(path))


def _candidates(path):
  with open(path) as f:
    return [json.loads(line) for line in f if line.strip()]


def tile_bounds(args, tx, ty):
  return (tx * args.size, ty * args.size, (tx + 1) * args.size, (ty + 1) * args.size)


def roofpoints_tile(args, tx, ty, source=None):
  """Write one tile's directory; returns the number of points in points.laz (0 if skipped)."""
  name = f'{tx}_{ty}'
  final = os.path.join(args.out, name)
  if os.path.exists(os.path.join(final, 'stats.ndjson')):
    return 0
  mine = [c for c in _candidates(args.candidates) if (c['tx'], c['ty']) == (tx, ty)]
  source = source or Ept(args.ept, args.cache)
  bounds = tile_bounds(args, tx, ty)
  window = (bounds[0] - args.pad, bounds[1] - args.pad, bounds[2] + args.pad, bounds[3] + args.pad)
  points = read_points(source, window)
  top_ok = top_filter(
    points['x'], points['y'], points['z'], points['classification'], args.top_cell, args.top_band
  )
  # Only class 1 and 2 are written. The filters see classes 3-5 too, so they mark canopy cells.
  cls = points['classification']
  top_ok = top_ok & np.isin(cls, (1, GROUND))
  seen = top_ok | np.isin(cls, rasterize.VEG_CLASSES)
  ctx = argparse.Namespace(window=window, candidates=mine, green_share={}, photo=None)
  if args.canopy == 'nir':
    ctx.photo = nir_rule.load_photo(args.imagery, window, args.size)
  canopy = CANOPY[args.canopy](points[seen], args, ctx)
  keep = top_ok.copy()
  keep[np.flatnonzero(seen)[canopy]] = False
  tmp = os.path.join(args.out, f'.{name}.tmp')
  shutil.rmtree(tmp, ignore_errors=True)
  os.makedirs(tmp)
  write_laz(os.path.join(tmp, 'points.laz'), points[keep])
  footprints_geojson(mine, os.path.join(tmp, 'footprints.geojson'))
  rows = footprint_stats(points, keep, top_ok, mine, bounds, args.pad, ctx.green_share)
  with open(os.path.join(tmp, 'stats.ndjson'), 'w') as f:
    for r in rows:
      f.write(json.dumps(r) + '\n')
  shutil.rmtree(final, ignore_errors=True)
  os.replace(tmp, final)
  return int(keep.sum())


def _work(job):
  args, tx, ty = job
  return tx, ty, roofpoints_tile(args, tx, ty)


def build_parser():
  ap = argparse.ArgumentParser(
    prog='python -m sfh_lidar.roofpoints', description=__doc__.split('\n')[0]
  )
  ap.add_argument('--candidates', required=True, help='NDJSON of the roof-fit candidates')
  ap.add_argument('--tiles', required=True, type=rasterize.parse_tiles, help='tx_ty,tx_ty,...')
  ap.add_argument('--out', required=True)
  ap.add_argument('--cache', required=True, help='EPT metadata, hierarchy and node cache')
  ap.add_argument('--ept', default=rasterize.EPT_URL)
  ap.add_argument('--size', type=float, default=500)
  ap.add_argument('--pad', type=float, default=50)
  ap.add_argument('--top-cell', type=float, default=1)
  ap.add_argument('--top-band', type=float, default=1.5)
  ap.add_argument('--veg-frac', type=float, default=0.35)
  ap.add_argument('--veg-keep-above', type=float, default=60)
  ap.add_argument('--canopy', choices=['raster', 'nir', 'none'], default='raster')
  ap.add_argument('--imagery', help='near-infrared imagery folder (--canopy nir)')
  ap.add_argument('--nir-config', help='JSON of the near-infrared rule (--canopy nir)')
  ap.add_argument('--jobs', type=int, default=1, help='tiles in parallel (processes)')
  return ap


def main(argv=None):
  ap = build_parser()
  args = ap.parse_args(argv)
  if args.canopy == 'nir' and not (args.imagery and args.nir_config):
    ap.error('--canopy nir needs --imagery and --nir-config')
  args.size = rasterize._int_or_float(args.size)
  args.pad = rasterize._int_or_float(args.pad)
  os.makedirs(args.out, exist_ok=True)
  total = len(args.tiles)
  if args.jobs <= 1 or total <= 1:
    source = Ept(args.ept, args.cache)
    done = ((tx, ty, roofpoints_tile(args, tx, ty, source)) for tx, ty in args.tiles)
    for i, (tx, ty, n) in enumerate(done, 1):
      print(f'tile {tx}_{ty} points {n} ({i}/{total})', flush=True)
  else:
    Ept(args.ept, args.cache)  # fetch ept.json and the root hierarchy once, before the workers
    with ProcessPoolExecutor(args.jobs) as pool:
      jobs = [(args, tx, ty) for tx, ty in args.tiles]
      for i, (tx, ty, n) in enumerate(pool.map(_work, jobs), 1):
        print(f'tile {tx}_{ty} points {n} ({i}/{total})', flush=True)
  return 0


if __name__ == '__main__':
  from sfh_lidar import roofpoints as _self

  sys.exit(_self.main())
