"""What the point cloud shows across a line, station by station.

A section is the slice of points 2 m along the line and REACH_M to either side of it. Distances to
the side are negative on the left of the line's direction. A source is an `Ept` or a `LasSource`.
Coordinates are EPSG:7131 metres, heights NAVD88 metres.
"""

from concurrent.futures import ProcessPoolExecutor
from functools import partial
from typing import NamedTuple

import numpy as np

from sfh_lidar.rasterize import read_into

GROUND = 2
DECK = 17
UNCLASSIFIED = 1
HALF_SLICE_M = 1.0
REACH_M = 24.0
LAYER_GAP_M = 2.0  # points nearer than this in height are one layer
LAYER_POINTS = 3
EDGE_GAP_M = 1.0  # a surface ends at the first break wider than this
BARRIER_M = 2.0  # but what is under it is hidden past breaks up to this
LAYER_HALF_M = 1.2  # points this near a layer's height are its surface
ASIDE_M = 1.5
TOP_WITHIN_M = 1.5
SHOWS_M = 1.0  # points this near a height show a deck there
TILE_M = 250
CELL_M = 4
FETCHES = 8


class Layer(NamedTuple):
  """A class 17 surface: its height, and how far it goes to each side of the line, or NaN; then
  the same over the breaks at its barriers, which is what it hides from above."""

  z: float
  left: float
  right: float
  hides_left: float
  hides_right: float


class Section(NamedTuple):
  points: int
  layers: list[Layer]  # across the deck's middle, the lowest first
  strips: list[float]  # flat class 1 surfaces at the line, whatever their height
  ground: float  # class 2 across the deck's middle, or NaN
  beside: float  # the class 2 nearest to the line, or NaN
  top: float  # the highest class 17 surface within TOP_WITHIN_M, or NaN
  # (class 17, other) heights within lower.withinM of the line, where asked for; else None
  shoulder: tuple[np.ndarray, np.ndarray] | None
  shows: list[tuple[float, float]]  # the spans of height a deck at the line would show in


EMPTY = Section(0, [], [], np.nan, np.nan, np.nan, None, [])


def split_layers(z):
  """The heights in groups with no gap over LAYER_GAP_M, the lowest first."""
  z = np.sort(z)
  groups = np.split(z, np.flatnonzero(np.diff(z) > LAYER_GAP_M) + 1)
  return [g for g in groups if len(g) >= LAYER_POINTS]


def extent(aside, gap):
  """How far to each side a surface goes from the line, given its points' distances to the side:
  the part the line lies on, or passes within ASIDE_M of, over breaks up to `gap`; NaN with
  none."""
  s = np.sort(aside)
  parts = np.split(s, np.flatnonzero(np.diff(s) > gap) + 1)
  part = min(parts, key=lambda p: max(p[0], -p[-1], 0))
  if max(part[0], -part[-1]) > ASIDE_M:
    return np.nan, np.nan
  return max(-float(part[0]), 0.0), max(float(part[-1]), 0.0)


def densest(z, flat):
  """(first, count) of the most heights, sorted, that lie within `flat` of each other."""
  counts = np.searchsorted(z, z + flat, 'right') - np.arange(len(z))
  i = int(counts.argmax())
  return i, int(counts[i])


def flat_strips(z, strip):
  """Heights of the surfaces among class 1 points: `points` or more within `flatM`, and most of
  what lies within `withinM` of them. A tree or a hedge has points all through its height."""
  found = []
  rest = z = np.sort(z)
  while len(rest) >= strip['points']:
    i, count = densest(rest, strip['flatM'])
    if count < strip['points']:
      break
    at = float(np.median(rest[i : i + count]))
    near = np.abs(z - at)
    flat = np.count_nonzero(near <= strip['flatM'] / 2)
    if flat >= strip['share'] * np.count_nonzero(near <= strip['withinM']):
      found.append(at)
    rest = rest[np.abs(rest - at) > 1]
  return sorted(found)


def spans_shown(z):
  """[from, to] of the heights with LAYER_POINTS points or more within SHOWS_M."""
  z = np.sort(z)
  spans = []
  for low, high in zip(z[LAYER_POINTS - 1 :] - SHOWS_M, z[: 1 - LAYER_POINTS] + SHOWS_M):
    if spans and low <= spans[-1][1]:
      spans[-1][1] = float(high)
    elif low <= high:
      spans.append([float(low), float(high)])
  return [tuple(span) for span in spans]


def ground_beside(aside, z):
  """The class 2 height nearest to the line, to either side."""
  if len(z) < LAYER_POINTS:
    return np.nan
  order = np.argsort(np.abs(aside), kind='stable')
  first = np.abs(aside[order[LAYER_POINTS - 1]])
  return float(np.median(z[np.abs(aside) <= first + 1]))


