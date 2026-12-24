"""Which points a tower's shapes are scored on, and what stands by the walls past its footprint."""

import json
from dataclasses import replace

import numpy as np
import pytest
import shapely

from scenes import BOX, grown, points_on, request, triangles, with_strays
from sfh_towers import cli
from sfh_towers.measure import past_support, plan_outline, score_points, wall_roof_errors
from sfh_towers.points import Neighbour
from sfh_towers.raster import Cloud

FOOTPRINT = shapely.box(-10, -10, 10, 10)
# a wall 15 m from the middle, 5 m past the footprint
FAR_WALL = points_on(grown(BOX, 5))
FAR_WALL = FAR_WALL[FAR_WALL[:, 0] == 15]
POINTS = np.concatenate([points_on(BOX), FAR_WALL])
NEAR_MODEL = plan_outline(triangles(BOX))
FAR_MODEL = plan_outline(triangles(grown(BOX, 4.5)))  # half a metre short of the wall

# points, wall error, roof error, support, silent share: SCORE_RULES 4
PINNED = [56396, 0.650, 2.029, 0.335, 0.447]
# wall and roof error of a shape in strips: SCORE_RULES 4
PINNED_STRIPS = [0.0177, 0.0297]
RAISE_THE_RULES = (
  'the point set or a measure changed: raise SCORE_RULES in pipeline/lib/towers/scores.ts, '
  'score every tower again (towers score --all), then pin the new numbers here'
)


def far_points(outlines, neighbours=()):
  scored = score_points(POINTS, FOOTPRINT, outlines, neighbours)
  return int((scored[:, 0] == 15).sum())


def test_a_point_past_the_footprint_counts_when_a_model_reaches_it():
  assert far_points([]) == 0
  assert far_points([FAR_MODEL]) == len(FAR_WALL)


def test_the_same_point_counts_when_only_the_other_model_reaches_it():
  assert far_points([FAR_MODEL, NEAR_MODEL]) == len(FAR_WALL)
  assert far_points([NEAR_MODEL, FAR_MODEL]) == len(FAR_WALL)


def test_points_inside_a_neighbour_are_left_out_even_within_a_metre():
  neighbour = shapely.box(14.75, -20, 30, 20)
  scored = score_points(POINTS, FOOTPRINT, [FAR_MODEL], [neighbour])
  assert not (scored[:, 0] == 15).any()
  assert len(scored) == len(points_on(BOX))


def test_stray_points_are_not_scored():
  strays = with_strays(points_on(BOX), 5)
  strays[-5:, :2] = [9.5, 10.5]  # within the metre, and 5 m apart up the wall
  strays[-5:, 2] += 60
  assert len(score_points(strays, FOOTPRINT, [], [])) == len(points_on(BOX))


def test_past_support_is_near_when_the_points_stand_by_the_wall():
  past = past_support(points_on(grown(BOX, 5)), FOOTPRINT, triangles(grown(BOX, 5)))
  assert past.away_m < 0.3 and past.silent == 0


def test_past_support_is_far_when_no_point_stands_by_the_wall():
  past = past_support(points_on(BOX), FOOTPRINT, triangles(grown(BOX, 5)))
  assert past.away_m > 1.0 and past.silent > 0.9


def test_a_wall_seen_only_at_its_top_is_supported_and_mostly_silent():
  points = points_on(grown(BOX, 5))
  past = past_support(points[points[:, 2] > 38], FOOTPRINT, triangles(grown(BOX, 5)))
  assert past.away_m < 0.3
  assert past.silent == pytest.approx((37 - 4) / (50 - 4), abs=0.03)


def test_a_wall_seen_on_one_side_does_not_stand_for_the_others():
  points = points_on(grown(BOX, 5))
  model = triangles(grown(BOX, 5))
  assert past_support(points[points[:, 0] == 15], FOOTPRINT, model).away_m > 1.0


def test_a_narrow_strip_past_the_footprint_has_samples_of_its_own():
  # only the last 3 cm of each wall is over a metre past
  x0, y0, z0, x1, y1, z1 = grown(BOX, 0.72)
  points = points_on((x0, y0, z0, x1, y1, z1))
  past = past_support(points, FOOTPRINT, triangles((x0, y0, z0, x1, y1, z1)))
  assert past.samples > 100


