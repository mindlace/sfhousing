"""Deck heights and widths from small made-up runs and point scenes, metres from one place."""

import json

import numpy as np
import pytest
from pyproj import Transformer
from test_ground_surface import write_usgs
from test_rasterize import write_las

from sfh_decks import heights
from sfh_lidar.rasterize import LasSource

X0, Y0 = 101 * 500, 53 * 500
TO_LNGLAT = Transformer.from_crs('EPSG:7131', 'EPSG:4326', always_xy=True)
STREET, DECK, OTHER = 2, 17, 1
NUMBERS = {
  'stationM': 2,
  'fillM': 150,
  'freeGrade': 0.1,
  'smoothing': 60,
  'onGroundM': 1,
  'strip': {
    'fromM': 2,
    'toM': 20,
    'withinM': 1.5,
    'points': 8,
    'flatM': 0.25,
    'share': 0.6,
    'stepM': 0.3,
  },
  'lower': {
    'withinM': 15,
    'fromM': 5.5,
    'toM': 10.5,
    'points': 8,
    'flatM': 0.3,
    'eitherWayM': 30,
    'elseM': 8,
  },
  'clearM': {'road': 6.4, 'rail': 6.4, 'path': 3.5},
  'widthM': {
    'highway': 14.8,
    'link': 9.3,
    'major': 10.3,
    'minor': 10.3,
    'service': 10.3,
    'rail': 3,
    'path': 3,
  },
}


def surface(x, y, z, cls):
  """Points every half metre over x and y, each (from, to), at height `z`, a number or of (x, y)."""
  gx, gy = np.meshgrid(np.arange(x[0] + 0.25, x[1], 0.5), np.arange(y[0] + 0.25, y[1], 0.5))
  gx, gy = gx.ravel(), gy.ravel()
  height = z(gx, gy) if callable(z) else np.full(gx.size, float(z))
  return np.column_stack([gx, gy, height, np.full(gx.size, cls)])


def measured_line(*places):
  """[lng, lat, metres along] of a line through `places`."""
  xy = np.array(places, float)
  along = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(xy, axis=0).T))])
  lng, lat = TO_LNGLAT.transform(xy[:, 0] + X0, xy[:, 1] + Y0)
  return [[float(a), float(b), float(m)] for a, b, m in zip(lng, lat, along)]


def run(name, start, end, *, past=(0, 0), joins=(None, None), level=1, crosses=(), **fields):
  """A straight run; `past` is how far its road is known past each end, `joins` its ends' names."""
  start, end = np.array(start, float), np.array(end, float)
  length = float(np.hypot(*(end - start)))
  step = (end - start) / length
  out = [(start, start - past[0] * step), (end, end + past[1] * step)]
  ends = [join or f'{name}{i}' for i, join in enumerate(joins)]
  return {
    'id': name,
    'paint': 'highway',
    'kind': 'road',
    'flagged': True,
    'joined': False,
    'levels': [[0, level]],
    'connectors': [{'id': ends[0], 'alongM': 0}, {'id': ends[1], 'alongM': length}],
    'crosses': [{'alongM': m, 'kind': kind} for m, kind in crosses],
    'line': measured_line(start, end),
    'approaches': [measured_line(*line) if far else [] for line, far in zip(out, past)],
    'continues': None,
    'atEdge': [False, False],
    **fields,
  }


def with_closers(runs):
  """The runs, each with a `closedBy`: where a test gives none, any other run at an end closes it,
  but no path a road or rail."""

  def closers(k, end):
    here = runs[k]['connectors'][-end]['id']
    return [
      [j]
      for j, other in enumerate(runs)
      if j != k
      and any(c['id'] == here for c in other['connectors'])
      and (other['kind'] != 'path' or runs[k]['kind'] == 'path')
    ]

  return [{'closedBy': [closers(k, 0), closers(k, 1)], **run} for k, run in enumerate(runs)]


@pytest.fixture
def decks_of(tmp_path):
  """(heights by run id, measured.json) of runs over a point cloud."""

  def measure(runs, *points, jobs=1):
    x, y, z, cls = np.vstack(points).T
    path = tmp_path / 'points.las'
    write_las(path, x + X0, y + Y0, z, cls, np.ones(x.size), np.ones(x.size))
    usgs = write_usgs(tmp_path / 'usgs.tif', lambda lng, lat: np.zeros_like(lng))
    request = {**NUMBERS, 'runs': with_closers(runs), 'usgs': str(usgs), 'jobs': jobs}
    found, measured, unseen, _ = heights.measure(request, LasSource([str(path)]))
    measure.unseen = unseen
    return {h['id']: h for h in found}, measured

  return measure


def column(run_heights, name, from_m=0, to_m=1e9):
  return np.array([s[name] for s in run_heights['stations'] if from_m <= s['alongM'] <= to_m])


def rules(run_heights, from_m=0, to_m=1e9):
  return {s['rule'] for s in run_heights['stations'] if from_m <= s['alongM'] <= to_m}


