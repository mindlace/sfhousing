"""The whole surface: each layer alone, then small scenes through the command."""

import json
import struct
import zlib
from pathlib import Path

import numpy as np
import pytest
from PIL import Image, TiffImagePlugin
from pyproj import Transformer
from test_ground_points import TX, TY, X0, Y0, las, pixel
from test_ground_refill import tile_fill

from sfh_ground import compose
from sfh_ground.surface import (
  SAMPLE_M,
  blend,
  coverage,
  draw_mask,
  flatten_water,
  read_sfhl_ground,
  sample_city,
  sample_usgs,
  to_decimetres,
)

MINI = Path(__file__).parents[2] / 'test/fixtures/mini/raw/usgs-lidar-sf/101_50.sfhl'
WORLD = 256 << 15
TO_7131 = Transformer.from_crs('EPSG:4326', 'EPSG:7131', always_xy=True)
NUMBERS = {
  'abutmentM': 2,
  'shadowM': 4,
  'rimCells': 2,
  'lowShare': 0.1,
  'scanDepth': 7,
  'surveyGapM': 60,
  'blendM': 100,
  'seaM': 1,
  'lakeRimShare': 0.1,
  'deckLines': [],
  'streetsUnder': [],
}


# ---- making the inputs ----


def lnglat(px, py):
  """The place at z15 pixel coordinates."""
  lat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * np.asarray(py, float) / WORLD))))
  return np.asarray(px, float) / WORLD * 360 - 180, lat


def centres(grid):
  """(X, Y) of each sample's centre, in metres from the corner of tile (TX, TY)."""
  x0, y0, width, height = grid
  px, py = np.meshgrid(x0 + np.arange(width) + 0.5, y0 + np.arange(height) + 0.5)
  X, Y = TO_7131.transform(*lnglat(px, py))
  return X - X0, Y - Y0


def grid_over(x_min, y_min, x_max, y_max):
  """The grid over a box given in metres from the tile's corner."""
  west, south = pixel(x_min, y_min)
  east, north = pixel(x_max, y_max)
  return west, north, east - west, south - north


