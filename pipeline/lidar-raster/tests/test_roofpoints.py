"""The roof point stream: top filter, vegetation rule, footprints and the tile window."""

import argparse
import json
import os

import laspy
import numpy as np
import pytest
from pyproj import Transformer
from scenes import (
  CFG,
  SQUARE,
  WEST_NEIGHBOUR,
  class5_points,
  crown_over_corner,
  facade_band_points,
  glass_tower_points,
  photo,
  ring_outside,
  roof_only,
  roof_with_facade,
  step_neighbours,
  tree_points,
)

from sfh_lidar import rasterize
from sfh_lidar.roofpoints import (
  eave_reach,
  facade_points,
  footprints_geojson,
  nir_canopy,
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
  # The scene sits 0.4 m off a metre line, so rounding to millimetres never moves a point across
  # one.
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
  assert sorted(p.name for p in tile.iterdir()) == [
    'footprints.geojson', 'points.laz', 'stats.ndjson'
  ]
  assert not (tmp_path / 'out' / f'.{tx}_{ty}.tmp').exists()
  row = json.loads((tile / 'stats.ndjson').read_text())
  assert row['bid'] == 'r1' and row['window_ok'] is True
  within = s['facade']
  assert row['points'] == int(s['roof'].sum()) + int((within & (s['z'] >= 7.5)).sum())
  assert row['top_dropped'] == int((within & (s['z'] < 7.5)).sum())
  assert row['canopy_dropped'] == 0
  assert laspy.read(str(tile / 'points.laz')).header.point_count == kept
  assert roofpoints_tile(args, tx, ty, None) == 0


def test_a_folder_of_candidates_gives_the_same_tile_under_the_name_asked_for(tmp_path):
  _, args, source, tx, ty = _tile_scene(tmp_path, 'raster')
  roofpoints_tile(args, tx, ty, source)
  each = tmp_path / 'each'
  each.mkdir()
  (each / f'{tx}_{ty}.ndjson').write_text((tmp_path / 'c.ndjson').read_text())
  args.candidates = str(each)
  roofpoints_tile(args, tx, ty, source, 'named')
  one, other = tmp_path / 'out' / f'{tx}_{ty}', tmp_path / 'out' / 'named'
  for name in ('footprints.geojson', 'stats.ndjson'):
    assert (one / name).read_text() == (other / name).read_text()
  a, b = laspy.read(str(one / 'points.laz')), laspy.read(str(other / 'points.laz'))
  assert np.array_equal(a.xyz, b.xyz)


@pytest.mark.parametrize('canopy', ['raster', 'none'])
def test_only_classes_1_and_2_are_written(tmp_path, canopy):
  s, args, source, tx, ty = _tile_scene(tmp_path, canopy, extra_classes=(5, 6, 17))
  roofpoints_tile(args, tx, ty, source)
  written = laspy.read(str(tmp_path / 'out' / f'{tx}_{ty}' / 'points.laz'))
  assert set(np.unique(written.classification)) == {1, 2}
  low_facade = s['facade'] & (s['z'] < 7.5)
  kept = (s['cls'] == 2).sum() + (s['cls'] == 1).sum() - low_facade.sum()
  assert written.header.point_count == int(kept)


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


def _crown_stream(tmp_path, canopy):
  """crown_over_corner() as a one-tile stream (tile 506_266, 100 m): returns the written class 1
  points as (x, y, z) relative to the scene, with the stats row."""
  tx, ty, size = 506, 266, 100
  off_x, off_y = tx * size + 30.4, ty * size + 30.4
  s = crown_over_corner()
  x, y, z = s['xyz'][:, 0] + off_x, s['xyz'][:, 1] + off_y, s['xyz'][:, 2]
  X, Y = Transformer.from_crs('EPSG:7131', 'EPSG:3857', always_xy=True).transform(x, y)
  header = laspy.LasHeader(point_format=6, version='1.4')
  header.offsets = [np.floor(X.min()), np.floor(Y.min()), 0.0]
  header.scales = [0.001, 0.001, 0.001]
  las = laspy.LasData(header)
  las.x, las.y, las.z = X, Y, z
  las.classification = s['cls'].astype(np.uint8)
  las.return_number = np.ones(X.size, np.uint8)
  las.number_of_returns = np.ones(X.size, np.uint8)
  las.write(str(tmp_path / 'scene.las'))
  ring = [[px + off_x, py + off_y] for px, py in s['footprint']]
  cand = {
    'bid': 'r1', 'tx': tx, 'ty': ty, 'shiftDx': 0.0, 'shiftDy': 0.0, 'groundM': 0.0,
    'polygons7131': [[ring]],
  }
  (tmp_path / 'c.ndjson').write_text(json.dumps(cand) + '\n')
  args = argparse.Namespace(
    candidates=str(tmp_path / 'c.ndjson'), out=str(tmp_path / canopy), size=size, pad=20,
    top_cell=1.0, top_band=1.5, veg_frac=0.35, veg_keep_above=60.0, canopy=canopy,
    imagery=str(tmp_path / 'imagery'), nir_config=str(tmp_path / 'nir.json'),
  )
  os.makedirs(args.out)
  window = (tx * size, ty * size, (tx + 1) * size, (ty + 1) * size)
  nir, red, covered = photo(window, [[(px + off_x, py + off_y) for px, py in s['crown_ring']]])
  folder = tmp_path / 'imagery' / f'{tx}_{ty}'
  folder.mkdir(parents=True, exist_ok=True)
  for name, plane in (('nir', nir), ('red', red), ('covered', covered)):
    plane.tofile(folder / f'{name}.u8')
  (folder / 'tile.json').write_text(json.dumps({'tx': tx, 'ty': ty, 'sizeM': size, 'resM': 0.125}))
  (tmp_path / 'nir.json').write_text(json.dumps(CFG))
  roofpoints_tile(args, tx, ty, rasterize.LasSource([str(tmp_path / 'scene.las')]))
  tile = tmp_path / canopy / f'{tx}_{ty}'
  las = laspy.read(str(tile / 'points.laz'))
  kept = np.column_stack([np.asarray(las.x) - off_x, np.asarray(las.y) - off_y, np.asarray(las.z)])
  kept = kept[np.asarray(las.classification) == 1]
  return s, kept, json.loads((tile / 'stats.ndjson').read_text())


def test_the_nir_rule_drops_the_crown_in_the_stream_and_keeps_the_roof(tmp_path):
  s, kept_nir, row = _crown_stream(tmp_path, 'nir')
  _, kept_none, row_none = _crown_stream(tmp_path, 'none')
  # The crown is the only thing over 9.2 m; the roof tops out at its ridge, 9 m. The top filter
  # already took the crown's lower points, in both runs.
  crown_nir, crown_none = int((kept_nir[:, 2] > 9.2).sum()), int((kept_none[:, 2] > 9.2).sum())
  assert crown_none > 0 and row_none['canopy_dropped'] == 0
  assert row['canopy_dropped'] > 0 and row['canopy_dropped'] == crown_none - crown_nir
  assert crown_nir <= 0.1 * crown_none
  assert int((kept_nir[:, 2] <= 9.2).sum()) == int((kept_none[:, 2] <= 9.2).sum())


def test_a_point_takes_the_verdict_of_the_footprint_that_holds_it(tmp_path):
  s = step_neighbours()
  pts = s['points']
  (tmp_path / 'nir.json').write_text(json.dumps(CFG))
  candidates = [
    {'bid': bid, 'polygons7131': [[ring]], 'shiftDx': 0.0, 'shiftDy': 0.0}
    for bid, ring in (('low', s['low']), ('high', s['high']))
  ]
  # The photo is green over the low roof (its 0.6 m dilation reaches the high roof's edge).
  ctx = argparse.Namespace(
    window=s['window'], candidates=candidates, green_share={}, photo=photo(s['window'], [s['low']])
  )
  args = argparse.Namespace(nir_config=str(tmp_path / 'nir.json'))
  drop = nir_canopy(pts, args, ctx)
  assert not drop[s['high_edge']].any()
  assert not drop.any()
  # Seen from the low roof alone the same edge is canopy: the margin pass would have dropped it.
  alone = argparse.Namespace(**{**vars(ctx), 'candidates': candidates[:1], 'green_share': {}})
  assert nir_canopy(pts, args, alone)[s['high_edge']].mean() >= 0.5


def test_eave_reach_reads_points_past_every_wall():
  assert eave_reach(ring_outside(0.6, z=6.0), SQUARE, 6.0, 2.0) == pytest.approx(
    (0.6, 0.6), abs=0.05
  )


def test_eave_reach_is_zero_with_no_point_past_the_walls():
  assert eave_reach(roof_only(z=6.0), SQUARE, 6.0, 2.0) == (0.0, 0.0)


def test_a_face_shared_with_a_neighbour_is_not_exposed():
  points = facade_band_points(20, faces=('s', 'e', 'n'))
  assert facade_points(points, SQUARE, [WEST_NEIGHBOUR], 0.0, 6.0, 0.5) == (3, 20, 20)


def test_an_exposed_face_with_no_facade_points_counts_zero():
  points = facade_band_points(20, faces=('s', 'e'))
  assert facade_points(points, SQUARE, [], 0.0, 6.0, 0.5) == (4, 0, 10)
