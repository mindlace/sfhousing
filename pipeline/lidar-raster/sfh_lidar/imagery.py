"""The City's 2023 near-infrared photos resampled onto the LiDAR tile grid (fetch time only).

The photos are the City's `p2023_irg8cm` layer: 512 px web-mercator tiles at zoom 19 whose three
bands are near-infrared, red and green (the standard colour-infrared order), served as palette
PNGs. A 204 (or 404) answer means no imagery there. Each 500 m tile of EPSG:7131 is resampled by
nearest neighbour to a regular grid (row 0 = south edge) and written as three planes under
`<out>/<tx>_<ty>/`: `nir.u8`, `red.u8`, `covered.u8` (1 where a photo covers the cell) and
`tile.json`, which is written last so a rerun skips finished tiles.

Photos are cached as `<cache>/<zoom>/<x>/<y>.png` (an empty answer as an empty `<y>.png`), every
file written under a temporary name first, so an interrupted run never leaves a partial photo.
"""

import argparse
import io
import json
import os
import shutil
import sys
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image
from pyproj import Transformer

URL = 'https://tile.sf.gov/api/tiles/p2023_irg8cm/{z}/{x}/{y}'
USER_AGENT = 'Mozilla/5.0 (compatible; tile-fetch)'
ORIGIN_M = 20037508.34
TILE_PX = 512
ROW_CHUNK = 250
_RETRIES = 4
_PER_SIDE = 41

FROM_7131 = Transformer.from_crs('EPSG:7131', 'EPSG:3857', always_xy=True)

_refused = threading.Event()


def tile_metres(zoom):
  """Side of one photo tile in web-mercator metres."""
  return 2 * ORIGIN_M / (1 << zoom)


def read_png(data, name='tile'):
  """(near-infrared, red) 512 x 512 uint8 planes of a photo; ValueError for any other size."""
  im = Image.open(io.BytesIO(data))
  if im.size != (TILE_PX, TILE_PX):
    raise ValueError(f'{name}: photo is {im.size[0]} x {im.size[1]}, expected {TILE_PX} x {TILE_PX}')
  a = np.asarray(im.convert('RGB'))
  return np.ascontiguousarray(a[..., 0]), np.ascontiguousarray(a[..., 1])


def tiles_for(bounds, zoom):
  """The (x, y) photo tiles meeting `bounds` (x0, y0, x1, y1 in EPSG:7131), edges included."""
  x0, y0, x1, y1 = bounds
  edge = np.linspace(0.0, 1.0, _PER_SIDE)
  gx = x0 + (x1 - x0) * edge
  gy = y0 + (y1 - y0) * edge
  xs = np.concatenate([gx, gx, np.full_like(gy, x0), np.full_like(gy, x1)])
  ys = np.concatenate([np.full_like(gx, y0), np.full_like(gx, y1), gy, gy])
  X, Y = FROM_7131.transform(xs, ys)
  side = tile_metres(zoom)
  cx0 = int(np.floor((X.min() + ORIGIN_M) / side))
  cx1 = int(np.floor((X.max() + ORIGIN_M) / side))
  cy0 = int(np.floor((ORIGIN_M - Y.max()) / side))
  cy1 = int(np.floor((ORIGIN_M - Y.min()) / side))
  return [(x, y) for x in range(cx0, cx1 + 1) for y in range(cy0, cy1 + 1)]


def http_get(z, x, y):
  """The photo's bytes, or None when the City has none there. Backs off on 429 and 5xx."""
  url = URL.format(z=z, x=x, y=y)
  delay = 2.0
  for attempt in range(_RETRIES + 1):
    if _refused.is_set():
      raise RuntimeError(f'{z}/{x}/{y}: the server is refusing requests; stopped')
    try:
      req = urllib.request.Request(url, headers={'User-Agent': USER_AGENT})
      with urllib.request.urlopen(req, timeout=60) as r:
        return r.read() if r.status == 200 else None
    except urllib.error.HTTPError as e:
      if e.code in (204, 404):
        return None
      if e.code != 429 and e.code < 500:
        _refused.set()
        raise RuntimeError(f'{z}/{x}/{y}: HTTP {e.code}') from e
      wait = float(e.headers.get('Retry-After') or delay)
    except (urllib.error.URLError, TimeoutError, ConnectionError):
      wait = delay
    if attempt == _RETRIES:
      _refused.set()
      raise RuntimeError(f'{z}/{x}/{y}: the server kept failing; stopped')
    time.sleep(min(wait, 60.0))
    delay *= 2
  return None


def fetch_tile(zoom, x, y, cache, get=http_get):
  """(near-infrared, red) of one photo tile, or None when there is none; cached under `cache`."""
  path = os.path.join(cache, str(zoom), str(x), f'{y}.png')
  name = f'{zoom}/{x}/{y}'
  if os.path.exists(path):
    if os.path.getsize(path) == 0:
      return None
    with open(path, 'rb') as f:
      return read_png(f.read(), name)
  data = get(zoom, x, y)
  planes = None if not data else read_png(data, name)
  os.makedirs(os.path.dirname(path), exist_ok=True)
  tmp = f'{path}.part.{os.getpid()}.{threading.get_ident()}'
  try:
    with open(tmp, 'wb') as f:
      f.write(data if planes else b'')
    os.replace(tmp, path)
  finally:
    if os.path.exists(tmp):
      os.remove(tmp)
  return planes


