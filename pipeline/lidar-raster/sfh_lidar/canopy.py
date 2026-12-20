"""The near-infrared canopy rule (the October `rooflines-nir-pca-1`, as a point filter).

A class 1 point is canopy only where three things hold together: the City's 2023 near-infrared
photo is green over its 0.5 m cell, the LiDAR there is rough (or spans more than a metre and a
half in z), and the cell stands well above the smooth roof around it. A green roof is smooth and
a pitched roof under a tree's shadow is not above its own support, so neither is dropped.

The photo is a (near-infrared, red, covered) triple of planes over `window` (x0, y0, x1, y1 in
EPSG:7131 metres), row 0 south, one pixel `res` metres wide, as `load_photo` reads them from the
sfir tiles of `sfh_lidar.imagery`. `cfg` is the JSON of ROOF_FITS.nir.
"""

import json
import os

import numpy as np
from scipy.ndimage import binary_closing, binary_dilation
from scipy.spatial import cKDTree


def vegetation_pixels(nir, red, ndvi_threshold, dark_min):
  """True where NDVI = (nir - red) / (nir + red) is above the threshold and nir + red is above
  dark_min (a near-black pixel's ratio is noise)."""
  nir, red = np.asarray(nir, float), np.asarray(red, float)
  total = nir + red
  ndvi = np.divide(nir - red, total, out=np.zeros_like(total), where=total > 0)
  return (ndvi > ndvi_threshold) & (total > dark_min)


def green_mask(nir, red, covered, res_m, cfg):
  """The green pixels where the photo covers, closed by closeM and dilated by dilateM so a crown
  whose photo is a little off its LiDAR still has green over its rough cells."""
  green = vegetation_pixels(nir, red, cfg['ndviThreshold'], cfg['darkMin']) & (covered > 0)
  green = binary_closing(green, iterations=max(1, round(cfg['closeM'] / res_m)))
  return binary_dilation(green, iterations=max(1, round(cfg['dilateM'] / res_m)))


def roughness(xyz, k):
  """Per point: the smallest local standard deviation (PCA) over its k nearest points."""
  _, ix = cKDTree(xyz).query(xyz, k=min(k, len(xyz)))
  near = xyz[ix]
  near = near - near.mean(axis=1)[:, None, :]
  cov = np.einsum('nki,nkj->nij', near, near) / near.shape[1]
  return np.sqrt(np.maximum(0.0, np.linalg.eigvalsh(cov)[:, 0]))


def smooth_support(xyz, safe, query_xy, k):
  """The local roof at each query: (median z, median distance) of the k nearest points flagged
  `safe` (smooth and not green)."""
  n = min(k, int(safe.sum()))
  distance, index = cKDTree(xyz[safe, :2]).query(query_xy, k=n)
  distance = np.asarray(distance).reshape(len(query_xy), -1)
  index = np.asarray(index).reshape(len(query_xy), -1)
  return np.median(xyz[safe, 2][index], axis=1), np.median(distance, axis=1)


def _sample(plane, window, res_m, x, y):
  """The plane's value under each (x, y), and whether the point lies inside the window."""
  col = np.floor((np.asarray(x) - window[0]) / res_m).astype(np.int64)
  row = np.floor((np.asarray(y) - window[1]) / res_m).astype(np.int64)
  inside = (col >= 0) & (row >= 0) & (col < plane.shape[1]) & (row < plane.shape[0])
  out = np.zeros(inside.shape, plane.dtype)
  out[inside] = plane[row[inside], col[inside]]
  return out, inside


