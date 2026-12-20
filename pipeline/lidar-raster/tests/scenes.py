"""Small point scenes (EPSG:7131 metres) for the roof point stream's tests."""

import numpy as np

from sfh_lidar.roofpoints import POINT_DTYPE as POINTS


def _lattice(x0, x1, y0, y1, step):
  xs = np.arange(x0 + step / 2, x1, step)
  ys = np.arange(y0 + step / 2, y1, step)
  gx, gy = np.meshgrid(xs, ys)
  return gx.ravel(), gy.ravel()


def _ground(x0, x1, y0, y1):
  """Class 2 points at z 0 on a 1 m grid, each a single return."""
  gx, gy = _lattice(x0, x1, y0, y1, 1.0)
  return gx, gy, np.zeros(gx.size), np.full(gx.size, 2), np.ones(gx.size), np.ones(gx.size)


def _stack(*parts):
  """Points as a structured array from (x, y, z, class, return number, returns) tuples."""
  cols = [np.concatenate([np.asarray(p[i], float) for p in parts]) for i in range(6)]
  out = np.zeros(cols[0].size, POINTS)
  for name, col in zip(POINTS.names, cols):
    out[name] = col
  return out


def roof_with_facade():
  """A 10 x 10 m roof at 9 m on a 0.5 m grid, facade points under its west edge, and ground.

  The facade runs y 0 to 9.5: a cell past the roof's far edge would hold facade points only."""
  rx, ry = _lattice(0.0, 10.0, 0.0, 10.0, 0.5)
  fx, fy, fz = np.meshgrid(np.arange(0.0, 0.25, 0.1), np.arange(0.0, 10.0, 0.5), np.arange(2.0, 8.25, 0.5))
  fx, fy, fz = fx.ravel(), fy.ravel(), fz.ravel()
  gx, gy, gz, gc, gr, gn = _ground(-2.0, 12.0, -2.0, 12.0)
  x = np.concatenate([rx, fx, gx])
  y = np.concatenate([ry, fy, gy])
  z = np.concatenate([np.full(rx.size, 9.0), fz, gz])
  cls = np.concatenate([np.ones(rx.size + fx.size), gc]).astype(int)
  roof = np.zeros(x.size, bool)
  roof[: rx.size] = True
  facade = np.zeros(x.size, bool)
  facade[rx.size : rx.size + fx.size] = True
  return dict(x=x, y=y, z=z, cls=cls, roof=roof, facade=facade)


def _block(cls, z, returns):
  """A 4 x 4 m block of points on a 0.25 m lattice over ground."""
  bx, by = _lattice(10.0, 14.0, 10.0, 14.0, 0.25)
  z = np.broadcast_to(z, bx.shape) if np.ndim(z) else np.full(bx.size, z)
  block = (bx, by, z, np.full(bx.size, cls), np.ones(bx.size), np.full(bx.size, returns))
  return _stack(block, _ground(8.0, 16.0, 8.0, 16.0))


def tree_points():
  """A crown at 6 to 10 m over 4 x 4 m, every point with 3 returns, plus ground."""
  n = _lattice(10.0, 14.0, 10.0, 14.0, 0.25)[0].size
  return _block(1, 6.0 + (np.arange(n) % 5), 3)


def glass_tower_points():
  """Points at 70 m with 2 returns, plus ground."""
  return _block(1, 70.0, 2)


def class5_points():
  """Class 5 (high vegetation) points at 4 m, single returns, plus ground."""
  return _block(5, 4.0, 1)


# The values of ROOF_FITS.nir (pipeline/roof-fits-config.ts), as the rule's JSON carries them.
CFG = {
  'ndviThreshold': 0.15,
  'darkMin': 40,
  'cellM': 0.5,
  'pcaNeighbours': 48,
  'roughnessP90M': 0.06,
  'spreadM': 1.5,
  'smoothRoughnessM': 0.025,
  'supportNeighbours': 32,
  'supportDistanceM': 6,
  'aboveSupportM': 2,
  'closeM': 0.24,
  'dilateM': 0.6,
}

PHOTO_RES_M = 0.125
WINDOW = (-5.0, -5.0, 15.0, 13.0)


def box_ring(x0, y0, x1, y1):
  """A closed ring of the box, counter-clockwise."""
  return [(x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)]


