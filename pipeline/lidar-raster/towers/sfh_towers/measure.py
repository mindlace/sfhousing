"""How far a model lies from a building's points, and a model's plan and tops on the grid."""

from dataclasses import dataclass

import numpy as np
import shapely
from scipy import ndimage
from scipy.spatial import cKDTree

from sfh_towers.points import REACH_M, not_stray
from sfh_towers.raster import CELL_M, WALL_BELOW_TOP_M, Cloud, Grid

STEP_M = 3.0  # between the heights plans are taken at
LEAST_Z_M = 4.0  # lower points are street and people
ERROR_CAP_M = 5.0
ROOF_BELOW_TOP_M = 0.4
WALL_OUT_CELLS, WALL_IN_CELLS = 4, 6  # how far from a plan's edge a wall point may stand
THIN_M = 0.5  # one point a cube this size
MOST_POINTS = 15_000
MOST_NEAR_POINTS = 1_000_000
SAMPLES_PER_M2 = 6
MOST_SAMPLES = 400_000
MOST_SURFACE_SAMPLES = 30_000
SURFACE_LEAST_Z_M = 5.0
SURFACE_FAR_M = 1.5
NEAREST_SAMPLES = 8
PAST_LEAST_M = 1.0  # a wall this far past the footprint has to have points by it
PAST_CELL_M, PAST_BAND_M = 1.0, 10.0  # the plan cells and the heights those walls are split into
PAST_LEAST_SAMPLES = 1000
SILENT_M = 1.0  # a wall with no point this near was not seen there
STEP_WINDOW = 11  # cells about a point: past HOLE_M, so a drop to ground with no points shows
BRINK_DROP_M = 2.0  # a point with a drop of this beside it is at a wall's top edge
ROOF_CLEAR_M = 10.0  # a point with none over it for this far, but the roof's own, is on a roof
ROOF_LEVEL_M = 1.0  # a roof's points are this near one height, a parapet's with them
ROOF_GAP_M = 0.35  # a roof has a point this near every place on it
# How far past the footprint a roof may run and still be taken for the building's own. The blind walls
# of the towers here run 1.0 to 1.2 m, and the next real run is 1.9 m. So the limit is safe on
# today's buildings; it does not say how far the map is off, which nobody has measured.
ROOF_PAST_M = 1.5
RISE_STEP_M = 2.0  # a neighbour's wall that goes on up has a point in each step of this
WALL_LEAN = 0.7  # the upward part of a wall's normal is at most this: about 45 degrees
SECTION_NUDGE_M = 0.00137  # keeps a cut off the levels a shape is drawn at


@dataclass(frozen=True)
class Errors:
  """Mean distance in metres of the wall and the roof points from the model, each point's capped
  at ERROR_CAP_M; `surface_far` is the share of the model's surface, %, over SURFACE_FAR_M from
  any point. NaN where there is nothing to measure: an error with no points is not a good one."""

  wall: float
  roof: float
  surface_far: float
  wall_median: float
  roof_median: float
  wall_near: float  # % of wall points within 1 m
  roof_near: float


def cross2(a, b):
  return a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]


def normals(triangles):
  """Each triangle's normal, twice its area long."""
  return np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])


def section(triangles, z):
  """The triangles' cut at height z: (n, 2, 2) segments, the solid on the left of each."""
  z = z + SECTION_NUDGE_M
  above = triangles[:, :, 2] > z
  count = above.sum(1)
  cut = (count == 1) | (count == 2)
  triangles, above, count = triangles[cut], above[cut], count[cut]
  if not len(triangles):
    return np.zeros((0, 2, 2))
  # the corner alone on its side of the cut, and the two edges that leave it
  alone = np.where(count == 1, above.argmax(1), (~above).argmax(1))
  rows = np.arange(len(triangles))
  a, b, c = (triangles[rows, (alone + k) % 3] for k in range(3))

  def crossing(p, q):
    share = (z - p[:, 2]) / (q[:, 2] - p[:, 2])
    return p[:, :2] + share[:, None] * (q[:, :2] - p[:, :2])

  segments = np.stack([crossing(a, c), crossing(a, b)], 1)
  one = count == 1
  segments[one] = segments[one][:, ::-1]
  return segments


