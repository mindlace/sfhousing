"""Deck and ground cells from tiny synthetic LAS files."""

import numpy as np
import pytest
from pyproj import Transformer
from test_rasterize import write_las

from sfh_ground.points import deck_tiles, surveyed, tile_cells
from sfh_lidar.rasterize import LasSource

TX, TY = 101, 53
X0, Y0 = TX * 500, TY * 500
CITY = (X0 - 5000, Y0 - 5000, X0 + 5000, Y0 + 5000)
TO_LNGLAT = Transformer.from_crs('EPSG:7131', 'EPSG:4326', always_xy=True)


def las(path, points):
  """A LAS file of (x, y, z, class) points, x and y in metres from the tile's corner."""
  x, y, z, cls = np.array(points, float).T
  write_las(path, x + X0, y + Y0, z, cls, np.ones(x.size), np.ones(x.size))
  return str(path)


class Nodes:
  """Files standing in for EPT nodes, keyed depth-x-y-z."""

  def __init__(self, nodes):
    self.nodes = nodes

  def nodes_for(self, bbox):
    return [(key, 1) for key in sorted(self.nodes)]

  def node_path(self, key):
    if self.nodes[key] is None:
      raise OSError(f'cannot fetch {key}')
    return self.nodes[key]


@pytest.mark.parametrize('jobs', [1, 2])
def test_lists_the_tiles_with_deck_points(tmp_path, jobs):
  source = LasSource(
    [
      las(tmp_path / 'a.las', [(10, 10, 30, 17), (20, 10, 20, 2), (510, 10, 20, 2)]),
      las(tmp_path / 'b.las', [(-10, 10, 30, 17), (490, 490, 30, 17), (10, 510, 20, 6)]),
    ]
  )
  assert deck_tiles(source, CITY, 7, jobs) == [(TX - 1, TY), (TX, TY)]


def test_deck_points_outside_the_box_are_left_out(tmp_path):
  source = LasSource([las(tmp_path / 'a.las', [(10, 10, 30, 17), (510, 10, 30, 17)])])
  assert deck_tiles(source, (X0, Y0, X0 + 500, Y0 + 500), 7, 1) == [(TX, TY)]


def test_scans_read_nodes_down_to_the_depth_only(tmp_path):
  source = Nodes(
    {
      '7-0-0-0': las(tmp_path / 'a.las', [(10, 10, 30, 17), (10, 10, 20, 2)]),
      '8-0-0-0': las(tmp_path / 'b.las', [(510, 10, 30, 17), (60, 10, 20, 2)]),
      '10-0-0-0': None,
    }
  )
  assert deck_tiles(source, CITY, 7, 1) == [(TX, TY)]
  assert deck_tiles(source, CITY, 8, 1) == [(TX, TY), (TX + 1, TY)]
  px, py = pixel(0, 0)
  grid = (px - 50, py - 50, 100, 100)
  assert surveyed(source, grid, 7, 1).sum() == 1
  assert surveyed(source, grid, 8, 1).sum() == 2


@pytest.mark.parametrize('jobs', [1, 2])
def test_a_node_that_cannot_be_fetched_raises(tmp_path, jobs):
  source = Nodes({'1-0-0-0': las(tmp_path / 'a.las', [(10, 10, 30, 17)]), '2-0-0-0': None})
  with pytest.raises(OSError, match='cannot fetch 2-0-0-0'):
    deck_tiles(source, CITY, 7, jobs)
  with pytest.raises(OSError, match='cannot fetch 2-0-0-0'):
    surveyed(source, (*pixel(0, 0), 4, 4), 7, jobs)
  with pytest.raises(OSError, match='cannot fetch 2-0-0-0'):
    tile_cells(source, TX, TY)


def pixel(x, y):
  """The z15 pixel of a point given in metres from the tile's corner."""
  lng, lat = TO_LNGLAT.transform(X0 + x, Y0 + y)
  size = 256 * 2**15
  north = np.log(np.tan(np.pi / 4 + np.radians(lat) / 2)) / (2 * np.pi)
  return int((lng / 360 + 0.5) * size), int((0.5 - north) * size)


@pytest.mark.parametrize('jobs', [1, 2])
def test_surveyed_marks_the_pixels_with_ground_points(tmp_path, jobs):
  source = LasSource(
    [
      las(tmp_path / 'a.las', [(100, 100, 20, 2), (150, 100, 20, 6), (9000, 100, 20, 2)]),
      las(tmp_path / 'b.las', [(100, 200, 20, 2), (100, 100, 21, 2), (120, 100, 9, 7)]),
    ]
  )
  px, py = pixel(100, 100)
  qx, qy = pixel(100, 200)
  assert qy < py  # row 0 is north
  grid = (px - 10, py - 40, 60, 50)
  got = surveyed(source, grid, 7, jobs)
  want = np.zeros((50, 60), bool)
  want[40, 10] = want[qy - (py - 40), qx - (px - 10)] = True
  assert got.dtype == bool
  assert np.array_equal(got, want)


def test_tile_cells_hold_the_lowest_ground_and_the_highest_deck(tmp_path):
  source = LasSource(
    [
      las(
        tmp_path / 'a.las',
        [(3.2, 7.2, 20.4, 2), (3.8, 7.8, 20.1, 2), (3.5, 7.5, 30.2, 17), (499.5, 0.5, 5, 2)],
      ),
      las(
        tmp_path / 'b.las',
        [(3.4, 7.4, 20.3, 2), (3.4, 7.4, 30.6, 17), (3.6, 7.6, 30.4, 17), (3.5, 7.5, 15, 6)],
      ),
      las(tmp_path / 'c.las', [(-0.5, 7.5, 1, 2), (500.5, 7.5, 50, 17)]),
    ]
  )
  ground, deck = tile_cells(source, TX, TY)
  assert ground.shape == deck.shape == (500, 500)
  assert ground[7, 3] == pytest.approx(20.1)
  assert ground[0, 499] == pytest.approx(5)
  assert deck[7, 3] == pytest.approx(30.6)
  assert np.isfinite(ground).sum() == 2
  assert np.isfinite(deck).sum() == 1
  assert np.isnan(ground[7, 4]) and np.isnan(deck[7, 4])


def test_noise_is_neither_ground_nor_deck(tmp_path):
  source = LasSource([las(tmp_path / 'a.las', [(3.5, 7.5, 1, 7), (3.5, 7.5, 90, 18)])])
  assert deck_tiles(source, CITY, 7, 1) == []
  assert not surveyed(source, (*pixel(0, 20), 20, 20), 7, 1).any()
  for cells in tile_cells(source, TX, TY):
    assert np.isnan(cells).all()
