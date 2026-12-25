"""Where the runs are read: a station every 2 m or so of each run and of the road past its ends.

All stations are in one list, a run's own in order between those of its two approaches, so that a
run is a slice of it. `t` is metres along the run: below 0 or past its length on an approach.
"""

from typing import NamedTuple

import numpy as np
from pyproj import Transformer
from scipy.spatial import cKDTree

from sfh_decks.sections import REACH_M

TO_METRES = Transformer.from_crs('EPSG:4326', 'EPSG:7131', always_xy=True)
TO_LNGLAT = Transformer.from_crs('EPSG:7131', 'EPSG:4326', always_xy=True)
ABREAST_M = 1.5  # two stations this near along the line are side by side


class Stations(NamedTuple):
  runs: list[slice]
  run_of: np.ndarray
  t: np.ndarray
  inside: np.ndarray  # on the run itself, not on an approach
  place: np.ndarray
  along: np.ndarray  # the line's direction, a unit vector
  level: np.ndarray  # at least 1 on a bridge, a gap's own; 0 on an approach


class Pairs(NamedTuple):
  """Each station beside each near station of another run's own."""

  one: np.ndarray
  other: np.ndarray
  aside: np.ndarray  # metres to the right of the other's line, negative to its left
  parallel: np.ndarray  # cosine of the angle between the lines, never negative


def _places(line, t):
  """Where a line of [lng, lat, metres along] is at `t`."""
  lng, lat, along = np.array(line, float).T
  x, y = TO_METRES.transform(lng, lat)
  return np.column_stack([np.interp(t, along, x), np.interp(t, along, y)])


def _directions(place):
  steps = np.vstack([place[1:2] - place[:1], place[2:] - place[:-2], place[-1:] - place[-2:-1]])
  return steps / np.maximum(np.hypot(*steps.T), 1e-9)[:, None]


def lay_stations(runs, step_m):
  """A run's own stations are spread evenly with one at each end; an approach's are `step_m` apart,
  the first that far past the end."""
  slices, columns, start = [], [], 0
  for k, run in enumerate(runs):
    length = run['line'][-1][2]
    own = np.linspace(0, length, max(1, round(length / step_m)) + 1)
    places, ts = [_places(run['line'], own)], [own]
    for end, line in enumerate(run['approaches']):
      past = np.arange(1, int((line[-1][2] + 1e-6) // step_m) + 1) * step_m if line else own[:0]
      if len(past):
        at = _places(line, past)
        places = [at[::-1], *places] if end == 0 else [*places, at]
        ts = [-past[::-1], *ts] if end == 0 else [*ts, length + past]
    t, place = np.concatenate(ts), np.vstack(places)
    inside = (t >= 0) & (t <= length)
    from_m, level = np.array(run['levels'], float).T
    levels = level[np.searchsorted(from_m, t + 1e-6, 'right').clip(1) - 1]
    levels = np.where(inside, np.maximum(levels, int(run['flagged'])), 0)
    columns.append((np.full(len(t), k), t, inside, place, _directions(place), levels))
    slices.append(slice(start, start + len(t)))
    start += len(t)
  return Stations(slices, *(np.concatenate(c) for c in zip(*columns)))


def pair_up(st):
  own = np.flatnonzero(st.inside)
  near = cKDTree(st.place[own]).query_ball_point(st.place, REACH_M, return_sorted=True)
  one = np.repeat(np.arange(len(st.t)), [len(n) for n in near])
  other = own[np.concatenate([np.asarray(n, int) for n in near])]
  apart = st.run_of[one] != st.run_of[other]
  one, other = one[apart], other[apart]
  away = st.place[one] - st.place[other]
  along = st.along[other]
  abreast = np.abs((away * along).sum(1)) <= ABREAST_M
  one, other, away, along = one[abreast], other[abreast], away[abreast], along[abreast]
  aside = away[:, 0] * along[:, 1] - away[:, 1] * along[:, 0]
  return Pairs(one, other, aside, np.abs((st.along[one] * along).sum(1)))


def nearest_station(st, k, m):
  """The station of run `k` nearest to `m` metres along it, one of its own."""
  run = st.runs[k]
  away = np.where(st.inside[run], np.abs(st.t[run] - m), np.inf)
  return run.start + int(away.argmin())