def test_past_support_is_unknown_when_no_wall_is_a_metre_past():
  model = triangles(grown(BOX, 0.7))  # 0.99 m at the corners
  assert past_support(points_on(BOX), FOOTPRINT, model) is None


def roof_at(z):
  """A neighbour's flat roof under the whole of the ring 5 m about the box, and past it."""
  xs = np.arange(-20, 20.1, 0.3)
  roof = np.array([(x, y, z) for x in xs for y in xs])
  return roof[np.abs(roof[:, :2]).max(1) > 10.5]


def test_past_support_takes_the_points_on_a_neighbours_ground(tmp_path, monkeypatch):
  neighbour = Neighbour('beside', shapely.box(10.5, -20, 30, 20), 50.0)
  meshes = {'today': triangles(BOX), 'model': triangles((-10, -10, 0, 15, 10, 50))}
  points = points_on((-10, -10, 0, 15, 10, 50))
  read = scored(tmp_path, monkeypatch, meshes, points, neighbours=[neighbour])
  assert read['pastSupportM'] < 0.3
  # the errors keep their points: the wall on the neighbour's ground is none of them
  assert read['points'] < len(points)


@pytest.mark.parametrize('top', [30, 50, 80])
def test_a_wall_through_a_neighbours_block_is_not_borne_out_by_its_roof(top):
  # the block's roof is at 50 m: the walls end under it, at it and over it
  points = np.concatenate([points_on(BOX), roof_at(50)])
  x0, y0, z0, x1, y1, _ = grown(BOX, 5)
  past = past_support(points, FOOTPRINT, triangles((x0, y0, z0, x1, y1, top)))
  assert past.away_m > 1.0


def test_a_glass_wall_seen_only_along_its_top_edge_is_supported():
  points = points_on(grown(BOX, 5))
  past = past_support(points[points[:, 2] >= 49.5], FOOTPRINT, triangles(grown(BOX, 5)))
  assert past.away_m < 0.3
  # a wall that goes on up past the edge the points draw is not
  higher = triangles((-15, -15, 0, 15, 15, 58))
  assert past_support(points[points[:, 2] >= 49.5], FOOTPRINT, higher).away_m > 1.0


BESIDE = Neighbour('beside', shapely.box(10.5, -20, 30, 20), 100.0)
BLIND = (-10, -10, 0, 11.3, 10, 50)  # its wall at x 11.3 stands against the neighbour's


def beside_a_taller_wall(roof_to=11.3, gap=(0, 0), wall_to=100):
  """The box with its roof at 50 m out to `roof_to`, less the `gap`, and the neighbour's wall at
  x 12.2, seen from a metre over the roof: the blind wall between them is hidden from above."""
  ys = np.arange(-10, 10.01, 0.25)
  roof = np.array([(x, y, 50) for x in np.arange(-9.9, roof_to + 0.01, 0.2) for y in ys])
  roof = roof[(roof[:, 0] < gap[0]) | (roof[:, 0] > gap[1])]
  wall = np.array([(12.2, y, z) for z in np.arange(51, wall_to, 0.5) for y in ys])
  return np.concatenate([points_on(BOX), roof, wall.reshape(-1, 3)])


def blind_support(points, top=50, neighbours=(BESIDE.footprint,)):
  x0, y0, z0, x1, y1, _ = BLIND
  return past_support(points, FOOTPRINT, triangles((x0, y0, z0, x1, y1, top)), neighbours).away_m


def test_a_blind_wall_is_borne_out_by_the_roof_that_runs_to_the_neighbours_wall(
  tmp_path, monkeypatch
):
  points = beside_a_taller_wall()
  assert blind_support(points, neighbours=()) > 1.0
  assert blind_support(points) < 0.5
  meshes = {'today': triangles(BOX), 'model': triangles(BLIND)}
  read = scored(tmp_path, monkeypatch, meshes, points, neighbours=[BESIDE])
  assert read['pastSupportM'] < 0.5
  assert read['pastSilentShare'] > 0.7  # no point of the wall itself


