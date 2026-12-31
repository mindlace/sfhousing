"""The height and width of every deck, from the runs of bridge and the point cloud.

  python -m sfh_decks.heights --request request.json [--las file ...]

request.json:
  runs       the runs in order, each with its `paint`, `kind`, `flagged`, `joined` (a gap known to
             be a bridge), `levels`, `connectors`, `crosses`, `atEdge` and `placed` (its measured
             place, or null) as pipeline/lib/decks/runs.ts gives them, its `line` and two
             `approaches` as [lng, lat, metres along], `continues`: for each end of a gap the [run,
             end] it runs on from, or null, and `closedBy`: for each end the sets of runs that
             close it, as pipeline/lib/decks/ends.ts gives them, each while all its runs are bridges
  ept        {url, cache}, the point cloud; --las files (EPSG:3857) stand in for it in tests
  usgs       path of the USGS GeoTIFF, the ground where the cloud has no point
  jobs, out  processes, and the folder to write to
  and the numbers of DECKS (pipeline/decks-config.ts)

Writes heights.json (a line a run, as RunHeights in pipeline/lib/decks/lines.ts), measured.json (the
highest class 17 surface along each run, wherever no other deck is over it), unseen.json (each run's
slab where it is over the ground and no point shows it, and why) and stats.json. The same request
gives the same bytes for any `jobs`.
"""

import argparse
import collections
import json
import os
import sys

import numpy as np
from PIL import Image
from scipy import ndimage

from sfh_decks.choose import Surface, cheapest_path
from sfh_decks.sections import densest, read_sections
from sfh_decks.solve import LEVEL, TIE, Rows, add_bends, one_unknown, solve
from sfh_decks.stations import TO_LNGLAT, TO_METRES, lay_stations, nearest_station, pair_up
from sfh_lidar.ept import Ept
from sfh_lidar.rasterize import LasSource

MIDDLE_M = 3.0  # a deck is looked for this far to each side of its line, or over its own width
PARALLEL = 0.85
SIDE_BY_SIDE = 0.9
ASIDE_M = 1.5  # a line this far past a deck's edge is still on it
JOIN_M = 40.0  # two runs this near a place where they join are not one over the other
SAME_LAYER_M = 2.0
BREAK_M = 16.0  # a stretch goes on over a break up to this
STACK_M = 60.0
STACK_STATIONS = 5  # the least that make a median
OVER_GROUND_M = 3.0
SAME_DECK_M = 1.5
NEIGHBOUR_M = 2.5
WIDTH_STATIONS = 9  # widths are the median over this many
EDGE_SHOWS_M = 3.0  # a slice this near a deck's edge may still show that deck
NEAR_END_M = 4.0  # a crossing this near an end is beside the bridge
STREET_M = 10.0  # class 2 this near a crossing is the street's, or its sidewalk's
RAISE_ROUNDS = 10
SHORT_M = 0.01
STRIP_M = 3.5  # what looks like a deck over less than this may be a tree, or a storey
OFF_GROUND_M = 2.0  # a slab this near the ground may rest on it
STAIR_GRADE = 0.7  # the steepest a path climbs
KEPT = -100.0  # what one costs that is taken whatever it takes to get there

ELEVATION = 0.2  # what the USGS ground weighs, where there is no point

# What a reading weighs. A station with none is worked out.
WEIGHTS = {
  'measured': 1.0,
  'recovered': 0.7,
  'lower': 0.5,
  'lower-unseen': 0.3,
  'road': 0.5,  # class 2 past an end
  'ground': 0.3,  # class 2 on the run itself
  'elevation': ELEVATION,
  '': 0.0,
}
RULES = {
  'ground': 'measured',
  'lower-unseen': 'lower',
  'elevation': 'worked-out',
  '': 'worked-out',
}
NO_DECK = ('', 'ground', 'elevation')  # the kinds of a station that shows none
# GeoTIFF tags
PIXEL_SCALE, TIEPOINT, GDAL_NODATA = 33550, 33922, 42113

Image.MAX_IMAGE_PIXELS = None  # the USGS file is 10812 x 10812


def elevation_at(tif_path, place):
  """Bilinear reads of a north-up GeoTIFF of degrees; NaN off the file and where it has none."""
  lng, lat = TO_LNGLAT.transform(*place.T)
  with Image.open(tif_path) as image:
    step_x, step_y = image.tag_v2[PIXEL_SCALE][:2]
    _, _, _, west, north, _ = image.tag_v2[TIEPOINT]
    nodata = np.float32(image.tag_v2[GDAL_NODATA].strip('\0 '))
    cols, rows = (lng - west) / step_x - 0.5, (north - lat) / step_y - 0.5
    left, top = (max(int(np.min(a)) - 2, 0) for a in (cols, rows))
    right = min(int(np.max(cols)) + 3, image.width)
    bottom = min(int(np.max(rows)) + 3, image.height)
    if left >= right or top >= bottom:
      return np.full(len(place), np.nan)
    z = np.array(image.crop((left, top, right, bottom)), np.float32)
  z[z == nodata] = np.nan
  return ndimage.map_coordinates(z, [rows - top, cols - left], order=1, cval=np.nan)


