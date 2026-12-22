"""Fills the ground under decks at a straight grade.

The LiDAR tiles fill unmeasured ground from every point round it. Under an overpass that takes
in the abutments, so the street beneath rises towards the deck. Here a deck's cells are filled
again from the low ground beside it only.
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


def _fill(at, z, to):
  """Heights at `to`: linear over the points, nearest outside their hull."""
  try:
    linear = griddata(at, z, to, method='linear')
  except QhullError:  # the points are in one line
    linear = np.full(len(to), np.nan)
  return np.where(np.isnan(linear), griddata(at, z, to, method='nearest'), linear)


def refill(ground, deck, filled, abutment_m, shadow_m, rim_cells):
  """(surface, decks) from 1 m cells: `ground` and `deck` as tile_cells gives them, `filled` the
  tiles' own ground (NaN only over water).

  A deck is an 8-connected group of deck cells and unmeasured cells within `shadow_m` of one. Its
  rim is the measured cells within `rim_cells` of it, less the abutments: those higher than the
  nearest deck cell less `abutment_m`. The unmeasured cells are filled from the rim. With fewer
  than 3 rim cells the deck lies on the ground and `filled` stays. Measured cells never change.

  One record a deck: `cell` (x, y) at its centre, `cells` filled, `changeM` the largest change by
  size, signed (0 where `filled` had no height), and `rule` 'grade' or 'as-measured'."""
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
    record = {'cell': [x0 + x, y0 + y], 'cells': 0, 'changeM': 0.0, 'rule': 'as-measured'}
    if np.count_nonzero(low) >= MIN_RIM:
      hole = group & ~measured[window]
      record |= {'cells': int(np.count_nonzero(hole)), 'rule': 'grade'}
      if hole.any():
        z = _fill(rim_at[low], rim_z[low], np.argwhere(hole))
        change = np.nan_to_num(z - filled[window][hole])
        record['changeM'] = float(change[np.abs(change).argmax()])
        out[window][hole] = z
    decks.append(record)
  return out, decks