def test_a_station_takes_the_deck_and_not_a_truck_on_it_or_the_street(decks_of):
  street = surface((-20, 120), (-20, 20), 0, STREET)
  whole = surface((0, 100), (-7, 7), 10, DECK)
  # one truck is no deck to the cloud, the other is, and hides the deck
  over = (whole[:, 0] > 50) & (whole[:, 0] < 62) & (np.abs(whole[:, 1]) < 3.5)
  trucks = [surface((20, 32), (-2, 2), 13.5, OTHER), surface((50, 62), (-3.5, 3.5), 13.5, DECK)]
  found, _ = decks_of([run('a', (0, 0), (100, 0))], street, whole[~over], *trucks)
  assert column(found['a'], 'topM') == pytest.approx(10, abs=0.05)
  assert rules(found['a'], 0, 48) == {'measured'}


def test_a_flat_strip_12_m_up_is_a_bridge_and_a_tree_is_not(decks_of):
  street = surface((-20, 120), (-60, 20), 0, STREET)
  strip = surface((0, 100), (-1.5, 1.5), 12, OTHER)
  tree = np.repeat(surface((0, 100), (-42, -38), 0, OTHER), 6, axis=0)
  tree[:, 2] = np.random.default_rng(1).uniform(3, 9, len(tree))
  path = {'paint': 'path', 'kind': 'path'}
  runs = [run('bridge', (0, 0), (100, 0), **path), run('tree', (0, -40), (100, -40), **path)]
  found, _ = decks_of(runs, street, strip, tree)
  assert column(found['bridge'], 'topM') == pytest.approx(12, abs=0.05)
  assert rules(found['bridge']) == {'recovered'}
  assert not found['bridge']['onGround']
  assert column(found['tree'], 'topM') == pytest.approx(0, abs=0.05)
  assert found['tree']['onGround']


def stacked(length=200):
  """A deck at 20 m over another run, on one line."""
  runs = [run('over', (0, 0), (length, 0), level=2), run('under', (0, 0.5), (length, 0.5))]
  street = [surface((-20, length + 20), y, 0, STREET) for y in ((-24, -16), (16, 24))]
  return runs, [*street, surface((0, length), (-8, 8), 20, DECK)]


def test_the_street_an_approach_runs_on_does_not_pull_a_bridge_down(decks_of):
  # the street goes on under both bridges, and past their ends for 100 m
  street = surface((-120, 160), (-80, 20), 0, STREET)
  strips = [surface(x, (-1.5, 1.5), 10, OTHER) for x in ((0, 8), (13, 26))]
  # class 17 goes on for 20 m past the mapped end
  deck = surface((0, 46), (-61.5, -58.5), 9, DECK)
  path = {'paint': 'path', 'kind': 'path', 'past': (100, 100)}
  runs = [run('strip', (0, 0), (26, 0), **path), run('deck', (0, -60), (4, -60), **path)]
  found, _ = decks_of(runs, street, *strips, deck)
  assert column(found['strip'], 'topM') == pytest.approx(10, abs=0.05)
  assert rules(found['strip'], 14, 26) == {'recovered'}
  assert column(found['deck'], 'topM') == pytest.approx(9, abs=0.05)
  assert found['deck']['approachTopM'][1][:20] == pytest.approx([9] * 20, abs=0.1)
  # nor does it come down to the street further out, at a grade a road may have
  for end in found['strip']['approachTopM']:
    assert end == pytest.approx([10] * 50, abs=0.05)


def test_the_road_past_an_end_chooses_between_two_decks_and_turns_down_a_tree(decks_of):
  land = [surface(x, (-20, 20), 5, STREET) for x in ((-60, 0), (26, 90))]
  # the run's own deck shows for half its way, one far over it for all of it
  own, over = surface((0, 12), (-2, 2), 5, DECK), surface((-5, 40), (-10, 10), 15, DECK)
  rail = {'paint': 'rail', 'kind': 'rail', 'past': (50, 50)}
  found, _ = decks_of([run('rail', (0, 0), (26, 0), **rail)], *land, own, over)
  assert column(found['rail'], 'topM') == pytest.approx(5, abs=0.1)
  # flat, 10 m up, and no longer than a branch
  street = surface((-60, 60), (-20, 20), 0, STREET)
  branch = surface((-2, 5), (-1.5, 1.5), 10, OTHER)
  path = {'paint': 'path', 'kind': 'path', 'past': (50, 50)}
  found, _ = decks_of([run('step', (0, 0), (2, 0), **path)], street, branch)
  assert column(found['step'], 'topM') == pytest.approx(0, abs=0.05)


def test_the_street_a_bridge_crosses_is_not_its_deck(decks_of):
  street = surface((-60, 90), (-20, 20), 0, STREET)
  strip = surface((10, 16), (-1.5, 1.5), 10, OTHER)
  path = {'paint': 'path', 'kind': 'path', 'past': (50, 50)}
  bridge = run('bridge', (0, 0), (26, 0), crosses=[(13, 'road')], **path)
  found, _ = decks_of([bridge], street, strip)
  assert column(found['bridge'], 'topM') == pytest.approx(10, abs=0.1)
  assert rules(found['bridge'], 10, 16) == {'recovered'}
  # a street that only meets its end is the ground it stands on
  bridge = run('bridge', (0, 0), (26, 0), crosses=[(2, 'road')], **path)
  found, _ = decks_of([bridge], street)
  assert column(found['bridge'], 'topM') == pytest.approx(0, abs=0.05)
  assert rules(found['bridge']) == {'measured'}


