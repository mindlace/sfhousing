"""Deck and ground cells from the point cloud.

A source is an `Ept` or a `LasSource`. Cells are 1 m, EPSG:7131, row 0 = south; a tile is 500 m,
(tx, ty) as in sfhl/1. Classes: 2 = ground, 17 = bridge deck. Results never depend on the order
the nodes are read in.
"""

import re
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from functools import partial

import laspy
import numpy as np

from sfh_lidar.rasterize import TO_7131, _bbox_3857, read_into

GROUND = 2
DECK = 17
TILE_M = 500
FETCHES = 8  # node downloads in parallel
HALF_WORLD_M = 20037508.342789244  # EPSG:3857
Z15_PIXELS = 256 << 15  # across the world


def _node_depth(key):
  """The depth of an EPT node key; 0 for a file of a LasSource."""
  m = re.fullmatch(r'(\d+)-\d+-\d+-\d+', key)
  return int(m[1]) if m else 0


def _scan(read, source, bbox_3857, depth, jobs):
  """read(path) of every node down to `depth` in the box, in worker processes."""
  keys = [k for k, _ in source.nodes_for(bbox_3857) if _node_depth(k) <= depth]
  with ThreadPoolExecutor(FETCHES) as pool:
    paths = list(pool.map(source.node_path, keys))
  if jobs <= 1 or len(paths) <= 1:
    return [read(p) for p in paths]
  with ProcessPoolExecutor(jobs) as pool:
    return list(pool.map(read, paths))


def _points_of(path, cls):
  """EPSG:3857 x and y of a file's points of one class."""
  las = laspy.read(path)
  k = np.asarray(las.classification) == cls
  return np.asarray(las.x)[k], np.asarray(las.y)[k]


def _deck_tiles_of(bbox, path):
  X, Y = TO_7131.transform(*_points_of(path, DECK))
  k = (X >= bbox[0]) & (X < bbox[2]) & (Y >= bbox[1]) & (Y < bbox[3])
  tiles = np.floor(np.column_stack([X[k], Y[k]]) / TILE_M).astype(int)
  return {(tx, ty) for tx, ty in np.unique(tiles, axis=0).tolist()}


def deck_tiles(source, bbox_7131, depth, jobs):
  """Tiles with a class 17 point in the nodes down to `depth`, sorted."""
  read = partial(_deck_tiles_of, bbox_7131)
  return sorted(set().union(*_scan(read, source, _bbox_3857(bbox_7131), depth, jobs)))


def _surveyed_of(grid, path):
  x0, y0, width, height = grid
  x, y = _points_of(path, GROUND)
  scale = Z15_PIXELS / (2 * HALF_WORLD_M)
  col = np.floor((x + HALF_WORLD_M) * scale).astype(np.int64) - x0
  row = np.floor((HALF_WORLD_M - y) * scale).astype(np.int64) - y0
  k = (col >= 0) & (col < width) & (row >= 0) & (row < height)
  return np.unique(row[k] * width + col[k])


def surveyed(source, grid, depth, jobs):
  """Per z15 sample of grid (x0, y0, width, height; row 0 = north), whether a class 2 point of
  the nodes down to `depth` falls in its pixel."""
  x0, y0, width, height = grid
  metres = 2 * HALF_WORLD_M / Z15_PIXELS
  bbox = (
    x0 * metres - HALF_WORLD_M,
    HALF_WORLD_M - (y0 + height) * metres,
    (x0 + width) * metres - HALF_WORLD_M,
    HALF_WORLD_M - y0 * metres,
  )
  out = np.zeros(width * height, bool)
  for cells in _scan(partial(_surveyed_of, grid), source, bbox, depth, jobs):
    out[cells] = True
  return out.reshape(height, width)


class _TileCells:
  """The accumulator `read_into` fills node by node: lowest ground and highest deck a cell."""

  def __init__(self, tx, ty):
    x0, y0 = tx * TILE_M, ty * TILE_M
    self.bbox = (x0, y0, x0 + TILE_M, y0 + TILE_M)
    self.ground = np.full((TILE_M, TILE_M), np.inf)
    self.deck = np.full((TILE_M, TILE_M), -np.inf)

  def add(self, X, Y, z, cls, _ret, _nret):
    x0, y0, x1, y1 = self.bbox
    k = (X >= x0) & (X < x1) & (Y >= y0) & (Y < y1)
    row, col = np.floor(Y).astype(np.int64) - y0, np.floor(X).astype(np.int64) - x0
    for which, keep, grid in (
      (GROUND, np.minimum, self.ground),
      (DECK, np.maximum, self.deck),
    ):
      c = k & (cls == which)
      keep.at(grid, (row[c], col[c]), z[c])


def tile_cells(source, tx, ty):
  """(ground, deck), 500 x 500 float: lowest class 2 and highest class 17 z; NaN where none."""
  cells = _TileCells(tx, ty)
  read_into(cells, source, FETCHES)
  return tuple(np.where(np.isfinite(a), a, np.nan) for a in (cells.ground, cells.deck))
