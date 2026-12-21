"""The City's infrared photos: palette PNG bands, tile ranges, resampling and the fetch cache."""

import io
import os

import numpy as np
import pytest
from PIL import Image
from pyproj import Transformer

from sfh_lidar import imagery

TO_3857 = Transformer.from_crs('EPSG:7131', 'EPSG:3857', always_xy=True)


def png_bytes(size=512, colour=(200, 100, 50)):
  im = Image.new('P', (size, size), 0)
  palette = [0] * 768
  palette[0:3] = colour
  im.putpalette(palette)
  b = io.BytesIO()
  im.save(b, 'PNG')
  return b.getvalue()


def test_read_png_gives_near_infrared_then_red():
  b = png_bytes()
  nir, red = imagery.read_png(b)
  assert nir[0, 0] == 200 and red[0, 0] == 100
  assert nir.shape == (512, 512) and nir.dtype == np.uint8


def test_tiles_for_matches_a_brute_force_range():
  bounds = (101 * 500, 50 * 500, 102 * 500, 51 * 500)
  got = set(imagery.tiles_for(bounds, 19))
  xs, ys = [], []
  for x in np.linspace(bounds[0], bounds[2], 41):
    for y in np.linspace(bounds[1], bounds[3], 41):
      X, Y = TO_3857.transform(x, y)
      xs.append(X)
      ys.append(Y)
  x0, x1, y0, y1 = min(xs), max(xs), min(ys), max(ys)
  side = imagery.tile_metres(19)
  cx = int((x0 + imagery.ORIGIN_M) // side)
  cy = int((imagery.ORIGIN_M - y1) // side)
  want = set()
  for tx in range(cx - 3, cx + 12):
    for ty in range(cy - 3, cy + 12):
      left = tx * side - imagery.ORIGIN_M
      top = imagery.ORIGIN_M - ty * side
      if left < x1 and left + side > x0 and top > y0 and top - side < y1:
        want.add((tx, ty))
  assert got == want
  assert len(got) > 30


def test_a_cell_no_photo_covers_has_covered_zero(tmp_path):
  def getter(z, x, y):
    return None

  nir, red, covered = imagery.resample_tile(100, 40, 4, 1.0, 19, str(tmp_path), get=getter)
  assert covered.shape == (4, 4) and not covered.any() and not nir.any() and not red.any()


def test_resample_reads_the_photo_under_each_cell(tmp_path):
  b = png_bytes()

  def getter(z, x, y):
    return b

  nir, red, covered = imagery.resample_tile(100, 40, 4, 1.0, 19, str(tmp_path), get=getter)
  assert covered.all() and (nir == 200).all() and (red == 100).all()


def test_fetch_tile_uses_the_cache_without_asking(tmp_path):
  d = tmp_path / '19' / '5'
  d.mkdir(parents=True)
  (d / '6.png').write_bytes(png_bytes())
  calls = []

  def getter(z, x, y):
    calls.append((z, x, y))
    return png_bytes()

  got = imagery.fetch_tile(19, 5, 6, str(tmp_path), getter)
  assert got[0][0, 0] == 200
  assert calls == []


def test_fetch_tile_caches_a_fetch_and_an_empty_answer(tmp_path):
  calls = []

  def getter(z, x, y):
    calls.append((z, x, y))
    return None if x == 7 else png_bytes()

  assert imagery.fetch_tile(19, 6, 6, str(tmp_path), getter) is not None
  assert imagery.fetch_tile(19, 7, 6, str(tmp_path), getter) is None
  assert imagery.fetch_tile(19, 6, 6, str(tmp_path), getter) is not None
  assert imagery.fetch_tile(19, 7, 6, str(tmp_path), getter) is None
  assert calls == [(19, 6, 6), (19, 7, 6)]
  assert os.path.exists(tmp_path / '19' / '6' / '6.png')
  assert not [f for f in os.listdir(tmp_path / '19' / '6') if '.part' in f]


def test_a_wrong_sized_response_names_the_tile(tmp_path):
  def getter(z, x, y):
    return png_bytes(256)

  with pytest.raises(ValueError, match='19/8/9'):
    imagery.fetch_tile(19, 8, 9, str(tmp_path), getter)
  assert not os.path.exists(tmp_path / '19' / '8' / '9.png')