def test_a_gap_is_under_a_deck_of_the_lowest_level(decks_of):
  """A gap has level 0. The deck across it at level 1 is not its own, though nothing else shows."""
  street = surface((-120, 320), (-60, 60), 0, STREET)
  across = surface((110, 150), (-60, 60), 12, DECK)
  ends = [surface(x, (-7, 7), 5, DECK) for x in ((0, 100), (160, 260))]
  runs = [
    run('a', (0, 0), (100, 0), joins=(None, 'x')),
    run('gap', (100, 0), (160, 0), joins=('x', 'y'), flagged=False, joined=True, level=0),
    run('b', (160, 0), (260, 0), joins=('y', None)),
    run('across', (130, -60), (130, 60)),
  ]
  runs[1]['continues'] = [[0, 1], [2, 0]]
  found, _ = decks_of(runs, street, across, *ends)
  assert column(found['gap'], 'topM') == pytest.approx(5, abs=0.3)
  assert column(found['across'], 'topM', 0, 45) == pytest.approx(12, abs=0.05)


def test_a_lower_deck_is_read_at_the_shoulder_7_5_m_down_and_falls_to_8_m_unseen(decks_of):
  runs, points = stacked()
  shoulders = [surface((0, 200), y, 12.5, DECK) for y in ((-10, -8), (8, 10))]
  found, _ = decks_of(runs, *points, *shoulders)
  assert column(found['over'], 'topM') == pytest.approx(20, abs=0.05)
  assert column(found['under'], 'topM') == pytest.approx(12.5, abs=0.05)
  assert rules(found['under']) == {'lower'}
  # an open side with a railing: not class 17, but flat
  shoulders = [surface((0, 200), y, 12.4, OTHER) for y in ((-10, -8), (8, 10))]
  found, _ = decks_of(runs, *points, *shoulders)
  assert column(found['under'], 'topM') == pytest.approx(12.4, abs=0.05)
  found, _ = decks_of(runs, *points)
  assert column(found['under'], 'topM') == pytest.approx(12, abs=0.05)
  assert rules(found['under']) == {'lower'}


def placed(side_m, down_m, y=0.5):
  """A measured place, its axis along `y`."""
  axis = [at[:2] for at in measured_line((-40, y), (240, y))]
  return {'axis': axis, 'sideM': side_m, 'downM': down_m}


def test_a_given_lower_deck_lies_as_far_down_as_it_is_said_to(decks_of):
  runs, points = stacked()
  runs[1]['placed'] = placed(9.3, 8.05)
  # the truss's bottom chord, 9.3 m down: seen past the upper deck's edges and under it
  chord = [surface((0, 200), y, 10.7, DECK) for y in ((-10, -8), (8, 10), (-2, 2))]
  found, _ = decks_of(runs, *points, *chord)
  assert column(found['over'], 'topM') == pytest.approx(20, abs=0.05)
  assert column(found['under'], 'topM') == pytest.approx(20 - 8.05, abs=0.05)
  assert rules(found['under']) == {'lower'}


def test_a_given_lower_deck_lies_there_though_its_own_points_do_not_show_the_upper_one(decks_of):
  # the upper deck is not class 17, and beside it the truss's bottom chord is
  runs = [
    run('over', (0, 0), (200, 0), level=2),
    run('under', (0, 6), (200, 6), placed=placed(9.3, 8.05)),
  ]
  street = surface((-20, 220), (-24, -16), 0, STREET)
  upper = surface((0, 200), (-8, 8), 18, OTHER)
  chord = surface((0, 200), (7, 10), 8.7, DECK)
  found, _ = decks_of(runs, street, upper, chord)
  assert column(found['over'], 'topM') == pytest.approx(18, abs=0.05)
  assert column(found['under'], 'topM') == pytest.approx(9.95, abs=0.05)
  assert rules(found['under']) == {'lower'}


def test_a_given_lower_deck_is_read_where_no_deck_is_over_it(decks_of):
  runs, points = stacked()
  runs[1] = run('under', (0, 0.5), (300, 0.5), placed=placed(9.3, 8.05))
  deck = surface((200, 300), (-8, 8), 12.2, DECK)
  found, _ = decks_of(runs, *points, deck)
  assert column(found['under'], 'topM', 0, 180) == pytest.approx(11.95, abs=0.05)
  assert column(found['under'], 'topM', 230, 300) == pytest.approx(12.2, abs=0.05)
  assert rules(found['under'], 210, 300) == {'measured'}


