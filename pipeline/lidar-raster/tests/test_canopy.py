"""The near-infrared canopy rule: green pixels, roughness, support and the point verdict."""

import numpy as np
from scenes import CFG, crown_over_corner, flat_roof_garden, photo, pitched_roof

from sfh_lidar.canopy import canopy_points, vegetation_pixels


def test_drops_a_tree_crown_above_a_roof():
  s = crown_over_corner()
  green = photo(s['window'], [s['crown_ring']])
  drop = canopy_points(s['xyz'], s['cls'], green, s['window'], CFG)
  assert drop[s['crown']].mean() >= 0.9 and not drop[~s['crown']].any()


def test_keeps_a_smooth_pitched_roof_under_green_pixels():
  s = pitched_roof()
  green = photo(s['window'], [s['footprint']])
  assert not canopy_points(s['xyz'], s['cls'], green, s['window'], CFG).any()


def test_keeps_a_smooth_green_roof():
  s = flat_roof_garden()
  green = photo(s['window'], [s['footprint']])
  assert not canopy_points(s['xyz'], s['cls'], green, s['window'], CFG).any()


def test_keeps_rough_points_where_the_photo_is_not_green():
  s = crown_over_corner()
  drop = canopy_points(s['xyz'], s['cls'], photo(s['window'], []), s['window'], CFG)
  assert not drop[s['crown']].any()


def test_drops_nothing_in_a_cell_the_photo_does_not_fully_cover():
  s = crown_over_corner()
  nir, red, covered = photo(s['window'], [s['crown_ring']])
  covered[:] = 0
  assert not canopy_points(s['xyz'], s['cls'], (nir, red, covered), s['window'], CFG).any()


def test_vegetation_pixels_needs_ndvi_and_brightness():
  assert vegetation_pixels(np.array([[200, 30]]), np.array([[100, 10]]), 0.15, 40).tolist() == [
    [True, False]
  ]
