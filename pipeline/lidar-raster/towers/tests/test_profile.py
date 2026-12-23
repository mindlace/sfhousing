import numpy as np
import pytest
import shapely
import shapely.affinity

from scenes import BOX, points_on, request
from sfh_towers.profile import best_angle, longest_side_angle, turned, wall_lines


def test_the_angle_is_where_the_walls_line_up():
  points = points_on(BOX) + np.random.default_rng(1).normal(0, 0.05, (len(points_on(BOX)), 3))
  points[:, :2] = turned(points[:, :2], -20)
  footprint = shapely.affinity.rotate(request().footprint, 20, origin=(0, 0))
  assert longest_side_angle(footprint) % 90 == pytest.approx(20)
  assert best_angle(points, 18.0, footprint) == pytest.approx(20, abs=0.25)


def test_wall_lines_are_found_where_the_points_gather():
  points = points_on(BOX)
  walls = points[(points[:, 2] < 48)]
  lines = wall_lines(walls[:, 0], walls[:, 1])
  assert [round(at, 1) for at, _, _ in lines if abs(at) > 9.9] == [-10.0, 10.0]
  assert [runs for at, _, runs in lines if at > 9.9] == [[(-10, 11)]]  # the metre the corner is in
