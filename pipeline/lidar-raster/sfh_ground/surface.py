"""The layers of the ground surface on the z15 grid, and how they are joined; and the coarser grid
of the ground past it.

A grid is (x0, y0, width, height) in z15 pixels, or in those of the `zoom` a function takes; its
arrays have row 0 = north, and a sample is the centre of its pixel. City tiles are 1 m cells of
500 m tiles in EPSG:7131, row 0 = south. Heights are NAVD88 metres, NaN where there is none.
"""

import json
import struct
import zlib

import numpy as np
from PIL import Image
from pyproj import Transformer
from scipy import ndimage

from sfh_ground.points import HALF_WORLD_M, TILE_M
from sfh_ground.refill import EIGHT
from sfh_lidar.rasterize import NODATA, TO_7131

Image.MAX_IMAGE_PIXELS = None  # the USGS file is 10812 x 10812

TILE_PIXELS = 256


def _pixel_m(zoom):
  """The width of a pixel of a zoom, in EPSG:3857 metres."""
  return 2 * HALF_WORLD_M / (TILE_PIXELS << zoom)


MERCATOR_M = _pixel_m(15)
SAMPLE_M = MERCATOR_M * np.cos(np.radians(37.765))  # across a sample on the ground, in the city
READS = 4  # city reads across a sample
KNOT_PIXELS = 16  # positions between these are linear, within 0.1 mm; at zoom 11, 3 cm
OFFSET_WINDOW = 5
SLIT_SAMPLES = 8  # enclosed sea up to this is a gap in the map; the smallest dock has 34
TO_NAD83 = Transformer.from_crs('EPSG:3857', 'EPSG:4269', always_xy=True)
TO_LNGLAT = Transformer.from_crs('EPSG:3857', 'EPSG:4326', always_xy=True)

# GeoTIFF tags
PIXEL_SCALE, TIEPOINT, GDAL_NODATA = 33550, 33922, 42113


def read_sfhl_ground(path):
  """(tx, ty, ground) of an sfhl/1 tile (the layout is in pipeline/lib/lidar/tile.ts)."""
  with open(path, 'rb') as f:
    data = f.read()
  if data[:5] != b'SFHL\x01':
    raise ValueError(f'{path}: not an sfhl/1 tile')
  at = 9 + struct.unpack_from('<I', data, 5)[0]
  header = json.loads(data[9:at])
  if (header['sizeM'], header['groundRes']) != (TILE_M, 1):
    raise ValueError(f'{path}: expected 1 m ground on {TILE_M} m')
  at += 4 + struct.unpack_from('<I', data, at)[0]  # past the heights above ground
  size = struct.unpack_from('<I', data, at)[0]
  cm = np.frombuffer(zlib.decompress(data[at + 4 : at + 4 + size], -zlib.MAX_WBITS), '<i2')
  ground = np.where(cm == NODATA, np.nan, cm / 100).astype(np.float32)
  return header['tx'], header['ty'], ground.reshape(TILE_M, TILE_M)


def _blocks(grid):
  """(window, grid) of each tile-sized block of the grid."""
  x0, y0, width, height = grid
  for row in range(0, height, TILE_PIXELS):
    for col in range(0, width, TILE_PIXELS):
      h, w = min(TILE_PIXELS, height - row), min(TILE_PIXELS, width - col)
      yield np.s_[row : row + h, col : col + w], (x0 + col, y0 + row, w, h)