def test_given_sides_are_measured_from_the_axis_not_the_line(decks_of):
  # the lines run east, so what is to their right has the lesser y
  runs, points = stacked()
  runs[0]['placed'] = placed(11.1, None, y=0)
  runs[1]['placed'] = placed(9.3, 8.05, y=1.1)
  found, _ = decks_of(runs, *points)
  assert column(found['over'], 'leftM') == pytest.approx(11.1, abs=0.05)
  assert column(found['over'], 'rightM') == pytest.approx(11.1, abs=0.05)
  assert column(found['under'], 'leftM') == pytest.approx(9.9, abs=0.05)
  assert column(found['under'], 'rightM') == pytest.approx(8.7, abs=0.05)
  # the same road drawn the other way round
  back = run('under', (200, 0.5), (0, 0.5), placed=placed(9.3, 8.05, y=1.1))
  found, _ = decks_of([runs[0], back], *points)
  assert column(found['under'], 'leftM') == pytest.approx(8.7, abs=0.05)
  assert column(found['under'], 'rightM') == pytest.approx(9.9, abs=0.05)


def test_given_sides_hold_past_the_end_of_the_axis(decks_of):
  # the line leaves the axis by 1 in 50, and runs on for 40 m past the axis's end
  _, points = stacked()
  axis = [at[:2] for at in measured_line((0, 0), (160, 0))]
  place = {'axis': axis, 'sideM': 11.1, 'downM': None}
  found, _ = decks_of([run('over', (0, 0), (200, 4), placed=place)], *points)
  along = column(found['over'], 'alongM')
  assert column(found['over'], 'leftM') == pytest.approx(11.1 - along / 50, abs=0.05)
  assert column(found['over'], 'rightM') == pytest.approx(11.1 + along / 50, abs=0.05)


def test_a_given_lower_deck_may_be_as_short_as_a_gap_of_16_m(decks_of):
  runs, points = stacked()
  runs[1] = run('under', (0, 0.5), (184, 0.5), joins=(None, 'x'), placed=placed(9.3, 8.05))
  gap = {'flagged': False, 'joined': True, 'level': 0, 'placed': placed(9.3, 8.05)}
  runs.append(run('gap', (184, 0.5), (200, 0.5), joins=('x', None), **gap))
  runs[2]['continues'] = [[1, 1], None]
  chord = [surface((0, 200), y, 10.7, DECK) for y in ((-10, -8), (8, 10), (-2, 2))]
  found, _ = decks_of(runs, *points, *chord)
  for name in ('under', 'gap'):
    assert column(found[name], 'topM') == pytest.approx(11.95, abs=0.05)
    assert rules(found[name]) == {'lower'}


def test_a_lower_deck_with_nothing_given_is_read_as_before(decks_of):
  runs, points = stacked()
  shoulders = [surface((0, 200), y, 12.5, DECK) for y in ((-10, -8), (8, 10))]
  as_before, _ = decks_of(runs, *points, *shoulders)
  assert column(as_before['under'], 'topM') == pytest.approx(12.5, abs=0.05)
  for each in runs:
    each['placed'] = None
  found, _ = decks_of(runs, *points, *shoulders)
  assert found == as_before


def test_class_17_beats_the_shoulder_and_a_2_m_dip_is_turned_down(decks_of):
  runs, points = stacked()
  shoulder = surface((0, 200), (8, 11), 12, OTHER)
  deck = surface((0, 200), (-3, 3), lambda x, y: np.where((x > 90) & (x < 102), 10.6, 12.6), DECK)
  found, _ = decks_of(runs, *points, shoulder, deck)
  assert column(found['under'], 'topM', 0, 80) == pytest.approx(12.6, abs=0.05)
  assert rules(found['under'], 0, 80) == {'measured'}
  assert column(found['under'], 'topM', 80, 112) == pytest.approx(12.6, abs=0.35)
  assert column(found['under'], 'topM', 112, 200) == pytest.approx(12.6, abs=0.05)


def test_a_hole_of_80_m_is_filled_within_0_1_m(decks_of):
  top = lambda x, y: 10 + 0.04 * x - 0.0001 * x**2
  deck = [surface(x, (-7, 7), top, DECK) for x in ((0, 110), (190, 300))]
  street = surface((-20, 320), (12, 20), 0, STREET)
  found, _ = decks_of([run('a', (0, 0), (300, 0))], street, *deck)
  along = column(found['a'], 'alongM')
  assert np.abs(column(found['a'], 'topM') - top(along, 0)).max() <= 0.1
  assert rules(found['a'], 112, 188) == {'worked-out'}


def test_a_worked_out_top_is_6_4_m_over_a_street_and_3_5_over_a_path(decks_of):
  roads = [surface(x, (-60, 20), 0, STREET) for x in ((-100, 0), (300, 400))]
  beside = [surface((0, 300), y, 0, STREET) for y in ((-60, -55), (-25, -15), (15, 20))]
  runs = [
    run('street', (0, 0), (300, 0), past=(100, 100), crosses=[(150, 'road')]),
    run('path', (0, -40), (300, -40), past=(100, 100), crosses=[(150, 'path'), (2, 'road')]),
  ]
  found, _ = decks_of(runs, *roads, *beside)
  for name, clear in (('street', 6.4), ('path', 3.5)):
    top = column(found[name], 'topM')
    assert rules(found[name], 2, 298) == {'worked-out'}
    assert top[75] == pytest.approx(clear, abs=0.15)
    assert top.max() <= clear + 0.3
    assert np.abs(top[[0, -1]]).max() < 0.6