@pytest.mark.parametrize(
  'points, top',
  [
    pytest.param(beside_a_taller_wall(roof_to=10), 50, id='the roof ends at the footprint'),
    pytest.param(beside_a_taller_wall(gap=(10.1, 11)), 50, id='the roof has a gap'),
    pytest.param(beside_a_taller_wall(wall_to=53), 50, id='the neighbour ends just above'),
    pytest.param(beside_a_taller_wall(), 35, id='the wall ends under the roof'),
    pytest.param(beside_a_taller_wall(), 65, id='the wall goes on over the roof'),
  ],
)
def test_the_neighbours_wall_bears_out_no_wall_made_up_beside_it(points, top):
  assert blind_support(points, top) == blind_support(points, top, neighbours=())
  # over the roof the neighbour's own wall is less than a metre off
  assert top > 50 or blind_support(points, top) > 1.0


@pytest.mark.parametrize('top', [30, 50, 80])
def test_a_wall_through_a_flat_neighbour_is_not_borne_out_when_its_ground_is_known(top):
  points = np.concatenate([points_on(BOX), roof_at(50)])
  model = triangles((-15, -15, 0, 15, 15, top))
  ground = [shapely.box(-20, -20, 20, 20)]
  assert past_support(points, FOOTPRINT, model, ground).away_m > 1.0


def a_roof_that_runs_on(out):
  """The box's roof at 50 m, one level with it on the neighbour's ground from x 10, and a taller wall
  0.8 m behind a wall drawn `out` m past the footprint."""
  ys = np.arange(-20, 20.01, 0.25)
  roof = [(x, y, 50) for x in np.arange(10, 10 + out + 0.41, 0.2) for y in ys]
  wall = [(10.8 + out, y, z) for z in np.arange(51, 100, 0.5) for y in ys]
  return np.concatenate([points_on(BOX), roof, wall])


def supports(out, neighbours):
  """The support of a wall `out` m past the footprint without the neighbours' grounds and with."""
  model = triangles((-10, -10, 0, 10 + out, 10, 50))
  points = a_roof_that_runs_on(out)
  return [past_support(points, FOOTPRINT, model, near).away_m for near in ((), neighbours)]


@pytest.mark.parametrize('out', [2, 3, 4, 5])
@pytest.mark.parametrize('kind', ['its terrace, its tower behind', 'one as tall, a taller behind'])
def test_a_wall_across_a_neighbours_own_roof_is_not_borne_out(kind, out):
  behind = 10 if kind.startswith('its') else 10.5 + out
  grounds = [shapely.box(10, -20, behind, 20), shapely.box(behind, -20, 40, 20)]
  before, now = supports(out, [ground for ground in grounds if ground.area])
  assert now == before > 1.0


@pytest.mark.parametrize('out', [1.6, 2, 3, 4, 5])
def test_a_wall_across_a_roof_no_one_is_mapped_under_is_not_borne_out(out):
  # the terrace is missing from the map, and the tower behind it is not
  before, now = supports(out, [shapely.box(10.5 + out, -20, 40, 20)])
  assert now == before > 1.0


def test_the_roof_may_run_a_metre_and_a_half_past_the_footprint():
  ground = [shapely.box(10, -20, 40, 20)]
  before, now = supports(1.4, ground)
  assert before > 1.0 > now
  before, now = supports(1.6, ground)
  assert now == before > 1.0
  # whoever the ground is mapped to
  before, now = supports(1.4, [shapely.box(11.9, -20, 40, 20)])
  assert before > 1.0 > now


def test_past_support_with_no_point_at_all_is_far():
  past = past_support(np.zeros((0, 3)), FOOTPRINT, triangles(grown(BOX, 5)))
  assert past.away_m > 1.0 and past.silent == 1


def scored(tmp_path, monkeypatch, meshes, points=None, neighbours=()):
  """What `score --scores` writes for the box's building."""
  made = replace(request(meshes=meshes), neighbours=list(neighbours))
  points = points_on(BOX) if points is None else points
  noise = np.zeros(len(points), bool)
  monkeypatch.setattr(cli, 'survey_points', lambda *_: (points, noise))
  monkeypatch.setattr(cli.Request, 'load', staticmethod(lambda _: made))
  out = tmp_path / 'scores.json'
  monkeypatch.setattr('sys.argv', ['towers', 'score', '--request', 'x', '--scores', str(out)])
  assert cli.main() == 0
  return json.loads(out.read_text())


