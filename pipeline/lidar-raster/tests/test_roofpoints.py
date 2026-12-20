"""The roof point stream: top filter, vegetation rule, footprints and the tile window."""

import argparse
import json
import os

import laspy
import numpy as np
import pytest
from pyproj import Transformer
from scenes import CFG, class5_points, glass_tower_points, roof_with_facade, tree_points

from sfh_lidar import rasterize
from sfh_lidar.roofpoints import (
  footprints_geojson,
  raster_canopy,
  roofpoints_tile,
  top_filter,
  window_ok,
)


def test_top_filter_drops_facade_points_keeps_the_roof():
  s = roof_with_facade()
  keep = top_filter(s['x'], s['y'], s['z'], s['cls'], 1.0, 1.5)
  assert keep[s['roof']].all()
  assert not keep[s['facade'] & (s['z'] < 7.5)].any()


def test_top_filter_leaves_ground_points_alone():
  s = roof_with_facade()
  assert top_filter(s['x'], s['y'], s['z'], s['cls'], 1.0, 1.5)[s['cls'] == 2].all()


def test_raster_canopy_drops_multi_return_cells_over_1m():
  p = tree_points()
  drop = raster_canopy(p, 0.35, 60.0)
  assert drop[p['z'] >= 6].all() and not drop[p['classification'] == 2].any()


def test_raster_canopy_drops_classes_3_to_5():
  p = class5_points()
  assert raster_canopy(p, 0.35, 60.0)[p['classification'] == 5].all()


def test_raster_canopy_keeps_cells_at_60m_and_up():
  p = glass_tower_points()
  assert not raster_canopy(p, 0.35, 60.0)[p['z'] >= 60].any()


def test_footprints_are_moved_by_plus_shift(tmp_path):
  c = {
    'bid': 'b1',
    'shiftDx': 1.2,
    'shiftDy': -0.4,
    'groundM': 20.0,
    'polygons7131': [[[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]]],
  }
  footprints_geojson([c], tmp_path / 'f.geojson')
  f = json.loads((tmp_path / 'f.geojson').read_text())['features'][0]
  assert f['geometry']['coordinates'][0][0][0] == [1.2, -0.4]
  assert f['properties'] == {'bid': 'b1', 'ground_m': 20.0}


def test_window_ok_needs_the_footprint_inside_the_padded_tile():
  bounds = (0.0, 0.0, 500.0, 500.0)
  assert window_ok([[[[495, 5], [505, 5], [505, 15], [495, 15]]]], bounds, 50.0)
  assert not window_ok([[[[545, 5], [560, 5], [560, 15], [545, 15]]]], bounds, 50.0)


def _tile_scene(tmp_path, canopy, extra_classes=()):
  """A roof-with-facade scene (plus one point of each extra class) as a LAS source and args."""
  s = roof_with_facade()
  # The scene sits 0.4 m off a metre line, so rounding to millimetres never moves a point across one.
  tx, ty, size = 506, 266, 100
  x, y, z, cls = s['x'], s['y'], s['z'], s['cls']
  for c in extra_classes:
    x, y, z, cls = np.r_[x, 5.0], np.r_[y, 5.0], np.r_[z, 9.0], np.r_[cls, c]
  x, y = x + tx * size + 30.4, y + ty * size + 30.4
  to_3857 = Transformer.from_crs('EPSG:7131', 'EPSG:3857', always_xy=True)
  X, Y = to_3857.transform(x, y)
  header = laspy.LasHeader(point_format=6, version='1.4')
  header.offsets = [np.floor(X.min()), np.floor(Y.min()), 0.0]
  header.scales = [0.001, 0.001, 0.001]
  las = laspy.LasData(header)
  las.x, las.y, las.z = X, Y, z
  las.classification = cls.astype(np.uint8)
  las.return_number = np.ones(X.size, np.uint8)
  las.number_of_returns = np.ones(X.size, np.uint8)
  las.write(str(tmp_path / 'scene.las'))
  ring = [
    [x0 + tx * size + 30.4, y0 + ty * size + 30.4]
    for x0, y0 in [[-1, -1], [11, -1], [11, 11], [-1, 11], [-1, -1]]
  ]
  cand = {
    'bid': 'r1', 'tx': tx, 'ty': ty, 'shiftDx': 0.0, 'shiftDy': 0.0, 'groundM': 0.0,
    'polygons7131': [[ring]],
  }
  (tmp_path / 'c.ndjson').write_text(json.dumps(cand) + '\n')
  args = argparse.Namespace(
    candidates=str(tmp_path / 'c.ndjson'), out=str(tmp_path / 'out'), size=size, pad=20,
    top_cell=1.0, top_band=1.5, veg_frac=0.35, veg_keep_above=60.0, canopy=canopy,
  )
  os.makedirs(args.out)
  return s, args, rasterize.LasSource([str(tmp_path / 'scene.las')]), tx, ty


