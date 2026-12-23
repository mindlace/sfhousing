import json
from pathlib import Path

import numpy as np
import pytest
import shapely

from scenes import BOX, grown, points_on, triangles
from sfh_towers.measure import height_map, plan_outline, section_mask, wall_roof_errors
from sfh_towers.raster import Cloud, Grid
from sfh_towers.points import polygon_of


def test_a_perfect_model_scores_zero():
  e = wall_roof_errors(points_on(BOX), triangles(BOX))
  assert e.wall < 0.02 and e.roof < 0.02


def test_a_wall_half_a_metre_out_shows_in_wall_error_only():
  e = wall_roof_errors(points_on(BOX), triangles(grown(BOX, 0.5)))
  assert abs(e.wall - 0.5) < 0.05 and e.roof < 0.05


def test_a_roof_too_low_shows_in_roof_error():
  x0, y0, z0, x1, y1, z1 = BOX
  e = wall_roof_errors(points_on(BOX), triangles((x0, y0, z0, x1, y1, z1 - 2)))
  assert abs(e.roof - 2) < 0.1 and e.wall < 0.1


def test_errors_are_capped_at_five_metres():
  e = wall_roof_errors(points_on(BOX), triangles((-50, -50, -40, 50, 50, 90)))
  assert e.wall == pytest.approx(5) and e.roof == pytest.approx(5)


def test_no_points_is_not_a_perfect_score():
  points = points_on(BOX)
  footprint = polygon_of([[(-10, -10), (10, -10), (10, 10), (-10, 10)]])
  roof_only = Cloud(points[points[:, 2] == 50], footprint)
  e = wall_roof_errors(roof_only.points, triangles(grown(BOX, 3)), roof_only)
  assert np.isnan([e.wall, e.wall_median, e.wall_near]).all()
  assert e.roof < 0.02 and e.roof_near == 100


def test_a_wall_no_point_stands_by_is_far():
  near = wall_roof_errors(points_on(BOX), triangles(BOX)).surface_far
  both = np.concatenate([triangles(BOX), triangles((30, 30, 0, 50, 50, 50))])
  assert near < 1 and wall_roof_errors(points_on(BOX), both).surface_far > 40


def test_points_outside_the_reach_do_not_count():
  shed = points_on((14, -10, 0, 18, 10, 8))
  points = np.concatenate([points_on(BOX), shed])
  footprint = polygon_of([[(-10, -10), (10, -10), (10, 10), (-10, 10)]])
  assert wall_roof_errors(points, triangles(BOX), Cloud(points, footprint)).roof < 0.02
  assert wall_roof_errors(points, triangles(BOX)).roof > 0.2


def test_a_model_past_the_footprint_brings_its_ground_into_the_reach():
  points = points_on(grown(BOX, 4))
  footprint = polygon_of([[(-10, -10), (10, -10), (10, 10), (-10, 10)]])
  outline = plan_outline(triangles(grown(BOX, 4)))
  assert not Cloud(points, footprint).inside[points[:, 0] == 14].any()
  assert Cloud(points, footprint, outlines=[outline]).inside[points[:, 0] == 14].all()


def test_the_plan_of_triangles_that_break_an_exact_union():
  # 105 triangles of 0261010A in plan, turned: GEOS stops at them with 'Ring edge missing'
  corners = np.array(json.loads((Path(__file__).parent / 'broken-union.json').read_text()))
  with pytest.raises(shapely.errors.GEOSException):
    shapely.union_all(shapely.polygons(corners))
  flat = np.concatenate([corners, np.zeros((*corners.shape[:2], 1))], 2)
  outline = plan_outline(flat)
  assert outline.is_valid and outline.area > 0
  assert outline.buffer(0.01).contains(shapely.points(corners.mean(1))).all()


def test_a_neighbours_ground_is_not_in_the_reach():
  points = points_on(BOX)
  footprint = polygon_of([[(-10, -10), (10, -10), (10, 10), (-10, 10)]])
  neighbour = polygon_of([[(10, -20), (20, -20), (20, 20), (10, 20)]])
  cloud = Cloud(points, footprint, [neighbour])
  assert cloud.reach.bounds == pytest.approx((-11, -11, 10, 11), abs=0.1)


def test_sections_and_heights_of_a_box():
  grid = Grid((-12, -12, 12, 12))
  model = triangles(BOX)
  cell = grid.cell_area
  assert section_mask(grid, model, 25).sum() * cell == pytest.approx(400)
  assert not section_mask(grid, model, 51).any()
  top = height_map(grid, model)
  assert top.max() == pytest.approx(50) and (top > 0).sum() * cell == pytest.approx(400)