def test_a_crossing_that_another_one_raised_makes_short_is_raised_too(decks_of):
  approaches = [surface((-100, -2), (-20, 20), 11.4, STREET)]
  approaches.append(surface((112, 210), (-20, 20), 14, STREET))
  valley = [(0, 30, 8), (30, 66, 6.1), (66, 110, 7)]
  beside = [surface((a, b), y, z, STREET) for a, b, z in valley for y in ((-20, -6), (6, 20))]
  crosses = [(13, 'road'), (47, 'road'), (86, 'road')]
  bridge = run('a', (0, 0), (110, 0), past=(100, 100), crosses=crosses)
  found, _ = decks_of([bridge], *approaches, *beside)
  top = np.interp([13, 47, 86], column(found['a'], 'alongM'), column(found['a'], 'topM'))
  assert (top - [8, 6.1, 7]).min() >= 6.4 - 0.05


def test_a_ramp_and_its_freeway_have_one_height_where_they_meet(decks_of):
  freeway = surface((0, 200), (-7, 7), 10, DECK)
  # the ramp's own deck, a hand higher than the freeway's until it has parted from it
  ramp = surface((110, 200), (-60, -8), lambda x, y: 10.2 + (y + 8) * 0.03, DECK)
  runs = [
    run('freeway', (0, 0), (100, 0), joins=(None, 'fork')),
    run('beyond', (100, 0), (200, 0), joins=('fork', None)),
    run('ramp', (100, 0), (200, -58), joins=('fork', None), paint='link'),
  ]
  found, _ = decks_of(runs, freeway, ramp)
  tops = [found['freeway']['stations'][-1]['topM']]
  tops += [found[name]['stations'][0]['topM'] for name in ('beyond', 'ramp')]
  assert tops[0] == tops[1] == tops[2] == pytest.approx(10, abs=0.1)
  assert column(found['ramp'], 'topM')[-1] == pytest.approx(10.2 - 50 * 0.03, abs=0.1)


def test_a_gap_seen_on_half_its_length_is_a_bridge_and_a_street_between_two_is_not(decks_of):
  def gap_in(top, *decks):
    runs = [
      run('a', (0, 0), (100, 0), joins=(None, 'x')),
      run('gap', (100, 0), (160, 0), joins=('x', 'y'), flagged=False, level=0),
      run('b', (160, 0), (260, 0), joins=('y', None)),
    ]
    runs[1]['continues'] = [[0, 1], [2, 0]]
    street = surface((-20, 280), (-20, 20), 0, STREET)
    return decks_of(runs, street, *(surface(x, (-7, 7), top, DECK) for x in decks))[0]['gap']

  bridge = gap_in(8, (0, 134), (160, 260))
  assert bridge['isBridge']
  assert column(bridge, 'topM') == pytest.approx(8, abs=0.1)
  assert not gap_in(8, (0, 124), (160, 260))['isBridge']
  # both come down to a street that the cloud marks as deck
  street = gap_in(lambda x, y: 1 + np.clip(np.abs(x - 130) - 30, 0, 70) / 10, (0, 260))
  assert not street['isBridge']
  assert street['stations'] == []


def test_width_stops_at_a_break_and_halfway_to_a_neighbour(decks_of):
  deck = surface((0, 200), (-5, 7), 10, DECK)
  past_a_break = surface((0, 200), (-12, -6.5), 10, DECK)
  far = surface((0, 200), (30, 50), 10, DECK)
  runs = [
    run('alone', (0, 0), (90, 0)),
    run('left', (110, 6), (200, 6)),
    run('right', (110, 0), (200, 0)),
    run('two', (0, 40), (200, 40), paint='link'),
    run('near', (0, 43), (200, 43), paint='path', kind='path'),
  ]
  found, _ = decks_of(runs, deck, past_a_break, far)
  # y runs up and x to the right, so a run to the right has its left side at the greater y
  assert column(found['alone'], 'leftM') == pytest.approx(7, abs=0.5)
  assert column(found['alone'], 'rightM') == pytest.approx(5, abs=0.5)
  assert column(found['right'], 'leftM') == pytest.approx(3, abs=0.05)
  assert column(found['left'], 'rightM') == pytest.approx(3, abs=0.05)
  assert column(found['left'], 'leftM') == pytest.approx(1, abs=0.5)
  # a path narrows no road, and is as wide as paths are
  assert column(found['two'], 'leftM') == pytest.approx(10, abs=0.5)
  assert set(column(found['near'], 'leftM')) == {1.5}


def test_a_path_on_a_roads_deck_takes_its_height(decks_of):
  deck = surface((0, 200), (-7, 7), lambda x, y: 10 + 0.05 * x, DECK)
  street = surface((-20, 220), (-20, 20), 0, STREET)
  # a kerb and a railing: what the path would read by itself is higher
  kerb = surface((0, 200), (4, 6), lambda x, y: 10.4 + 0.05 * x, DECK)
  runs = [
    run('road', (0, 0), (200, 0)),
    run('path', (21, 5), (181, 5), paint='path', kind='path'),
    run('track', (21, 0.2), (181, 0.2), paint='rail', kind='rail'),
  ]
  found, _ = decks_of(runs, street, deck, kerb)
  road = np.interp(np.arange(21, 182, 2), np.arange(0, 201, 2), column(found['road'], 'topM'))
  for name in ('path', 'track'):
    assert rules(found[name]) == {'carried'}
    assert {s['on'] for s in found[name]['stations']} == {'road'}
    assert column(found[name], 'topM') == pytest.approx(road, abs=0.002)
  # and leaves the road's width as it is
  assert column(found['road'], 'leftM') == pytest.approx(7, abs=0.5)


