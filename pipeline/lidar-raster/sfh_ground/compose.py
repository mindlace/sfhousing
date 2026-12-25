"""Composes the ground grid of the map area, and the coarse one of the ground past it.

  python -m sfh_ground.compose --request request.json [--las file ...]

request.json:
  grid       {x0, y0, width, height} in z15 pixels
  tiles      [{tx, ty, path}], the city's sfhl/1 tiles
  usgs       path of the USGS GeoTIFF
  masks      path of the MaskTile list (pipeline/lib/ground/masks.ts)
  far        {x0, y0, width, height} in pixels of its `zoom`, and its own `masks`, the MaskTile list
             of zoom `maskZoom`
  ept        {url, cache}, the point cloud; --las files (EPSG:3857) stand in for it in tests
  jobs, out  processes, and the folder to write to
  abutmentM, shadowM, rimCells, lowShare, scanDepth, surveyGapM, blendM, seaM, lakeRimShare

Writes grid.i16 and far.i16 (decimetres, little endian, row 0 = north), refills.json (one record a
deck as refill gives it, its place as `lngLat`, the largest change first) and stats.json. The same
request gives the same bytes for any `jobs`.
"""

import argparse
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor
from functools import partial

import numpy as np
from pyproj import Transformer

from sfh_ground.points import TILE_M, deck_tiles, surveyed, tile_cells
from sfh_ground.refill import refill
from sfh_ground.surface import (
  blend,
  built_over_water,
  coverage,
  draw_mask,
  far_ground,
  flatten_water,
  mosaic,
  read_sfhl_ground,
  sample_city,
  sample_usgs,
  to_decimetres,
)
from sfh_lidar.ept import Ept
from sfh_lidar.rasterize import LasSource

TO_LNGLAT = Transformer.from_crs('EPSG:7131', 'EPSG:4326', always_xy=True)
SIDES = [(dx, dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1) if dx or dy]


def _read_tiles(listed):
  tiles = {}
  for t in listed:
    tx, ty, ground = read_sfhl_ground(t['path'])
    if (tx, ty) != (t['tx'], t['ty']):
      raise ValueError(f'{t["path"]}: holds tile {tx}_{ty}, not {t["tx"]}_{t["ty"]}')
    tiles[tx, ty] = ground
  return tiles


def _cells_of(source, tile):
  return tuple(a.astype(np.float32) for a in tile_cells(source, *tile))


def _reached(tile, deck, margin):
  """The neighbours of a tile that a deck cell lies within `margin` cells of."""
  near = {-1: np.s_[:margin], 0: np.s_[:], 1: np.s_[-margin:]}
  decked = np.isfinite(deck)
  return [
    (tile[0] + dx, tile[1] + dy) for dx, dy in SIDES if decked[near[dy], near[dx]].any()
  ]


def _deck_cells(source, first, known, margin, jobs):
  """({tile: (ground, deck)}, windows) of the `first` tiles and those their decks reach.

  A window is the tiles that decks join: a deck near an edge needs the ground past it. Tiles that
  touch with no deck near their edge are apart, so a window stays small."""
  cells, joined = {}, {}
  todo = sorted(first)
  with ProcessPoolExecutor(jobs) as pool:
    run = pool.map if jobs > 1 else map
    while todo:
      for tile, read in zip(todo, run(partial(_cells_of, source), todo)):
        cells[tile] = read
        for other in _reached(tile, read[1], margin):
          if other in known:
            joined.setdefault(tile, set()).add(other)
            joined.setdefault(other, set()).add(tile)
      todo = sorted(joined.keys() - cells.keys())
  windows, seen = [], set()
  for tile in sorted(cells):
    if tile in seen:
      continue
    window, ahead = {tile}, [tile]
    while ahead:
      new = joined.get(ahead.pop(), set()) - window
      window |= new
      ahead += new
    seen |= window
    windows.append(sorted(window))
  return cells, windows