def section_mask(grid, triangles, z):
  """The cells inside the model at height z, by the winding along each row."""
  segments = section(triangles, z)
  if not len(segments):
    return np.zeros(grid.shape, bool)
  x = (segments[:, :, 0] - grid.x0) / CELL_M - 0.5
  y = (segments[:, :, 1] - grid.y0) / CELL_M - 0.5
  first = np.clip(np.ceil(y.min(1)), 0, grid.rows).astype(int)
  last = np.clip(np.ceil(y.max(1)), 0, grid.rows).astype(int)
  count = last - first
  k = np.repeat(np.arange(len(segments)), count)
  turns = np.zeros((grid.rows, grid.columns + 1))
  if len(k):
    row = np.arange(count.sum()) - np.repeat(np.cumsum(count) - count, count) + first[k]
    share = (row - y[k, 0]) / (y[k, 1] - y[k, 0])
    at = x[k, 0] + share * (x[k, 1] - x[k, 0])
    column = np.clip(np.ceil(at), 0, grid.columns).astype(int)
    np.add.at(turns, (row, column), np.where(y[k, 1] > y[k, 0], -1, 1))
  return np.abs(np.cumsum(turns, 1)[:, :-1]) > 0.5


def height_map(grid, triangles):
  """The top of the model over each cell; 0 where there is none."""
  top = np.zeros(grid.shape)
  for corners in triangles[np.abs(normals(triangles)[:, 2]) > 1e-9]:
    x = (corners[:, 0] - grid.x0) / CELL_M - 0.5
    y = (corners[:, 1] - grid.y0) / CELL_M - 0.5
    row0, row1 = max(0, int(np.ceil(y.min()))), min(grid.rows - 1, int(y.max()))
    column0, column1 = max(0, int(np.ceil(x.min()))), min(grid.columns - 1, int(x.max()))
    if row1 < row0 or column1 < column0:
      continue
    at_x, at_y = np.meshgrid(np.arange(column0, column1 + 1), np.arange(row0, row1 + 1))
    a, b, c = barycentric(x, y, at_x, at_y)
    within = (a >= -1e-6) & (b >= -1e-6) & (c >= -1e-6)
    height = a * corners[0, 2] + b * corners[1, 2] + c * corners[2, 2]
    here = top[row0 : row1 + 1, column0 : column1 + 1]
    here[within] = np.maximum(here[within], height[within])
  return top


def barycentric(x, y, at_x, at_y):
  """The weights of a triangle's three corners at the places given."""
  whole = (y[1] - y[2]) * (x[0] - x[2]) + (x[2] - x[1]) * (y[0] - y[2])
  a = ((y[1] - y[2]) * (at_x - x[2]) + (x[2] - x[1]) * (at_y - y[2])) / whole
  b = ((y[2] - y[0]) * (at_x - x[2]) + (x[0] - x[2]) * (at_y - y[2])) / whole
  return a, b, 1 - a - b


def shadow(corners):
  """The ground under triangles given by two of their coordinates, (n, 3, 2)."""
  size = np.abs(cross2(corners[:, 1] - corners[:, 0], corners[:, 2] - corners[:, 0]))
  # to a tenth of a millimetre: triangles that meet at less than that can break the exact union
  ground = shapely.union_all(shapely.polygons(corners[size > 1e-3]), grid_size=1e-4)
  return ground.buffer(0.02).buffer(-0.02)


def plan_outline(triangles):
  """The model's whole plan, every height together."""
  return shadow(triangles[:, :, :2])


def score_points(points, footprint, outlines, neighbours):
  """The points every shape of a building is scored on: those within 1 m of the mapped footprint or
  of a model's plan outline, less the ones on a neighbour's ground and the strays. A change to this
  set, or to a measure in this file, raises SCORE_RULES in pipeline/lib/towers/scores.ts."""
  return Cloud(points, footprint, neighbours, outlines).scored


@dataclass(frozen=True)
class PastSupport:
  """How well the points bear out a model's walls that stand past the footprint."""

  away_m: float  # mean distance to a point, each metre of wall taken where it is best seen
  silent: float  # the share of those walls, 0 to 1, with no point within SILENT_M
  samples: int


