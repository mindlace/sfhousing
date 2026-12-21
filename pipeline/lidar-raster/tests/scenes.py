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
  fx, fy, fz = np.meshgrid(
    np.arange(0.0, 0.25, 0.1), np.arange(0.0, 10.0, 0.5), np.arange(2.0, 8.25, 0.5)
  )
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


def _points(xyz, cls):
  """Points as a structured array from xyz and classes, each a single return."""
  n = len(xyz)
  return _stack((xyz[:, 0], xyz[:, 1], xyz[:, 2], cls, np.ones(n), np.ones(n)))


def gable_triangles(x0, x1, y0, y1, eave_m, ridge_m):
  """The roof triangles (n, 3, 3) of a gable over the box, ridge along x at its middle."""
  ym = (y0 + y1) / 2
  e, f = (x0, y0, eave_m), (x1, y0, eave_m)
  g, h = (x1, y1, eave_m), (x0, y1, eave_m)
  r1, r2 = (x0, ym, ridge_m), (x1, ym, ridge_m)
  return np.array([(e, f, r2), (e, r2, r1), (g, h, r1), (g, r1, r2)], float)


def gable_height(x, y, y0, y1, eave_m, ridge_m):
  """The gable's roof height at (x, y)."""
  half = (y1 - y0) / 2
  return eave_m + (ridge_m - eave_m) * (1.0 - np.abs(np.asarray(y) - (y0 + half)) / half)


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
  # As the grade reads it: the points, the fitted roof, green under each point (the crown's
  # ring) and the local smooth roof under each point (the gable).
  s['points'] = _points(s['xyz'], s['cls'])
  s['roof_mesh'] = gable_triangles(0.0, 10.0, 0.0, 8.0, 6.0, 9.0)
  from sfh_lidar.roofpoints import _in_ring

  s['green'] = _in_ring(s['xyz'][:, 0], s['xyz'][:, 1], s['crown_ring'][:-1])
  s['support'] = gable_height(s['xyz'][:, 0], s['xyz'][:, 1], 0.0, 8.0, 6.0, 9.0)
  return s


def pitched_roof_100():
  """A 10 x 10 m gable (eave 6 m, ridge 9 m along x at y 5) with 100 class 1 points on it on a
  1 m lattice, its fitted roof, ground, and `three_roof`: three of the roof points."""
  x, y = _lattice(0.0, 10.0, 0.0, 10.0, 1.0)
  z = gable_height(x, y, 0.0, 10.0, 6.0, 9.0)
  pts = _stack(_surface(x, y, z, 1), _ground(-2.0, 12.0, -2.0, 12.0))
  three = np.zeros(len(pts), bool)
  three[[5, 47, 93]] = True
  return dict(
    points=pts, roof_mesh=gable_triangles(0.0, 10.0, 0.0, 10.0, 6.0, 9.0), three_roof=three
  )


def veg_cells(n=240, seed=11):
  """A boolean grid of vegetation cells (rows south to north): scattered crowns of 4 to 20
  cells across, no two alike, so its overlap with a shifted copy peaks at one shift."""
  rng = np.random.default_rng(seed)
  rows, cols = np.mgrid[0:n, 0:n]
  veg = np.zeros((n, n), bool)
  for _ in range(60):
    r, c, radius = rng.uniform(0, n), rng.uniform(0, n), rng.uniform(2, 10)
    veg |= (rows - r) ** 2 + (cols - c) ** 2 <= radius**2
  return veg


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


# ---- roofer's CityJSON output, as roofjson reads it ----

GABLE_W, GABLE_D, GABLE_EAVE, GABLE_RIDGE = 10.0, 8.0, 6.0, 9.0
CITYJSON_SCALE = 0.001
CITYJSON_TRANSLATE = (3.0, -2.0, 15.0)
SURFACE_TYPES = {'ground': 'GroundSurface', 'wall': 'WallSurface', 'roof': 'RoofSurface'}


def _gable_corners():
  w, d, e, r = GABLE_W, GABLE_D, GABLE_EAVE, GABLE_RIDGE
  return {
    'A': (0.0, 0.0, 0.0), 'B': (w, 0.0, 0.0), 'C': (w, d, 0.0), 'D': (0.0, d, 0.0),
    'E': (0.0, 0.0, e), 'F': (w, 0.0, e), 'G': (w, d, e), 'H': (0.0, d, e),
    'R1': (0.0, d / 2, r), 'R2': (w, d / 2, r),
    'M1': (0.0, d / 2, 0.0), 'M2': (w, d / 2, 0.0),
  }


# Each face wound counter-clockwise seen from outside, as CityJSON winds a solid's faces.
GABLE_FACES = [
  ('ground', 'ADCB'), ('wall', 'ABFE'), ('wall', 'CDHG'), ('wall', ['B', 'C', 'G', 'R2', 'F']),
  ('wall', ['D', 'A', 'E', 'R1', 'H']), ('roof', ['E', 'F', 'R2', 'R1']),
  ('roof', ['G', 'H', 'R1', 'R2']),
]
# The gable cut along its ridge into two halves, each closed with a wall on the cut.
SOUTH_HALF_FACES = [
  ('ground', ['A', 'M1', 'M2', 'B']), ('wall', 'ABFE'), ('wall', ['B', 'M2', 'R2', 'F']),
  ('wall', ['M1', 'A', 'E', 'R1']), ('roof', ['E', 'F', 'R2', 'R1']),
  ('wall', ['M2', 'M1', 'R1', 'R2']),
]
NORTH_HALF_FACES = [
  ('ground', ['M1', 'D', 'C', 'M2']), ('wall', 'CDHG'), ('wall', ['M2', 'C', 'G', 'R2']),
  ('wall', ['D', 'M1', 'R1', 'H']), ('roof', ['G', 'H', 'R1', 'R2']),
  ('wall', ['M1', 'M2', 'R2', 'R1']),
]

