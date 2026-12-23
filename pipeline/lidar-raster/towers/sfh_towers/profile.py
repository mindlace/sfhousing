"""What the points say of a building's form: its plan by height, its flat roofs, the lines its
walls stand on and the angle they line up at."""

import json

import numpy as np
import shapely
from scipy import ndimage
from shapely.geometry.polygon import orient

from sfh_towers.raster import CELL_M, Cloud

LINE_BIN_M = 0.1
LINE_APART_M = 0.6  # two lines nearer than this are one
LINE_HALF_WIDTH_M = 0.25
MOST_LINES = 14
RUN_GAP_M = 4  # a wall with a longer gap in its points is two
RUN_LEAST_M = 2
LEAST_RING_M2 = 15
ANGLE_SEARCH_DEG = 4.0
ANGLE_STEP_DEG = 0.1
ANGLE_POINTS = 60_000
ANGLE_BIN_M = 0.2


def turned(xy, degrees):
  """The points along axes turned anticlockwise by the angle."""
  c, s = np.cos(np.radians(degrees)), np.sin(np.radians(degrees))
  return xy @ np.array([[c, -s], [s, c]])


def longest_side_angle(footprint):
  """The bearing, in degrees, of the long side of the least rectangle about the footprint."""
  corners = shapely.get_coordinates(shapely.minimum_rotated_rectangle(footprint))
  sides = np.diff(corners, axis=0)
  dx, dy = sides[np.argmax(np.hypot(sides[:, 0], sides[:, 1]))]
  return float(np.degrees(np.arctan2(dy, dx)))