def fill_under_decks(source, tiles, r):
  """Refills `tiles` in place. (records, tiles read)"""
  xs, ys = zip(*tiles)
  bbox = [min(xs) * TILE_M, min(ys) * TILE_M, (max(xs) + 1) * TILE_M, (max(ys) + 1) * TILE_M]
  first = [t for t in deck_tiles(source, bbox, r['scanDepth'], r['jobs']) if t in tiles]
  margin = int(np.ceil(r['shadowM'])) + r['rimCells']
  cells, windows = _deck_cells(source, first, tiles, margin, r['jobs'])
  records = []
  for window in windows:
    tx, ty = np.min(window, axis=0).tolist()
    across, up = (np.max(window, axis=0) - (tx, ty) + 1).tolist()
    ground, deck, filled = (
      mosaic({t: of(t) for t in window}, tx, ty, across, up)
      for of in (lambda t: cells[t][0], lambda t: cells[t][1], tiles.get)
    )
    numbers = [r[k] for k in ('abutmentM', 'shadowM', 'rimCells', 'lowShare')]
    surface, decks = refill(ground, deck, filled, *numbers)
    for x, y in window:
      row, col = (y - ty) * TILE_M, (x - tx) * TILE_M
      tiles[x, y] = surface[row : row + TILE_M, col : col + TILE_M].copy()
    for d in decks:
      col, row = d.pop('cell')
      place = TO_LNGLAT.transform(tx * TILE_M + col + 0.5, ty * TILE_M + row + 0.5)
      change = round(d.pop('changeM'), 2)
      records.append({'lngLat': [round(v, 6) for v in place], 'changeM': change, **d})
  return sorted(records, key=lambda d: (-abs(d['changeM']), d['lngLat'])), len(cells)


def _write(folder, name, data):
  path = os.path.join(folder, name)
  with open(f'{path}.part', 'wb') as f:
    f.write(data)
  os.replace(f'{path}.part', path)


def _far_decimetres(r):
  far = r['far']
  grid = tuple(far[k] for k in ('x0', 'y0', 'width', 'height'))
  with open(far['masks']) as f:
    mask_tiles = json.load(f)
  z = far_ground(r['usgs'], mask_tiles, grid, far['zoom'], far['maskZoom'], r['seaM'])
  return to_decimetres(z, grid)


def compose(r, source):
  """Writes the four files of request `r` from the point cloud `source`."""
  grid = tuple(r['grid'][k] for k in ('x0', 'y0', 'width', 'height'))
  with open(r['masks']) as f:
    mask_tiles = json.load(f)
  land, piers, lakes = (draw_mask(mask_tiles, k, grid) for k in ('land', 'piers', 'lakes'))
  tiles = _read_tiles(r['tiles'])
  records, read = fill_under_decks(source, tiles, r)
  print(f'decks: {len(records)} in {read} tiles', flush=True)

  city = sample_city(tiles, grid)
  usgs = sample_usgs(r['usgs'], grid)
  measured = surveyed(source, grid, r['scanDepth'], r['jobs'])
  covered = coverage(measured, r['surveyGapM']) & np.isfinite(city)
  z = blend(city, usgs, covered & land, r['blendM'])
  # the offset of these two from the water USGS has there says nothing about the land beside them
  behind_piers = coverage(measured | piers, r['surveyGapM']) & ~covered & land & ~piers & ~lakes
  built = built_over_water(city, usgs, behind_piers, r['seaM'])
  covered |= built
  z = np.where(built | covered & piers, city, z)
  z = flatten_water(z, land, piers, lakes, r['seaM'], r['lakeRimShare'], covered)
  dm = to_decimetres(z, grid)
  far = _far_decimetres(r)

  stats = {
    'tiles': len(tiles),
    'deckTiles': read,
    'decks': len(records),
    'decksGraded': sum(d['rule'] == 'grade' for d in records),
    'cellsRefilled': sum(d['cells'] for d in records),
    'landShare': round(float(land.mean()), 4),
    'coveredLandShare': round(float((covered & land).sum() / max(land.sum(), 1)), 4),
    'minM': int(dm.min()) / 10,
    'maxM': int(dm.max()) / 10,
  }
  os.makedirs(r['out'], exist_ok=True)
  _write(r['out'], 'grid.i16', dm.tobytes())
  _write(r['out'], 'far.i16', far.tobytes())
  lines = ',\n'.join(json.dumps(d) for d in records)
  _write(r['out'], 'refills.json', f'[\n{lines}\n]\n'.encode())
  _write(r['out'], 'stats.json', f'{json.dumps(stats, indent=2)}\n'.encode())
  print(f'ground: {json.dumps(stats)}', flush=True)


def main(argv=None):
  ap = argparse.ArgumentParser(
    prog='python -m sfh_ground.compose', description=__doc__.split('\n')[0]
  )
  ap.add_argument('--request', required=True)
  ap.add_argument('--las', nargs='+', help='EPSG:3857 LAS/LAZ files used instead of the EPT')
  args = ap.parse_args(argv)
  with open(args.request) as f:
    request = json.load(f)
  source = LasSource(args.las) if args.las else Ept(**request['ept'])
  compose(request, source)
  return 0


if __name__ == '__main__':
  # Run through the importable module so worker processes can unpickle _cells_of.
  from sfh_ground import compose as _self

  sys.exit(_self.main())