def resample_tile(tx, ty, size, res, zoom, cache, get=http_get, pool=None):
  """(nir, red, covered) n x n uint8 planes of tile (tx, ty), row 0 = south, n = size / res."""
  n = int(round(size / res))
  bounds = (tx * size, ty * size, (tx + 1) * size, (ty + 1) * size)
  need = tiles_for(bounds, zoom)
  own = pool is None
  pool = pool or ThreadPoolExecutor(1)
  try:
    got = list(pool.map(lambda t: fetch_tile(zoom, t[0], t[1], cache, get), need))
  finally:
    if own:
      pool.shutdown()
  photos = {t: g for t, g in zip(need, got) if g is not None}
  nir = np.zeros((n, n), np.uint8)
  red = np.zeros((n, n), np.uint8)
  covered = np.zeros((n, n), np.uint8)
  if not photos:
    return nir, red, covered
  side = tile_metres(zoom)
  xs = tx * size + (np.arange(n) + 0.5) * res
  for r0 in range(0, n, ROW_CHUNK):
    r1 = min(n, r0 + ROW_CHUNK)
    ys = ty * size + (np.arange(r0, r1) + 0.5) * res
    gx, gy = np.meshgrid(xs, ys)
    X, Y = FROM_7131.transform(gx.ravel(), gy.ravel())
    col = np.floor((X + ORIGIN_M) / side * TILE_PX).astype(np.int64)
    row = np.floor((ORIGIN_M - Y) / side * TILE_PX).astype(np.int64)
    tcol, trow = col // TILE_PX, row // TILE_PX
    pcol, prow = col % TILE_PX, row % TILE_PX
    out_nir = np.zeros(col.shape, np.uint8)
    out_red = np.zeros(col.shape, np.uint8)
    out_cov = np.zeros(col.shape, np.uint8)
    for (px, py), (pn, pr) in photos.items():
      m = (tcol == px) & (trow == py)
      if not m.any():
        continue
      out_nir[m] = pn[prow[m], pcol[m]]
      out_red[m] = pr[prow[m], pcol[m]]
      out_cov[m] = 1
    shape = (r1 - r0, n)
    nir[r0:r1] = out_nir.reshape(shape)
    red[r0:r1] = out_red.reshape(shape)
    covered[r0:r1] = out_cov.reshape(shape)
  return nir, red, covered


def write_tile(args, tx, ty, get=http_get, pool=None):
  """Write one tile's directory (skipped when finished); returns its covered cell count."""
  name = f'{tx}_{ty}'
  final = os.path.join(args.out, name)
  meta_path = os.path.join(final, 'tile.json')
  if os.path.exists(meta_path):
    with open(meta_path) as f:
      return json.load(f)['covered']
  nir, red, covered = resample_tile(tx, ty, args.size, args.res, args.zoom, args.cache, get, pool)
  tmp = os.path.join(args.out, f'.{name}.tmp')
  shutil.rmtree(tmp, ignore_errors=True)
  os.makedirs(tmp)
  for plane, data in (('nir', nir), ('red', red), ('covered', covered)):
    data.tofile(os.path.join(tmp, f'{plane}.u8'))
  count = int(covered.sum())
  meta = {
    'tx': tx,
    'ty': ty,
    'sizeM': args.size,
    'resM': args.res,
    'n': nir.shape[0],
    'zoom': args.zoom,
    'covered': count,
  }
  with open(os.path.join(tmp, 'tile.json'), 'w') as f:
    json.dump(meta, f)
  shutil.rmtree(final, ignore_errors=True)
  os.replace(tmp, final)
  return count


def parse_tiles(s):
  out = []
  for t in filter(None, (t.strip() for t in s.split(','))):
    a, _, b = t.partition('_')
    try:
      out.append((int(a), int(b)))
    except ValueError:
      raise argparse.ArgumentTypeError(f'bad tile {t!r}: expected tx_ty') from None
  return out


def build_parser():
  ap = argparse.ArgumentParser(description='Resample the City infrared photos onto LiDAR tiles.')
  ap.add_argument('--out', required=True)
  ap.add_argument('--tiles', required=True, type=parse_tiles, help='tx_ty,tx_ty,...')
  ap.add_argument('--cache', required=True, help='photo cache: <zoom>/<x>/<y>.png')
  ap.add_argument('--size', type=float, default=500)
  ap.add_argument('--res', type=float, default=0.125)
  ap.add_argument('--zoom', type=int, default=19)
  ap.add_argument('--jobs', type=int, default=4, help='photo requests in flight (at most 8)')
  return ap


def main(argv=None):
  args = build_parser().parse_args(argv)
  args.size = int(args.size) if args.size == int(args.size) else args.size
  os.makedirs(args.out, exist_ok=True)
  total = len(args.tiles)
  with ThreadPoolExecutor(max(1, min(args.jobs, 8))) as pool:
    for i, (tx, ty) in enumerate(args.tiles, 1):
      count = write_tile(args, tx, ty, pool=pool)
      print(f'tile {tx}_{ty} covered {count} ({i}/{total})', flush=True)
  return 0


if __name__ == '__main__':
  from sfh_lidar import imagery as _self

  sys.exit(_self.main())