def right_of(axis, place, along):
  """How far each place is to the right of an axis, a line of [lng, lat], as one goes `along`. The
  axis goes straight on past its ends."""
  line = np.column_stack(TO_METRES.transform(*np.array(axis, float).T))
  nearest, out = np.full(len(place), np.inf), np.zeros(len(place))
  for i, (start, end) in enumerate(zip(line, line[1:])):
    length = np.hypot(*(end - start))
    way = (end - start) / length
    from_m, to_m = -np.inf if i == 0 else 0, np.inf if i == len(line) - 2 else length
    away = place - start - ((place - start) @ way).clip(from_m, to_m)[:, None] * way
    apart = np.hypot(*away.T)
    here = apart < nearest
    nearest[here] = apart[here]
    right = (away[:, 0] * way[1] - away[:, 1] * way[0]) * np.sign(along @ way)
    out[here] = right[here]
  return out


def stretches(t, holds, break_m):
  """(first, last) of each stretch where `holds`, `t` ascending, over breaks up to `break_m`."""
  at = np.flatnonzero(holds)
  if len(at) == 0:
    return []
  parts = np.split(at, np.flatnonzero(np.diff(t[at]) > break_m) + 1)
  return [(int(p[0]), int(p[-1])) for p in parts]


class Decks:
  """The runs of a request and what is known of them so far, a column a station."""

  def __init__(self, request, source):
    self.r = request
    self.runs = request['runs']
    self.st = lay_stations(self.runs, request['stationM'])
    self.pairs = pair_up(self.st)
    self.kinds = np.array([run['kind'] for run in self.runs])
    # a busway is painted as a path, and as wide as a street
    paints = [
      'service' if run['kind'] == 'road' and run['paint'] == 'path' else run['paint']
      for run in self.runs
    ]
    self.half = np.array([request['widthM'][p] / 2 for p in paints])[self.st.run_of]
    self.joins = self._joins()
    self.over_street = self._over_street()
    n = len(self.st.t)
    self.left, self.right = self.half.copy(), self.half.copy()
    stacks = self.stacks(np.full(n, np.inf))
    wants = np.zeros(n, bool)
    wants[list(stacks)] = True
    self.sections = read_sections(
      source,
      {
        'place': self.st.place,
        'along': self.st.along,
        'middle': np.minimum(MIDDLE_M, self.half),
        'wants_shoulder': wants,
      },
      request['strip'],
      request['lower'],
      request['jobs'],
    )
    self.floor = self._floor()
    ground = np.array([s.ground for s in self.sections])
    self.ground = np.where(np.isfinite(ground), ground, self.floor)
    self.z, self.kind = np.full(n, np.nan), np.full(n, '', object)
    self.active = np.ones(len(self.runs), bool)  # a gap until it is found to be none
    self.on = {}
    self._use()

  def _joins(self):
    """{(run, other run): [metres along the first]} of the connectors two runs share."""
    at = collections.defaultdict(list)
    for k, run in enumerate(self.runs):
      for c in run['connectors']:
        at[c['id']].append((k, c['alongM']))
    self.runs_at = {id: {k for k, _ in here} for id, here in at.items()}
    joins = collections.defaultdict(list)
    self.nodes = [here for here in at.values() if len(here) > 1]
    for here in self.nodes:
      for k, m in here:
        for other, _ in here:
          if other != k:
            joins[k, other].append(m)
    return joins

  def _crossings(self, k):
    """(metres along, kind) of what run `k` crosses, but beside its ends."""
    run = self.runs[k]
    last = run['line'][-1][2] - NEAR_END_M
    return [(c['alongM'], c['kind']) for c in run['crosses'] if NEAR_END_M <= c['alongM'] <= last]

  def _over_street(self):
    """The stations of flagged runs at a road or rail they cross."""
    st = self.st
    out = np.zeros(len(st.t), bool)
    for k in np.flatnonzero([run['flagged'] for run in self.runs]):
      for m, kind in self._crossings(k):
        if kind != 'path':
          out[st.runs[k]] |= np.abs(st.t[st.runs[k]] - m) <= STREET_M
    return out & st.inside

  def _apart(self, one, other):
    """Whether each pair is over JOIN_M from any place where their runs join."""
    st = self.st
    out = np.ones(len(one), bool)
    for i, (a, b) in enumerate(zip(one, other)):
      for m in self.joins.get((st.run_of[a], st.run_of[b]), ()):
        if abs(st.t[a] - m) <= JOIN_M:
          out[i] = False
    return out

  def _floor(self):
    """The ground at each station: the class 2 nearest to it; the USGS elevation where there is
    no point at all; on a straight grade between those, as over water."""
    beside = np.array([s.beside for s in self.sections])
    empty = np.array([s.points == 0 for s in self.sections])
    floor = np.where(np.isnan(beside) & empty, np.nan, beside)
    needs = np.zeros(len(floor), bool)
    for run in self.st.runs:
      needs[run] = empty[run] | np.isnan(beside[run]).all()
    needs &= np.isnan(beside)
    self.empty = empty
    if needs.any():
      floor[needs] = elevation_at(self.r['usgs'], self.st.place[needs])
    for run in self.st.runs:
      known = np.isfinite(floor[run])
      if known.any() and not known.all():
        floor[run] = np.interp(self.st.t[run], self.st.t[run][known], floor[run][known])
    return floor

  def _within(self, pairs, margin):
    """The pairs whose first station lies over the deck of the second, and `margin` past it."""
    left, right = self.left[pairs.other], self.right[pairs.other]
    return (pairs.aside >= -left - margin) & (pairs.aside <= right + margin)

  def stacks(self, reach=None):
    """{station: (the station over it, whether that is of a higher level)} where a run lies under
    another for STACK_M or more, the road past its ends included, or for any length where it is
    given how far under. The two may change levels where they share one deck."""
    st, p = self.st, self.pairs
    within = np.abs(p.aside) <= reach[p.other] if reach is not None else self._within(p, ASIDE_M)
    rise = st.level[p.other] - st.level[p.one]
    k = np.flatnonzero(within & (p.parallel >= PARALLEL) & (rise >= 0))
    k = k[self._apart(p.one[k], p.other[k])]
    found = {}
    over = collections.defaultdict(list)
    for i in k:
      over[st.run_of[p.one[i]], st.run_of[p.other[i]]].append(i)
    for pair in sorted(over):
      i = np.array(over[pair])
      i = i[np.argsort(st.t[p.one[i]], kind='stable')]
      t = st.t[p.one[i]]
      for first, last in stretches(t, np.ones(len(i), bool), BREAK_M):
        here = i[first : last + 1]
        is_long = t[last] - t[first] >= STACK_M or self._down(p.one[here[0]]) is not None
        if not is_long or not (rise[here][st.inside[p.one[here]]] > 0).any():
          continue
        for j in here:
          one = p.one[j]
          if one not in found or rise[j] > found[one][1]:
            found[one] = (p.other[j], rise[j])
    return {one: (other, rise > 0) for one, (other, rise) in found.items()}

  def _use(self):
    """The stations that count: those of active runs, and of the road past an end no deck meets."""
    st = self.st
    self.used = self.active[st.run_of].copy()
    for k in np.flatnonzero(self.active):
      run = st.runs[k]
      for end, past in ((0, st.t[run] < 0), (1, st.t[run] > self.runs[k]['line'][-1][2])):
        if self.is_met(k, end):
          self.used[run] &= ~past

  def surfaces(self, i):
    """What station i may take by itself."""
    if not self.used[i]:
      return []
    s, strip = self.sections[i], self.r['strip']
    # where two decks show, a run of a higher level is the upper one unless the way there jumps
    above = range(len(s.layers) - 1, -1, -1) if self.st.level[i] > 1 else [0] * len(s.layers)
    found = [Surface(a.z, 0.05 * n, 'measured') for a, n in zip(s.layers, above)]
    if not self.st.inside[i]:
      if np.isfinite(s.ground):
        found.append(Surface(s.ground, 0.3, 'road'))
      elif s.points == 0 and np.isfinite(self.floor[i]):
        found.append(Surface(self.floor[i], 0.3, 'elevation'))
      return found
    if not found:
      from_m, to_m = self.floor[i] + strip['fromM'], self.floor[i] + strip['toM']
      found = [Surface(z, 0.05, 'recovered') for z in s.strips if from_m < z < to_m]
      if np.isfinite(s.ground) and not self.over_street[i]:
        found.append(Surface(s.ground, 0.5, 'ground'))
    return found

  def take(self, k, found):
    """A surface for each station of run `k`. The road past its ends may go on under it: that may
    choose between two decks, but not put the run on the street. Where it would, the run's own
    stations take theirs first."""
    run, inside = self.st.runs[k], self.st.inside[self.st.runs[k]]
    t, step_m = self.st.t[run], self.r['strip']['stepM']
    path = lambda found: cheapest_path(t, found, self.r['freeGrade'], step_m)
    taken = path(found)
    own = path([at if is_own else [] for is_own, at in zip(inside, found)])
    decks = lambda way: [i for i, s in enumerate(way) if s and inside[i] and s.kind != 'ground']
    on_deck, own_deck = decks(taken), decks(own)
    is_strip = own_deck and all(own[i].kind == 'recovered' for i in own_deck)
    is_seen = own_deck and (not is_strip or t[own_deck[-1]] - t[own_deck[0]] >= STRIP_M)
    if is_seen and 2 * len(on_deck) < len(own_deck):
      kept = [[s._replace(cost=KEPT)] if s else [] for s in own]
      taken = path([k if is_own else at for k, is_own, at in zip(kept, inside, found)])
      self._drop_street(np.flatnonzero(inside), found, taken)
    self.z[run] = [s.z if s else np.nan for s in taken]
    self.kind[run] = [s.kind if s else '' for s in taken]

  def _drop_street(self, own, found, taken):
    """Past an end, class 2 that is passed over for BREAK_M is a street under the bridge, and so
    is what comes after it, however gentle the way down to it."""
    for outwards in (range(own[0] - 1, -1, -1), range(own[-1] + 1, len(taken))):
      passed = 0
      for i in outwards:
        if passed > BREAK_M:
          taken[i] = None
        elif taken[i]:
          passed = 0
        elif any(s.kind in ('road', 'elevation') for s in found[i]):
          passed += self.r['stationM']

  def _edges(self, z):
    """How far each station's deck goes to either side, and how far it hides what is under it: as
    class 17 at height `z` does, or half the usual width."""
    self.left, self.right = self.half.copy(), self.half.copy()
    self.hides_left, self.hides_right = self.half.copy(), self.half.copy()
    for i in np.flatnonzero(np.isfinite(z)):
      for layer in self.sections[i].layers:
        if abs(layer.z - z[i]) < 0.01 and np.isfinite(layer.left):
          self.left[i], self.right[i] = layer.left, layer.right
          self.hides_left[i], self.hides_right[i] = layer.hides_left, layer.hides_right

  def _shoulder(self, i, top):
    """(metres the lower deck at i is below `top`, whether class 17 shows it), or None."""
    lower = self.r['lower']
    for z, is_deck in zip(self.sections[i].shoulder or (), (True, False)):
      down = np.sort(top - z)
      down = down[(down > lower['fromM']) & (down < lower['toM'])]
      if len(down) < lower['points']:
        continue
      first, count = densest(down, lower['flatM'])
      if count >= lower['points']:
        return float(np.median(down[first : first + count])), is_deck
    return None

  def _down(self, i):
    """How far station i lies under the road over it where that is measured, or None."""
    return (self.runs[self.st.run_of[i]].get('placed') or {}).get('downM')

  def _lower(self, stacked, top_of):
    """The height of the lower deck at each stacked station: as far down as it is given; else the
    median of what is read near it, of class 17 alone where there is enough of that. {station:
    (height, kind)}"""
    st, lower = self.st, self.r['lower']
    read = {i: self._shoulder(i, top_of[i]) for i in stacked if self._down(i) is None}
    found = {}
    for i in stacked:
      if (down := self._down(i)) is not None:
        found[i] = top_of[i] - down, 'lower'
        continue
      run = st.runs[st.run_of[i]]
      near = [
        read[j]
        for j in range(run.start, run.stop)
        if abs(st.t[j] - st.t[i]) <= lower['eitherWayM'] and read.get(j)
      ]
      decks = [down for down, is_deck in near if is_deck]
      down = decks if len(decks) >= STACK_STATIONS else [d for d, _ in near]
      if len(down) >= STACK_STATIONS:
        found[i] = top_of[i] - float(np.median(down)), 'lower'
      else:
        found[i] = top_of[i] - lower['elseM'], 'lower-unseen'
    return found

  def read(self):
    """Takes a surface for each station: first each run by itself, then again where another is over
    it, which hides it."""
    st, p = self.st, self.pairs
    for k in range(len(self.runs)):
      self.take(k, [self.surfaces(i) for i in range(st.runs[k].start, st.runs[k].stop)])
    self._edges(self.z)

    first = self.z.copy()
    shows = lambda i, z: any(abs(a.z - z) < SAME_LAYER_M for a in self.sections[i].layers)
    # A deck that crosses over a run, or over its approach, is not the run's own.
    higher = np.where(
      st.inside[p.one],
      (st.level[p.other] > st.level[p.one]) & (p.parallel < PARALLEL),
      self.floor[p.one] < first[p.other] - OVER_GROUND_M,
    )
    k = np.flatnonzero(higher & self._within(p, ASIDE_M) & np.isfinite(first[p.other]))
    k = k[self._apart(p.one[k], p.other[k])]
    hidden = collections.defaultdict(list)
    for one, other in zip(p.one[k], p.other[k]):
      if shows(one, first[other]):
        hidden[one].append(first[other])
    stacked = {
      i: (other, is_higher)
      for i, (other, is_higher) in self.stacks().items()
      # one given how far under is there whatever its own section shows
      if np.isfinite(first[other]) and (self._down(i) is not None or shows(i, first[other]))
    }
    top_of = {i: first[other] for i, (other, _) in stacked.items()}
    lower = self._lower(sorted(stacked), top_of)
    for k in sorted({int(st.run_of[i]) for i in (*hidden, *stacked)}):
      found = []
      for i in range(st.runs[k].start, st.runs[k].stop):
        own = [
          s
          for s in self.surfaces(i)
          if s.kind != 'measured' or all(abs(s.z - z) >= SAME_LAYER_M for z in hidden.get(i, ()))
        ]
        if i in stacked and st.inside[i]:
          is_higher = stacked[i][1]
          own = [
            s._replace(cost=0.1) if is_higher and abs(s.z - top_of[i]) < SAME_LAYER_M else s
            for s in own
          ]
          if self._down(i) is not None:
            own = []  # what shows there is the truss
          own.append(Surface(lower[i][0], 0.02 if is_higher else 0.5, lower[i][1]))
        found.append(own)
      self.take(k, found)
    # a lower deck is as wide as the one over it
    is_lower = np.isin(self.kind, ('lower', 'lower-unseen'))
    self._edges(np.where(is_lower, [top_of.get(i, np.nan) for i in range(len(first))], self.z))

  def is_met(self, k, end):
    """Whether another deck goes on from a run's end: all the runs of a set that closes it stand."""
    return any(self.active[closers].all() for closers in self.runs[k]['closedBy'][end])

  def solve(self, raised=(), ties=()):
    """The heights of the active runs, `raised` stations (each with its height) held there, and
    each pair of `ties` at one height."""
    st = self.st
    used = self.used
    same = []
    for here in self.nodes:
      at = [nearest_station(st, k, m) for k, m in here if self.active[k]]
      same += [(at[0], i) for i in at[1:]]
    unknown_of = one_unknown(len(st.t), same)

    rows = Rows()
    read = used & (self.kind != '')
    i = np.flatnonzero(read)
    weights = [WEIGHTS[kind] for kind in self.kind[i]]
    rows.add(i[:, None], 1, self.z[i], weights, is_reading=True)
    for held, weight in ((raised, TIE), (self._bare_ends(read, same, ties), ELEVATION)):
      if held:
        at, z = zip(*held)
        rows.add(np.array(at)[:, None], 1, z, weight, is_reading=weight == ELEVATION)
    if ties:
      rows.add(np.array(ties), [1, -1], 0, TIE)
    i = np.flatnonzero(used[:-1] & used[1:] & (st.run_of[:-1] == st.run_of[1:]))
    rows.add(np.column_stack([i, i + 1]), [1, -1], 0, LEVEL)
    i = i[used[i + 1] & np.isin(i + 1, i)]
    triples = np.column_stack([i, i + 1, i + 2])
    self._bend(rows, triples)
    for k in np.flatnonzero(self.active):
      for end, past in enumerate(self.runs[k].get('continues') or ()):
        if past:
          self._bend_over(rows, (k, end), past)
    self.h = solve(rows, unknown_of)
    return self.h

  def _bend(self, rows, triples):
    a, b, c = triples.T
    t = self.st.t
    add_bends(rows, triples, t[b] - t[a], t[c] - t[b], self.r['smoothing'])

  def _bend_over(self, rows, one, other):
    """A gap that is a bridge runs on from its neighbour as one deck."""
    ends = []
    for k, end in (one, other):
      run = np.flatnonzero(self.st.inside[self.st.runs[k]]) + self.st.runs[k].start
      ends.append(run[[1, 0]] if end == 0 else run[[-2, -1]])
    (a, at), (c, there) = ends
    before, after = abs(self.st.t[at] - self.st.t[a]), abs(self.st.t[c] - self.st.t[there])
    triple = np.array([[a, at, c]])
    add_bends(rows, triple, np.array([before]), np.array([after]), self.r['smoothing'])

  def _bare_ends(self, read, same, ties):
    """The ground at both ends of runs that no reading reaches, not through another deck either."""
    st = self.st
    links = [(st.run_of[a], st.run_of[b]) for a, b in (*same, *ties)]
    group = one_unknown(len(self.runs), links)
    reached = set(group[st.run_of[read]])
    out = []
    for k in np.flatnonzero(self.active):
      if group[k] in reached:
        continue
      own = np.flatnonzero(st.inside[st.runs[k]]) + st.runs[k].start
      out += [(i, self.floor[i]) for i in (own[0], own[-1])]
    return [e for e in out if np.isfinite(e[1])]

  def settle_gaps(self):
    """A gap is a bridge when it is known for one, or both its ends are well over the ground and
    class 17 shows on more than half its way. Under another deck it is that one which shows."""
    shows = np.array([bool(s.layers) for s in self.sections])
    for k, run in enumerate(self.runs):
      if run['flagged'] or run['joined']:
        continue
      own = np.flatnonzero(self.st.inside[self.st.runs[k]]) + self.st.runs[k].start
      ends = own[[0, -1]]
      up = (self.h[ends] - self.floor[ends] > OVER_GROUND_M).all()
      self.active[k] = up and shows[own].mean() > 0.5

  def clearances(self):
    """(station, least height) at each crossing on a long unseen stretch."""
    st, clear = self.st, self.r['clearM']
    out = []
    for k in np.flatnonzero(self.active):
      own = np.flatnonzero(st.inside[st.runs[k]]) + st.runs[k].start
      t, seen = st.t[own], self.kind[own] != ''
      length = t[-1]
      # each station's stretch between the seen ones round it
      before = np.maximum.accumulate(np.where(seen, t, 0))
      after = np.minimum.accumulate(np.where(seen, t, length)[::-1])[::-1]
      worked_out = ~seen & ((after - before > self.r['fillM']) | ~seen.any())
      for m, kind in self._crossings(k):
        i = int(np.abs(t - m).argmin())
        if worked_out[i]:
          out.append((own[i], self.floor[own[i]] + clear[kind]))
    return out

  def short(self, clearances):
    return [(i, top) for i, top in clearances if self.h[i] < top - SHORT_M]

  def carried(self):
    """{station: (the road station whose deck it lies on)} of paths and rail on a road's deck."""
    st, p = self.st, self.pairs
    kind = self.kinds[st.run_of]
    k = np.flatnonzero(
      st.inside[p.one]
      & (kind[p.one] != 'road')
      & (kind[p.other] == 'road')
      & self.active[st.run_of[p.one]]
      & self.active[st.run_of[p.other]]
      & (p.parallel >= SIDE_BY_SIDE)
      & self._within(p, ASIDE_M)
      & (np.abs(self.h[p.one] - self.h[p.other]) < SAME_DECK_M)
    )
    on = {}
    for i in k[np.argsort(np.abs(p.aside[k]), kind='stable')]:
      on.setdefault(int(p.one[i]), int(p.other[i]))
    return on

  def _is_hanging(self, i):
    """Whether station `i` is off the ground, though the cloud shows nothing there as high as its
    deck. What shows higher may hide the deck."""
    over = self.h[i] - self.ground[i]
    shown = max((high for _, high in self.sections[i].shows), default=-np.inf)
    return over < -OFF_GROUND_M or (over > OFF_GROUND_M and shown < self.h[i])

  def land_free_ends(self, crossings):
    """Lets the ends of paths that hang in the air, or lie under the ground, down to the ground:
    straight from the nearest station that shows a deck, joins another run or is one of
    `crossings`, unless that is steeper than a stair."""
    st = self.st
    fixed = np.isin(self.kind, NO_DECK, invert=True)
    fixed[[*crossings, *self.on]] = True
    for here in self.nodes:
      joined = [nearest_station(st, k, m) for k, m in here if self.active[k]]
      if len({st.run_of[i] for i in joined}) > 1:
        fixed[joined] = True
    for k in np.flatnonzero(self.active & ~self.grounded & (self.kinds == 'path')):
      stations = np.arange(st.runs[k].start, st.runs[k].stop)
      own = stations[st.inside[stations]]
      cut = self.runs[k]['atEdge']
      hangs = [
        e for e in (0, -1) if not (fixed[own[e]] or cut[e]) and self._is_hanging(own[e])
      ]
      top = self.h.copy()
      top[own[hangs]] = self.ground[own[hangs]]
      for end in hangs:
        way = own if end == 0 else own[::-1]
        way = way[: [*np.flatnonzero(fixed[way]), len(way) - 1][0] + 1]
        away, ends = np.abs(st.t[way] - st.t[way[0]]), way[[0, -1]]
        if abs(top[ends[1]] - top[ends[0]]) > STAIR_GRADE * away[-1]:
          continue
        self.h[way] = np.interp(away, away[[0, -1]], top[ends])
        self.kind[way[:-1]] = ''
        past = stations[st.t[stations] < 0 if end == 0 else st.t[stations] > st.t[own[-1]]]
        self.h[past] = self.ground[past]
        self.grounded[k] = (self.h[own] - self.floor[own] <= self.r['onGroundM']).all()

  def widths(self, on):
    """Each side to its measured edge or halfway to a neighbour, as medians along the run; of a run
    with a given place, as far from its axis as it is given."""
    st, p = self.st, self.pairs
    kind = self.kinds[st.run_of]
    away = st.place[p.other] - st.place[p.one]
    aside = away[:, 0] * st.along[p.one][:, 1] - away[:, 1] * st.along[p.one][:, 0]
    k = (
      st.inside[p.one]
      & self.active[st.run_of[p.other]]
      & (p.parallel >= SIDE_BY_SIDE)
      & (kind[p.other] != 'path')
      & ~np.isin(p.other, list(on))
      & (np.abs(self.h[p.one] - self.h[p.other]) <= NEIGHBOUR_M)
    )
    for side, column in ((aside < 0, self.left), (aside >= 0, self.right)):
      np.minimum.at(column, p.one[k & side], np.abs(aside[k & side]) / 2)
      narrow = kind == 'path'
      column[narrow] = self.half[narrow]
      column[list(on)] = self.half[list(on)]
      for run in st.runs:
        own = np.flatnonzero(st.inside[run]) + run.start
        column[own] = ndimage.median_filter(column[own], WIDTH_STATIONS, mode='nearest')
    for run, stations in zip(self.runs, st.runs):
      if placed := run.get('placed'):
        own = np.flatnonzero(st.inside[stations]) + stations.start
        right = right_of(placed['axis'], st.place[own], st.along[own])
        self.left[own], self.right[own] = placed['sideM'] + right, placed['sideM'] - right

  def on_ground(self, raised):
    """The runs that are never `onGroundM` over the ground: boardwalks, culverts, embankments. Not
    one of class 17 with no class 2 beside it, which is over water, nor one that goes on into a
    deck."""
    st = self.st
    out = np.zeros(len(self.runs), bool)
    part = {k for k in np.flatnonzero(self.active) if not self.runs[k]['flagged']}
    part |= {past[0] for k in part for past in self.runs[k].get('continues') or () if past}
    lifted = {int(st.run_of[i]) for i, _ in raised}
    shows = np.array([bool(s.layers) for s in self.sections])
    over_water = shows & np.array([np.isnan(s.beside) for s in self.sections])
    is_deck = set()
    for k in np.flatnonzero(self.active):
      own = np.flatnonzero(st.inside[st.runs[k]]) + st.runs[k].start
      over = self.h[own] - self.floor[own]
      if shows[own].mean() > 0.5:
        is_deck.add(k)
      is_low = (over <= self.r['onGroundM']).all() and over_water[own].mean() <= 0.5
      out[k] = is_low and k not in part and k not in lifted
    goes_on = [
      k
      for k in np.flatnonzero(out)
      if k in is_deck
      and any(
        self.active[other] and not out[other] and other in is_deck
        for end in (0, -1)
        for other in self.runs_at[self.runs[k]['connectors'][end]['id']]
        if other != k and (self.runs[k]['kind'] == 'path' or self.kinds[other] != 'path')
      )
    ]
    out[goes_on] = False
    return out

  def work_out(self):
    """Reads, solves, and settles what depends on the heights: the gaps, the raised stretches, the
    paths on decks and the runs on the ground; then solves with those."""
    st = self.st
    self.read()
    self.solve()
    self.settle_gaps()
    self._use()
    self.read()
    self.solve()
    clearances = self.clearances()
    raised = self.short(clearances)
    self.grounded = self.on_ground(raised)
    self.on = {i: j for i, j in self.carried().items() if not self.grounded[st.run_of[i]]}
    grounded = self.grounded[st.run_of] & st.inside
    self.z[grounded] = self.ground[grounded]
    self.kind[grounded] = 'ground'
    self.z[list(self.on)], self.kind[list(self.on)] = np.nan, ''
    # one that is raised may lower the next
    clearances = [c for c in clearances if not grounded[c[0]] and c[0] not in self.on]
    raised = [c for c in raised if c in clearances]
    for _ in range(RAISE_ROUNDS):
      self.solve(raised, list(self.on.items()))
      short = [c for c in self.short(clearances) if c not in raised]
      if not short:
        break
      raised += short
    for i, j in self.on.items():
      road = st.runs[st.run_of[j]]
      road = np.flatnonzero(st.inside[road]) + road.start
      along = st.t[j] + (st.place[i] - st.place[j]) @ st.along[j]
      self.h[i] = np.interp(along, st.t[road], self.h[road])
    self.land_free_ends([i for i, _ in clearances])
    self.widths(self.on)

  def result(self):
    """(RunHeights a run, measured.json, unseen.json, stats.json)"""
    st = self.st
    out = []
    metres = collections.defaultdict(collections.Counter)
    for k, run in enumerate(self.runs):
      row = {'id': run['id'], 'isBridge': bool(self.active[k]), 'stations': []}
      row |= {'onGround': bool(self.grounded[k]), 'approachTopM': [[], []]}
      out.append(row)
      if not self.active[k]:
        continue
      here = np.arange(st.runs[k].start, st.runs[k].stop)
      own = here[st.inside[here]]
      for i in own:
        kind = 'carried' if i in self.on else self.kind[i]
        row['stations'].append(
          {
            'alongM': round(float(st.t[i]), 3),
            'topM': round(float(self.h[i]), 3),
            'leftM': round(float(self.left[i]), 2),
            'rightM': round(float(self.right[i]), 2),
            'rule': RULES.get(kind, kind),
            'on': self.runs[st.run_of[self.on[i]]]['id'] if i in self.on else None,
          }
        )
        metres[run['paint']][kind or 'unseen'] += st.t[own[-1]] / len(own)
      before = here[(st.t[here] < 0) & self.used[here]][::-1]
      after = here[(st.t[here] > st.t[own[-1]]) & self.used[here]]
      row['approachTopM'] = [[round(float(v), 3) for v in self.h[i]] for i in (before, after)]
    stats = {
      'runs': int(self.active.sum()),
      'gapsJoined': [r['id'] for r, a in zip(self.runs, self.active) if a and not r['flagged']],
      'gapsLeft': [r['id'] for r, a in zip(self.runs, self.active) if not a],
      'onGround': int(self.grounded.sum()),
      'metres': {
        paint: {kind: round(m) for kind, m in sorted(by.items())}
        for paint, by in sorted(metres.items())
      },
    }
    under = self.under_a_deck()
    return out, self.seen_from_above(under), self.unseen(under), stats

  def under_a_deck(self):
    """The stations another deck hides from above."""
    st, p = self.st, self.pairs
    under = np.zeros(len(st.t), bool)
    over = self.h[p.other] > self.h[p.one] + SAME_LAYER_M
    left, right = (a[p.other] + EDGE_SHOWS_M for a in (self.hides_left, self.hides_right))
    hides = over & (p.aside >= -left) & (p.aside <= right) & self.active[st.run_of[p.other]]
    under[p.one[hides]] = True
    return under

  def seen_from_above(self, under):
    """Of each run the highest class 17 surface at its stations, but those under another deck."""
    st = self.st
    lng, lat = TO_LNGLAT.transform(*st.place.T)
    out = []
    for k in np.flatnonzero(self.active):
      at = [
        [round(float(lng[i]), 7), round(float(lat[i]), 7), round(self.sections[i].top, 2)]
        for i in range(st.runs[k].start, st.runs[k].stop)
        if st.inside[i] and not under[i] and np.isfinite(self.sections[i].top)
      ]
      if at:
        out.append({'paint': self.runs[k]['paint'], 'at': at})
    return out

  def unseen(self, under):
    """Of each run with a slab the stations over OFF_GROUND_M up where no point shows it."""
    st = self.st
    lng, lat = TO_LNGLAT.transform(*st.place.T)
    ground, out = self.ground, []
    for k in np.flatnonzero(self.active & ~self.grounded):
      at = []
      for i in range(st.runs[k].start, st.runs[k].stop):
        top = self.h[i]
        if not st.inside[i] or i in self.on or not top - ground[i] > OFF_GROUND_M:
          continue
        if any(low <= top <= high for low, high in self.sections[i].shows):
          continue
        why = 'no point' if self.empty[i] else 'under a deck' if under[i] else 'not seen'
        place = round(float(lng[i]), 7), round(float(lat[i]), 7)
        at.append([*place, round(float(top), 2), round(float(ground[i]), 2), why])
      if at:
        out.append({'id': self.runs[k]['id'], 'paint': self.runs[k]['paint'], 'at': at})
    return out