def test_a_path_past_the_join_of_two_roads_keeps_their_height(decks_of):
  deck = surface((0, 200), (-7, 7), 20, DECK)
  street = surface((-20, 320), (-20, 20), 0, STREET)
  runs = [
    # the road past its end is known, but another deck goes on there
    run('a', (0, 0), (100, 0), past=(0, 100), joins=(None, 'x')),
    run('b', (100, 0), (200, 0), joins=('x', None)),
    run('path', (41, 5), (161, 5), paint='path', kind='path'),
  ]
  found, _ = decks_of(runs, street, deck)
  assert {s['on'] for s in found['path']['stations']} == {'a', 'b'}
  assert column(found['path'], 'topM') == pytest.approx(20, abs=0.05)


def test_a_deck_over_water_is_a_deck_and_a_boardwalk_is_on_the_ground(decks_of):
  shores = [surface(x, (-20, 60), 3, STREET) for x in ((-40, 0), (100, 140))]
  bridge = surface((0, 100), (-7, 7), 3.2, DECK)
  bank = surface((0, 100), (30, 60), 2.6, STREET)
  runs = [
    run('bridge', (0, 0), (100, 0), past=(30, 30)),
    run('boards', (0, 45), (100, 45), paint='path', kind='path'),
  ]
  found, _ = decks_of(runs, *shores, bridge, bank)
  assert not found['bridge']['onGround']
  assert column(found['bridge'], 'topM', 20, 80) == pytest.approx(3.2, abs=0.05)
  assert found['boards']['onGround']
  assert column(found['boards'], 'topM', 20, 80) == pytest.approx(2.6, abs=0.05)


def test_the_road_past_an_end_is_followed_where_no_other_deck_goes_on(decks_of):
  land = lambda x, y: np.where(x < 0, 5 + x * 0.05, 5.0)
  ground = [surface((-60, 0), (-10, 10), land, STREET), surface((100, 160), (-10, 10), 5, STREET)]
  deck = surface((0, 200), (-7, 7), 5, DECK)
  runs = [
    run('a', (0, 0), (100, 0), past=(50, 50), joins=(None, 'x')),
    run('b', (100, 0), (200, 0), joins=('x', None)),
  ]
  found, _ = decks_of(runs, *ground, deck)
  before, after = found['a']['approachTopM']
  assert len(before) == 25
  assert before[9:] == pytest.approx([5 - 0.05 * m for m in range(20, 52, 2)], abs=0.1)
  assert after == []


def test_a_ramp_that_keeps_its_way_down_has_its_road_read(decks_of):
  # two decks meet 5 m up; the road beyond falls to 0 over 40 m
  decks = [surface((0, 100), (-4, 4), 5, DECK), surface((0, 100), (-40, -4), 5, DECK)]
  road = surface((100, 160), (-10, 10), lambda x, y: np.maximum(5 - (x - 100) / 8, 0), STREET)
  runs = [
    run('keeps', (0, 0), (100, 0), past=(0, 40), joins=(None, 'x'), closedBy=[[], []]),
    run('ends', (0, -30), (100, 0), past=(0, 40), joins=(None, 'x'), closedBy=[[], [[0]]]),
  ]
  found, _ = decks_of(runs, *decks, road)
  after = found['keeps']['approachTopM'][1]
  assert len(after) == 20
  assert after[-1] == pytest.approx(0, abs=0.1)
  assert found['ends']['approachTopM'] == [[], []]
  # they still share a height where they meet
  assert found['keeps']['stations'][-1]['topM'] == found['ends']['stations'][-1]['topM']


def test_an_end_opens_when_the_gap_that_closed_it_is_none(decks_of):
  street = surface((-20, 280), (-20, 20), 0, STREET)
  # both bridges come down to a street between them
  top = lambda x, y: np.clip(np.abs(x - 130) - 30, 0, 70) / 10
  decks = [surface(x, (-7, 7), top, DECK) for x in ((0, 100), (160, 260))]
  runs = [
    run('a', (0, 0), (100, 0), past=(0, 40), joins=(None, 'x'), closedBy=[[], [[1]]]),
    run('gap', (100, 0), (160, 0), joins=('x', 'y'), flagged=False, level=0),
    run('b', (160, 0), (260, 0), joins=('y', None)),
  ]
  runs[1]['continues'] = [[0, 1], [2, 0]]
  found, _ = decks_of(runs, street, *decks)
  assert not found['gap']['isBridge']
  assert found['a']['approachTopM'][1] == pytest.approx([0] * 20, abs=0.2)
  # a set of two closes nothing once one of the two is gone
  runs[0]['closedBy'] = [[], [[1, 2]]]
  found, _ = decks_of(runs, street, *decks)
  assert len(found['a']['approachTopM'][1]) == 20
  runs[0]['closedBy'] = [[], [[2]]]
  found, _ = decks_of(runs, street, *decks)
  assert found['a']['approachTopM'][1] == []