GABLE_ATTRIBUTES = {
  'rf_extrusion_mode': 'standard',
  'rf_force_lod11': False,
  'rf_pointcloud_unusable': False,
  'rf_rmse_lod22': 0.12,
  'rf_rmse_lod13': 0.8,
  'rf_roof_planes': 2,
}


def _cityjson_feature(bid, part, faces, shift, ground, permuted):
  """One CityJSONFeature: a Building and a BuildingPart holding a LoD 2.2 Solid of `faces` at
  footprint + shift and ground + z, its vertices integers of the header's transform."""
  corners = _gable_corners()
  vertices, index = [], {}

  def vertex(name):
    if name not in index:
      x, y, z = corners[name]
      q = (x + shift[0], y + shift[1], z + ground)
      index[name] = len(vertices)
      vertices.append(
        [round((q[k] - CITYJSON_TRANSLATE[k]) / CITYJSON_SCALE) for k in range(3)]
      )
    return index[name]

  order = list(reversed(faces)) if permuted else list(faces)
  boundaries, values = [], []
  types = ['GroundSurface', 'WallSurface', 'RoofSurface']
  for surface, names in order:
    ring = [vertex(n) for n in names]
    if permuted:
      ring = ring[2:] + ring[:2]
    boundaries.append([ring])
    values.append(types.index(SURFACE_TYPES[surface]))
  part_id = f'{bid}-{part}'
  return {
    'type': 'CityJSONFeature',
    'id': bid,
    'CityObjects': {
      bid: {
        'type': 'Building',
        'attributes': {'bid': bid, 'ground_m': ground, **GABLE_ATTRIBUTES},
        'children': [part_id],
        'geometry': [],
      },
      part_id: {
        'type': 'BuildingPart',
        'parents': [bid],
        'geometry': [
          {
            'type': 'Solid',
            'lod': '2.2',
            'boundaries': [boundaries],
            'semantics': {'surfaces': [{'type': t} for t in types], 'values': [values]},
          }
        ],
      },
    },
    'vertices': vertices,
  }


def cityjson_header():
  return {
    'type': 'CityJSON',
    'version': '2.0',
    'CityObjects': {},
    'vertices': [],
    'transform': {'scale': [CITYJSON_SCALE] * 3, 'translate': list(CITYJSON_TRANSLATE)},
  }


def gable_cityjson(shift=(1.2, -0.4), ground=20.0, permuted=False):
  """(header, [feature]): roofer's output for b1, a 10 x 8 m gable (eave 6 m, ridge 9 m above
  ground, ridge along x) standing at its footprint + shift, ground at `ground` m."""
  return cityjson_header(), [_cityjson_feature('b1', 0, GABLE_FACES, shift, ground, permuted)]


def half_gables_cityjson(shift=(1.2, -0.4), ground=20.0):
  """(header, two features with id b1): the gable cut along its ridge, each half closed by a
  wall on the cut (6 faces each)."""
  return cityjson_header(), [
    _cityjson_feature('b1', 0, SOUTH_HALF_FACES, shift, ground, False),
    _cityjson_feature('b1', 1, NORTH_HALF_FACES, shift, ground, False),
  ]


# ---- the eave measures ----

SQUARE = [[box_ring(0.0, 0.0, 10.0, 10.0)]]
WEST_NEIGHBOUR = [[box_ring(-6.0, 0.0, -0.5, 10.0)]]


def _roof_lattice(z):
  x, y = _lattice(0.0, 10.0, 0.0, 10.0, 0.5)
  return _surface(x, y, np.full(x.size, z), 1)


def ring_outside(reach_m, z):
  """The square's roof at z (0.5 m lattice), points at z outside each of its four walls out to
  reach_m (every 0.1 m, along the wall's middle 8 m) and ground: an eave of that reach."""
  steps = np.arange(0.1, reach_m + 1e-9, 0.1)
  along = np.arange(1.0, 9.01, 0.5)
  a, s = np.meshgrid(along, steps)
  a, s = a.ravel(), s.ravel()
  xs = np.concatenate([a, a, -s, 10.0 + s])
  ys = np.concatenate([-s, 10.0 + s, a, a])
  return _stack(
    _roof_lattice(z), _surface(xs, ys, np.full(xs.size, z), 1), _ground(-3.0, 13.0, -3.0, 13.0)
  )


def roof_only(z):
  """The square's roof at z (0.5 m lattice) and ground, nothing past its walls."""
  return _stack(_roof_lattice(z), _ground(-3.0, 13.0, -3.0, 13.0))


def facade_band_points(per_face, faces=('s', 'e', 'n', 'w')):
  """per_face points on each named wall of the square (s, e, n, w), 0.2 m outside it, 2.5 to
  5 m up (class 1), with the roof at 6 m and ground."""
  t = np.linspace(1.0, 9.0, per_face)
  z = np.linspace(2.5, 5.0, per_face)
  walls = {
    's': (t, np.full(per_face, -0.2)),
    'n': (t, np.full(per_face, 10.2)),
    'w': (np.full(per_face, -0.2), t),
    'e': (np.full(per_face, 10.2), t),
  }
  parts = [_surface(*walls[f], z, 1) for f in faces]
  return _stack(_roof_lattice(6.0), *parts, _ground(-3.0, 13.0, -3.0, 13.0))
