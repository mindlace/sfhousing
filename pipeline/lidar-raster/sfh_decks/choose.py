"""Which surface a run follows from station to station: the cheapest path over what each shows."""

from typing import NamedTuple

import numpy as np

SKIP = 1.0  # what a station costs that takes nothing
JUMP_PER_M = 10.0  # what a metre costs that a deck cannot climb
JUMP_MOST = 40.0  # so that a run may still change its mind for good


class Surface(NamedTuple):
  """One a station may take. `cost` is its own; the kinds are those of the results."""

  z: float
  cost: float
  kind: str


def cheapest_path(t, surfaces, free_grade, step_m):
  """The surface each station takes, or None. A change in height is free up to `free_grade` of the
  way and `step_m` more; past that it is charged by its size, so that a truck, a tree or a false
  dip costs more than the stations it covers."""
  at = np.array([i for i, found in enumerate(surfaces) for _ in found], int)
  flat = [s for found in surfaces for s in found]
  taken = [None] * len(surfaces)
  if not flat:
    return taken
  z, own = np.array([s.z for s in flat]), np.array([s.cost for s in flat])
  total, before = np.empty(len(flat)), np.full(len(flat), -1)
  for i in range(len(flat)):
    total[i] = at[i] * SKIP
    last = np.searchsorted(at, at[i])
    if last:
      p = slice(last)
      climb = np.abs(z[p] - z[i]) - free_grade * (t[at[i]] - t[at[p]]) - step_m
      jump = np.minimum(np.maximum(climb, 0) * JUMP_PER_M, JUMP_MOST)
      by = total[p] + (at[i] - at[p] - 1) * SKIP + jump
      best = int(by.argmin())
      if by[best] < total[i]:
        total[i], before[i] = by[best], best
    total[i] += own[i]
  i = int((total + (len(surfaces) - 1 - at) * SKIP).argmin())
  while i >= 0:
    taken[at[i]] = flat[i]
    i = before[i]
  return taken