def write_sfhl(path, tx, ty, ground):
  """An sfhl/1 tile with this ground (metres, row 0 = south, NaN = no data)."""
  cm = np.where(np.isnan(ground), -32768, np.rint(np.nan_to_num(ground) * 100)).astype('<i2')
  header = {'tx': tx, 'ty': ty, 'sizeM': 500, 'res': 0.25, 'groundRes': 1, 'crs': 'EPSG:7131'}
  head = json.dumps(header).encode()
  out = b'SFHL\x01' + struct.pack('<I', len(head)) + head
  for section in (bytes(2 * 2000 * 2000), cm.tobytes(), bytes(2000 * 2000 // 8)):
    raw = zlib.compressobj(1, zlib.DEFLATED, -15)
    packed = raw.compress(section) + raw.flush()
    out += struct.pack('<I', len(packed)) + packed
  path.write_bytes(out)
  return {'tx': tx, 'ty': ty, 'path': str(path)}


def write_usgs(path, height, west=-122.45, north=37.79, size=400):
  """A GeoTIFF like the USGS one, its heights height(lng, lat)."""
  step = 1 / 10800
  lng = west + (np.arange(size) + 0.5) * step
  lat = north - (np.arange(size) + 0.5) * step
  z = np.broadcast_to(height(*np.meshgrid(lng, lat)), (size, size)).astype(np.float32)
  tags = TiffImagePlugin.ImageFileDirectory_v2()
  for tag, kind, value in (
    (33550, 12, (step, step, 0.0)),
    (33922, 12, (0.0, 0.0, 0.0, west, north, 0.0)),
    (42113, 2, '-999999'),
  ):
    tags.tagtype[tag] = kind
    tags[tag] = value
  Image.fromarray(z).save(path, tiffinfo=tags)
  return str(path)


def ring(points):
  """A closed ring in lng/lat of points in metres from the tile's corner."""
  x, y = np.array(points, float).T
  back = Transformer.from_crs('EPSG:7131', 'EPSG:4326', always_xy=True)
  lng, lat = back.transform(x + X0, y + Y0)
  return [list(p) for p in zip([*lng, lng[0]], [*lat, lat[0]])]


def box(x_min, y_min, x_max, y_max):
  return ring([(x_min, y_min), (x_max, y_min), (x_max, y_max), (x_min, y_max)])


def mask_tiles(grid, land=(), piers=(), lakes=()):
  """Every tile over the grid, each with all of the polygons (each a list of rings)."""
  x0, y0, width, height = grid
  return [
    {'x': x, 'y': y, 'land': list(land), 'piers': list(piers), 'lakes': list(lakes)}
    for y in range(y0 // 256, (y0 + height - 1) // 256 + 1)
    for x in range(x0 // 256, (x0 + width - 1) // 256 + 1)
  ]


EVERYWHERE = [box(-3000, -3000, 3000, 3000)]
FAR = (*(v // 16 for v in pixel(-300, 300)), 9, 7)  # zoom 11 pixels; the masks' tiles are zoom 10


class Scene:
  """What a run of the command wrote."""

  def __init__(
    self, folder, grid, tiles, points, usgs, masks, jobs=1, far=FAR, far_masks=(), more={},
    **usgs_extent,
  ):
    x0, y0, width, height = grid
    (folder / 'masks.json').write_text(json.dumps(masks))
    (folder / 'far-masks.json').write_text(json.dumps(far_masks))
    self.out = folder / f'out-{jobs}'
    request = {
      'grid': {'x0': x0, 'y0': y0, 'width': width, 'height': height},
      'tiles': tiles,
      'usgs': write_usgs(folder / 'usgs.tif', usgs, **usgs_extent),
      'masks': str(folder / 'masks.json'),
      'far': {
        **dict(zip(('x0', 'y0', 'width', 'height'), far)),
        'zoom': 11,
        'maskZoom': 10,
        'masks': str(folder / 'far-masks.json'),
      },
      'ept': {'url': 'unused', 'cache': 'unused'},
      'jobs': jobs,
      'out': str(self.out),
      **NUMBERS,
      **more,
    }
    (folder / 'request.json').write_text(json.dumps(request))
    path = las(folder / 'points.las', points)
    assert compose.main(['--request', str(folder / 'request.json'), '--las', path]) == 0
    self.z = np.fromfile(self.out / 'grid.i16', '<i2').reshape(height, width) / 10
    self.far = np.fromfile(self.out / 'far.i16', '<i2').reshape(far[3], far[2]) / 10
    self.refills = json.loads((self.out / 'refills.json').read_text())
    self.stats = json.loads((self.out / 'stats.json').read_text())
    self.x, self.y = centres(grid)


def lattice(x_min, y_min, x_max, y_max, step, z, cls=2):
  """(x, y, z, class) points filling a box; z a number or z(x, y)."""
  x, y = np.meshgrid(np.arange(x_min, x_max, step), np.arange(y_min, y_max, step))
  x, y = x.ravel(), y.ravel()
  height = z(x, y) if callable(z) else z
  return np.column_stack(np.broadcast_arrays(x, y, height, cls))


# ---- reading and sampling ----


def test_reads_the_ground_of_a_sfhl_tile():
  tx, ty, ground = read_sfhl_ground(MINI)
  assert (tx, ty, ground.shape) == (101, 50, (500, 500))
  assert ground[25125 - 50 * 500, 50692 - 101 * 500] == pytest.approx(20.0)


def test_ground_with_no_data_reads_as_nan(tmp_path):
  ground = np.full((500, 500), 12.34)
  ground[3, 7] = np.nan
  tile = write_sfhl(tmp_path / 'a.sfhl', 90, 40, ground)
  tx, ty, got = read_sfhl_ground(tile['path'])
  assert (tx, ty) == (90, 40)
  assert np.array_equal(np.isnan(got), np.isnan(ground))
  assert got[0, 0] == pytest.approx(12.34)


def test_a_file_that_is_no_sfhl_tile_is_refused(tmp_path):
  (tmp_path / 'a.sfhl').write_bytes(b'SFHL\x02' + bytes(20))
  with pytest.raises(ValueError, match='a.sfhl'):
    read_sfhl_ground(tmp_path / 'a.sfhl')


def slope(x, y):
  return 50 + 0.05 * x - 0.08 * y


def test_a_slope_across_tiles_is_sampled_at_each_centre():
  y, x = np.mgrid[0:500, 0:500] + 0.5
  tiles = {(TX, TY): slope(x, y), (TX + 1, TY): slope(x + 500, y)}
  grid = grid_over(300, 100, 700, 400)
  X, Y = centres(grid)
  assert np.abs(sample_city(tiles, grid) - slope(X, Y)).max() < 0.005


def test_a_sample_is_the_mean_of_its_pixel():
  ground = np.zeros((500, 500))
  ground[:, 250:] = 10.0  # a wall at x 250
  grid = grid_over(200, 200, 300, 300)
  X, _ = centres(grid)
  got = sample_city({(TX, TY): ground}, grid)
  share = np.clip((X - 250) / SAMPLE_M + 0.5, 0, 1)  # of the pixel past the wall
  assert ((share > 0.2) & (share < 0.8)).any()
  assert np.abs(got - 10 * share).max() < 1.3  # a read is a quarter of a pixel


def test_the_city_has_no_height_past_its_tiles():
  grid = grid_over(400, 100, 600, 300)
  X, _ = centres(grid)
  got = sample_city({(TX, TY): np.full((500, 500), 7.0)}, grid)
  assert np.all(got[X < 495] == 7) and np.isnan(got[X > 503]).all()


def test_usgs_is_read_between_its_cell_centres(tmp_path):
  path = write_usgs(tmp_path / 'u.tif', lambda lng, lat: 1e4 * (lng + 122.43) - 2e4 * (lat - 37.77))
  grid = grid_over(100, 100, 300, 300)
  x0, y0, width, height = grid
  lng, lat = lnglat(*np.meshgrid(x0 + np.arange(width) + 0.5, y0 + np.arange(height) + 0.5))
  want = 1e4 * (lng + 122.43) - 2e4 * (lat - 37.77)
  assert np.abs(sample_usgs(path, grid) - want).max() < 0.05  # 1 m east is 0.11


def test_usgs_has_no_height_where_the_file_has_none(tmp_path):
  path = write_usgs(tmp_path / 'u.tif', lambda lng, lat: np.where(lng < -122.42, -999999, 5))
  assert np.isnan(sample_usgs(path, grid_over(-1200, 100, -1100, 200))).all()
  far_west = grid_over(-6000, 100, -5900, 200)
  assert np.isnan(sample_usgs(path, far_west)).all()


# ---- masks, coverage, blend ----


def test_a_mask_has_the_samples_whose_centre_is_inside():
  grid = grid_over(0, 0, 300, 300)
  X, Y = centres(grid)
  land = [[box(51, 51, 250, 250), box(100, 100, 150, 150)], [box(110, 110, 140, 140)]]
  got = draw_mask(mask_tiles(grid, land=land), 'land', grid)
  inside = lambda a, b: (X > a) & (X < b) & (Y > a) & (Y < b)
  assert np.array_equal(got, inside(51, 250) & ~inside(100, 150) | inside(110, 140))


def test_each_tile_draws_in_its_own_square_only():
  grid = grid_over(0, 0, 300, 300)
  edge = (grid[0] // 256 + 1) * 256
  grid = (edge - 40, grid[1], 80, 60)
  tiles = mask_tiles(grid, land=[EVERYWHERE])
  west = [t for t in tiles if t['x'] < edge // 256]
  tiles = west + [{**t, 'land': []} for t in tiles if t not in west]
  got = draw_mask(tiles, 'land', grid)
  assert got[:, :40].all() and not got[:, 40:].any()


def test_a_grid_the_masks_do_not_cover_is_refused():
  grid = grid_over(0, 0, 300, 300)
  with pytest.raises(ValueError, match=f'{grid[0] // 256}/{grid[1] // 256}'):
    draw_mask([], 'land', grid)


def test_coverage_closes_gaps_up_to_the_width_and_fills_holes():
  surveyed = np.zeros((200, 200), bool)
  surveyed[:150] = True
  surveyed[40:80, 40:80] = False  # 150 m each way, enclosed
  surveyed[100:150, 100:115] = False  # 57 m wide, open to the edge
  surveyed[100:150, 20:50] = False  # 113 m wide, open to the edge
  got = coverage(surveyed, 60)
  assert got[40:80, 40:80].all() and got[100:150, 100:115].all()
  assert not got[120:150, 20:50].any()
  assert not got[150:].any()


def test_blend_fades_the_offset_out_and_never_past_nothing():
  city = np.full((30, 80), 40.0)
  usgs = np.full((30, 80), 10.0)
  covered = np.zeros((30, 80), bool)
  covered[:, :20] = True
  got = blend(city, usgs, covered, 100)
  assert np.all(got[:, :20] == 40)
  away = (np.arange(20, 80) - 19) * SAMPLE_M
  assert np.allclose(got[:, 20:], 10 + 30 * np.maximum(1 - away / 100, 0))


def test_blend_takes_a_covered_sample_without_ground_from_usgs():
  city, usgs = np.full((9, 9), 40.0), np.full((9, 9), 10.0)
  city[4, 4] = np.nan
  got = blend(city, usgs, np.ones((9, 9), bool), 100)
  assert got[4, 4] == pytest.approx(10 + 30 * (1 - SAMPLE_M / 100))


def test_without_coverage_the_surface_is_usgs():
  usgs = np.arange(12.0).reshape(3, 4)
  assert np.array_equal(blend(usgs + 5, usgs, np.zeros((3, 4), bool), 100), usgs)


# ---- water ----


def test_a_lake_is_flat_at_its_shore():
  grid = grid_over(0, 0, 400, 400)
  edge = (grid[0] // 256 + 1) * 256
  grid = (edge - 60, grid[1], 120, 110)  # the lake lies across a tile edge
  X, Y = centres(grid)
  cx, cy = X[55, 60], Y[55, 60]
  # A water's edge 100 m out, drawn as maps draw it: a few metres in or out of the real one.
  turn = np.linspace(0, 2 * np.pi, 200, endpoint=False)
  drawn = 100 + 5 * np.sin(5 * turn)
  lake = ring(np.column_stack([cx + drawn * np.cos(turn), cy + drawn * np.sin(turn)]))
  tiles = mask_tiles(grid, land=[EVERYWHERE], lakes=[[lake]])
  assert len({t['x'] for t in tiles}) == 2
  z = 5.7 + np.maximum(np.hypot(X - cx, Y - cy) - 100, 0)  # banks rising 45 degrees
  land, lakes = (draw_mask(tiles, key, grid) for key in ('land', 'lakes'))
  none = np.zeros(z.shape, bool)
  got = flatten_water(z, land, none, lakes, 1.0, 0.1, ~none)
  levels = np.unique(got[lakes])
  assert levels.size == 1 and levels[0] == pytest.approx(5.7, abs=0.3)
  assert np.array_equal(got[~lakes], z[~lakes])


def water_scene():
  """(z, land, piers, lakes, covered): 40 x 40, land above the sea, which starts at row 20."""
  z = np.full((40, 40), 8.0)
  land = np.zeros((40, 40), bool)
  land[:20] = True
  z[~land] = -5.9
  none = np.zeros((40, 40), bool)
  return z, land, none.copy(), none.copy(), ~none


def test_a_creek_touching_the_sea_is_at_sea_level():
  z, land, piers, lakes, covered = water_scene()
  lakes[5:20, 10:13] = True  # runs down to the sea
  lakes[5:15, 30:33] = True  # stops short of it
  got = flatten_water(z, land, piers, lakes, 1.0, 0.1, covered)
  assert np.all(got[5:20, 10:13] == 1.0)
  assert np.all(got[5:15, 30:33] == 8.0)


def test_a_piers_level_is_its_covered_samples_median():
  z, land, piers, lakes, covered = water_scene()
  piers[18:38, 5:9] = piers[20:38, 20:24] = True
  z[18:28, 5:9], z[28:38, 5:9], z[20:38, 20:24] = 3.8, 9.0, 2.5
  covered[28:38, 5:9] = covered[20:38, 20:24] = False
  got = flatten_water(z, land, piers, lakes, 1.0, 0.1, covered)
  assert np.all(got[18:38, 5:9] == 3.8)
  assert np.all(got[20:38, 20:24] == 2.5)
  assert np.all(got[~land & ~piers] == 1.0)


def test_a_pier_the_survey_missed_is_no_pit_in_the_sea():
  z, land, piers, lakes, covered = water_scene()
  piers[28:32, 5:9] = True
  covered[28:32, 5:9] = False
  got = flatten_water(z, land, piers, lakes, 1.0, 0.1, covered)
  assert np.all(got[~land] == 1.0)


def test_the_shore_is_never_under_the_sea():
  z, land, piers, lakes, covered = water_scene()
  z[14:20] = np.linspace(4.0, -0.8, 6)[:, None]  # a beach: 4, 3, 2.1, 1.1, 0.2, -0.8
  z[17, 8], z[16, 9] = 0.5, 0.4  # low ground joined to the beach, once by a corner
  z[4:8, 20:25] = -0.5  # a hollow inland
  before = z.copy()
  got = flatten_water(z, land, piers, lakes, 1.0, 0.1, covered)
  assert np.all(got[18:20] == 1.0)
  assert got[17, 8] == got[16, 9] == 1.0
  assert np.all(got[4:8, 20:25] == -0.5)
  kept = land & (before >= 1.0)
  assert np.array_equal(got[kept], before[kept])


def test_low_land_behind_a_pier_or_a_creek_is_never_under_the_sea():
  z, land, piers, lakes, covered = water_scene()
  piers[17:20, 3:12], z[17:20, 3:12] = True, 2.3  # between the low land and the sea
  z[12:17, 5:9] = -0.8
  lakes[5:20, 20:23] = True  # a creek, with a low bank away from the sea
  z[7:10, 23:26] = -0.5
  z[7:10, 32:35] = -0.5  # a hollow by neither
  lakes[4:6, 32:35] = True  # and one beside a lake lower than the sea
  z[4:6, 32:35] = z[3, 31:36] = -0.6
  got = flatten_water(z, land, piers, lakes, 1.0, 0.1, covered)
  assert np.all(got[12:17, 5:9] == 1.0)
  assert np.all(got[17:20, 3:12] == 2.3)
  assert np.all(got[7:10, 23:26] == 1.0)
  assert np.all(got[7:10, 32:35] == -0.5) and np.all(got[4:6, 32:35] == -0.6)


def test_a_slit_of_sea_between_a_pier_and_land_takes_the_height_round_it():
  z, land, piers, lakes, covered = water_scene()
  piers[20:30, 3:30], z[20:30, 3:30] = True, 3.7
  piers[20, 5:8] = piers[24, 12] = False  # beside the land, and in the deck
  piers[24:27, 18:21] = False  # a dock is water
  piers[29, 26] = False  # open to the sea
  z[~land & ~piers] = -1.0
  z[19, 3:10] = 3.5
  got = flatten_water(z, land, piers, lakes, 1.0, 0.1, covered)
  assert np.all(got[20, 5:8] == 3.7) and got[24, 12] == 3.7
  assert np.all(got[24:27, 18:21] == 1.0) and got[29, 26] == 1.0


def test_a_slit_at_the_grid_edge_stays_sea():
  z, land, piers, lakes, covered = water_scene()
  piers[20:], z[20:] = True, 3.7
  piers[-1, 7:9] = False
  got = flatten_water(z, land, piers, lakes, 1.0, 0.1, covered)
  assert np.all(got[-1, 7:9] == 1.0)


def test_water_with_no_height_gets_one():
  z, land, piers, lakes, covered = water_scene()
  lakes[5:15, 30:33] = True
  z[lakes] = z[30:] = np.nan
  z[4, 30] = np.nan  # a shore sample too
  got = flatten_water(z, land, piers, lakes, 1.0, 0.1, covered)
  assert np.all(got[lakes] == 8.0) and np.all(got[30:] == 1.0)


def test_no_sample_is_missing():
  grid = (*pixel(250, 250), 20, 10)
  z = np.full((10, 20), 12.34)
  assert to_decimetres(z, grid).dtype == '<i2'
  assert np.all(to_decimetres(z, grid) == 123)
  z[4, 7] = np.nan
  lng, lat = lnglat(grid[0] + 7.5, grid[1] + 4.5)
  with pytest.raises(ValueError, match=f'{lng:.5f}, {lat:.5f}'):
    to_decimetres(z, grid)


# ---- through the command ----


@pytest.fixture(scope='module')
def survey_edge(tmp_path_factory):
  """City tiles at 40 m everywhere, points west of x 500 only, USGS at 10 m."""
  folder = tmp_path_factory.mktemp('edge')
  flat = np.full((500, 500), 40.0)
  tiles = [write_sfhl(folder / f'{i}.sfhl', TX + i, TY, flat) for i in (0, 1)]
  points = lattice(200, 100, 500, 400, 3, 40)
  gap = (abs(points[:, 0] - 350) < 20) & (abs(points[:, 1] - 250) < 30)  # a large building
  grid = grid_over(210, 110, 700, 390)
  masks = mask_tiles(grid, land=[EVERYWHERE])
  return Scene(folder, grid, tiles, points[~gap], lambda lng, lat: 10, masks)


def test_invented_ground_past_the_survey_is_not_used(survey_edge):
  z, past = survey_edge.z, survey_edge.x - 500
  assert np.all(z[past < -SAMPLE_M] == 40)
  half = np.abs(past - 50) < 2
  assert half.any() and np.abs(z[half] - 25).max() <= 2
  assert np.all(z[past > 100 + SAMPLE_M] == 10)


def test_a_building_sized_gap_in_the_points_stays_city_ground(survey_edge):
  s = survey_edge
  gap = (abs(s.x - 350) < 20) & (abs(s.y - 250) < 30)
  assert gap.sum() > 100 and np.all(s.z[gap] == 40)
  assert s.refills == []


@pytest.fixture(scope='module')
def shore(tmp_path_factory):
  """Land at 5 m west of x 250, a pier from there to x 350 with points at 3.8 on its near half,
  and the sea, where USGS says -5.9. The tile invents 9 m past the points."""
  folder = tmp_path_factory.mktemp('shore')
  ground = np.full((500, 500), 9.0)
  ground[:, :300], ground[:, :250] = 3.8, 5.0
  tiles = [write_sfhl(folder / 'a.sfhl', TX, TY, ground)]
  points = np.vstack([lattice(100, 100, 250, 400, 3, 5), lattice(250, 230, 300, 270, 3, 3.8)])
  grid = grid_over(110, 110, 490, 390)
  masks = mask_tiles(
    grid, land=[[box(-3000, -3000, 250, 3000)]], piers=[[box(250, 230, 350, 270)]]
  )
  usgs = lambda lng, lat: -5.9
  return Scene(folder, grid, tiles, points, usgs, masks)


def test_a_pier_is_flat_at_its_measured_surface(shore):
  pier = (shore.x > 250) & (shore.x < 350) & (abs(shore.y - 250) < 20)
  assert np.all(shore.z[pier] == 3.8)


def test_sea_is_one_metre_wherever_there_is_no_land(shore):
  sea = (shore.x > 250) & ((shore.x > 350) | (abs(shore.y - 250) > 20))
  assert np.all(shore.z[sea] == 1.0)
  assert np.all(shore.z[shore.x < 250 - SAMPLE_M] == 5.0)


def test_a_pier_does_not_lift_the_land_past_the_survey(tmp_path):
  """Land south of y 200 is surveyed at 5 m, where USGS agrees. A pier runs beside the land north
  of it, 3.8 m over a USGS of -5.9."""
  ground = np.full((500, 500), 5.0)
  ground[:, 256:] = 3.8
  tiles = [write_sfhl(tmp_path / 'a.sfhl', TX, TY, ground)]
  points = np.vstack([lattice(100, 100, 250, 200, 3, 5), lattice(262, 100, 290, 400, 3, 3.8)])
  grid = grid_over(110, 110, 400, 390)
  masks = mask_tiles(
    grid, land=[[box(-3000, -3000, 250, 3000)]], piers=[[box(260, 100, 290, 400)]]
  )
  shore = ring([(256, 100), (256, 390)])[0][0]
  usgs = lambda lng, lat: np.where(lng < shore, 5, -5.9)
  s = Scene(tmp_path, grid, tiles, points, usgs, masks)
  assert np.abs(s.z[(s.y > 210) & (s.x < 240)] - 5).max() <= 0.1
  assert np.all(s.z[(s.x > 262) & (s.x < 288)] == 3.8)


@pytest.fixture(scope='module')
def shed(tmp_path_factory):
  """A yard at 2.6 m south to the bay at y 150 and east to x 350. A shed 120 m wide on it has no
  points; a pier with points at one end only lies between it and the bay. Under the shed the tile
  has 2.3, or 0.4 in a dip at the shore, and USGS the water. East of the yard the map has land
  that is open water: the tile has 3.5 there. Past the tile, at x 500, is land where USGS has the
  water too."""
  folder = tmp_path_factory.mktemp('shed')
  y, x = np.mgrid[0:500, 0:500] + 0.5
  under = (x > 200) & (x < 320) & (y < 260)
  ground = np.where(under, 2.3, 2.6)
  ground[150:180, 250:270] = 0.4
  ground[300:340, 350:] = 3.5
  tiles = [write_sfhl(folder / 'a.sfhl', TX, TY, ground)]
  points = lattice(100, 150, 350, 400, 3, 2.6)
  points = points[~((points[:, 0] > 200) & (points[:, 0] < 320) & (points[:, 1] < 260))]
  points = np.vstack([points, lattice(320, 125, 350, 150, 3, 2.3)])
  land = [[box(-3000, 150, 350, 3000)], [box(350, 300, 460, 340)], [box(510, 200, 3000, 300)]]
  piers = [[box(180, 120, 350, 150)]]
  grid = grid_over(110, 110, 560, 390)

  def usgs(lng, lat):
    X, Y = TO_7131.transform(lng, lat)
    X, Y = X - X0, Y - Y0
    yard = (X < 350) & (Y > 150) & ~((X > 200) & (X < 320) & (Y < 260))
    return np.where(yard, 2.6, -1.1)

  return Scene(folder, grid, tiles, points, usgs, mask_tiles(grid, land=land, piers=piers))


def test_a_shed_behind_a_pier_stands_on_the_citys_ground(shed):
  under = (abs(shed.x - 260) < 60) & (shed.y > 150 + SAMPLE_M) & (shed.y < 260)
  dip = (abs(shed.x - 260) < 10 + 2 * SAMPLE_M) & (shed.y < 180 + 2 * SAMPLE_M)
  assert (under & ~dip).sum() > 300
  assert np.abs(shed.z[under & ~dip] - 2.3).max() <= 0.3
  # no step at its walls
  row = (abs(shed.x - 260) < 80) & (abs(shed.y - 240) < SAMPLE_M / 2)
  assert np.abs(np.diff(shed.z[row])).max() <= 0.4


def test_city_ground_below_the_sea_is_not_taken_where_usgs_has_water(shed):
  dip = (abs(shed.x - 260) < 10 - SAMPLE_M) & (abs(shed.y - 165) < 15 - SAMPLE_M)
  assert dip.any() and np.all(shed.z[dip] == 1.0)


def test_open_water_the_map_draws_as_land_stays_at_sea_level(shed):
  gone = (shed.x > 350 + SAMPLE_M) & (shed.x < 460) & (abs(shed.y - 320) < 20 - SAMPLE_M)
  assert gone.sum() > 100 and np.all(shed.z[gone] == 1.0)


def test_the_shed_does_not_lift_the_low_land_beside_it(tmp_path):
  """Inside a frame of piers, uncovered land where USGS has 1.2 m, beside city ground 3.4 m over
  USGS's water."""
  tiles = [write_sfhl(tmp_path / 'a.sfhl', TX, TY, np.full((500, 500), 2.3))]
  points = lattice(100, 100, 150, 400, 3, 2.3)
  middle = ring([(300, 100), (300, 390)])[0][0]
  usgs = lambda lng, lat: np.where(lng < middle, -1.1, 1.2)
  grid = grid_over(110, 110, 490, 390)
  frame = [box(140, 100, 410, 130), box(140, 370, 410, 400), box(390, 100, 410, 400)]
  masks = mask_tiles(grid, land=[EVERYWHERE], piers=[[side] for side in frame])
  s = Scene(tmp_path, grid, tiles, points, usgs, masks)
  inside = abs(s.y - 250) < 110
  assert np.all(s.z[inside & (s.x > 160) & (s.x < 290)] == 2.3)
  assert np.abs(s.z[inside & (s.x > 310) & (s.x < 380)] - 1.2).max() <= 0.1


def test_land_past_the_tiles_where_usgs_has_water_is_at_sea_level(shed):
  past = (shed.x > 510) & (abs(shed.y - 250) < 45)
  assert past.sum() > 100 and np.all(shed.z[past] == 1.0)


def test_a_grid_past_the_tiles_and_the_usgs_file_is_refused(tmp_path):
  grid = grid_over(-200, 100, 200, 300)
  usgs_west = ring([(-100, 100), (-100, 300)])[0][0]
  lng, lat = lnglat(grid[0] + 0.5, grid[1] + 0.5)
  with pytest.raises(ValueError, match=f'no height, the first at {lng:.5f}, {lat:.5f}'):
    Scene(
      tmp_path,
      grid,
      [write_sfhl(tmp_path / 'a.sfhl', TX, TY, np.full((500, 500), 5.0))],
      lattice(0, 100, 200, 300, 3, 5),
      lambda lng, lat: 10,
      mask_tiles(grid, land=[EVERYWHERE]),
      west=usgs_west,
    )
  assert not (tmp_path / 'out-1').exists()


def test_far_ground_is_usgs_on_land_and_sea_level_off_it_and_past_the_file(tmp_path):
  """Land west of -122.335 but in the zoom 10 tile 164/396, which the basemap lacks. USGS starts at
  -122.45, a slope falling eastward."""
  west, shore = -122.45, -122.335
  corner = [v / 2**10 * WORLD for v in (164, 396)]
  edge_lng, edge_lat = lnglat(*corner)
  height = lambda lng, lat: 100 - 500 * (lng - west) + 500 * (lat - 37.7)
  land = [[[-122.6, 37.6], [shore, 37.6], [shore, 37.9], [-122.6, 37.9], [-122.6, 37.6]]]
  far = tuple(int(v) for v in (corner[0] / 16 - 190, corner[1] / 16 - 60, 220, 100))
  s = Scene(
    tmp_path,
    grid_over(100, 100, 200, 200),
    [write_sfhl(tmp_path / 'a.sfhl', TX, TY, np.full((500, 500), 5.0))],
    lattice(100, 100, 200, 200, 3, 5),
    height,
    mask_tiles(grid_over(100, 100, 200, 200), land=[EVERYWHERE]),
    far=far,
    far_masks=[
      {'x': x, 'y': y, 'land': [land], 'piers': [], 'lakes': []}
      for x, y in ((163, 395), (164, 395), (163, 396))
    ],
    size=1500,
  )
  px, py = np.meshgrid(far[0] + np.arange(far[2]) + 0.5, far[1] + np.arange(far[3]) + 0.5)
  lng, lat = lnglat(px * 16, py * 16)
  lacking = (lng > edge_lng) & (lat < edge_lat)
  past = lng < west
  on_land = (lng < shore) & ~lacking & ~past
  assert min(k.sum() for k in (on_land, lacking & (lng < shore), past, lng > shore)) > 100
  assert np.all(s.far[~on_land] == 1.0)
  assert np.abs(s.far - height(lng, lat))[on_land].max() <= 0.06  # half a decimetre, and float32


def street(x):
  """A street falling 1 in 20 eastward; x in metres from the tile's corner."""
  return 47 - x / 20


def overpass(folder, west, jobs=1, marked=True, fill=tile_fill, **more):
  """An overpass 10 m wide, its deck from x `west`, near the edge of two tiles at x 500: a street
  24 m wide under it, embankments at 29 m, no points within 2 m of the deck. The deck has points
  when it is `marked`. `fill` is how the tiles fill the ground; `more` goes into the request."""
  y, x = np.mgrid[0:60, 0:60]
  X = x + west - 25
  under = (y >= 18) & (y < 42)
  shade = (y >= 14) & (y < 46) & (x >= 23) & (x < 37)
  ground = np.where(shade, np.nan, np.where(under, street(X + 0.5), 29.0))
  filled = fill(ground)
  whole = np.full((500, 1000), 29.0)
  whole[200:260, X[0]] = filled
  tiles = [
    write_sfhl(folder / f'{i}.sfhl', TX + i, TY, whole[:, i * 500 : (i + 1) * 500]) for i in (0, 1)
  ]
  measured = np.isfinite(ground)
  decked = (y >= 14) & (y < 46) & (x >= 25) & (x < 35)
  points = np.vstack(
    [
      np.column_stack([X[k] + 0.5, y[k] + 200.5, z[k], np.full(k.sum(), cls)])
      for k, z, cls in ((measured, ground, 2), (decked & marked, np.full(X.shape, 30.0), 17))
    ]
  )
  grid = grid_over(west - 22, 205, west + 32, 255)
  masks = mask_tiles(grid, land=[EVERYWHERE])
  scene = Scene(folder, grid, tiles, points, lambda lng, lat: 20, masks, jobs, more=more)
  scene.ridge = np.nanmax(np.abs(filled - street(X + 0.5))[under])
  return scene


@pytest.mark.parametrize('west', [495, 488])  # across the edge; 2 m short of it, its rim across
def test_a_street_under_a_deck_at_a_tile_edge_has_no_step(tmp_path, west):
  s = overpass(tmp_path, west)
  assert s.ridge > 2
  (record,) = s.refills
  lng, lat = record['lngLat']
  x, y = TO_7131.transform(lng, lat)
  assert west <= x - X0 <= west + 10 and 214 <= y - Y0 <= 246
  assert record['rule'] == 'grade' and record['changeM'] < -2
  assert set(record) == {'lngLat', 'cells', 'changeM', 'rule', 'lowRim', 'rim'}
  middle = abs(s.y - 230) < 6
  assert (middle & (s.x < 500)).any() and (middle & (s.x > 500)).any()
  assert np.abs(s.z - street(s.x))[middle].max() <= 0.16  # 0.1, and 0.05 of rounding


def deck_line(west):
  """The deck of `overpass` as a line of the request, south to north."""
  (south, north, *_) = ring([(west + 5, 214), (west + 5, 246)])
  return [[*place, 30.0, 5.0, 5.0] for place in (south, north)]


@pytest.mark.parametrize('west', [495, 488])
def test_a_deck_with_no_points_is_filled_under_by_its_line(tmp_path, west):
  marked = overpass(tmp_path, west)
  bare = overpass(tmp_path, west, marked=False)
  assert bare.refills == []
  by_line = overpass(tmp_path, west, marked=False, deckLines=[deck_line(west)])
  assert np.array_equal(by_line.z, marked.z)
  assert not np.array_equal(by_line.z, bare.z)
  both = overpass(tmp_path, west, deckLines=[deck_line(west)])
  assert (both.out / 'grid.i16').read_bytes() == (marked.out / 'grid.i16').read_bytes()
  assert both.refills == marked.refills


def test_a_street_laid_by_hand_crosses_a_tile_edge_in_the_measured_ground(tmp_path):
  (a, b, *_) = ring([(485, 230), (515, 230)])
  laid = {'name': 'Test Street', 'line': [a, b], 'widthM': 16}
  scene = {'marked': False, 'fill': lambda ground: np.where(np.isnan(ground), 29.0, ground)}
  bare = overpass(tmp_path, 495, **scene)
  s = overpass(tmp_path, 495, **scene, streetsUnder=[laid])
  middle = (abs(s.y - 230) < 5) & (s.x > 488) & (s.x < 512)
  assert (middle & (s.x < 500)).any() and (middle & (s.x > 500)).any()
  assert np.abs(bare.z - street(s.x))[middle].max() > 2
  assert np.abs(s.z - street(s.x))[middle].max() <= 0.16
  beside = abs(s.y - 230) > 13  # past the street's edge and one sample's reads
  assert np.array_equal(s.z[beside], bare.z[beside])


def test_a_street_with_no_measured_end_is_refused_by_name(tmp_path):
  (a, b, *_) = ring([(485, 230), (500, 230)])  # ends under the deck
  laid = {'name': 'Test Street', 'line': [a, b], 'widthM': 16}
  with pytest.raises(ValueError, match='Test Street: no measured ground within 3 m'):
    overpass(tmp_path, 495, marked=False, streetsUnder=[laid])


def test_the_same_request_gives_the_same_bytes(tmp_path):
  more = {'marked': False, 'deckLines': [deck_line(495)]}
  runs = [overpass(tmp_path, 495, jobs, **more) for jobs in (1, 4)]
  names = ['far.i16', 'grid.i16', 'refills.json', 'stats.json']
  for run in runs:
    assert sorted(p.name for p in run.out.iterdir()) == names  # no temporary file left
  for name in names:
    assert (runs[0].out / name).read_bytes() == (runs[1].out / name).read_bytes()
  assert runs[0].stats['decks'] == 1


def test_a_tile_file_of_another_place_is_refused(tmp_path):
  tile = write_sfhl(tmp_path / 'a.sfhl', TX + 5, TY, np.full((500, 500), 5.0))
  grid = grid_over(100, 100, 200, 200)
  with pytest.raises(ValueError, match='a.sfhl'):
    Scene(
      tmp_path,
      grid,
      [{**tile, 'tx': TX}],
      lattice(100, 100, 200, 200, 3, 5),
      lambda lng, lat: 10,
      mask_tiles(grid, land=[EVERYWHERE]),
    )