def test_every_shape_is_written_with_its_errors(tmp_path, monkeypatch, capsys):
  meshes = {
    'today': triangles(grown(BOX, 0.5)),
    'model': triangles(BOX),
  }
  read = scored(tmp_path, monkeypatch, meshes)
  assert read['points'] == len(points_on(BOX))
  assert read['pastSupportM'] is None and read['pastSilentShare'] is None
  assert list(read['versions']) == ['today', 'model']
  assert read['versions']['today']['wallM'] == pytest.approx(0.5, abs=0.05)
  assert read['versions']['model'] == {'wallM': 0, 'roofM': 0, 'triangles': 12}
  assert 'wall and' in capsys.readouterr().out


def test_an_error_of_no_points_is_written_as_nothing(tmp_path, monkeypatch):
  points = points_on(BOX)
  roof = points[points[:, 2] == 50]
  read = scored(tmp_path, monkeypatch, {'today': triangles(BOX)}, roof)
  assert read['versions']['today']['wallM'] is None
  assert read['versions']['today']['roofM'] == 0


def test_past_support_is_that_of_the_file_and_not_of_today(tmp_path, monkeypatch):
  meshes = {
    'today': triangles(grown(BOX, 9)),
    'model': triangles(grown(BOX, 5)),
  }
  read = scored(tmp_path, monkeypatch, meshes)
  assert read['pastSupportM'] > 1 and read['pastSilentShare'] > 0.9


def test_the_measures_use_the_points_that_are_scored():
  cloud = Cloud(POINTS, FOOTPRINT, outlines=[FAR_MODEL])
  assert np.array_equal(cloud.scored, score_points(POINTS, FOOTPRINT, [FAR_MODEL], []))


def test_the_measure_is_the_one_score_rules_names():
  """A shed past the footprint seen from 8 m up, a crown, strays and a neighbour; a rough model."""
  shed, crown = (10, -4, 0, 14, 4, 12), (-6, -6, 50, 6, 6, 58)
  seen = points_on(shed)
  points = np.concatenate([points_on(BOX), seen[seen[:, 2] > 8], points_on(crown)])
  points += np.random.default_rng(7).normal(0, 0.05, points.shape)
  outline = plan_outline(triangles(shed))
  neighbour = shapely.box(-30, -30, -10, -9)
  kept = score_points(with_strays(points, 9), FOOTPRINT, [outline], [neighbour])
  model = np.concatenate([triangles(grown(BOX, 0.4)), triangles((10, -4, 0, 13.5, 4, 11))])
  errors = wall_roof_errors(kept, model)
  past = past_support(kept, FOOTPRINT, model)
  measured = [len(kept), errors.wall, errors.roof, past.away_m, past.silent]
  assert measured == pytest.approx(PINNED, abs=0.002), RAISE_THE_RULES


def leaning(x, up):
  """A wall 8 m long and 10 m high past the footprint, the upward part of its normal `up`."""
  run = 10 * up / np.sqrt(1 - up**2)
  a, b, c, d = (x + run, -4, 8), (x + run, 4, 8), (x, 4, 18), (x, -4, 18)
  return np.array([[a, b, c], [a, c, d]], float)


def test_a_surface_up_to_45_degrees_off_upright_is_a_wall_as_score_rules_names():
  wall, roof = leaning(12, 0.68), leaning(30, 0.72)
  shares = np.random.default_rng(3).dirichlet([1, 1, 1], 4000)
  points = np.concatenate([shares @ triangle for triangle in wall])
  # the points stand by the wall alone: were the roof one too, most of it would be silent
  past = past_support(points, FOOTPRINT, np.concatenate([wall, roof]))
  assert past is not None and past.silent == 0, RAISE_THE_RULES


def test_a_point_is_held_to_the_triangles_score_rules_names():
  """A shape cut into upright strips of 5 cm. The strip a point stands on often has its samples
  further off than its neighbours' are, so the error rests on how many triangles are tried."""
  x0, y0, x1, y1, top = -2.0, -2.0, 2.0, 2.0, 12.0
  edges = np.linspace(x0, x1, 81)
  strips = np.concatenate([triangles((a, y0, 0, b, y1, top)) for a, b in zip(edges, edges[1:])])
  # the strips' own walls against each other are inside the shape
  strips = strips[~((np.ptp(strips[:, :, 0], axis=1) == 0) & (np.abs(strips[:, 0, 0]) < x1))]
  errors = wall_roof_errors(points_on((x0, y0, 0, x1, y1, top)), strips)
  assert [errors.wall, errors.roof] == pytest.approx(PINNED_STRIPS, abs=0.0005), RAISE_THE_RULES
