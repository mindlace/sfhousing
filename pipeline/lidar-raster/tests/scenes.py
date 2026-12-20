"""Small point scenes (EPSG:7131 metres) for the roof point stream's tests."""

import numpy as np

POINTS = np.dtype(
  [
    ('x', 'f8'),
    ('y', 'f8'),
    ('z', 'f8'),
    ('classification', 'u1'),
    ('return_number', 'u1'),
    ('number_of_returns', 'u1'),
  ]
)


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
