"""A building's points on a grid of 0.25 m cells: the height of each cell, the ground that is the
building's, and its plan at a height."""

import contourpy
import numpy as np
import shapely
from scipy import ndimage

from sfh_towers.points import not_stray

CELL_M = 0.25
GRID_MARGIN_M = 4.0
OUTLINE_REACH_M = 1.0  # points this far past the footprint, or a model's outline, count
HOLE_M = 1.0  # a cell with no point takes the height of one this near
CLOSE_M = 0.75  # gaps in a plan narrower than twice this are closed
OPEN_M = 1.0  # spikes narrower than twice this are dropped
WALL_BELOW_TOP_M = 1.0  # a point this far under the tops about it stands on a wall
EMPTY = -1.0
WALL_WINDOW = 7  # cells


def disk(radius_m):
  k = int(round(radius_m / CELL_M))
  y, x = np.ogrid[-k : k + 1, -k : k + 1]
  return x * x + y * y <= k * k + 0.5


def opened(mask, radius_m):
  return ndimage.binary_opening(mask, disk(radius_m))


def closed(mask, radius_m):
  """Closing, with nothing beyond the grid's edge."""
  k = int(round(radius_m / CELL_M))
  return ndimage.binary_closing(np.pad(mask, k), disk(radius_m))[k:-k, k:-k]


class Grid:
  """Cells over bounds (x0, y0, x1, y1) and a margin about them; row 0 is the least y."""

  cell_area = CELL_M**2

  def __init__(self, bounds):
    self.x0, self.y0 = bounds[0] - GRID_MARGIN_M, bounds[1] - GRID_MARGIN_M
    self.columns = int((bounds[2] - bounds[0] + 2 * GRID_MARGIN_M) / CELL_M) + 1
    self.rows = int((bounds[3] - bounds[1] + 2 * GRID_MARGIN_M) / CELL_M) + 1
    self.shape = (self.rows, self.columns)

  @property
  def extent(self):
    """x0, x1, y0, y1, as matplotlib's imshow takes it."""
    x1, y1 = self.x0 + self.columns * CELL_M, self.y0 + self.rows * CELL_M
    return self.x0, x1, self.y0, y1

  def holds(self, points):
    x0, x1, y0, y1 = self.extent
    x, y = points[:, 0], points[:, 1]
    return (x > x0) & (x < x1) & (y > y0) & (y < y1)

  def cells(self, points):
    """Each point's row and column, the nearest cell for one off the grid."""
    row = ((points[:, 1] - self.y0) / CELL_M).astype(int)
    column = ((points[:, 0] - self.x0) / CELL_M).astype(int)
    return np.clip(row, 0, self.rows - 1), np.clip(column, 0, self.columns - 1)

  def inside(self, ground):
    """The cells whose centres lie on the ground."""
    x, y = np.meshgrid(
      self.x0 + (np.arange(self.columns) + 0.5) * CELL_M,
      self.y0 + (np.arange(self.rows) + 0.5) * CELL_M,
    )
    shapely.prepare(ground)
    return shapely.contains_xy(ground, x, y)

  def heights(self, points):
    """The highest point in each cell; EMPTY where no point is near."""
    top = np.full(self.shape, -np.inf)
    np.maximum.at(top, self.cells(points), points[:, 2])
    empty = ~np.isfinite(top)
    if empty.all():
      return np.full(self.shape, EMPTY)
    if empty.any():
      away, nearest = ndimage.distance_transform_edt(empty, return_indices=True)
      top = np.where(empty & (away * CELL_M > HOLE_M), EMPTY, top[tuple(nearest)])
    return top

  def outline(self, mask, tolerance_m):
    """The mask's ground as a polygon, its edges simplified."""
    lines = contourpy.contour_generator(z=np.pad(mask.astype(float), 1)).lines(0.5)
    corner = np.array([self.x0 - CELL_M / 2, self.y0 - CELL_M / 2])
    rings = [shapely.make_valid(shapely.Polygon(line * CELL_M + corner)) for line in lines]
    ground = shapely.Polygon()
    for ring in sorted(rings, key=lambda r: -r.area):
      ground = shapely.symmetric_difference(ground, ring)
    return ground.simplify(tolerance_m)


class Cloud:
  """The points and the ground that is the building's: `footprint` and the plans in `outlines`
  grown by OUTLINE_REACH_M, less the neighbours' ground outside the footprint. With no footprint
  every point is the building's."""

  def __init__(self, points, footprint=None, neighbours=(), outlines=()):
    self.points = np.asarray(points, float)
    if footprint is None:
      self.reach = shapely.box(*self.points[:, :2].min(0), *self.points[:, :2].max(0))
    else:
      own = shapely.union_all([footprint, *outlines])
      others = shapely.union_all([shapely.difference(n, footprint) for n in neighbours])
      self.reach = shapely.difference(own.buffer(OUTLINE_REACH_M), others)
    self.grid = Grid(self.reach.bounds)
    self.mask = (
      np.ones(self.grid.shape, bool) if footprint is None else self.grid.inside(self.reach)
    )
    self.cells = self.grid.cells(self.points)
    held = self.grid.holds(self.points)
    self.inside = held & self.mask[self.cells]
    self.kept = held.copy()
    self.kept[held] = not_stray(self.points[held])
    self.heights = self.grid.heights(self.points[self.kept])
    about = ndimage.maximum_filter(self.heights, WALL_WINDOW)
    self.on_wall = about[self.cells] - self.points[:, 2] > WALL_BELOW_TOP_M
    own_heights = self.heights[self.mask]
    self.top = float(np.percentile(own_heights, 99.8)) if own_heights.size else 0.0

  @property
  def counted(self):
    """Per point: whether it is the building's and no stray."""
    return self.inside & self.kept

  @property
  def scored(self):
    """The points shapes are measured against."""
    return self.points[self.counted]

  def plan(self, z):
    """The building's cells whose top reaches z, thin gaps closed and thin spikes dropped."""
    reached = (self.heights >= z) & self.mask
    return opened(closed(reached, CLOSE_M) & self.mask, OPEN_M)