def photo(window, green_rings):
  """(near-infrared, red, covered) planes over window at 0.125 m, row 0 south, as sfir tiles hold
  them: green inside any of the rings (near-infrared 180, red 60), else grey (90, 90)."""
  from sfh_lidar.roofpoints import _in_ring

  x0, y0, x1, y1 = window
  nx, ny = round((x1 - x0) / PHOTO_RES_M), round((y1 - y0) / PHOTO_RES_M)
  cx = x0 + (np.arange(nx) + 0.5) * PHOTO_RES_M
  cy = y0 + (np.arange(ny) + 0.5) * PHOTO_RES_M
  gx, gy = np.meshgrid(cx, cy)
  inside = np.zeros(gx.size, bool)
  for ring in green_rings:
    inside |= _in_ring(gx.ravel(), gy.ravel(), [tuple(p) for p in ring[:-1]])
  inside = inside.reshape(gx.shape)
  nir = np.where(inside, 180, 90).astype(np.uint8)
  red = np.where(inside, 60, 90).astype(np.uint8)
  return nir, red, np.ones(nir.shape, np.uint8)


def _surface(x, y, z, cls):
  return (x, y, z, np.full(np.size(x), cls), np.ones(np.size(x)), np.ones(np.size(x)))


def pitched_roof():
  """A 10 x 8 m gable roof, ridge 9 m along x at y 4, eave 6 m, on a 0.25 m lattice (class 1),
  plus ground."""
  x, y = _lattice(0.0, 10.0, 0.0, 8.0, 0.25)
  z = 6.0 + 3.0 * (1.0 - np.abs(y - 4.0) / 4.0)
  xyz = _stack(_surface(x, y, z, 1), _ground(WINDOW[0], WINDOW[2], WINDOW[1], WINDOW[3]))
  return dict(
    xyz=_xyz(xyz),
    cls=xyz['classification'],
    window=WINDOW,
    footprint=box_ring(0.0, 0.0, 10.0, 8.0),
  )


def _xyz(points):
  return np.column_stack([points['x'], points['y'], points['z']])


def crown_over_corner():
  """pitched_roof() plus a noisy ellipsoid crown (class 1) centred 5 m above the eave over the
  north-east 3 x 3 m. The roof under the crown is hidden, as a crown hides it from the sensor."""
  s = pitched_roof()
  xyz, cls = s['xyz'], s['cls']
  hidden = (xyz[:, 0] >= 7.0) & (xyz[:, 1] >= 5.0) & (cls == 1)
  rng = np.random.default_rng(5)
  p = rng.uniform(-1.0, 1.0, (4000, 3))
  p = p[(p**2).sum(axis=1) <= 1.0]
  crown_xyz = np.column_stack([8.5 + 1.5 * p[:, 0], 6.5 + 1.5 * p[:, 1], 11.0 + 1.5 * p[:, 2]])
  keep = ~hidden
  s['xyz'] = np.vstack([xyz[keep], crown_xyz])
  s['cls'] = np.concatenate([cls[keep], np.ones(len(crown_xyz), cls.dtype)])
  s['crown'] = np.r_[np.zeros(int(keep.sum()), bool), np.ones(len(crown_xyz), bool)]
  s['crown_ring'] = box_ring(7.0, 5.0, 10.0, 8.0)
  return s


def flat_roof_garden():
  """A flat 8 x 8 m roof at 5 m with 0.01 m noise (class 1), plus ground."""
  x, y = _lattice(1.0, 9.0, 1.0, 9.0, 0.25)
  z = 5.0 + np.random.default_rng(3).normal(0.0, 0.01, x.size)
  pts = _stack(_surface(x, y, z, 1), _ground(WINDOW[0], WINDOW[2], WINDOW[1], WINDOW[3]))
  return dict(
    xyz=_xyz(pts),
    cls=pts['classification'],
    window=WINDOW,
    footprint=box_ring(1.0, 1.0, 9.0, 9.0),
  )


def step_neighbours():
  """Two adjacent flat roofs on a 0.25 m lattice (class 1) plus ground: a smooth one at 5 m over
  x 0 to 8 (the photo is green over it), and a taller one at 9 m over x 8 to 16 that is noisy
  (0.1 m) for its first 2 m and smooth beyond. Alone, the taller roof's own smooth part is its
  support; seen from the low roof, its noisy edge stands 4 m over the low roof's support."""
  lx, ly = _lattice(0.0, 8.0, 0.0, 8.0, 0.25)
  hx, hy = _lattice(8.0, 16.0, 0.0, 8.0, 0.25)
  noise = np.where(hx < 10.0, np.random.default_rng(7).normal(0.0, 0.1, hx.size), 0.0)
  pts = _stack(
    _surface(lx, ly, np.full(lx.size, 5.0), 1),
    _surface(hx, hy, 9.0 + noise, 1),
    _ground(-5.0, 21.0, -5.0, 13.0),
  )
  return dict(
    points=pts,
    window=(-5.0, -5.0, 21.0, 13.0),
    low=box_ring(0.0, 0.0, 8.0, 8.0),
    high=box_ring(8.0, 0.0, 16.0, 8.0),
    high_edge=(pts['x'] >= 8.0) & (pts['x'] < 8.5) & (pts['classification'] == 1),
  )
