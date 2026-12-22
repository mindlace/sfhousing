"""Fills the ground under decks at a straight grade.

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
