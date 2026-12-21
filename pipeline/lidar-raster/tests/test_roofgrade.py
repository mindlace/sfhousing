"""The tree filter's grade: wrongly removed roof, canopy left over roofs, the photo's offset."""

import numpy as np
import pytest
from scenes import crown_over_corner, pitched_roof_100, veg_cells

from sfh_lidar.roofgrade import canopy_left, offset_summary, photo_offset, wrongly_removed


def test_removing_only_the_crown_removes_no_roof():
  s = crown_over_corner()
  assert wrongly_removed(s['points'], s['crown'], s['roof_mesh'])['removed'] == 0


def test_removing_three_roof_points_of_100_counts_three():
  s = pitched_roof_100()
  r = wrongly_removed(s['points'], s['three_roof'], s['roof_mesh'])
  assert (r['removed'], r['on_plane']) == (3, 100)


def test_kept_crown_over_green_counts_as_canopy_left():
  s = crown_over_corner()
  assert canopy_left(s['points'], s['roof_mesh'], s['green'], s['support'])['count'] == int(
    s['crown'].sum()
  )


def test_photo_offset_finds_a_half_metre_east_and_south():
  veg = veg_cells()
  assert photo_offset(np.roll(veg, 4, axis=1), veg, 0.125, 2.0)[:2] == pytest.approx(
    (0.5, 0.0), abs=0.125
  )
  assert photo_offset(np.roll(veg, -4, axis=0), veg, 0.125, 2.0)[:2] == pytest.approx(
    (0.0, -0.5), abs=0.125
  )


def test_offset_summary_sees_opposite_offsets_the_mean_hides():
  s = offset_summary([(1.0, 0.0), (-1.0, 0.0)])
  assert (s['median_m'], s['p90_m'], s['max_m'], s['tiles']) == (1.0, 1.0, 1.0, 2)