def _positions(to, grid, reads, zoom=15):
  """(X, Y) in `to`'s target of reads x reads evenly spaced places in each sample."""
  x0, y0, width, height = grid
  knots = [np.linspace(0, n, -(-n // KNOT_PIXELS) + 1) for n in (height, width)]
  y, x = np.meshgrid(*knots, indexing='ij')
  pixel_m = _pixel_m(zoom)
  XY = to.transform((x0 + x) * pixel_m - HALF_WORLD_M, HALF_WORLD_M - (y0 + y) * pixel_m)
  at = [(np.arange(n * reads) + 0.5) / reads / k[1] for n, k in zip((height, width), knots)]
  at = np.meshgrid(*at, indexing='ij')
  return [ndimage.map_coordinates(a, at, order=1, mode='nearest') for a in XY]


def mosaic(tiles, tx, ty, across, up):
  """The cells of across x up tiles from (tx, ty), NaN where there is no tile."""
  out = np.full((up * TILE_M, across * TILE_M), np.nan, np.float32)
  for (x, y), cells in tiles.items():
    if 0 <= x - tx < across and 0 <= y - ty < up:
      row, col = (y - ty) * TILE_M, (x - tx) * TILE_M
      out[row : row + TILE_M, col : col + TILE_M] = cells
  return out


def sample_city(tiles, grid):
  """The mean of 4 x 4 bilinear reads a sample of tiles {(tx, ty): ground}; NaN where a read has
  no cell."""
  out = np.full((grid[3], grid[2]), np.nan, np.float32)
  for window, block in _blocks(grid):
    X, Y = _positions(TO_7131, block, READS)
    tx, ty = (int((a.min() - 1) // TILE_M) for a in (X, Y))
    across, up = (int((a.max() + 1) // TILE_M) - t + 1 for a, t in ((X, tx), (Y, ty)))
    if not any((tx + i, ty + j) in tiles for i in range(across) for j in range(up)):
      continue
    # a cell's height is at its centre
    at = [Y - ty * TILE_M - 0.5, X - tx * TILE_M - 0.5]
    cells = mosaic(tiles, tx, ty, across, up)
    reads = ndimage.map_coordinates(cells, at, order=1, cval=np.nan)
    out[window] = reads.reshape(block[3], READS, block[2], READS).mean(axis=(1, 3))
  return out


def sample_usgs(tif_path, grid, zoom=15):
  """Bilinear reads of a north-up GeoTIFF in EPSG:4269; NaN off the file and where it has none."""
  with Image.open(tif_path) as image:
    step_x, step_y = image.tag_v2[PIXEL_SCALE][:2]
    _, _, _, west, north, _ = image.tag_v2[TIEPOINT]
    nodata = float(image.tag_v2[GDAL_NODATA].strip('\0 '))
    corners = _positions(TO_NAD83, grid, 1, zoom)
    cols, rows = (corners[0] - west) / step_x, (north - corners[1]) / step_y
    left, top = max(int(cols.min()) - 2, 0), max(int(rows.min()) - 2, 0)
    right, bottom = min(int(cols.max()) + 3, image.width), min(int(rows.max()) + 3, image.height)
    if left >= right or top >= bottom:
      return np.full((grid[3], grid[2]), np.nan, np.float32)
    z = np.array(image.crop((left, top, right, bottom)), np.float32)
  z[z == np.float32(nodata)] = np.nan
  return ndimage.map_coordinates(z, [rows - top - 0.5, cols - left - 0.5], order=1, cval=np.nan)


def _inside(rings, x0, y0, side, zoom):
  """Which of the samples of a square `side` wide have their centre inside the rings (lng/lat,
  holes included)."""
  world = TILE_PIXELS << zoom
  parity = np.zeros((side, side + 1), np.int32)
  centre = np.arange(side) + 0.5
  for ring in rings:
    lng, lat = np.array(ring, float).T[:2]
    x = (lng / 360 + 0.5) * world - x0
    y = (0.5 - np.arcsinh(np.tan(np.radians(lat))) / (2 * np.pi)) * world - y0
    edge, row = np.nonzero((y[:-1, None] <= centre) != (y[1:, None] <= centre))
    share = (centre[row] - y[edge]) / (y[edge + 1] - y[edge])
    crossing = x[edge] + share * (x[edge + 1] - x[edge])
    # every centre east of a crossing changes sides
    col = np.clip(np.ceil(crossing - 0.5), 0, side).astype(np.int64)
    np.add.at(parity, (row, col), 1)
  return parity.cumsum(axis=1)[:, :-1] % 2 == 1


def draw_mask(mask_tiles, key, grid, zoom=15, tile_zoom=15, may_lack=False):
  """The samples inside a polygon of `key`, each tile's polygons drawn in its own square only.
  The tiles are of `tile_zoom`. Where the grid has no mask tile it raises, or with `may_lack` has
  no sample inside."""
  side = TILE_PIXELS << (zoom - tile_zoom)
  x0, y0, width, height = grid
  out = np.zeros((height, width), bool)
  by_place = {(t['x'], t['y']): t for t in mask_tiles}
  for y in range(y0 // side, (y0 + height - 1) // side + 1):
    for x in range(x0 // side, (x0 + width - 1) // side + 1):
      if (x, y) not in by_place:
        if may_lack:
          continue
        raise ValueError(f'the basemap has no tile {tile_zoom}/{x}/{y}')
      px, py = x * side, y * side
      tile = np.zeros((side, side), bool)
      for rings in by_place[x, y][key]:
        tile |= _inside(rings, px, py, side, zoom)
      left, top = max(px, x0), max(py, y0)
      right, bottom = min(px + side, x0 + width), min(py + side, y0 + height)
      out[top - y0 : bottom - y0, left - x0 : right - x0] = tile[
        top - py : bottom - py, left - px : right - px
      ]
  return out


def far_ground(usgs_path, mask_tiles, grid, zoom, tile_zoom, sea_m):
  """The ground on a coarse grid: USGS on land, sea_m elsewhere and past the USGS file. A mask tile
  the basemap lacks is sea."""
  land = draw_mask(mask_tiles, 'land', grid, zoom, tile_zoom, may_lack=True)
  usgs = sample_usgs(usgs_path, grid, zoom)
  return np.where(land & np.isfinite(usgs), usgs, sea_m)


def coverage(surveyed, gap_m):
  """The surveyed samples with gaps up to gap_m wide closed and enclosed holes filled."""
  steps = int(np.ceil(gap_m / SAMPLE_M / 2))
  closed = ndimage.binary_closing(np.pad(surveyed, steps + 1), EIGHT, iterations=steps)
  inner = np.s_[steps + 1 : -steps - 1]
  return ndimage.binary_fill_holes(closed)[inner, inner]


def built_over_water(city, usgs, behind_piers, sea_m):
  """The samples of behind_piers where the city has ground at or above sea_m and USGS the water:
  fill and wharves under a shed.

  behind_piers is land the survey covers only once the piers count as surveyed. Land with no pier
  before it is left out: the basemap draws some open water as land, and the tiles invent ground
  there."""
  return behind_piers & (city >= sea_m) & (usgs < sea_m)


def blend(city, usgs, covered, blend_m):
  """The city's height where covered. Elsewhere USGS, plus the city's offset from it at the
  nearest covered sample, fading to nothing over blend_m."""
  covered = covered & np.isfinite(city)
  if not covered.any():
    return usgs.copy()
  known = covered & np.isfinite(usgs)
  total = ndimage.uniform_filter(
    np.where(known, city - usgs, 0).astype(np.float64), OFFSET_WINDOW, mode='constant'
  )
  share = ndimage.uniform_filter(known.astype(np.float64), OFFSET_WINDOW, mode='constant')
  offset = np.divide(total, share, out=np.zeros_like(total), where=known)
  away, (row, col) = ndimage.distance_transform_edt(~covered, SAMPLE_M, return_indices=True)
  fade = np.maximum(1 - away / blend_m, 0)
  return np.where(covered, city, usgs + offset[row, col] * fade)


def _groups(mask):
  """(window, group, around) of each 8-connected group: its samples and those touching it."""
  labels, _ = ndimage.label(mask, EIGHT)
  for n, (rows, cols) in enumerate(ndimage.find_objects(labels), 1):
    window = np.s_[max(rows.start - 1, 0) : rows.stop + 1, max(cols.start - 1, 0) : cols.stop + 1]
    group = labels[window] == n
    yield window, group, ndimage.binary_dilation(group, EIGHT) & ~group


def _slits(sea):
  """(window, group, around) of the enclosed groups of up to SLIT_SAMPLES samples of sea."""
  height, width = sea.shape
  for window, group, around in _groups(sea):
    rows, cols = np.nonzero(group)
    rows, cols = rows + window[0].start, cols + window[1].start
    inside = min(rows.min(), cols.min()) > 0 and rows.max() < height - 1 and cols.max() < width - 1
    if inside and len(rows) <= SLIT_SAMPLES:
      yield window, group, around


def flatten_water(z, land, piers, lakes, sea_m, rim_share, covered):
  """z with lakes, then piers, then all that is not land made flat.

  A lake takes the rim_share quantile of the ground touching it: banks rise within one sample, so
  a median reads high. One that touches the sea takes sea_m. A pier takes the median of its
  covered samples, or of all when none is, and never less than sea_m: USGS has the water's own
  height under those the survey missed.

  Land below sea_m that reaches the sea, a pier or a lake at sea_m through other such land, as a
  beach at low tide does, is raised to it. A hollow with higher land round it stays as measured.

  A slit of sea between a pier's outline and the land's (`_slits`) is no water: it takes the median
  height round it."""
  z = z.copy()
  sea = ~land & ~piers
  slits = list(_slits(sea))
  for window, slit, _ in slits:
    sea[window] &= ~slit
  shores = sea | piers  # what low land is raised beside
  for window, lake, around in _groups(lakes):
    if (sea[window] & (lake | around)).any():
      z[window][lake] = sea_m
      shores[window] |= lake
      continue
    shore = z[window][around if around.any() else lake]
    shore = shore[np.isfinite(shore)]
    if shore.size:
      z[window][lake] = np.quantile(shore, rim_share)
  for window, pier, _ in _groups(piers):
    known = pier & np.isfinite(z[window])
    measured = known & covered[window]
    if known.any():
      level = np.median(z[window][measured if measured.any() else known])
      z[window][pier] = max(level, sea_m)
  z[sea] = sea_m
  low, _ = ndimage.label(land & (z < sea_m), EIGHT)
  beside = np.unique(low[ndimage.binary_dilation(shores, EIGHT)])
  z[np.isin(low, beside[beside > 0])] = sea_m
  for window, slit, around in slits:
    z[window][slit] = np.median(z[window][around])
  return z


def to_decimetres(z, grid):
  """The grid file's int16 decimetres. Raises when a sample has no height."""
  missing = np.argwhere(~np.isfinite(z))
  if len(missing):
    row, col = missing[0]
    x = (grid[0] + col + 0.5) * MERCATOR_M - HALF_WORLD_M
    y = HALF_WORLD_M - (grid[1] + row + 0.5) * MERCATOR_M
    lng, lat = TO_LNGLAT.transform(x, y)
    raise ValueError(f'{len(missing)} samples have no height, the first at {lng:.5f}, {lat:.5f}')
  return np.rint(z * 10).astype('<i2')