def canopy_points(xyz, cls, photo, window, cfg):
  """Per point: True where the rule calls a class 1 point canopy; every other point is False.

  Per cellM cell of class 1 points: the photo covers the whole cell, the mask is green at its
  centre, the p90 roughness is over roughnessP90M or the z spread over spreadM, the p90 z is more
  than aboveSupportM over the smooth support, and that support is within supportDistanceM."""
  xyz = np.asarray(xyz, float)
  nir, red, covered = photo
  res_m = (window[2] - window[0]) / nir.shape[1]
  drop = np.zeros(len(xyz), bool)
  ids = np.flatnonzero(np.asarray(cls) == 1)
  if len(ids) < 3:
    return drop
  p = xyz[ids]
  green = green_mask(nir, red, covered, res_m, cfg)
  rough = roughness(p, cfg['pcaNeighbours'])
  point_green = _sample(green, window, res_m, p[:, 0], p[:, 1])[0]
  point_covered = _sample(covered > 0, window, res_m, p[:, 0], p[:, 1])[0]
  smooth = rough < cfg['smoothRoughnessM']
  safe = smooth & ~point_green & point_covered
  if safe.sum() < cfg['supportNeighbours']:
    safe = smooth & point_covered
  if not safe.any():
    return drop
  cell_m = cfg['cellM']
  keys = np.floor(p[:, :2] / cell_m).astype(np.int64)
  unique, inverse = np.unique(keys, axis=0, return_inverse=True)
  inverse = inverse.reshape(-1)
  centres = (unique + 0.5) * cell_m
  support_z, support_distance = smooth_support(p, safe, centres, cfg['supportNeighbours'])
  centre_green, centre_inside = _sample(green, window, res_m, centres[:, 0], centres[:, 1])
  offsets = np.array([[0, 0], [cell_m, 0], [0, cell_m], [cell_m, cell_m]])
  corners = unique[:, None, :] * cell_m + offsets
  corner_covered, corner_inside = _sample(
    covered > 0, window, res_m, corners[..., 0], corners[..., 1]
  )
  full = (corner_covered & corner_inside).all(axis=1)
  order = np.argsort(inverse, kind='stable')
  bounds = np.searchsorted(inverse[order], np.arange(len(unique) + 1))
  for i in range(len(unique)):
    if not (full[i] and centre_inside[i] and centre_green[i]):
      continue
    group = order[bounds[i] : bounds[i + 1]]
    if not point_covered[group].all():
      continue
    z = p[group, 2]
    rough_cell = np.percentile(rough[group], 90) > cfg['roughnessP90M']
    if not (rough_cell or np.ptp(z) > cfg['spreadM']):
      continue
    if np.percentile(z, 90) - support_z[i] > cfg['aboveSupportM'] and (
      support_distance[i] < cfg['supportDistanceM']
    ):
      drop[ids[group]] = True
  return drop


def load_photo(imagery_dir, window, size_m=500):
  """The sfir planes of `imagery_dir` (one `<tx>_<ty>` folder a tile) cut to window as a
  (nir, red, covered) triple; cells no tile covers are 0. None when no tile meets the window."""
  x0, y0, x1, y1 = window
  tiles = []
  for tx in range(int(np.floor(x0 / size_m)), int(np.floor((x1 - 1e-9) / size_m)) + 1):
    for ty in range(int(np.floor(y0 / size_m)), int(np.floor((y1 - 1e-9) / size_m)) + 1):
      folder = os.path.join(imagery_dir, f'{tx}_{ty}')
      if os.path.exists(os.path.join(folder, 'tile.json')):
        tiles.append((tx, ty, folder))
  if not tiles:
    return None
  with open(os.path.join(tiles[0][2], 'tile.json')) as f:
    res_m = json.load(f)['resM']
  nx, ny = round((x1 - x0) / res_m), round((y1 - y0) / res_m)
  out = [np.zeros((ny, nx), np.uint8) for _ in range(3)]
  for tx, ty, folder in tiles:
    with open(os.path.join(folder, 'tile.json')) as f:
      meta = json.load(f)
    n = round(meta['sizeM'] / meta['resM'])
    ox, oy = round((tx * meta['sizeM'] - x0) / res_m), round((ty * meta['sizeM'] - y0) / res_m)
    # The overlap of the tile [ox, ox + n) with the window [0, nx), per axis.
    a0, a1 = max(ox, 0), min(ox + n, nx)
    b0, b1 = max(oy, 0), min(oy + n, ny)
    if a0 >= a1 or b0 >= b1:
      continue
    for plane, name in zip(out, ('nir', 'red', 'covered')):
      cells = np.fromfile(os.path.join(folder, f'{name}.u8'), np.uint8).reshape(n, n)
      plane[b0:b1, a0:a1] = cells[b0 - oy : b1 - oy, a0 - ox : a1 - ox]
  return tuple(out)