def _write(folder, name, rows):
  path = os.path.join(folder, name)
  with open(f'{path}.part', 'w') as f:
    f.write('[\n' + ',\n'.join(json.dumps(row) for row in rows) + '\n]\n')
  os.replace(f'{path}.part', path)


def measure(request, source):
  decks = Decks(request, source)
  decks.work_out()
  return decks.result()


def main(argv=None):
  ap = argparse.ArgumentParser(
    prog='python -m sfh_decks.heights', description=__doc__.split('\n')[0]
  )
  ap.add_argument('--request', required=True)
  ap.add_argument('--las', nargs='+', help='EPSG:3857 LAS/LAZ files used instead of the EPT')
  args = ap.parse_args(argv)
  with open(args.request) as f:
    request = json.load(f)
  source = LasSource(args.las) if args.las else Ept(**request['ept'])
  heights, measured, unseen, stats = measure(request, source)
  os.makedirs(request['out'], exist_ok=True)
  _write(request['out'], 'heights.json', heights)
  _write(request['out'], 'measured.json', measured)
  _write(request['out'], 'unseen.json', unseen)
  with open(os.path.join(request['out'], 'stats.json'), 'w') as f:
    json.dump(stats, f, indent=2)
  print(f'decks: {json.dumps(stats)}', flush=True)
  return 0


if __name__ == '__main__':
  # Run through the importable module so worker processes can unpickle its functions.
  from sfh_decks import heights as _self

  sys.exit(_self.main())