def past_support(points, footprint, triangles, neighbours=()):
  """The support of the model's walls that stand over PAST_LEAST_M past the footprint, over
  LEAST_Z_M up as in the errors; None when it has none.

  `points` are all those near, for a true wall can stand on ground mapped as a neighbour's, and the
  survey takes some cornices for noise. Only points by a step in the heights count: a wall drawn
  through a neighbour's block has that block's roof on both sides of it, and no step.

  A beam often reaches only the top of a wall in a narrow court. So each PAST_CELL_M of plan is
  taken at the PAST_BAND_M of height where the points are nearest: an invented wall has none at any
  height. Of glass and thin screens the beams give the top edge alone, so a cell whose top has a
  brink within SILENT_M is taken there. A blind wall against a taller neighbour has no brink: its
  cell is taken at the roof that runs out to it (`_at_neighbours`; `neighbours` are their grounds).
  `silent` says how much of the walls no point bears out."""
  samples = _past_walls(footprint, triangles)
  if not len(samples):
    return None
  by_wall, brink = _by_steps(points)
  away = _distance(by_wall, samples)
  size = [PAST_CELL_M, PAST_CELL_M, PAST_BAND_M]
  bands, band = np.unique(np.floor(samples / size).astype(int), axis=0, return_inverse=True)
  band = band.ravel()
  mean = np.bincount(band, away) / np.bincount(band)
  cells, cell = np.unique(bands[:, :2], axis=0, return_inverse=True)
  best = np.full(len(cells), np.inf)
  np.minimum.at(best, cell.ravel(), mean)
  cell = cell.ravel()[band]
  upward = np.lexsort((samples[:, 2], cell))
  top = samples[upward[np.append(np.diff(cell[upward]) > 0, True)]]  # the highest in each cell
  at_top = _distance(brink, top)
  best = np.where(at_top <= SILENT_M, np.minimum(best, at_top), best)
  best = np.minimum(best, _at_neighbours(points, footprint, neighbours, top))
  return PastSupport(
    away_m=float(best[cell].mean()),
    silent=float((away > SILENT_M).mean()),
    samples=len(samples),
  )


def _distance(points, places):
  """How far each place is from the nearest point; REACH_M at most, as with no points."""
  if not len(points):
    return np.full(len(places), REACH_M)
  return np.minimum(cKDTree(points).query(places)[0], REACH_M)


def _by_steps(points):
  """The points over LEAST_Z_M with a step beside them, up or down, and those at its brink."""
  points = points[not_stray(points)]
  if not len(points):
    return points, points
  grid = Grid((*points[:, :2].min(0), *points[:, :2].max(0)))
  heights, cells, z = grid.heights(points), grid.cells(points), points[:, 2]
  rise = ndimage.maximum_filter(heights, STEP_WINDOW)[cells] - z
  drop = z - ndimage.minimum_filter(heights, STEP_WINDOW)[cells]
  up = z > LEAST_Z_M
  brink = drop > BRINK_DROP_M
  return points[up & (brink | (rise > WALL_BELOW_TOP_M))], points[up & brink]