def test_where_the_cloud_has_no_point_the_ground_is_the_usgs_elevation(decks_of):
  far = surface((-900, -800), (-10, 10), 0, STREET)
  found, _ = decks_of([run('a', (0, 0), (60, 0), past=(40, 40), crosses=[(30, 'road')])], far)
  assert rules(found['a']) == {'worked-out'}
  assert column(found['a'], 'topM')[15] == pytest.approx(6.4, abs=0.15)


def test_measured_is_the_top_surface_and_leaves_out_stations_under_a_deck(decks_of):
  runs, points = stacked()
  runs[1] = run('under', (0, 0.5), (300, 0.5))
  deck = surface((0, 300), (-9, 9), 12.5, DECK)
  # the run keeps to the deck; what the cloud shows highest there is a gantry
  gantry = surface((40, 50), (-7, 7), 26, DECK)
  found, measured = decks_of(runs, *points, deck, gantry)
  assert column(found['over'], 'topM') == pytest.approx(20, abs=0.1)
  assert [m['paint'] for m in measured] == ['highway', 'highway']
  over, under = (np.array(m['at']) for m in measured)
  assert len(over) == 101
  assert set(over[:, 2]) == {20.0, 26.0}
  assert set(under[:, 2]) == {12.5}
  edge, _ = TO_LNGLAT.transform(X0 + 199, Y0)
  assert under[:, 0].min() > edge
  assert len(under) >= 45


def test_measured_leaves_out_a_slice_that_shows_the_edge_of_a_deck_across_it(decks_of):
  under = surface((-60, 60), (-7, 7), 10, DECK)
  across = surface((-7.5, 7.5), (-60, 60), 20, DECK)
  runs = [run('under', (-60, 0), (60, 0)), run('across', (0, -60), (0, 60), level=2)]
  _, measured = decks_of(runs, under, across)
  assert {top for _, _, top in measured[0]['at']} == {10.0}
  assert len(measured[0]['at']) >= 50
  assert {top for _, _, top in measured[1]['at']} == {20.0}


def test_measured_leaves_out_what_shows_a_strip_past_the_barrier_of_a_deck_over_it(decks_of):
  over = surface((0, 100), (-7, 6), 20, DECK)
  past_a_barrier = surface((0, 100), (7, 14), 20.6, DECK)
  under = surface((100, 200), (8, 14), 11, DECK)
  runs = [run('over', (0, 0), (100, 0), level=3), run('under', (94, 11), (200, 11))]
  _, measured = decks_of(runs, over, past_a_barrier, under)
  assert {top for _, _, top in measured[1]['at']} == {11.0}
  assert len(measured[1]['at']) >= 45


PATH = {'paint': 'path', 'kind': 'path'}


def test_a_stair_over_a_crest_comes_down_to_the_ground_on_the_far_side(decks_of):
  street = surface((-20, 60), (-20, 60), 0, STREET)
  tread = lambda x, y: 7 - np.maximum(np.abs(x - 12) - 1.5, 0) * 7 / 10.5
  treads = surface((0, 24), (-1.5, 1.5), tread, OTHER)
  walk = surface((10.5, 13.5), (1.5, 60), 7, OTHER)
  stair = run('stair', (0, 0), (24, 0), **PATH)
  stair['connectors'].insert(1, {'id': 'crest', 'alongM': 12})
  walk_run = run('walk', (12, 0), (12, 60), joins=('crest', None), **PATH)
  found, _ = decks_of([stair, walk_run], street, treads, walk)
  top = column(found['stair'], 'topM')
  assert top[[0, 6, 12]] == pytest.approx([0, 7, 0], abs=0.3)
  assert top[[3, 9]] == pytest.approx([3.5, 3.5], abs=1)
  assert rules(found['stair'], 14) == {'worked-out'}
  assert column(found['walk'], 'topM')[-1] == pytest.approx(7, abs=0.1)


def test_the_free_end_of_a_path_is_on_the_ground_unless_its_deck_may_be_there(decks_of):
  # each starts on a deck 6 m up that shows for 26 m, and is 40 m long
  names = ['unseen', 'seen', 'cut', 'met', 'road', 'roofed', 'steep']
  runs = {name: run(name, (0, 40 * k), (40, 40 * k), **PATH) for k, name in enumerate(names)}
  middle = lambda name: 40 * names.index(name)
  at = lambda name, x, z: surface(x, (middle(name) - 1.5, middle(name) + 1.5), z, OTHER)
  points = [surface((-20, 80), (-20, 280), 0, STREET)]
  points += [at(name, (0, 26), 6) for name in names]
  points += [at('seen', (36, 40), 6), at('roofed', (30, 40), 12), at('steep', (26, 36), 6)]
  runs['cut']['atEdge'] = [False, True]
  runs['road'] |= {'paint': 'major', 'kind': 'road'}
  runs['met']['connectors'][1]['id'] = 'join'
  points.append(surface((38.5, 41.5), (124, 140), 6, OTHER))
  runs['on'] = run('on', (40, 120), (40, 140), joins=('join', None), **PATH)
  found, _ = decks_of(list(runs.values()), *points)
  tops = {name: column(found[name], 'topM') for name in names}
  assert tops.pop('unseen')[[0, 12, 20]] == pytest.approx([6, 6, 0], abs=0.1)
  assert {name: round(top[-1]) for name, top in tops.items()} == dict.fromkeys(names[1:], 6)
  assert rules(found['unseen'], 30) == {'worked-out'}