def section(aside, z, cls, middle, wants_shoulder, strip, lower):
  """The Section of one slice's points, its deck's middle `middle` to each side of the line."""
  away = np.abs(aside)
  deck, ground = cls == DECK, cls == GROUND
  across = deck & (away <= middle)
  if np.count_nonzero(across) < LAYER_POINTS:
    across = deck & (away <= 2 * middle)
  layers = []
  for heights in split_layers(z[across]):
    at = float(np.median(heights))
    own = aside[deck & (np.abs(z - at) < LAYER_HALF_M)]
    layers.append(Layer(at, *extent(own, EDGE_GAP_M), *extent(own, BARRIER_M)))
  tops = split_layers(z[deck & (away <= TOP_WITHIN_M)])
  under = z[ground & (away <= middle)]
  shoulder = None
  if wants_shoulder:
    near = away <= lower['withinM']
    shoulder = z[near & deck], z[near & ((cls == UNCLASSIFIED) | ground)]
  return Section(
    points=len(z),
    layers=layers,
    strips=flat_strips(z[(cls == UNCLASSIFIED) & (away <= strip['withinM'])], strip),
    ground=float(np.median(under)) if len(under) >= LAYER_POINTS else np.nan,
    beside=ground_beside(aside[ground], z[ground]),
    top=float(np.median(tops[-1])) if tops else np.nan,
    shoulder=shoulder,
    shows=spans_shown(z[away <= TOP_WITHIN_M]),
  )


class _Corridor:
  """The accumulator `read_into` fills: the points near any of `places`, sorted into cells."""

  def __init__(self, places):
    margin = REACH_M + CELL_M
    self.origin = np.floor((places.min(0) - margin) / CELL_M) * CELL_M
    size = np.ceil((places.max(0) + margin - self.origin) / CELL_M).astype(int) + 1
    self.bbox = (*self.origin, *(self.origin + size * CELL_M))
    self.near = np.zeros(size, bool)
    reach = int(np.ceil(margin / CELL_M))
    for col, row in np.unique(((places - self.origin) // CELL_M).astype(int), axis=0):
      from_col, from_row = max(col - reach, 0), max(row - reach, 0)
      self.near[from_col : col + reach + 1, from_row : row + reach + 1] = True
    self.parts = []

  def add(self, X, Y, z, cls, _ret, _nret):
    x0, y0, x1, y1 = self.bbox
    k = np.flatnonzero((X >= x0) & (X < x1) & (Y >= y0) & (Y < y1) & np.isin(cls, (1, 2, 17)))
    x, y = X[k] - x0, Y[k] - y0
    keep = self.near[(x // CELL_M).astype(int), (y // CELL_M).astype(int)]
    k = k[keep]
    self.parts.append((x[keep], y[keep], z[k], cls[k]))

  def sort(self):
    """Once every point is in: the points by cell, and where each cell starts."""
    parts = self.parts or [[np.zeros(0)] * 4]
    x, y, z, cls = (np.concatenate(p) for p in zip(*parts))
    self.parts = []
    cell = (x // CELL_M).astype(int) * self.near.shape[1] + (y // CELL_M).astype(int)
    order = np.argsort(cell, kind='stable')
    self.points = np.column_stack([x[order], y[order]]), z[order], cls[order]
    self.starts = np.searchsorted(cell[order], np.arange(self.near.size + 1))

  def slice(self, place, along):
    """(aside, z, class) of the points of the slice across `along`, a unit vector."""
    at = place - self.origin
    side = np.array([along[1], -along[0]])
    out = np.arange(-REACH_M, REACH_M + CELL_M, CELL_M)[:, None] * side
    corners = np.concatenate([at + out - HALF_SLICE_M * along, at + out + HALF_SLICE_M * along])
    cols, rows = (corners // CELL_M).astype(int).T
    # a slice may pass the corner of a cell that holds none of its corners
    cells = {(c + i, r + j) for c, r in zip(cols, rows) for i in (-1, 0, 1) for j in (-1, 0, 1)}
    width, height = self.near.shape
    ranges = [
      np.arange(*self.starts[c * height + r :][:2])
      for c, r in sorted(cells)
      if 0 <= c < width and 0 <= r < height
    ]
    k = np.concatenate(ranges)
    xy, z, cls = (a[k] for a in self.points)
    away = xy - at
    aside = away @ side
    keep = (np.abs(away @ along) <= HALF_SLICE_M) & (np.abs(aside) <= REACH_M)
    return aside[keep], z[keep], cls[keep]


def _tile_sections(source, stations, strip, lower, chosen):
  corridor = _Corridor(stations['place'][chosen])
  read_into(corridor, source, FETCHES)
  corridor.sort()
  return [
    section(
      *corridor.slice(stations['place'][i], stations['along'][i]),
      stations['middle'][i],
      stations['wants_shoulder'][i],
      strip,
      lower,
    )
    for i in chosen
  ]


def read_sections(source, stations, strip, lower, jobs):
  """A Section for each station. `stations` holds a column each: `place` and `along` (n by 2),
  `middle` and `wants_shoulder`. The result is the same for any `jobs`."""
  tiles = np.floor(stations['place'] / TILE_M).astype(int)
  _, tile_of = np.unique(tiles, axis=0, return_inverse=True)
  order = np.argsort(tile_of.ravel(), kind='stable')
  chunks = np.split(order, np.flatnonzero(np.diff(tile_of.ravel()[order])) + 1)
  read = partial(_tile_sections, source, stations, strip, lower)
  sections = [EMPTY] * len(order)
  if jobs > 1 and len(chunks) > 1:
    with ProcessPoolExecutor(jobs) as pool:
      results = list(pool.map(read, chunks))
  else:
    results = map(read, chunks)
  for chunk, found in zip(chunks, results):
    for i, one in zip(chunk, found):
      sections[i] = one
  return sections