def test_a_tile_is_written_whole_with_its_stats_and_skipped_once_done(tmp_path):
  s, args, source, tx, ty = _tile_scene(tmp_path, 'raster')
  kept = roofpoints_tile(args, tx, ty, source)
  tile = tmp_path / 'out' / f'{tx}_{ty}'
  assert sorted(p.name for p in tile.iterdir()) == ['footprints.geojson', 'points.laz', 'stats.ndjson']
  assert not (tmp_path / 'out' / f'.{tx}_{ty}.tmp').exists()
  row = json.loads((tile / 'stats.ndjson').read_text())
  assert row['bid'] == 'r1' and row['window_ok'] is True
  within = s['facade']
  assert row['points'] == int(s['roof'].sum()) + int((within & (s['z'] >= 7.5)).sum())
  assert row['top_dropped'] == int((within & (s['z'] < 7.5)).sum())
  assert row['canopy_dropped'] == 0
  assert laspy.read(str(tile / 'points.laz')).header.point_count == kept
  assert roofpoints_tile(args, tx, ty, None) == 0


@pytest.mark.parametrize('canopy', ['raster', 'none'])
def test_only_classes_1_and_2_are_written(tmp_path, canopy):
  s, args, source, tx, ty = _tile_scene(tmp_path, canopy, extra_classes=(5, 6, 17))
  roofpoints_tile(args, tx, ty, source)
  written = laspy.read(str(tmp_path / 'out' / f'{tx}_{ty}' / 'points.laz'))
  assert set(np.unique(written.classification)) == {1, 2}
  low_facade = s['facade'] & (s['z'] < 7.5)
  assert written.header.point_count == int((s['cls'] == 2).sum() + (s['cls'] == 1).sum() - low_facade.sum())


def _imagery(tmp_path, tx, ty, size, nir_value, red_value):
  """A whole-tile sfir folder of one flat colour at 0.125 m."""
  n = round(size / 0.125)
  folder = tmp_path / 'imagery' / f'{tx}_{ty}'
  folder.mkdir(parents=True)
  for name, value in (('nir', nir_value), ('red', red_value), ('covered', 1)):
    np.full((n, n), value, np.uint8).tofile(folder / f'{name}.u8')
  (folder / 'tile.json').write_text(json.dumps({'tx': tx, 'ty': ty, 'sizeM': size, 'resM': 0.125}))
  (tmp_path / 'nir.json').write_text(json.dumps(CFG))


def test_the_nir_rule_keeps_a_smooth_roof_under_green_and_reports_the_green_share(tmp_path):
  s, args, source, tx, ty = _tile_scene(tmp_path, 'nir')
  _imagery(tmp_path, tx, ty, args.size, 180, 60)
  args.imagery, args.nir_config = str(tmp_path / 'imagery'), str(tmp_path / 'nir.json')
  roofpoints_tile(args, tx, ty, source)
  row = json.loads((tmp_path / 'out' / f'{tx}_{ty}' / 'stats.ndjson').read_text())
  assert row['canopy_dropped'] == 0 and row['green_share'] == 1.0


def test_the_nir_rule_without_a_photo_drops_nothing_and_has_no_green_share(tmp_path):
  s, args, source, tx, ty = _tile_scene(tmp_path, 'nir')
  args.imagery, args.nir_config = str(tmp_path / 'none'), str(tmp_path / 'nir.json')
  (tmp_path / 'nir.json').write_text(json.dumps(CFG))
  roofpoints_tile(args, tx, ty, source)
  row = json.loads((tmp_path / 'out' / f'{tx}_{ty}' / 'stats.ndjson').read_text())
  assert row['canopy_dropped'] == 0 and row['green_share'] is None
