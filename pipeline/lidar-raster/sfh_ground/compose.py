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
  deckLines  the bridge decks with a slab and a height that was read, each its stations
             [lng, lat, topM, leftM, rightM]
  streetsUnder  [{name, line: [[lng, lat], [lng, lat]], widthM}], the streets laid by hand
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

from sfh_ground.points import HALF_WORLD_M, TILE_M, deck_tiles, surveyed, tile_cells
from sfh_ground.refill import END_M, lay_street, refill, under_line
from sfh_ground.surface import (
  MERCATOR_M,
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
from sfh_lidar.rasterize import TO_7131, LasSource

TO_LNGLAT = Transformer.from_crs('EPSG:7131', 'EPSG:4326', always_xy=True)
MARKED_M = 10  # a line this near one of its deck points, along it, is marked there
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


def _to_metres(places):
  """Rows that start with lng, lat, with EPSG:7131 x and y instead."""
  lng, lat, *rest = np.array(places, float).T
  return np.column_stack([*TO_LNGLAT.transform(lng, lat, direction='INVERSE'), *rest])


def _window(places, margin):
  """(tx, ty, across, up) of the tiles within `margin` metres of any of the places."""
  low = np.floor((places[:, :2].min(axis=0) - margin) / TILE_M).astype(int)
  high = np.floor((places[:, :2].max(axis=0) + margin) / TILE_M).astype(int)
  return (*low.tolist(), *(high - low + 1).tolist())


def _tiles_under(line):
  """((tx, ty) of the first, the line in metres from its corner, the shape in cells, the tiles it
  crosses) of the window over a line."""
  tx, ty, across, up = _window(line, line[:, 3:].max())
  shape = (up * TILE_M, across * TILE_M)
  local = line - [tx * TILE_M, ty * TILE_M, 0, 0, 0]
  row, col, *_ = under_line(local, shape)
  crossed = np.unique(np.column_stack([col, row]) // TILE_M, axis=0) + (tx, ty)
  return (tx, ty), local, shape, [tuple(t) for t in crossed.tolist()]


def _survey_at(known, grid):
  """Whether the survey covers places given in EPSG:7131 metres, as a function: `known` is its
  coverage of the grid."""
  x0, y0, width, height = grid

  def covers(X, Y):
    x, y = TO_7131.transform(X, Y, direction='INVERSE')
    col = np.floor((x + HALF_WORLD_M) / MERCATOR_M).astype(int) - x0
    row = np.floor((HALF_WORLD_M - y) / MERCATOR_M).astype(int) - y0
    inside = (col >= 0) & (col < width) & (row >= 0) & (row < height)
    return inside & known[row.clip(0, height - 1), col.clip(0, width - 1)]

  return covers


def add_unseen_decks(deck, lines, covered):
  """`deck` (1 m cells, NaN where no class 17 point fell) with the decks the cloud does not mark.

  A cell under a line of (x, y, height, left, right) stations takes the line's height, unless a
  deck cell lies under that line within MARKED_M along it. Where two lines cross the higher counts,
  as of deck points. Only where the survey has the ground: `covered(x, y)` says so of places."""
  out = deck.copy()
  for line in lines:
    row, col, along, height = under_line(line, deck.shape)
    marked = np.sort(along[np.isfinite(deck[row, col])])
    after = np.searchsorted(marked, along)
    marked = np.concatenate([[-np.inf], marked, [np.inf]])
    unseen = np.minimum(along - marked[after], marked[after + 1] - along) > MARKED_M
    unseen &= covered(col + 0.5, row + 0.5)
    at = row[unseen], col[unseen]
    out[at] = np.fmax(out[at], height[unseen])
  return out


def _add_lines(cells, lines, covers):
  """Adds the unseen decks of the lines to the deck cells of the tiles read. Each line is held to
  the class 17 cells only, not to the decks that others add."""
  added = {}
  for (tx, ty), line, shape, crossed in map(_tiles_under, lines):
    decks = {t: cells[t][1] for t in crossed if t in cells}
    if not decks:
      continue
    marked = mosaic(decks, tx, ty, shape[1] // TILE_M, shape[0] // TILE_M)
    west, south = tx * TILE_M, ty * TILE_M
    deck = add_unseen_decks(marked, [line], lambda x, y: covers(x + west, y + south))
    for x, y in decks:
      row, col = (y - ty) * TILE_M, (x - tx) * TILE_M
      own = deck[row : row + TILE_M, col : col + TILE_M]
      added[x, y] = np.fmax(added.get((x, y), own), own)
  for tile, deck in added.items():
    cells[tile] = cells[tile][0], deck


def _deck_cells(source, first, lines, covers, known, margin, jobs):
  """({tile: (ground, deck)}, windows) of the `first` tiles, with the decks of `lines` that have no
  points added, and of the tiles their decks reach.

  A window is the tiles that decks join: a deck near an edge needs the ground past it. Tiles that
  touch with no deck near their edge are apart, so a window stays small."""
  joined = {}
  todo = sorted(first)
  with ProcessPoolExecutor(jobs) as pool:
    run = pool.map if jobs > 1 else map
    read = partial(run, partial(_cells_of, source))
    cells = dict(zip(todo, read(todo)))
    _add_lines(cells, lines, covers)
    while todo:
      for tile in todo:
        for other in _reached(tile, cells[tile][1], margin):
          if other in known:
            joined.setdefault(tile, set()).add(other)
            joined.setdefault(other, set()).add(tile)
      todo = sorted(joined.keys() - cells.keys())
      cells.update(zip(todo, read(todo)))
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


def _keep_tiles(tiles, window, tx, ty, surface):
  """Puts a window's surface, (tx, ty) its first tile, back into its tiles."""
  for x, y in window:
    row, col = (y - ty) * TILE_M, (x - tx) * TILE_M
    tiles[x, y] = surface[row : row + TILE_M, col : col + TILE_M].copy()


def _street_tiles(street, tiles):
  """(the street's ends in metres, its window, those of `tiles` in the window)."""
  ends = _to_metres(street['line'])
  tx, ty, across, up = window = _window(ends, END_M + street['widthM'])
  listed = [(tx + i, ty + j) for i in range(across) for j in range(up)]
  return ends, window, [t for t in listed if t in tiles]


def _lay_streets(cells, tiles, streets):
  """Lays the streets into `tiles` in place, from the measured ground of `cells`."""
  for street in streets:
    ends, (tx, ty, across, up), under = _street_tiles(street, tiles)
    ground = mosaic({t: cells[t][0] for t in under}, tx, ty, across, up)
    surface = mosaic({t: tiles[t] for t in under}, tx, ty, across, up)
    a, b = ends - [tx * TILE_M, ty * TILE_M]
    try:
      laid, heights = lay_street(surface, ground, a, b, street['widthM'])
    except ValueError as e:
      raise ValueError(f'{street["name"]}: {e}') from e
    _keep_tiles(tiles, under, tx, ty, laid)
    print(f'{street["name"]}: laid from {heights[0]:.2f} to {heights[1]:.2f} m', flush=True)


def fill_under_decks(source, tiles, r, covers):
  """Refills `tiles` in place, under the decks the cloud marks and those of `deckLines` it does not,
  then lays the streets by hand. `covers` as `_survey_at` gives it. (records, tiles read)"""
  xs, ys = zip(*tiles)
  bbox = [min(xs) * TILE_M, min(ys) * TILE_M, (max(xs) + 1) * TILE_M, (max(ys) + 1) * TILE_M]
  lines = [_to_metres(stations) for stations in r['deckLines']]
  first = set(deck_tiles(source, bbox, r['scanDepth'], r['jobs']))
  first.update(*(_tiles_under(line)[3] for line in lines))
  first.update(*(_street_tiles(street, tiles)[2] for street in r['streetsUnder']))
  first &= tiles.keys()
  margin = int(np.ceil(r['shadowM'])) + r['rimCells']
  cells, windows = _deck_cells(source, first, lines, covers, tiles, margin, r['jobs'])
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
    _keep_tiles(tiles, window, tx, ty, surface)
    for d in decks:
      col, row = d.pop('cell')
      place = TO_LNGLAT.transform(tx * TILE_M + col + 0.5, ty * TILE_M + row + 0.5)
      change = round(d.pop('changeM'), 2)
      records.append({'lngLat': [round(v, 6) for v in place], 'changeM': change, **d})
  _lay_streets(cells, tiles, r['streetsUnder'])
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
  measured = surveyed(source, grid, r['scanDepth'], r['jobs'])
  known = coverage(measured, r['surveyGapM'])
  records, read = fill_under_decks(source, tiles, r, _survey_at(known, grid))
  print(f'decks: {len(records)} in {read} tiles', flush=True)

  city = sample_city(tiles, grid)
  usgs = sample_usgs(r['usgs'], grid)
  covered = known & np.isfinite(city)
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