def _at_neighbours(points, footprint, neighbours, tops):
  """For each place at a wall's top edge, how far the nearest point of its roof is where the wall is
  hidden against a taller neighbour; infinite everywhere else.

  Two things have to show. The neighbour's wall goes on up from the edge: points on its ground,
  within SILENT_M, in every step of the ROOF_CLEAR_M above. And the building's own roof, at the
  edge's height, runs from the footprint all the way out to it without a gap: a roof ends where a
  taller wall stands, so its own wall is there, between the two. The points do not say whose roof it
  is, and a neighbour's terrace may be level with it, with a tower behind. The
  terrace may be missing from the map, too. So the run may go no further than ROOF_PAST_M past the
  footprint, whoever the ground is mapped to."""
  away = np.full(len(tops), np.inf)
  ground = shapely.difference(shapely.union_all(list(neighbours)), footprint)
  points = points[not_stray(points)]
  if ground.is_empty or not len(points):
    return away
  shapely.prepare(ground)
  theirs = points[shapely.contains_xy(ground, points[:, :2])]
  roofs = points[_open_above(points)]
  if not len(theirs) or not len(roofs):
    return away
  their_plan, roof_plan = cKDTree(theirs[:, :2]), cKDTree(roofs[:, :2])
  steps = int(ROOF_CLEAR_M / RISE_STEP_M)
  for k, (x, y, z) in enumerate(tops):
    over = theirs[their_plan.query_ball_point((x, y), SILENT_M), 2] - z
    over = over[(over > 0) & (over < ROOF_CLEAR_M)]
    if len(np.unique(over // RISE_STEP_M)) < steps:
      continue
    way = shapely.shortest_line(shapely.Point(x, y), footprint)
    if shapely.length(way) > ROOF_PAST_M:
      continue
    places = shapely.get_coordinates(shapely.segmentize(way, CELL_M))
    level = [
      near[np.abs(roofs[near, 2] - z) <= ROOF_LEVEL_M]
      for near in map(np.asarray, roof_plan.query_ball_point(places, ROOF_GAP_M))
      if len(near)
    ]
    if len(level) == len(places) and all(len(near) for near in level):
      away[k] = np.linalg.norm(roofs[level[0]] - (x, y, z), axis=1).min()
  return away


def _open_above(points):
  """Per point: whether its plan cell has no point from ROOF_LEVEL_M to ROOF_CLEAR_M over it."""
  _, cell = np.unique(np.floor(points[:, :2] / CELL_M).astype(int), axis=0, return_inverse=True)
  # the cells far apart on one line, so that one sorted list gives each point's next above
  line = cell.ravel() * 1e4 + points[:, 2]
  upward = np.sort(line)
  above = np.searchsorted(upward, line + ROOF_LEVEL_M, 'right')
  following = np.append(upward, np.inf)[above]
  return following > line + ROOF_CLEAR_M


def _past_walls(footprint, triangles):
  """Points spread evenly over the walls past the footprint: PAST_LEAST_SAMPLES or more, unless the
  walls that reach past it need over MOST_SAMPLES for that."""
  normal = normals(triangles)
  size = np.linalg.norm(normal, axis=1)
  walls = triangles[(size > 2e-6) & (np.abs(normal[:, 2]) <= WALL_LEAN * size)]
  # a little less than the reach, as a buffer's round corners are drawn inside the true ones
  within = footprint.buffer(0.98 * PAST_LEAST_M)
  shapely.prepare(within)
  walls = walls[~shapely.covers(within, shapely.convex_hull(shapely.multipoints(walls[:, :, :2])))]
  if not len(walls):
    return np.zeros((0, 3))
  shapely.prepare(footprint)
  area = np.linalg.norm(normals(walls), axis=1) / 2
  count = min(MOST_SAMPLES, max(PAST_LEAST_SAMPLES, int(area.sum() * SAMPLES_PER_M2)))
  while True:
    samples, _ = _spread(walls, area, count, np.random.default_rng(1))
    samples = samples[samples[:, 2] > LEAST_Z_M]
    past = shapely.distance(footprint, shapely.points(samples[:, :2])) > PAST_LEAST_M
    if past.sum() >= PAST_LEAST_SAMPLES or count == MOST_SAMPLES:
      return samples[past]
    count = min(MOST_SAMPLES, 4 * count)


def _surface_samples(triangles, random):
  """Points spread over the model's surface, the triangle of each, and the triangles with size."""
  area = np.linalg.norm(normals(triangles), axis=1) / 2
  triangles, area = triangles[area > 1e-6], area[area > 1e-6]
  count = min(MOST_SAMPLES, max(NEAREST_SAMPLES, int(area.sum() * SAMPLES_PER_M2)))
  samples, of = _spread(triangles, area, count, random)
  return samples, of, triangles


def _spread(triangles, area, count, random):
  """`count` points spread evenly over the triangles, and the triangle of each."""
  of = random.choice(len(triangles), count, p=area / area.sum())
  share = random.random((count, 2))
  share = np.where(share.sum(1, keepdims=True) > 1, 1 - share, share)
  a, b, c = (triangles[of, k] for k in range(3))
  return a + share[:, :1] * (b - a) + share[:, 1:] * (c - a), of


def _to_triangles(points, triangles):
  """Each point's distance from the triangle beside it."""
  corners = [triangles[:, k] for k in range(3)]
  edges = [(corners[k], corners[(k + 1) % 3]) for k in range(3)]
  nearest = np.full(len(points), np.inf)
  for p, q in edges:
    along = q - p
    share = ((points - p) * along).sum(1) / np.maximum((along * along).sum(1), 1e-12)
    away = points - p - np.clip(share, 0, 1)[:, None] * along
    nearest = np.minimum(nearest, np.linalg.norm(away, axis=1))
  normal = normals(triangles)
  normal /= np.maximum(np.linalg.norm(normal, axis=1), 1e-12)[:, None]
  height = ((points - corners[0]) * normal).sum(1)
  foot = points - height[:, None] * normal
  over = np.ones(len(points), bool)
  for p, q in edges:
    over &= (np.cross(q - p, foot - p) * normal).sum(1) >= 0
  return np.where(over, np.abs(height), nearest)


class WallsAndRoofs:
  """The points every model of a building is measured against, sorted into walls and roofs."""

  def __init__(self, cloud):
    self.cloud = cloud
    points = cloud.points
    z = points[:, 2]
    self.heights = np.arange(LEAST_Z_M + 0.5, max(cloud.top, LEAST_Z_M) + STEP_M / 2, STEP_M)
    self.plans = [cloud.plan(height) for height in self.heights]
    own_top = cloud.heights[cloud.cells]
    counted = cloud.counted & (z > LEAST_Z_M) & (own_top > LEAST_Z_M)
    self.on_wall = np.zeros(len(points), bool)
    for height, plan in zip(self.heights, self.plans):
      k = np.flatnonzero(counted & cloud.on_wall & (np.abs(z - height) <= STEP_M / 2))
      if not len(k):
        continue
      edge = ndimage.binary_dilation(plan, iterations=WALL_OUT_CELLS)
      edge &= ~ndimage.binary_erosion(plan, iterations=WALL_IN_CELLS)
      self.on_wall[k] = edge[cloud.cells[0][k], cloud.cells[1][k]]
    on_roof = counted & ~cloud.on_wall & (own_top - z < ROOF_BELOW_TOP_M)
    random = np.random.default_rng(1)
    self.wall = _thinned(points[self.on_wall], random)
    self.roof = _thinned(points[on_roof], random)
    near = points[cloud.inside & (z > 2)]
    if len(near) > MOST_NEAR_POINTS:
      near = near[random.choice(len(near), MOST_NEAR_POINTS, replace=False)]
    self._near = cKDTree(near)

  def errors(self, triangles):
    random = np.random.default_rng(1)
    samples, of, triangles = _surface_samples(triangles, random)
    tree = cKDTree(samples)

    def away(points):
      if not len(points):
        return np.full(1, np.nan)
      _, nearest = tree.query(points, k=NEAREST_SAMPLES)
      return np.min([_to_triangles(points, triangles[of[k]]) for k in nearest.T], 0)

    wall, roof = away(self.wall), away(self.roof)
    surface = samples[samples[:, 2] > SURFACE_LEAST_Z_M]
    if len(surface) > MOST_SURFACE_SAMPLES:
      surface = surface[random.choice(len(surface), MOST_SURFACE_SAMPLES, replace=False)]
    far = self._near.query(surface)[0] if len(surface) else np.full(1, np.nan)
    return Errors(
      wall=float(np.minimum(wall, ERROR_CAP_M).mean()),
      roof=float(np.minimum(roof, ERROR_CAP_M).mean()),
      surface_far=_share(far > SURFACE_FAR_M, far),
      wall_median=float(np.median(wall)),
      roof_median=float(np.median(roof)),
      wall_near=_share(wall < 1, wall),
      roof_near=_share(roof < 1, roof),
    )


def _share(holds, distances):
  """The share of the distances for which it holds, %; NaN when they are not known."""
  return float('nan') if np.isnan(distances).any() else float(100 * holds.mean())


def _thinned(points, random):
  """One point a cube of THIN_M, so a wall flown over twice does not count twice."""
  if not len(points):
    return points
  _, first = np.unique(np.floor(points / THIN_M).astype(np.int64), axis=0, return_index=True)
  if len(first) > MOST_POINTS:
    first = random.choice(first, MOST_POINTS, replace=False)
  return points[first]


def wall_roof_errors(points, triangles, cloud=None):
  """The model's errors against the points; `cloud` says which of them are the building's (all of
  them without one). To measure several models on one set, keep its `WallsAndRoofs`."""
  return WallsAndRoofs(cloud or Cloud(points)).errors(triangles)