def test_a_path_that_shows_no_deck_from_end_to_end_is_on_the_ground(decks_of):
  # its road past an end goes up a hill too steep for a deck, and is followed from the top
  hill = lambda x, y: np.clip((x - 10) * 0.6, 0, 12)
  land = surface((-20, 80), (-10, 10), hill, STREET)
  tree = np.repeat(surface((-5, 15), (-3, 3), 0, OTHER), 8, axis=0)
  tree[:, 2] = np.random.default_rng(1).uniform(1, 6, len(tree))
  found, _ = decks_of([run('a', (0, 0), (10, 0), past=(0, 60), **PATH)], land, tree)
  assert column(found['a'], 'topM') == pytest.approx(0, abs=0.3)
  assert found['a']['onGround']
  assert found['a']['approachTopM'][1][0] == pytest.approx(1.2, abs=0.3)


def test_a_free_end_under_the_ground_comes_up_to_it(decks_of):
  land = [surface((-20, 30), (-10, 10), 0, STREET), surface((30, 60), (-10, 10), 8, STREET)]
  deck = surface((0, 26), (-1.5, 1.5), lambda x, y: 6 - 0.1 * x, OTHER)
  found, _ = decks_of([run('a', (0, 0), (40, 0), **PATH)], *land, deck)
  assert column(found['a'], 'topM')[[12, 20]] == pytest.approx([3.6, 8], abs=0.2)


def test_a_path_let_down_at_its_ends_still_clears_what_it_crosses(decks_of):
  far = surface((-900, -800), (-10, 10), 0, STREET)
  path = run('a', (0, 0), (60, 0), crosses=[(12, 'road'), (48, 'road')], **PATH)
  found, _ = decks_of([path], far)
  assert column(found['a'], 'topM')[[0, 6, 24, 30]] == pytest.approx([0, 6.4, 6.4, 0], abs=0.15)


def test_unseen_lists_the_slabs_nothing_shows_and_says_why(decks_of):
  runs, points = stacked()
  street = surface((-20, 220), (60, 100), 0, STREET)
  # a gap of 40 m in the middle of a deck, and a truck in it that is not one
  halves = [surface(x, (73, 87), 12, DECK) for x in ((0, 80), (120, 200))]
  truck = surface((90, 100), (78, 82), 15, OTHER)
  gap = run('gap', (0, 80), (200, 80))
  far = run('far', (0, -900), (60, -900), crosses=[(30, 'road')])
  decks_of([*runs, gap, far], *points, street, *halves, truck)
  rows = {row['id']: row['at'] for row in decks_of.unseen}
  assert set(rows) == {'under', 'gap', 'far'}
  assert {why for *_, why in rows['under']} == {'under a deck'}
  assert {why for *_, why in rows['gap']} == {'not seen'}
  assert {why for *_, why in rows['far']} == {'no point'}
  lng, _, top, ground, _ = (list(c) for c in zip(*rows['gap']))
  west, east = (TO_LNGLAT.transform(X0 + x, Y0 + 80)[0] for x in (79, 121))
  assert west < min(lng) and max(lng) < east
  assert 18 <= len(lng) <= 21
  assert top == pytest.approx([12] * len(top), abs=0.1)
  assert ground == pytest.approx([0] * len(top), abs=0.1)


def test_the_files_are_the_same_whatever_the_jobs(tmp_path):
  top = lambda x, y: 12 + 0.01 * x + 0.05 * np.sin(x)
  points = np.vstack(
    [surface((0, 700), (-7, 7), top, DECK), surface((-60, 760), (-20, 20), 0, STREET)]
  )
  x, y, z, cls = points.T
  las = tmp_path / 'points.las'
  write_las(las, x + X0, y + Y0, z, cls, np.ones(x.size), np.ones(x.size))
  usgs = write_usgs(tmp_path / 'usgs.tif', lambda lng, lat: np.zeros_like(lng))
  runs = [
    run('a', (0, 0), (400, 0), past=(50, 0), joins=(None, 'x')),
    run('b', (400, 0), (700, 0), past=(0, 50), joins=('x', None)),
    run('path', (100, 5), (600, 5), paint='path', kind='path'),
  ]
  written = []
  for jobs in (1, 3):
    out = tmp_path / str(jobs)
    request = tmp_path / f'{jobs}.json'
    fields = {'runs': with_closers(runs), 'usgs': str(usgs), 'jobs': jobs, 'out': str(out)}
    request.write_text(json.dumps(NUMBERS | fields))
    assert heights.main(['--request', str(request), '--las', str(las)]) == 0
    written.append({f.name: f.read_bytes() for f in out.iterdir()})
  assert sorted(written[0]) == ['heights.json', 'measured.json', 'stats.json', 'unseen.json']
  assert written[0] == written[1]