def best_angle(points, start, footprint, neighbours=()):
  """The turn, -45 to 45 degrees, at which the wall points gather on the sharpest lines, looked
  for about `start`. `points` and `footprint` are in a frame turned 0 degrees."""
  cloud = Cloud(points, footprint, neighbours)
  walls = points[cloud.inside & cloud.on_wall & (points[:, 2] > 4), :2]
  walls = walls[:: max(1, len(walls) // ANGLE_POINTS)]
  # whole metres, so the bins keep their place whatever the points
  reach = np.ceil(np.abs(walls).max() * 1.5) if len(walls) else 1
  bins = np.arange(-reach, reach + ANGLE_BIN_M, ANGLE_BIN_M)

  def sharpness(angle):
    across = turned(walls, angle)
    return sum((np.histogram(across[:, k], bins)[0].astype(float) ** 2).sum() for k in (0, 1))

  angles = start + np.arange(-ANGLE_SEARCH_DEG, ANGLE_SEARCH_DEG + 0.01, ANGLE_STEP_DEG)
  best = angles[int(np.argmax([sharpness(a) for a in angles]))] if len(walls) else start
  return round(float((best + 45) % 90 - 45), 1) + 0.0


def span(values):
  return ' to '.join(f'{v:.1f}' for v in values)


def _extent(cells, start):
  """From where to where a plan's cells run along one axis, a few stray ones aside."""
  low, high = np.percentile(cells, [0.5, 99.5])
  return start + low * CELL_M, start + (high + 1) * CELL_M


def print_profile(request, cloud, step=6.0):
  """Plan area and extents by height, steps, points outside the outline, flat roofs."""
  footprint = request.footprint
  x0, y0, x1, y1 = footprint.bounds
  print(
    f'{request.bid}  frame angle {request.frame.angle} deg, footprint {footprint.area:.0f} m2, '
    f'x {span((x0, x1))}, y {span((y0, y1))}, top {cloud.top:.1f} m (99.8% of cells)'
  )
  for n in request.neighbours:
    away = shapely.distance(n.footprint, footprint)
    print(f'  neighbour {n.bid}: {away:.1f} m away, drawn {n.top_m:.1f} m tall')
  print('   z    area   x range          y range        (plan of the cells whose top is above z)')
  last = None
  for z in np.arange(1.5, cloud.top + 2, step):
    plan = cloud.plan(z)
    if not plan.any():
      break
    rows, columns = np.nonzero(plan)
    area = plan.sum() * cloud.grid.cell_area
    xs, ys = _extent(columns, cloud.grid.x0), _extent(rows, cloud.grid.y0)
    drop = last is not None and last - area > max(12, 0.025 * footprint.area)
    print(
      f'{z:6.1f} {area:6.0f}   {xs[0]:6.1f} {xs[1]:6.1f}   {ys[0]:6.1f} {ys[1]:6.1f}'
      + ('  <- step' if drop else '')
    )
    last = area
  _print_points_outside(request, cloud)
  tops = cloud.heights[cloud.mask]
  count, edges = np.histogram(tops[tops > 2], np.arange(0, cloud.top + 20, 0.5))
  areas = count * cloud.grid.cell_area
  wide = np.flatnonzero(areas > max(8, 0.012 * footprint.area))
  print(
    '  roof heights holding the most area: '
    + ', '.join(f'{edges[k] + 0.25:.1f} m ({areas[k]:.0f} m2)' for k in wide)
  )


def _print_points_outside(request, cloud):
  """Says so when tall points stand past the outline: a crane, a tree or a wrong footprint."""
  tall = cloud.points[cloud.points[:, 2] > 12]
  places = shapely.points(tall[:, :2])
  away = shapely.distance(places, cloud.reach)
  outside = (away > 0.5) & (away < 5)
  if request.neighbours:
    others = shapely.union_all([n.footprint.buffer(1) for n in request.neighbours])
    outside[outside] = ~shapely.contains(others, places[outside])
  share = outside.sum() / max(1, (away == 0).sum())
  if share <= 0.02:
    return
  x, y, z = (np.percentile(tall[outside, k], [2, 98]) for k in range(3))
  print(
    f'  note: {100 * share:.0f}% as many points above 12 m stand up to 5 m past the outline as '
    f'inside it, and in no neighbour: x {span(x)}, y {span(y)}, z {span(z)}. Trees and cranes, '
    'or the footprint is wrong: look at the slices'
  )


def wall_lines(across, along):
  """The lines points gather on: [(position, % of the points, [(from, to), ...])], by position.
  `across` is each point's coordinate across the walls sought, `along` the one along them."""
  if not len(across):
    return []
  count, edges = np.histogram(across, np.arange(across.min() - 1, across.max() + 1, LINE_BIN_M))
  gathered = ndimage.uniform_filter1d(count.astype(float), 4) * 4
  found = []
  for k in np.argsort(-gathered):
    if gathered[k] < max(25, 0.006 * len(across)) or len(found) == MOST_LINES:
      break
    at = edges[k] + LINE_BIN_M / 2
    if any(abs(at - line[0]) < LINE_APART_M for line in found):
      continue
    on = np.abs(across - at) < LINE_HALF_WIDTH_M
    runs = _runs(along[on])
    if runs:
      found.append((float(np.median(across[on])), 100 * on.mean(), runs))
  return sorted(found)


def _runs(along):
  """The stretches of a line that hold points, in whole metres."""
  metres, count = np.unique(np.floor(along).astype(int), return_counts=True)
  runs = []
  for metre in metres[count >= 2].tolist():
    if runs and metre - runs[-1][1] <= RUN_GAP_M:
      runs[-1][1] = metre
    else:
      runs.append([metre, metre])
  return [(first, last + 1) for first, last in runs if last - first >= RUN_LEAST_M]


def print_walls(cloud, z0, z1, turn=0.0, tolerance=0.5, everywhere=False):
  """The straight walls between two heights, along the frame's axes or axes turned from them, and
  the outline halfway between."""
  z = cloud.points[:, 2]
  take = cloud.inside & cloud.kept & cloud.on_wall & (z >= z0) & (z <= z1)
  plan = cloud.plan((z0 + z1) / 2)
  if not everywhere:
    edge = ndimage.binary_dilation(plan, iterations=5) & ~ndimage.binary_erosion(plan, iterations=9)
    take &= edge[cloud.cells]
  across = turned(cloud.points[take, :2], turn)
  print(
    f'z {z0:g} to {z1:g}: {len(across)} wall points. Lines they gather on '
    "(position, share of the band's points, extent along the wall):"
  )
  for k in (0, 1):
    name = 'xy'[k] + (f' (turned {turn:g})' if turn else '')
    for at, share, runs in wall_lines(across[:, k], across[:, 1 - k]):
      extents = ', '.join(f'{first}..{last}' for first, last in runs)
      print(f'  {name} = {at:6.1f}  {share:4.1f}%  {"yx"[k]} {extents}')
  print(f'LiDAR plan at z {(z0 + z1) / 2:g}, simplified to {tolerance:g} m, in the frame:')
  for polygon in shapely.get_parts(cloud.grid.outline(plan, tolerance)):
    if polygon.area < LEAST_RING_M2:
      continue
    polygon = orient(polygon)
    holes = [r for r in polygon.interiors if shapely.Polygon(r).area > LEAST_RING_M2]
    print(f'  outline {polygon.area:.0f} m2 {_corners(polygon.exterior)}')
    for hole in holes:
      print(f'  hole {_corners(hole)}')


def _corners(ring):
  return json.dumps([[round(x, 1), round(y, 1)] for x, y in list(ring.coords)[:-1]])
