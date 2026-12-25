"""Fills the ground under decks at a straight grade, and lays a street by hand.

The LiDAR tiles fill unmeasured ground from every point round it. Under an overpass that takes
in the abutments, so the street beneath rises towards the deck. Here a deck's cells are filled
again from the low ground beside it, and the approaches it lies on are kept.
"""

import numpy as np
from scipy import ndimage
from scipy.interpolate import griddata
from scipy.spatial import KDTree, QhullError

EIGHT = np.ones((3, 3), bool)
MIN_RIM = 3
END_M = 3  # how far round the end of a street laid by hand its ground is measured


def _near(mask, radius):
  """The cells within `radius` cells of the mask."""
  r = int(np.ceil(radius))
  dy, dx = np.mgrid[-r : r + 1, -r : r + 1]
  return ndimage.binary_dilation(mask, dy**2 + dx**2 <= radius**2)


def _fill(rim_at, rim_z, low, to, old):
  """(heights, refilled) at `to`. Inside the hull of the low rim cells: linear over them. Outside:
  the nearest rim cell's height if it is low, `old` if it is abutment."""
  try:
    z = griddata(rim_at[low], rim_z[low], to, method='linear')
  except QhullError:  # the low cells are in one line
    z = np.full(len(to), np.nan)
  nearest = KDTree(rim_at).query(to)[1]
  outside = np.isnan(z)
  kept = outside & ~low[nearest]
  z = np.where(outside, rim_z[nearest], z)
  return np.where(kept, old, z), ~kept


def refill(ground, deck, filled, abutment_m, shadow_m, rim_cells, low_share):
  """(surface, decks) from 1 m cells: `ground` and `deck` as tile_cells gives them, `filled` the
  tiles' own ground (NaN only over water).

  A deck is an 8-connected group of deck cells and unmeasured cells within `shadow_m` of one. Its
  rim is the measured cells within `rim_cells` (at least 1) of it. Rim cells higher than the
  nearest deck cell less `abutment_m` are abutment, the others low. The unmeasured cells are
  filled as `_fill` says when the low cells number at least 3 and `low_share` of the rim; else the
  deck lies on the ground and `filled` stays. Measured cells never change.

  Where decks cross on two levels `deck` has only the higher, so an abutment of the lower one can
  pass as low ground.

  One record a deck: `cell` (x, y) at its centre, `cells` filled, `changeM` the largest change by
  size, signed (0 where `filled` had no height), `rule` 'grade' or 'as-measured', and `lowRim` and
  `rim`, the cells of each."""
  if rim_cells < 1:
    raise ValueError(f'rim_cells must be at least 1, got {rim_cells}')
  measured, decked = np.isfinite(ground), np.isfinite(deck)
  groups, _ = ndimage.label(decked | (_near(decked, shadow_m) & ~measured), EIGHT)
  out = filled.copy()
  decks = []
  for n, (rows, cols) in enumerate(ndimage.find_objects(groups), 1):
    y0, x0 = max(rows.start - rim_cells, 0), max(cols.start - rim_cells, 0)
    window = np.s_[y0 : rows.stop + rim_cells, x0 : cols.stop + rim_cells]
    group = groups[window] == n
    deck_at = np.argwhere(group & decked[window])
    if len(deck_at) == 0:
      continue  # beside a deck, with measured ground between
    deck_tree = KDTree(deck_at)
    rim = ndimage.binary_dilation(group, EIGHT, iterations=rim_cells) & measured[window]
    rim_at, rim_z = np.argwhere(rim), ground[window][rim]
    low = np.zeros(0, bool)
    if len(rim_at):
      over = deck_at[deck_tree.query(rim_at)[1]]
      low = rim_z <= deck[window][over[:, 0], over[:, 1]] - abutment_m

    y, x = deck_at[deck_tree.query(deck_at.mean(axis=0))[1]].tolist()
    low_rim = int(np.count_nonzero(low))
    grade = low_rim >= MIN_RIM and low_rim >= low_share * len(rim_at)
    record = {
      'cell': [x0 + x, y0 + y],
      'cells': 0,
      'changeM': 0.0,
      'rule': 'grade' if grade else 'as-measured',
      'lowRim': low_rim,
      'rim': len(rim_at),
    }
    hole = group & ~measured[window]
    if grade and hole.any():
      old = filled[window][hole]
      z, refilled = _fill(rim_at, rim_z, low, np.argwhere(hole), old)
      change = np.nan_to_num(z - old)
      record['cells'] = int(np.count_nonzero(refilled))
      record['changeM'] = float(change[np.abs(change).argmax()])
      out[window][hole] = z
    decks.append(record)
  return out, decks


def under_line(line, shape):
  """(row, col, along, height) of the 1 m cells of a grid of `shape` with their centre under a line
  of (x, y, height, left, right) stations: each at the place of the line nearest to it, `along`
  metres from its start. The line is square at its ends."""
  starts = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(line[:, :2], axis=0).T))])
  found = []
  for n, (a, b) in enumerate(zip(line[:-1], line[1:])):
    length = starts[n + 1] - starts[n]
    if length == 0:
      continue
    reach = max(*a[3:], *b[3:])
    x0, y0 = np.maximum(np.floor(np.minimum(a, b)[:2] - reach), 0).astype(int)
    x1, y1 = np.minimum(np.ceil(np.maximum(a, b)[:2] + reach), shape[::-1]).astype(int)
    if x0 >= x1 or y0 >= y1:
      continue
    row, col = (v.ravel() for v in np.mgrid[y0:y1, x0:x1])
    x, y = col + 0.5 - a[0], row + 0.5 - a[1]
    dx, dy = (b - a)[:2] / length
    past = (x * dx + y * dy) / length
    share = past.clip(0, 1)
    height, left, right = a[2:, None] + share * (b - a)[2:, None]
    away = np.hypot(x - share * length * dx, y - share * length * dy)
    under = away <= np.where(x * dy - y * dx > 0, right, left)
    under &= (n > 0) | (past >= 0)
    under &= (n < len(line) - 2) | (past <= 1)
    along = starts[n] + share * length
    found.append([v[under] for v in (row, col, along, height, away)])
  if not found:
    return np.zeros(0, int), np.zeros(0, int), np.zeros(0), np.zeros(0)
  row, col, along, height, away = (np.concatenate(v) for v in zip(*found))
  order = np.argsort(away, kind='stable')
  first = order[np.unique((row * shape[1] + col)[order], return_index=True)[1]]
  return row[first], col[first], along[first], height[first]


def lay_street(surface, ground, a, b, width):
  """(surface with a street, its heights at a and b). The street runs at a straight grade from a to
  b (x, y), `width` across: between the median of the measured `ground` within END_M of each.

  Unlike `refill` it writes over measured cells: at the street's sides these are the embankment's
  face, and kept they would stand in the street."""
  row, col = np.nonzero(np.isfinite(ground))
  ends = []
  for x, y in (a, b):
    near = np.hypot(col + 0.5 - x, row + 0.5 - y) <= END_M
    if not near.any():
      raise ValueError(f'no measured ground within {END_M} m of an end')
    ends.append(float(np.median(ground[row[near], col[near]])))
  line = np.array([(*at, z, width / 2, width / 2) for at, z in zip((a, b), ends)], float)
  row, col, _, height = under_line(line, surface.shape)
  out = surface.copy()
  out[row, col] = height
  return out, tuple(ends)
